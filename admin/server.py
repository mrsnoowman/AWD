from __future__ import annotations

import logging
import os
import re
import secrets
import time
from pathlib import Path
from typing import Any

from dotenv import load_dotenv
from fastapi import Depends, FastAPI, Header, HTTPException, Request
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

import captcha as login_captcha
import permatapay_status
import worker_manager
from db import Store, _ticket_amounts

ROOT = Path(__file__).resolve().parent
PROJECT = ROOT.parent
PUBLIC = ROOT / "public"

load_dotenv(PROJECT / ".env", override=False)

ADMIN_USERNAME = (os.getenv("ADMIN_USERNAME") or "admin").strip()
ADMIN_PASSWORD = os.getenv("ADMIN_PASSWORD") or "password"
ADMIN_HOST = (os.getenv("ADMIN_HOST") or "127.0.0.1").strip()
ADMIN_PORT = int(os.getenv("ADMIN_PORT") or 8091)
# Path rahasia panel admin (jangan pakai /admin). Contoh: /awd-manage atau /x7k9m2
_raw_admin_path = (os.getenv("ADMIN_UI_PATH") or "/awd-manage").strip() or "/awd-manage"
if not _raw_admin_path.startswith("/"):
    _raw_admin_path = "/" + _raw_admin_path
ADMIN_UI_PATH = _raw_admin_path.rstrip("/") or "/awd-manage"
DB_PATH = Path(os.getenv("LICENSE_DB_PATH") or (ROOT / "data" / "autowd.db"))
# Halaman Kirim TF hanya untuk uji di komputer lokal. Production membiarkan ini kosong.
MANUAL_TF_UI = (os.getenv("MANUAL_TF_UI") or "").strip().lower() in ("1", "true", "yes", "on")
_MANUAL_TF_BLOCK = re.compile(r"<!--\s*manual-tf:start\s*-->.*?<!--\s*manual-tf:end\s*-->", re.S)


def _stable_admin_token() -> str:
    """Token manage tetap sama setelah restart agar user tidak logout tiba-tiba."""
    env = (os.getenv("ADMIN_TOKEN") or "").strip()
    if env:
        return env
    path = ROOT / "data" / "admin_token"
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.exists():
        existing = path.read_text(encoding="utf-8").strip()
        if existing:
            return existing
    token = secrets.token_urlsafe(32)
    path.write_text(token + "\n", encoding="utf-8")
    try:
        os.chmod(path, 0o600)
    except OSError:
        pass
    return token


ADMIN_TOKEN = _stable_admin_token()

store = Store(DB_PATH)
log = logging.getLogger("autowd.admin")

# Cache singkat sesi portal; sumber kebenaran di DB agar survive restart.
_portal_sessions: dict[str, str] = {}
_login_fails: dict[str, list[float]] = {}
_LOGIN_WINDOW_SEC = 600
_LOGIN_MAX_FAILS = 10


def _client_ip(request: Request) -> str:
    host = request.client.host if request.client else ""
    if host and host not in {"127.0.0.1", "::1"}:
        return host
    for part in reversed((request.headers.get("x-forwarded-for") or "").split(",")):
        ip = part.strip()
        if ip and ip not in {"127.0.0.1", "::1"}:
            return ip[:64]
    return host or "unknown"


def _login_blocked(request: Request) -> bool:
    now = time.time()
    ip = _client_ip(request)
    hits = [ts for ts in _login_fails.get(ip, []) if now - ts < _LOGIN_WINDOW_SEC]
    _login_fails[ip] = hits
    return len(hits) >= _LOGIN_MAX_FAILS


def _note_login_fail(request: Request) -> None:
    ip = _client_ip(request)
    now = time.time()
    hits = [ts for ts in _login_fails.get(ip, []) if now - ts < _LOGIN_WINDOW_SEC]
    hits.append(now)
    _login_fails[ip] = hits


def _clear_login_fail(request: Request) -> None:
    _login_fails.pop(_client_ip(request), None)

app = FastAPI(title="AutoWD Admin", docs_url=None, redoc_url=None)


@app.on_event("startup")
def _startup_sessions() -> None:
    try:
        n = store.prune_portal_sessions(keep_days=30)
        if n:
            log.info("hapus %s sesi portal lama", n)
    except Exception:
        log.exception("gagal prune sesi portal")


@app.on_event("startup")
def _boot_workers() -> None:
    try:
        summary = worker_manager.reconcile(store)
        log.info("worker reconcile on boot: %s", summary)
    except Exception:
        log.exception("worker reconcile gagal saat boot")


# ── models ────────────────────────────────────────────────────
class LoginBody(BaseModel):
    username: str
    password: str
    captcha_id: str = ""
    captcha_code: str = ""


class BotBody(BaseModel):
    name: str = Field(min_length=2, max_length=80)
    telegram_token: str = Field(min_length=20, max_length=200)
    telegram_username: str = ""
    notes: str = ""
    active: bool | None = None


class BotPatchBody(BaseModel):
    name: str | None = Field(default=None, min_length=2, max_length=80)
    telegram_token: str | None = Field(default=None, min_length=20, max_length=200)
    telegram_username: str | None = None
    notes: str | None = None
    active: bool | None = None


class ClientBody(BaseModel):
    name: str = Field(min_length=2, max_length=80)
    notes: str = ""
    bot_id: str | None = None
    panel_login_url: str = ""
    panel_username: str = ""
    panel_password: str = ""
    panel_api_base: str = ""
    panel_notes: str = ""
    panel_vendor: str = ""
    telegram_chat_ids: str = ""
    poll_interval_sec: float = 8
    device_name: str = "auto-wd-worker"
    expires_at: str | None = None
    portal_username: str | None = None


