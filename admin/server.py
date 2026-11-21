from __future__ import annotations

import logging
import os
import secrets
from pathlib import Path
from typing import Any

from dotenv import load_dotenv
from fastapi import Depends, FastAPI, Header, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

import captcha as login_captcha
from db import Store

ROOT = Path(__file__).resolve().parent
PROJECT = ROOT.parent
PUBLIC = ROOT / "public"

load_dotenv(PROJECT / ".env", override=False)

ADMIN_USERNAME = (os.getenv("ADMIN_USERNAME") or "admin").strip()
ADMIN_PASSWORD = os.getenv("ADMIN_PASSWORD") or "password"
ADMIN_TOKEN = (os.getenv("ADMIN_TOKEN") or "").strip() or secrets.token_urlsafe(32)
ADMIN_HOST = (os.getenv("ADMIN_HOST") or "127.0.0.1").strip()
ADMIN_PORT = int(os.getenv("ADMIN_PORT") or 8091)
DB_PATH = Path(os.getenv("LICENSE_DB_PATH") or (ROOT / "data" / "autowd.db"))

store = Store(DB_PATH)
log = logging.getLogger("autowd.admin")

# portal sessions: token -> client_id
_portal_sessions: dict[str, str] = {}

app = FastAPI(title="AutoWD Admin", docs_url=None, redoc_url=None)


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


class WithdrawBatchBody(BaseModel):
    client_id: str
    client_key: str
    items: list[dict[str, Any]] = Field(default_factory=list)


class PortalLoginBody(BaseModel):
    username: str
    password: str
    captcha_id: str = ""
    captcha_code: str = ""


# ── auth helpers ──────────────────────────────────────────────
def require_admin(authorization: str | None = Header(default=None)) -> None:
    token = (authorization or "").removeprefix("Bearer").strip()
    if not token or not secrets.compare_digest(token, ADMIN_TOKEN):
        raise HTTPException(status_code=401, detail="Unauthorized")


def require_portal(authorization: str | None = Header(default=None)) -> str:
    token = (authorization or "").removeprefix("Bearer").strip()
    client_id = _portal_sessions.get(token or "")
    if not client_id:
        raise HTTPException(status_code=401, detail="Portal session invalid")
    return client_id


# ── pages ─────────────────────────────────────────────────────
@app.get("/")
def root():
    return RedirectResponse("/admin/")


@app.get("/admin")
@app.get("/admin/")
def admin_page():
    return FileResponse(PUBLIC / "admin.html")


@app.get("/portal")
@app.get("/portal/")
def portal_page():
    return FileResponse(PUBLIC / "portal.html")


# ── admin auth ────────────────────────────────────────────────
@app.get("/api/auth/captcha")
def api_captcha():
    return login_captcha.create_captcha()


@app.post("/api/auth/login")
def api_admin_login(body: LoginBody):
    ok, reason = login_captcha.verify_and_consume(body.captcha_id, body.captcha_code)
    if not ok:
        raise HTTPException(status_code=400, detail=reason)
    if body.username.strip() != ADMIN_USERNAME or body.password != ADMIN_PASSWORD:
        raise HTTPException(status_code=401, detail="INVALID_CREDENTIALS")
    return {"token": ADMIN_TOKEN, "username": ADMIN_USERNAME}


@app.get("/api/admin/stats")
def api_stats(_: None = Depends(require_admin)):
    return store.stats()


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
    return {"items": store.list_clients()}


@app.post("/api/admin/clients")
def api_create_client(body: ClientBody, _: None = Depends(require_admin)):
    return store.create_client(**body.model_dump())


@app.get("/api/admin/clients/{client_id}")
def api_get_client(client_id: str, _: None = Depends(require_admin)):
    row = store.get_client(client_id, include_secret=True)
    if not row:
        raise HTTPException(404, "Client not found")
    return row


@app.patch("/api/admin/clients/{client_id}")
def api_patch_client(client_id: str, body: ClientPatchBody, _: None = Depends(require_admin)):
    row = store.update_client(client_id, **body.model_dump(exclude_unset=True))
    if not row:
        raise HTTPException(404, "Client not found")
    return row


@app.post("/api/admin/clients/{client_id}/rotate-key")
def api_rotate_key(client_id: str, _: None = Depends(require_admin)):
    row = store.rotate_client_key(client_id)
    if not row:
        raise HTTPException(404, "Client not found")
    return row


@app.post("/api/admin/clients/{client_id}/reset-portal-password")
def api_reset_portal_pw(client_id: str, _: None = Depends(require_admin)):
    row = store.reset_portal_password(client_id)
    if not row:
        raise HTTPException(404, "Client not found")
    return row


@app.delete("/api/admin/clients/{client_id}")
def api_delete_client(client_id: str, _: None = Depends(require_admin)):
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
        },
        "bot": {
            "id": bot["id"],
            "name": bot["name"],
            "telegram_token": bot["telegram_token"],
            "telegram_username": bot.get("telegram_username") or "",
        },
        "runtime": {"notify_mode": "withdraw"},
    }


@app.post("/api/license/heartbeat")
def api_heartbeat(body: ValidateBody):
    err, _ = store.validate_client(body.client_id, body.client_key)
    if err:
        return JSONResponse({"ok": False, "error": err, "stop": True}, status_code=403)
    store.touch_client(body.client_id, body.device_name)
    return {"ok": True}


@app.post("/api/worker/withdrawals")
def api_worker_withdrawals(body: WithdrawBatchBody):
    err, _ = store.validate_client(body.client_id, body.client_key)
    if err:
        raise HTTPException(403, err)
    saved = []
    for item in body.items[:200]:
        try:
            saved.append(store.upsert_withdrawal(body.client_id, item))
        except Exception as e:
            log.warning("upsert wd failed: %s", e)
    return {"ok": True, "saved": len(saved)}


# ── portal (per toko) ─────────────────────────────────────────
@app.post("/api/portal/login")
def api_portal_login(body: PortalLoginBody):
    ok, reason = login_captcha.verify_and_consume(body.captcha_id, body.captcha_code)
    if not ok:
        raise HTTPException(status_code=400, detail=reason)
    client = store.portal_login(body.username, body.password)
    if not client:
        raise HTTPException(status_code=401, detail="INVALID_CREDENTIALS")
    token = secrets.token_urlsafe(32)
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
    }


@app.get("/api/portal/withdrawals")
def api_portal_withdrawals(
    limit: int = 100,
    status: str | None = None,
    client_id: str = Depends(require_portal),
):
    return {"items": store.list_withdrawals(client_id, limit=limit, status=status)}


@app.post("/api/portal/logout")
def api_portal_logout(authorization: str | None = Header(default=None)):
    token = (authorization or "").removeprefix("Bearer").strip()
    _portal_sessions.pop(token, None)
    return {"ok": True}


# static
if PUBLIC.exists():
    app.mount("/assets", StaticFiles(directory=str(PUBLIC / "assets")), name="assets")


def main() -> None:
    import uvicorn

    logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(name)s: %(message)s")
    log.info("AutoWD admin on http://%s:%s  (admin=/admin  portal=/portal)", ADMIN_HOST, ADMIN_PORT)
    uvicorn.run("server:app", host=ADMIN_HOST, port=ADMIN_PORT, reload=False)


if __name__ == "__main__":
    main()