class ClientPatchBody(BaseModel):
    name: str | None = Field(default=None, min_length=2, max_length=80)
    notes: str | None = None
    bot_id: str | None = None
    panel_login_url: str | None = None
    panel_username: str | None = None
    panel_password: str | None = None
    panel_api_base: str | None = None
    panel_notes: str | None = None
    panel_vendor: str | None = None
    telegram_chat_ids: str | None = None
    poll_interval_sec: float | None = None
    device_name: str | None = None
    active: bool | None = None
    expires_at: str | None = None
    portal_username: str | None = None


class ValidateBody(BaseModel):
    client_id: str
    client_key: str
    device_name: str | None = None
    panel_session: str = ""
    panel_session_msg: str = ""


class PanelChallengeBody(BaseModel):
    kind: str = "otp"
    code: str = ""


class WithdrawBatchBody(BaseModel):
    client_id: str
    client_key: str
    items: list[dict[str, Any]] = Field(default_factory=list)


class WorkerTfLookupBody(BaseModel):
    client_id: str
    client_key: str
    trxid: str = ""
    refid: str = ""


class ActionConfirmBody(BaseModel):
    client_id: str
    client_key: str
    action_id: int
    error: str = ""


class AwdProgressBody(BaseModel):
    client_id: str
    client_key: str
    txid: str
    message: str = ""
    clear: bool = False
    ok: bool | None = None


class WithdrawOpenBody(BaseModel):
    client_id: str
    client_key: str
    pending_ids: list[str] = Field(default_factory=list)


class PortalLoginBody(BaseModel):
    username: str
    password: str
    captcha_id: str = ""
    captcha_code: str = ""


class PortalSettingsBody(BaseModel):
    auto_wd_enabled: bool | None = None
    auto_wd_min: int | None = None
    auto_wd_max: int | None = None
    fee_payer: str | None = None


class PortalPasswordBody(BaseModel):
    current_password: str
    new_password: str = Field(min_length=6, max_length=64)


class PortalPpAccountBody(BaseModel):
    username: str = ""
    apikey: str = ""
    member_id: str = ""
    pin: str = ""
    password: str = ""


class PortalActionBody(BaseModel):
    action: str
    reason: str = ""


class WorkerActionsClaimBody(BaseModel):
    client_id: str
    client_key: str
    limit: int = 10


class WorkerActionResultBody(BaseModel):
    client_id: str
    client_key: str
    action_id: int
    ok: bool
    error: str = ""


# ── auth helpers ──────────────────────────────────────────────
def require_admin(authorization: str | None = Header(default=None)) -> None:
    token = (authorization or "").removeprefix("Bearer").strip()
    if not token or not secrets.compare_digest(token, ADMIN_TOKEN):
        raise HTTPException(status_code=401, detail="Unauthorized")


def require_portal(authorization: str | None = Header(default=None)) -> str:
    token = (authorization or "").removeprefix("Bearer").strip()
    if not token:
        raise HTTPException(status_code=401, detail="Portal session invalid")
    client_id = _portal_sessions.get(token)
    if not client_id:
        client_id = store.resolve_portal_session(token)
        if client_id:
            _portal_sessions[token] = client_id
    if not client_id:
        raise HTTPException(status_code=401, detail="Portal session invalid")
    return client_id


# ── pages ─────────────────────────────────────────────────────
@app.get("/")
def root():
    # Publik mengarah ke portal toko — bukan login admin
    return RedirectResponse("/portal/")


@app.get("/admin")
@app.get("/admin/")
def admin_decoy():
    # Path lama disembunyikan supaya tidak ketahuan dari /portal
    return JSONResponse({"detail": "Not Found"}, status_code=404)


def _ui_page(name: str):
    path = PUBLIC / name
    headers = {"Cache-Control": "no-store"}
    if MANUAL_TF_UI:
        return FileResponse(path, headers=headers)
    html = _MANUAL_TF_BLOCK.sub("", path.read_text(encoding="utf-8"))
    return HTMLResponse(html, headers=headers)


@app.get(ADMIN_UI_PATH)
@app.get(ADMIN_UI_PATH + "/")
def admin_page():
    return _ui_page("admin.html")


@app.get("/portal")
@app.get("/portal/")
def portal_page():
    return _ui_page("portal.html")


@app.get("/panduan")
@app.get("/panduan/")
def panduan_page():
    return FileResponse(PUBLIC / "panduan.html")


# ── admin auth ────────────────────────────────────────────────
@app.get("/api/auth/captcha")
def api_captcha():
    return login_captcha.create_captcha()


@app.post("/api/auth/login")
def api_admin_login(body: LoginBody, request: Request):
    if _login_blocked(request):
        raise HTTPException(status_code=429, detail="Terlalu banyak percobaan. Tunggu beberapa menit.")
    ok, reason = login_captcha.verify_and_consume(body.captcha_id, body.captcha_code)
    if not ok:
        _note_login_fail(request)
        raise HTTPException(status_code=400, detail=reason)
    password_ok = (
        isinstance(body.password, str)
        and isinstance(ADMIN_PASSWORD, str)
        and len(body.password) == len(ADMIN_PASSWORD)
        and secrets.compare_digest(body.password, ADMIN_PASSWORD)
    )
    if body.username.strip() != ADMIN_USERNAME or not password_ok:
        _note_login_fail(request)
        raise HTTPException(status_code=401, detail="INVALID_CREDENTIALS")
    _clear_login_fail(request)
    return {"token": ADMIN_TOKEN, "username": ADMIN_USERNAME}


@app.get("/api/admin/stats")
def api_stats(_: None = Depends(require_admin)):
    return store.stats()


def _pp_client_cfg(client_id: str):
    cid = (client_id or "").strip()
    if not cid:
        raise HTTPException(400, "Pilih toko")
    secrets = store.get_pp_secrets(cid)
    if secrets is None:
        raise HTTPException(404, "Toko tidak ditemukan")
    cfg = permatapay_status.config_for_account(secrets)
    if not cfg.enabled:
        raise HTTPException(400, "Akun saldo toko ini belum dihubungkan di portal")
    return cfg


@app.get("/api/admin/permatapay/stores")
def api_admin_pp_stores(refresh: int = 1, _: None = Depends(require_admin)):
    items: list[dict[str, Any]] = []
    for row in store.list_pp_accounts():
        item: dict[str, Any] = {
            "id": row["id"],
            "name": row["name"],
            "portal_username": row["portal_username"],
            "active": row["active"],
            "configured": row["configured"],
            "pin_ready": row["pin_ready"],
            "username": row["username"],
            "member_id": row["member_id"],
            "saldo": None,
            "api_ok": False,
            "api_status": "not_configured" if not row["configured"] else "idle",
            "message": "" if row["configured"] else "Belum dihubungkan di portal toko",
            "hint": "",
            "tf_ready": False,
        }
        if row["configured"]:
            secrets = store.get_pp_secrets(row["id"]) or {}
            cfg = permatapay_status.config_for_account(secrets)
            status = permatapay_status.get_status(refresh=bool(refresh), cfg=cfg)
            item.update(
                {
                    "saldo": status.get("saldo"),
                    "api_ok": status.get("api_ok"),
                    "api_status": status.get("api_status"),
                    "message": status.get("message") or "",
                    "hint": status.get("hint") or "",
                    "tf_ready": status.get("tf_ready"),
                    "pin_ready": status.get("pin_ready"),
                    "checked_at": status.get("checked_at"),
                    "configured": status.get("configured", item["configured"]),
                }
            )
            if item.get("saldo") is None and item.get("api_status") not in ("auth_error", "ip_blocked", "not_configured"):
                item = _with_saved_saldo(
                    row["id"],
                    item,
                    member_id=str((secrets or {}).get("member_id") or ""),
                )
        items.append(item)
    return {"items": items}


@app.get("/api/admin/permatapay")
def api_admin_permatapay(client_id: str = "", refresh: int = 1, _: None = Depends(require_admin)):
    cid = (client_id or "").strip()
    if not cid:
        raise HTTPException(400, "Pilih toko")
    secrets = store.get_pp_secrets(cid)
    if secrets is None:
        raise HTTPException(404, "Toko tidak ditemukan")
    cfg = permatapay_status.config_for_account(secrets)
    data = permatapay_status.get_status(refresh=bool(refresh) and cfg.enabled, cfg=cfg)
    client = next((row for row in store.list_pp_accounts() if row["id"] == cid), None)
    data["client_id"] = cid
    data["client_name"] = (client or {}).get("name") or ""
    data["portal_username"] = (client or {}).get("portal_username") or ""
    return _with_saved_saldo(cid, data, member_id=str((secrets or {}).get("member_id") or ""))


class PpDepositBody(BaseModel):
    client_id: str = ""
    amount: int = Field(ge=10_000, le=100_000_000)


class PpTransferBody(BaseModel):
    client_id: str = ""
    product: str = Field(min_length=2, max_length=40)
    dest: str = Field(min_length=5, max_length=40)
    amount: int = Field(ge=10_000, le=2_000_000)
    ref_id: str = ""
    wait: bool = True


@app.get("/api/admin/permatapay/history")
def api_admin_pp_history(
    client_id: str = "",
    tgl_awal: str = "",
    tgl_akhir: str = "",
    limit: int = 50,
    _: None = Depends(require_admin),
):
    from datetime import date, timedelta

    cfg = _pp_client_cfg(client_id)
    today = date.today()
    end = (tgl_akhir or today.isoformat()).strip()
    start = (tgl_awal or (today - timedelta(days=7)).isoformat()).strip()
    result = permatapay_status.fetch_history(tgl_awal=start, tgl_akhir=end, limit=limit, cfg=cfg)
    _annotate_tf_items(client_id, result.get("items") or [])
    return result


@app.get("/api/admin/permatapay/trx/{trxid}")
def api_admin_pp_trx(trxid: str, client_id: str = "", _: None = Depends(require_admin)):
    tid = (trxid or "").strip()
    if not tid:
        raise HTTPException(400, "trxid wajib")
    cfg = _pp_client_cfg(client_id)
    result = permatapay_status.fetch_trx(tid, cfg=cfg)
    item = result.get("item") if isinstance(result.get("item"), dict) else None
    if item is not None:
        _annotate_tf_items(client_id, [item])
    return result


@app.post("/api/admin/permatapay/deposit")
def api_admin_pp_deposit(body: PpDepositBody, _: None = Depends(require_admin)):
    cfg = _pp_client_cfg(body.client_id)
    result = permatapay_status.create_deposit(body.amount, cfg=cfg)
    if not result.get("ok"):
        raise HTTPException(400, result.get("error") or result.get("message") or "Gagal buat tiket deposit")
    _save_deposit_ticket(body.client_id, amount=body.amount, result=result)
    return result


@app.post("/api/admin/permatapay/transfer")
def api_admin_pp_transfer(body: PpTransferBody, _: None = Depends(require_admin)):
    if not MANUAL_TF_UI:
        raise HTTPException(404, "Not Found")
    cfg = _pp_client_cfg(body.client_id)
    result = permatapay_status.manual_transfer(
        product=body.product,
        dest=body.dest,
        amount=body.amount,
        ref_id=body.ref_id,
        wait=body.wait,
        cfg=cfg,
    )
    if not result.get("ok"):
        raise HTTPException(400, result.get("error") or result.get("message") or "Transfer gagal")
    return result


@app.get("/api/admin/permatapay/webhooks")
def api_admin_pp_webhooks(limit: int = 50, _: None = Depends(require_admin)):
    return {"items": store.list_permatapay_webhooks(limit=limit)}


# ── bots ──────────────────────────────────────────────────────
@app.get("/api/admin/bots")
def api_bots(_: None = Depends(require_admin)):
    return {"items": store.list_bots()}


@app.post("/api/admin/bots")
def api_create_bot(body: BotBody, _: None = Depends(require_admin)):
    return store.create_bot(
        name=body.name,
        telegram_token=body.telegram_token,
        telegram_username=body.telegram_username,
        notes=body.notes,
    )


@app.patch("/api/admin/bots/{bot_id}")
def api_patch_bot(bot_id: str, body: BotPatchBody, _: None = Depends(require_admin)):
    row = store.update_bot(bot_id, **body.model_dump(exclude_unset=True))
    if not row:
        raise HTTPException(404, "Bot not found")
    return row


@app.delete("/api/admin/bots/{bot_id}")
def api_delete_bot(bot_id: str, _: None = Depends(require_admin)):
    try:
        if not store.delete_bot(bot_id):
            raise HTTPException(404, "Bot not found")
    except ValueError as e:
        raise HTTPException(400, str(e)) from e
    return {"ok": True}


# ── clients / toko ────────────────────────────────────────────
@app.get("/api/admin/clients")
def api_clients(_: None = Depends(require_admin)):
    items = store.list_clients()
    for c in items:
        c["worker"] = worker_manager.worker_status(c["id"])
    return {"items": items}


@app.post("/api/admin/clients")
def api_create_client(body: ClientBody, _: None = Depends(require_admin)):
    client = store.create_client(**body.model_dump())
    worker = {"ok": False, "skipped": True}
    if client.get("active", True):
        worker = worker_manager.start_worker(client["id"], client.get("client_key"))
        log.info("auto-start worker %s -> %s", client["id"], worker)
    client["worker"] = worker
    return client


@app.get("/api/admin/clients/{client_id}")
def api_get_client(client_id: str, _: None = Depends(require_admin)):
    row = store.get_client(client_id, include_secret=True)
    if not row:
        raise HTTPException(404, "Client not found")
    row["worker"] = worker_manager.worker_status(client_id)
    return row


@app.patch("/api/admin/clients/{client_id}")
def api_patch_client(client_id: str, body: ClientPatchBody, _: None = Depends(require_admin)):
    row = store.update_client(client_id, **body.model_dump(exclude_unset=True))
    if not row:
        raise HTTPException(404, "Client not found")
    if body.active is False:
        worker_manager.stop_worker(client_id)
    elif body.active is True or body.panel_login_url is not None or body.panel_username is not None or body.panel_password is not None:
        # restart agar config panel baru ter-pull
        if row.get("active"):
            worker_manager.restart_worker(client_id)
        else:
            worker_manager.stop_worker(client_id)
    row["worker"] = worker_manager.worker_status(client_id)
    return row


@app.post("/api/admin/clients/{client_id}/rotate-key")
def api_rotate_key(client_id: str, _: None = Depends(require_admin)):
    row = store.rotate_client_key(client_id)
    if not row:
        raise HTTPException(404, "Client not found")
    worker = worker_manager.restart_worker(client_id, row.get("client_key"))
    row["worker"] = worker
    return row


@app.post("/api/admin/clients/{client_id}/reset-portal-password")
def api_reset_portal_pw(client_id: str, _: None = Depends(require_admin)):
    row = store.reset_portal_password(client_id)
    if not row:
        raise HTTPException(404, "Client not found")
    return row


@app.post("/api/admin/clients/{client_id}/worker/start")
def api_worker_start(client_id: str, _: None = Depends(require_admin)):
    if not store.get_client(client_id):
        raise HTTPException(404, "Client not found")
    return worker_manager.start_worker(client_id)


@app.post("/api/admin/clients/{client_id}/worker/stop")
def api_worker_stop(client_id: str, _: None = Depends(require_admin)):
    if not store.get_client(client_id):
        raise HTTPException(404, "Client not found")
    return worker_manager.stop_worker(client_id)


@app.post("/api/admin/clients/{client_id}/worker/restart")
def api_worker_restart(client_id: str, _: None = Depends(require_admin)):
    if not store.get_client(client_id):
        raise HTTPException(404, "Client not found")
    return worker_manager.restart_worker(client_id)


@app.get("/api/admin/clients/{client_id}/worker")
def api_worker_status(client_id: str, _: None = Depends(require_admin)):
    if not store.get_client(client_id):
        raise HTTPException(404, "Client not found")
    return {"ok": True, "worker": worker_manager.worker_status(client_id)}


@app.delete("/api/admin/clients/{client_id}")
def api_delete_client(client_id: str, _: None = Depends(require_admin)):
    worker_manager.stop_worker(client_id, remove_env=True)
    if not store.delete_client(client_id):
        raise HTTPException(404, "Client not found")
    return {"ok": True}


@app.get("/api/admin/clients/{client_id}/withdrawals")
def api_admin_withdrawals(client_id: str, limit: int = 100, _: None = Depends(require_admin)):
    return {"items": store.list_withdrawals(client_id, limit=limit)}


# ── license / worker API ──────────────────────────────────────
@app.post("/api/license/config")
def api_license_config(body: ValidateBody):
    err, data = store.validate_client(body.client_id, body.client_key)
    if err or not data:
        return JSONResponse({"ok": False, "error": err or "UNKNOWN"}, status_code=403)
    store.touch_client(body.client_id, body.device_name)
    client = data["client"]
    bot = data["bot"]
    return {
        "ok": True,
        "client": {
            "id": client["id"],
            "name": client["name"],
            "panel_login_url": client["panel_login_url"],
            "panel_username": client["panel_username"],
            "panel_password": client.get("panel_password") or "",
            "panel_api_base": client["panel_api_base"],
            "panel_notes": client.get("panel_notes") or "",
            "telegram_chat_ids": client["telegram_chat_ids"],
            "poll_interval_sec": client["poll_interval_sec"],
            "device_name": client["device_name"],
            "auto_wd_enabled": bool(client.get("auto_wd_enabled")),
            "auto_wd_min": int(client.get("auto_wd_min") or 0),
            "auto_wd_max": int(client.get("auto_wd_max") or 0),
            "fee_payer": (client.get("fee_payer") or "store"),
        },
        "bot": {
            "id": bot.get("id") or "",
            "name": bot.get("name") or "",
            "telegram_token": bot.get("telegram_token") or "",
            "telegram_username": bot.get("telegram_username") or "",
        },
        "runtime": {
            "notify_mode": "withdraw",
            "telegram_enabled": bool((bot.get("telegram_token") or "").strip()),
        },
    }


@app.post("/api/license/heartbeat")
def api_heartbeat(body: ValidateBody):
    err, _ = store.validate_client(body.client_id, body.client_key)
    if err:
        return JSONResponse({"ok": False, "error": err, "stop": True}, status_code=403)
    store.touch_client(body.client_id, body.device_name)
    challenge = None
    if (body.panel_session or "").strip():
        store.set_panel_session(body.client_id, body.panel_session, body.panel_session_msg)
        challenge = store.take_panel_challenge(body.client_id)
    return {"ok": True, "challenge": challenge}


@app.post("/api/admin/clients/{client_id}/panel-challenge")
def api_panel_challenge(client_id: str, body: PanelChallengeBody, _: None = Depends(require_admin)):
    if not store.get_client(client_id):
        raise HTTPException(404, "Toko tidak ditemukan")
    try:
        store.set_panel_challenge(client_id, body.kind, body.code)
    except ValueError as e:
        raise HTTPException(400, str(e)) from e
    return {"ok": True}


@app.post("/api/worker/withdrawals")
def api_worker_withdrawals(body: WithdrawBatchBody):
    err, _ = store.validate_client(body.client_id, body.client_key)
    if err:
        raise HTTPException(403, err)
    saved = []
    # Batas sebelumnya 200 membuat WD di antrian panjang (>200 pending) tidak masuk portal.
    for item in body.items[:1000]:
        try:
            saved.append(store.upsert_withdrawal(body.client_id, item))
        except Exception as e:
            log.warning("upsert wd failed: %s", e)
    return {"ok": True, "saved": len(saved)}


@app.post("/api/worker/withdrawals/open")
def api_worker_open_withdrawals(body: WithdrawOpenBody):
    err, _ = store.validate_client(body.client_id, body.client_key)
    if err:
        raise HTTPException(403, err)
    closed = store.hide_external_pending(body.client_id, body.pending_ids or [])
    return {"ok": True, "closed": closed}


@app.post("/api/worker/tf-webhook")
def api_worker_tf_webhook(body: WorkerTfLookupBody):
    err, _ = store.validate_client(body.client_id, body.client_key)
    if err:
        raise HTTPException(403, err)
    row = store.latest_transfer_webhook(trxid=body.trxid, refid=body.refid)
    if not row or row.get("status") is None:
        return {"ok": True, "item": None}
    return {
        "ok": True,
        "item": {
            "status": row.get("status"),
            "status_desc": row.get("status_desc") or "",
            "statusDesc": row.get("status_desc") or "",
            "message": row.get("message") or "",
            "refid": row.get("refid") or "",
            "trxid": row.get("trxid") or "",
        },
    }


@app.post("/api/worker/actions/timeouts")
def api_worker_tf_timeouts(body: ValidateBody):
    err, _ = store.validate_client(body.client_id, body.client_key)
    if err:
        raise HTTPException(403, err)
    return {"ok": True, "items": store.list_tf_timeouts(body.client_id)}


@app.post("/api/worker/actions/confirming")
def api_worker_action_confirming(body: ActionConfirmBody):
    err, _ = store.validate_client(body.client_id, body.client_key)
    if err:
        raise HTTPException(403, err)
    if not store.mark_action_confirming(body.action_id, error=body.error, client_id=body.client_id):
        raise HTTPException(404, "Action not found")
    return {"ok": True}


@app.post("/api/worker/awd-progress")
def api_worker_awd_progress(body: AwdProgressBody):
    err, _ = store.validate_client(body.client_id, body.client_key)
    if err:
        raise HTTPException(403, err)
    txid = (body.txid or "").strip()
    if not txid or txid.startswith("alert:"):
        raise HTTPException(400, "txid wajib")
    row = store.set_awd_progress(
        body.client_id,
        txid,
        body.message or "",
        clear=bool(body.clear),
        ok=body.ok,
    )
    return {"ok": True, "item": row}


@app.post("/api/worker/actions/claim")
def api_worker_claim_actions(body: WorkerActionsClaimBody):
    err, _ = store.validate_client(body.client_id, body.client_key)
    if err:
        raise HTTPException(403, err)
    items = store.claim_queued_actions(body.client_id, limit=body.limit or 10)
    return {"ok": True, "items": items}


@app.post("/api/worker/actions/result")
def api_worker_action_result(body: WorkerActionResultBody):
    err, _ = store.validate_client(body.client_id, body.client_key)
    if err:
        raise HTTPException(403, err)
    row = store.finish_action(
        body.action_id,
        ok=body.ok,
        error=body.error,
        client_id=body.client_id,
        client_key=body.client_key,
    )
    if not row:
        raise HTTPException(404, "Action not found")
    return {"ok": True, "item": row}


# ── portal (per toko) ─────────────────────────────────────────
@app.post("/api/portal/login")
def api_portal_login(body: PortalLoginBody, request: Request):
    if _login_blocked(request):
        raise HTTPException(status_code=429, detail="Terlalu banyak percobaan. Tunggu beberapa menit.")
    ok, reason = login_captcha.verify_and_consume(body.captcha_id, body.captcha_code)
    if not ok:
        _note_login_fail(request)
        raise HTTPException(status_code=400, detail=reason)
    client = store.portal_login(body.username, body.password)
    if not client:
        _note_login_fail(request)
        raise HTTPException(status_code=401, detail="INVALID_CREDENTIALS")
    _clear_login_fail(request)
    token = store.create_portal_session(client["id"])
    _portal_sessions[token] = client["id"]
    return {
        "token": token,
        "client": {
            "id": client["id"],
            "name": client["name"],
            "panel_host": client["panel_host"],
            "portal_username": client["portal_username"],
        },
    }


@app.get("/api/portal/me")
def api_portal_me(client_id: str = Depends(require_portal)):
    row = store.get_client(client_id)
    if not row:
        raise HTTPException(401, "Client missing")
    return {
        "id": row["id"],
        "name": row["name"],
        "panel_host": row["panel_host"],
        "portal_username": row["portal_username"],
        "last_seen_at": row.get("last_seen_at"),
        "auto_wd_enabled": bool(row.get("auto_wd_enabled")),
        "auto_wd_min": int(row.get("auto_wd_min") or 0),
        "auto_wd_max": int(row.get("auto_wd_max") or 0),
        "worker_online": bool(row.get("last_seen_at")),
    }


@app.get("/api/portal/settings")
def api_portal_get_settings(client_id: str = Depends(require_portal)):
    row = store.get_client(client_id)
    if not row:
        raise HTTPException(404, "Client missing")
    return {
        "auto_wd_enabled": bool(row.get("auto_wd_enabled")),
        "auto_wd_min": int(row.get("auto_wd_min") or 0),
        "auto_wd_max": int(row.get("auto_wd_max") or 0),
        "fee_payer": (row.get("fee_payer") or "store"),
        "portal_username": row.get("portal_username") or "",
    }


@app.patch("/api/portal/settings")
def api_portal_patch_settings(body: PortalSettingsBody, client_id: str = Depends(require_portal)):
    try:
        row = store.update_portal_settings(
            client_id,
            auto_wd_enabled=body.auto_wd_enabled,
            auto_wd_min=body.auto_wd_min,
            auto_wd_max=body.auto_wd_max,
            fee_payer=body.fee_payer,
        )
    except ValueError as e:
        raise HTTPException(400, str(e)) from e
    if not row:
        raise HTTPException(404, "Client missing")
    return {
        "ok": True,
        "auto_wd_enabled": bool(row.get("auto_wd_enabled")),
        "auto_wd_min": int(row.get("auto_wd_min") or 0),
        "auto_wd_max": int(row.get("auto_wd_max") or 0),
        "fee_payer": (row.get("fee_payer") or "store"),
    }


def _portal_pp_view(client_id: str, *, refresh: bool) -> dict[str, Any]:
    account = store.get_pp_secrets(client_id)
    if account is None:
        raise HTTPException(404, "Client missing")
    cfg = permatapay_status.config_for_account(account)
    data = permatapay_status.get_status(refresh=refresh and cfg.enabled, cfg=cfg)
    for key in ("product_map", "products", "checklist", "docs_url", "webhook_path", "base_url", "raw", "payload"):
        data.pop(key, None)
    return _with_saved_saldo(client_id, data, member_id=str(account.get("member_id") or ""))


@app.get("/api/portal/permatapay")
def api_portal_permatapay(refresh: int = 1, client_id: str = Depends(require_portal)):
    return _portal_pp_view(client_id, refresh=bool(refresh))


@app.put("/api/portal/permatapay")
def api_portal_permatapay_save(body: PortalPpAccountBody, client_id: str = Depends(require_portal)):
    try:
        saved = store.save_pp_account(
            client_id,
            username=body.username,
            apikey=body.apikey,
            member_id=body.member_id,
            pin=body.pin,
            password=body.password,
        )
    except ValueError as e:
        raise HTTPException(400, str(e)) from e
    if not saved:
        raise HTTPException(404, "Client missing")
    # Worker baca akun saldo dari env saat start. Setelah hubungkan ulang, restart agar TF aktif.
    try:
        worker_manager.restart_worker(client_id)
    except Exception:
        log.exception("gagal restart worker setelah simpan akun saldo %s", client_id)
    return {"ok": True, "account": saved}


@app.post("/api/portal/permatapay/deposit")
def api_portal_permatapay_deposit(body: PpDepositBody, client_id: str = Depends(require_portal)):
    account = store.get_pp_secrets(client_id)
    if not account or not (account["username"] and account["apikey"] and account["member_id"]):
        raise HTTPException(400, "Akun saldo toko belum dihubungkan")
    cfg = permatapay_status.config_for_account(account)
    result = permatapay_status.create_deposit(body.amount, cfg=cfg)
    result.pop("raw", None)
    result.pop("payload", None)
    if result.get("ok"):
        _save_deposit_ticket(client_id, amount=body.amount, result=result)
    return result


@app.post("/api/portal/permatapay/transfer")
def api_portal_permatapay_transfer(body: PpTransferBody, client_id: str = Depends(require_portal)):
    if not MANUAL_TF_UI:
        raise HTTPException(404, "Not Found")
    account = store.get_pp_secrets(client_id)
    if not account or not (account["username"] and account["apikey"] and account["member_id"]):
        raise HTTPException(400, "Akun saldo toko belum dihubungkan")
    cfg = permatapay_status.config_for_account(account)
    result = permatapay_status.manual_transfer(
        product=body.product,
        dest=body.dest,
        amount=body.amount,
        ref_id=body.ref_id,
        wait=body.wait,
        cfg=cfg,
    )
    result.pop("raw", None)
    result.pop("payload", None)
    return result


_REF_TXID = re.compile(r"-(\d{4,})$")
_SN_NAMA = re.compile(r"NAMA\s*:\s*([^/]+)", re.I)


def _pick_wd_by_account(cands: list[dict[str, Any]], harga: int | None) -> dict[str, Any] | None:
    if not cands:
        return None
    if len(cands) == 1 or harga is None:
        return cands[0]

    def score(row: dict[str, Any]) -> int:
        try:
            amount = int(row.get("amount") or 0)
        except (TypeError, ValueError):
            amount = 0
        return abs(harga - amount)

    return min(cands, key=score)


def _annotate_tf_items(client_id: str, items: list) -> None:
    """Tempel username, nama, dan rekening WD ke baris riwayat transfer toko ini."""
    cid = (client_id or "").strip()
    if not cid or not items:
        return
    try:
        rows = store.wd_transfer_index(cid)
    except Exception:
        log.warning("wd index for tf history failed", exc_info=True)
        rows = []
    by_txid = {str(row.get("txid") or ""): row for row in rows if row.get("txid")}
    by_account: dict[str, list[dict[str, Any]]] = {}
    for row in rows:
        digits = re.sub(r"\D", "", str(row.get("account_number") or ""))
        if len(digits) >= 8:
            by_account.setdefault(digits, []).append(row)
    for item in items:
        if not isinstance(item, dict):
            continue
        ref = str(item.get("ref_id") or item.get("refid") or "")
        matched = _REF_TXID.search(ref)
        hit = by_txid.get(matched.group(1)) if matched else None
        dest = re.sub(r"\D", "", str(item.get("tujuan") or ""))
        if hit is None and len(dest) >= 8:
            try:
                raw_amount = item.get("harga") if item.get("harga") is not None else item.get("qty")
                harga = int(raw_amount) if raw_amount is not None else None
            except (TypeError, ValueError):
                harga = None
            hit = _pick_wd_by_account(by_account.get(dest) or [], harga)
        sn_name = ""
        name_match = _SN_NAMA.search(str(item.get("sn") or ""))
        if name_match:
            sn_name = name_match.group(1).strip()
        item["wd_user"] = str((hit or {}).get("username") or "")
        item["wd_name"] = str((hit or {}).get("account_name") or sn_name or "")
        item["wd_bank"] = str((hit or {}).get("bank_code") or "")
        item["wd_account"] = str((hit or {}).get("account_number") or "") or str(item.get("tujuan") or "")


def _portal_pp_cfg(client_id: str):
    account = store.get_pp_secrets(client_id)
    if not account or not (account["username"] and account["apikey"] and account["member_id"]):
        raise HTTPException(400, "Akun saldo toko belum dihubungkan")
    return permatapay_status.config_for_account(account)


@app.get("/api/portal/permatapay/history")
def api_portal_permatapay_history(
    tgl_awal: str = "",
    tgl_akhir: str = "",
    limit: int = 50,
    client_id: str = Depends(require_portal),
):
    from datetime import date, timedelta

    cfg = _portal_pp_cfg(client_id)
    today = date.today()
    end = (tgl_akhir or today.isoformat()).strip()
    start = (tgl_awal or (today - timedelta(days=7)).isoformat()).strip()
    result = permatapay_status.fetch_history(tgl_awal=start, tgl_akhir=end, limit=limit, cfg=cfg)
    result.pop("raw", None)
    _annotate_tf_items(client_id, result.get("items") or [])
    return result


@app.get("/api/portal/permatapay/trx/{trxid}")
def api_portal_permatapay_trx(trxid: str, client_id: str = Depends(require_portal)):
    tid = (trxid or "").strip()
    if not tid:
        raise HTTPException(400, "trxid wajib")
    cfg = _portal_pp_cfg(client_id)
    result = permatapay_status.fetch_trx(tid, cfg=cfg)
    result.pop("raw", None)
    item = result.get("item") if isinstance(result.get("item"), dict) else {}
    if isinstance(item, dict):
        item.pop("pin", None)
        item.pop("password", None)
        _annotate_tf_items(client_id, [item])
        result["item"] = item
    return result


@app.post("/api/portal/password")
def api_portal_change_password(body: PortalPasswordBody, client_id: str = Depends(require_portal)):
    try:
        store.change_portal_password(client_id, body.current_password, body.new_password)
    except ValueError as e:
        raise HTTPException(400, str(e)) from e
    return {"ok": True}


@app.get("/api/portal/withdrawals")
def api_portal_withdrawals(
    limit: int = 100,
    status: str | None = None,
    client_id: str = Depends(require_portal),
):
    return {"items": store.list_withdrawals(client_id, limit=limit, status=status)}


@app.post("/api/portal/withdrawals/{txid}/action")
def api_portal_wd_action(txid: str, body: PortalActionBody, client_id: str = Depends(require_portal)):
    try:
        row = store.enqueue_action(client_id, txid=txid, action=body.action, reason=body.reason, source="portal")
    except ValueError as e:
        raise HTTPException(400, str(e)) from e
    return {"ok": True, "item": row, "message": "Aksi dikirim ke worker — akan diproses di panel admin"}


@app.post("/api/portal/logout")
def api_portal_logout(authorization: str | None = Header(default=None)):
    token = (authorization or "").removeprefix("Bearer").strip()
    if token:
        _portal_sessions.pop(token, None)
        store.delete_portal_session(token)
    return {"ok": True}


def _save_deposit_ticket(client_id: str, *, amount: int, result: dict) -> None:
    refid = str(result.get("refid") or "").strip()
    if not client_id or not refid:
        return
    status = result.get("status")
    store.upsert_pp_deposit(
        client_id,
        refid=refid,
        amount=int(amount),
        status=int(status) if status is not None and str(status).lstrip("-").isdigit() else None,
        status_desc=str(result.get("status_desc") or ""),
        message=str(result.get("message") or ""),
    )


def _with_saved_saldo(client_id: str, data: dict, *, member_id: str = "") -> dict:
    if data.get("saldo") is not None or not data.get("configured"):
        return data
    saved = store.latest_deposit_saldo(client_id)
    if saved is None:
        store.backfill_deposits(client_id)
        saved = store.latest_deposit_saldo(client_id)
    if saved is None:
        return data
    if member_id:
        permatapay_status.remember_saldo(member_id, saved)
    data["saldo"] = saved
    data["api_ok"] = True
    if data.get("api_status") in (None, "", "idle", "unknown"):
        data["api_status"] = "ok"
        data["message"] = "Sukses"
    data["tf_ready"] = bool(data.get("pin_ready"))
    return data


def _apply_gateway_webhook(data: dict) -> None:
    event = str(data.get("event") or "").strip().lower()
    refid = str(data.get("refid") or "").strip()
    if event != "tiket" and not refid.startswith("TKT-"):
        return
    member = str(data.get("memberID") or data.get("memberid") or data.get("member_id") or "").strip()
    client_id = store.client_id_by_member(member)
    if not client_id:
        return
    message = str(data.get("message") or "")
    added, saldo_after = _ticket_amounts(message)
    status = data.get("status")
    status_i = int(status) if status is not None and str(status).lstrip("-").isdigit() else None
    store.upsert_pp_deposit(
        client_id,
        refid=refid,
        amount=added,
        status=status_i,
        status_desc=str(data.get("status_desc") or ""),
        message=message,
        saldo_after=saldo_after,
    )
    if saldo_after is not None and status_i == 20:
        permatapay_status.remember_saldo(member, saldo_after, "Sukses")


def _public_deposits(client_id: str, limit: int = 50) -> dict[str, Any]:
    items = []
    for row in store.list_pp_deposits(client_id, limit=limit):
        # Tampilkan waktu kejadian terakhir (saldo masuk / update webhook),
        # bukan jam backfill. updated_at sudah disamakan ke webhook asli.
        event_at = row.get("updated_at") or row.get("created_at") or ""
        items.append(
            {
                "refid": row.get("refid") or "",
                "amount": row.get("amount"),
                "status": row.get("status"),
                "status_desc": row.get("status_desc") or "",
                "message": str(row.get("message") or ""),
                "saldo_after": row.get("saldo_after"),
                "created_at": event_at,
            }
        )
    return {"ok": True, "items": items}


@app.get("/api/portal/deposits")
def api_portal_deposits(limit: int = 50, client_id: str = Depends(require_portal)):
    return _public_deposits(client_id, limit)


@app.get("/api/admin/deposits")
def api_admin_deposits(client_id: str = "", limit: int = 50, _: None = Depends(require_admin)):
    cid = (client_id or "").strip()
    if not cid:
        raise HTTPException(400, "Pilih toko")
    if not store.get_client(cid):
        raise HTTPException(404, "Toko tidak ditemukan")
    return _public_deposits(cid, limit)


class DepositSettleBody(BaseModel):
    client_id: str = Field(min_length=1)
    refid: str = ""


@app.post("/api/admin/deposits/settle-waiting")
def api_admin_deposits_settle_waiting(body: DepositSettleBody, _: None = Depends(require_admin)):
    """Tandai tiket menunggu TF sebagai saldo sudah masuk (TF manual)."""
    cid = (body.client_id or "").strip()
    if not cid:
        raise HTTPException(400, "Pilih toko")
    if not store.get_client(cid):
        raise HTTPException(404, "Toko tidak ditemukan")
    ref = (body.refid or "").strip()
    if ref:
        marked = store.mark_pp_deposit_credited(cid, ref)
        if not marked:
            raise HTTPException(404, "Tiket deposit tidak ditemukan")
        return {"ok": True, "updated": 1, "refids": [ref], "item": marked}
    return store.settle_waiting_pp_deposits(cid)


@app.post("/api/h2h/webhook")
@app.post("/api/permatapay/webhook")  # alias lama
async def api_h2h_webhook(request: Request):
    """Terima callback H2H (trx.update / tiket). Worker juga poll GetTrx; webhook untuk log/audit."""
    import json as _json

    raw = await request.body()
    try:
        data = _json.loads(raw.decode("utf-8") or "{}")
    except Exception:
        data = {}
    if not isinstance(data, dict):
        data = {}

    keys = store.list_pp_apikeys()
    env_key = (os.getenv("PERMATAPAY_APIKEY") or "").strip()
    if env_key and env_key not in keys:
        keys.append(env_key)
    member = str(data.get("memberID") or data.get("memberid") or data.get("member_id") or "").strip()
    member_key = store.pp_apikey_for_member(member) if member else ""
    sig = (request.headers.get("X-Gateway-Signature") or "").strip()
    signature_ok = not keys
    if keys and sig:
        import hashlib
        import hmac

        # Tanda tangan harus milik akun yang disebut di payload, bukan kunci toko lain.
        check_keys = [member_key] if member_key else keys
        signature_ok = any(
            hmac.compare_digest(hmac.new(key.encode(), raw, hashlib.sha256).hexdigest(), sig)
            for key in check_keys
            if key
        )
    if keys and not signature_ok:
        log.warning("permatapay webhook signature mismatch")
        raise HTTPException(401, "Invalid signature")

    log.info(
        "permatapay webhook event=%s refid=%s status=%s trxid=%s msg=%s",
        data.get("event"),
        data.get("refid"),
        data.get("status"),
        data.get("trxid"),
        str(data.get("message") or "")[:120],
    )
    try:
        st = data.get("status")
        store.add_permatapay_webhook(
            event=str(data.get("event") or ""),
            refid=str(data.get("refid") or ""),
            trxid=str(data.get("trxid") or ""),
            member_id=str(data.get("memberID") or data.get("member_id") or ""),
            status=int(st) if st is not None and str(st).lstrip("-").isdigit() else None,
            status_desc=str(data.get("status_desc") or ""),
            price=str(data.get("price") if data.get("price") is not None else ""),
            sn=str(data.get("sn") or ""),
            message=str(data.get("message") or ""),
            signature_ok=signature_ok,
            raw_json=_json.dumps(data, ensure_ascii=False)[:8000],
        )
    except Exception:
        log.exception("gagal simpan webhook PermataPay")
    try:
        _apply_gateway_webhook(data)
    except Exception:
        log.exception("gagal menerapkan webhook")
    return JSONResponse({"ok": True})


# static
if PUBLIC.exists():
    app.mount("/assets", StaticFiles(directory=str(PUBLIC / "assets")), name="assets")


def main() -> None:
    import uvicorn

    logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(name)s: %(message)s")
    log.info(
        "AutoWD on http://%s:%s  (admin UI=%s  portal=/portal)",
        ADMIN_HOST,
        ADMIN_PORT,
        ADMIN_UI_PATH,
    )
    uvicorn.run("server:app", host=ADMIN_HOST, port=ADMIN_PORT, reload=False)


if __name__ == "__main__":
    main()
