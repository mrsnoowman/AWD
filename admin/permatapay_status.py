"""Status/saldo PermataPay untuk dashboard manage (baca .env project)."""
from __future__ import annotations

import hashlib
import logging
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import httpx

log = logging.getLogger(__name__)

_SALDO_TTL_SEC = 20
_saldo_cache: dict[str, dict[str, Any]] = {}


def remember_saldo(member_id: str, saldo: int, message: str = "Sukses") -> None:
    key = (member_id or "").strip()
    if not key:
        return
    _saldo_cache[key] = {
        "at": time.monotonic(),
        "saldo": int(saldo),
        "message": message or "Sukses",
        "hint": "",
        "checked_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S+00:00"),
    }

PROJECT = Path(__file__).resolve().parent.parent
if str(PROJECT) not in sys.path:
    sys.path.insert(0, str(PROJECT))

from dotenv import load_dotenv

load_dotenv(PROJECT / ".env", override=False)

from app.permatapay import (  # noqa: E402
    DEFAULT_PRODUCT_MAP,
    PRODUCT_LABELS,
    PermataPayClient,
    PermataPayConfig,
    PermataPayError,
    load_permatapay_config,
)


def _client(cfg: PermataPayConfig | None = None) -> PermataPayClient:
    return PermataPayClient(cfg or load_permatapay_config())


def config_for_account(account: dict[str, Any]) -> PermataPayConfig:
    """Akun PermataPay milik satu toko. URL dan peta produk tetap dari lingkungan server."""
    base = load_permatapay_config()
    return PermataPayConfig(
        base_url=base.base_url,
        username=str(account.get("username") or "").strip(),
        apikey=str(account.get("apikey") or "").strip(),
        member_id=str(account.get("member_id") or "").strip(),
        pin=str(account.get("pin") or "").strip(),
        password=str(account.get("password") or "").strip(),
        product_map=base.product_map,
        poll_timeout_sec=base.poll_timeout_sec,
        poll_interval_sec=base.poll_interval_sec,
    )


def _api_error_payload(exc: Exception) -> dict[str, Any]:
    payload = getattr(exc, "payload", None)
    return {
        "ok": False,
        "error": str(exc),
        "payload": payload if isinstance(payload, dict) else None,
    }


def fetch_history(*, tgl_awal: str, tgl_akhir: str, limit: int = 50, cfg: PermataPayConfig | None = None) -> dict[str, Any]:
    client = _client(cfg)
    try:
        data = client.get_trx_history(tgl_awal=tgl_awal, tgl_akhir=tgl_akhir, limit=limit)
        items = data.get("result") if isinstance(data.get("result"), list) else []
        ok = bool(data.get("ok", True))
        message = str(data.get("message") or data.get("status_desc") or "")
        return {
            "ok": ok,
            "count": int(data.get("count") or len(items)),
            "items": items if ok else [],
            "error": "" if ok else (message or "Riwayat tidak bisa dimuat"),
            "raw": data,
        }
    except PermataPayError as e:
        return _api_error_payload(e)
    except Exception as e:
        log.warning("GetTrxHistory failed: %s", e)
        return {"ok": False, "error": str(e), "items": []}
    finally:
        client.close()


def fetch_trx(trxid: str | int, cfg: PermataPayConfig | None = None) -> dict[str, Any]:
    client = _client(cfg)
    try:
        data = client.get_trx(trxid)
        result = data.get("result") if isinstance(data.get("result"), dict) else data
        return {"ok": bool(data.get("ok", True)), "item": result, "raw": data}
    except PermataPayError as e:
        return _api_error_payload(e)
    except Exception as e:
        log.warning("GetTrx failed: %s", e)
        return {"ok": False, "error": str(e)}
    finally:
        client.close()


def create_deposit(amount: int, cfg: PermataPayConfig | None = None) -> dict[str, Any]:
    client = _client(cfg)
    try:
        data = client.create_deposit_ticket(int(amount))
        st = int(data.get("status") or 0)
        return {
            "ok": st in (20, 1, 0, 2, 200),
            "status": st,
            "status_desc": data.get("status_desc"),
            "refid": data.get("refid"),
            "trxid": data.get("trxid"),
            "message": data.get("message") or data.get("status_desc") or "",
            "raw": data,
        }
    except PermataPayError as e:
        return _api_error_payload(e)
    except Exception as e:
        log.warning("deposit ticket failed: %s", e)
        return {"ok": False, "error": str(e)}
    finally:
        client.close()


def manual_transfer(
    *,
    product: str,
    dest: str,
    amount: int,
    ref_id: str = "",
    wait: bool = False,
    cfg: PermataPayConfig | None = None,
) -> dict[str, Any]:
    """Kirim TF manual via POST /trx (opsional poll GetTrx sampai final)."""
    import re
    import time

    client = _client(cfg)
    try:
        product_code = str(product or "").strip()
        if not product_code:
            return {"ok": False, "error": "Produk/bank wajib diisi"}
        # Izinkan input nama bank (bca) atau kode produk (BCA)
        try:
            product_code = client.resolve_product(product_code)
        except PermataPayError:
            product_code = product_code.upper()

        import secrets

        def _auto_ref() -> str:
            # contoh: AWD-TF-20261126-132745-A3F9 (unik, mudah dibaca)
            return f"AWD-TF-{datetime.now().strftime('%Y%m%d-%H%M%S')}-{secrets.token_hex(2).upper()}"

        rid = (ref_id or "").strip()
        if not rid:
            rid = _auto_ref()
        rid = re.sub(r"[^A-Za-z0-9_\-]", "", rid)[:40] or _auto_ref()

        submitted = client.transfer(
            product=product_code,
            dest=dest,
            amount=int(amount),
            ref_id=rid,
        )
        trxid = submitted.get("trxid")
        st = int(submitted.get("status") or 0)
        final = submitted
        if wait and st not in (20,) and trxid:
            try:
                final = client.wait_final(trxid, seed=submitted)
                st = int(final.get("status") or st)
            except PermataPayError as e:
                return {
                    "ok": False,
                    "error": str(e),
                    "product": product_code,
                    "refid": rid,
                    "trxid": trxid,
                    "status": st,
                    "message": str(e),
                    "payload": getattr(e, "payload", None),
                }

        ok = st in (20, 1, 0, 2, 200, 46)
        return {
            "ok": ok,
            "product": product_code,
            "refid": final.get("refid") or rid,
            "trxid": final.get("trxid") or final.get("kode") or trxid,
            "status": st,
            "status_desc": final.get("status_desc") or final.get("statusDesc") or submitted.get("status_desc"),
            "message": final.get("message") or final.get("statusDesc") or submitted.get("message") or "",
            "sn": final.get("sn") or "",
            "raw": final,
        }
    except PermataPayError as e:
        return _api_error_payload(e)
    except Exception as e:
        log.warning("manual transfer failed: %s", e)
        return {"ok": False, "error": str(e)}
    finally:
        client.close()


def get_status(*, refresh: bool = True, cfg: PermataPayConfig | None = None) -> dict[str, Any]:
    loaded = cfg or load_permatapay_config()
    own_account = cfg is not None
    configured = bool(loaded.username and loaded.apikey and loaded.member_id)
    pin_ready = bool(loaded.pin and loaded.password)
    now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S+00:00")

    # Compact product map for UI (unique product codes, bank → code)
    product_map = loaded.product_map or dict(DEFAULT_PRODUCT_MAP)
    products = sorted({str(v) for v in product_map.values() if v})
    product_options = sorted(
        ({"code": c, "label": PRODUCT_LABELS.get(c, c)} for c in products),
        key=lambda o: o["label"].lower(),
    )

    out: dict[str, Any] = {
        "configured": configured,
        "pin_ready": pin_ready,
        "tf_ready": False,
        # Nama akun PGA tidak dikirim ke UI (nilai asli hanya di .env / worker)
        "username": loaded.username if own_account else None,
        "member_id": loaded.member_id if own_account else None,
        "base_url": loaded.base_url,
        "webhook_path": "/api/h2h/webhook",
        "saldo": None,
        "api_ok": False,
        "api_status": "not_configured" if not configured else "unknown",
        "message": "",
        "hint": "",
        "checked_at": now,
        "product_map": product_map,
        "products": products,
        "product_options": product_options,
        "limits": {"min": 10_000, "max": 2_000_000},
        "checklist": [],
    }

    if not configured:
        out["message"] = (
            "Hubungkan akun saldo toko ini"
            if own_account
            else "Akun saldo server belum diisi"
        )
        out["api_status"] = "not_configured"
        out["checklist"] = _checklist(out)
        return out

    cache_key = (loaded.member_id or loaded.username or "").strip()
    cached = _saldo_cache.get(cache_key) if cache_key else None
    cache_age = (time.monotonic() - float(cached["at"])) if cached else None
    if cached and (not refresh or (cache_age is not None and cache_age < _SALDO_TTL_SEC)):
        out["api_ok"] = True
        out["api_status"] = "ok"
        out["saldo"] = cached["saldo"]
        out["message"] = cached["message"]
        out["hint"] = cached.get("hint") or ""
        out["checked_at"] = cached["checked_at"]
        out["tf_ready"] = bool(pin_ready)
        out["checklist"] = _checklist(out)
        return out

    if not refresh:
        out["api_status"] = "idle"
        out["message"] = "Memuat saldo…"
        out["checklist"] = _checklist(out)
        return out

    sign = hashlib.md5((loaded.username + loaded.apikey + loaded.member_id).encode()).hexdigest()
    try:
        with httpx.Client(
            timeout=12.0,
            transport=httpx.HTTPTransport(local_address="0.0.0.0"),
            headers={"Content-Type": "application/json", "Accept": "application/json"},
        ) as client:
            r = client.post(
                loaded.base_url + "balance",
                json={"username": loaded.username, "memberID": loaded.member_id, "sign": sign},
            )
        try:
            data = r.json()
        except Exception:
            data = {"message": r.text[:200]}
        if r.status_code == 200 and data.get("saldo") is not None:
            out["api_ok"] = True
            out["api_status"] = "ok"
            out["saldo"] = int(data.get("saldo") or 0)
            out["message"] = str(data.get("status_desc") or "Sukses")
            if cache_key:
                _saldo_cache[cache_key] = {
                    "at": time.monotonic(),
                    "saldo": out["saldo"],
                    "message": out["message"],
                    "hint": "",
                    "checked_at": out["checked_at"],
                }
        else:
            out["api_ok"] = False
            msg = str(data.get("message") or data.get("status_desc") or f"HTTP {r.status_code}")
            out["message"] = msg
            if r.status_code == 403 or "ditolak" in msg.lower() or "whitelist" in msg.lower():
                out["api_status"] = "ip_blocked"
                out["hint"] = "Whitelist IP public server ini di akun mitra H2H"
            elif r.status_code == 401 or "sign" in msg.lower():
                out["api_status"] = "auth_error"
                out["hint"] = "Cek USERNAME / APIKEY / MEMBER_ID — tanda tangan MD5 tidak cocok"
            else:
                out["api_status"] = "error"
    except Exception as e:
        out["api_ok"] = False
        out["api_status"] = "unreachable"
        out["message"] = str(e)
        out["hint"] = "Server tidak bisa menghubungi gateway transfer"
        log.warning("permatapay balance check failed: %s", e)

    if out.get("saldo") is None and cached and out.get("api_status") in ("error", "unreachable", "idle", "unknown"):
        out["api_ok"] = True
        out["api_status"] = "ok"
        out["saldo"] = cached["saldo"]
        out["message"] = cached["message"]
        out["checked_at"] = cached["checked_at"]
        out["hint"] = ""

    if configured and not pin_ready:
        out["hint"] = out["hint"] or (
            "Isi PIN dan password akun toko ini"
            if own_account
            else "Isi PERMATAPAY_PIN + PERMATAPAY_PASSWORD agar TF Auto WD bisa jalan"
        )
        if out["api_status"] == "ok":
            out["message"] = (out["message"] or "OK") + " · PIN belum siap"

    out["tf_ready"] = bool(out["api_ok"] and pin_ready)
    out["checklist"] = _checklist(out)
    return out


def _checklist(out: dict[str, Any]) -> list[dict[str, Any]]:
    configured = bool(out.get("configured"))
    api_ok = bool(out.get("api_ok"))
    pin_ready = bool(out.get("pin_ready"))
    return [
        {
            "id": "creds",
            "label": "Kredensial API",
            "ok": configured,
            "detail": "USERNAME, APIKEY, MEMBER_ID di .env" if configured else "Belum lengkap di .env",
        },
        {
            "id": "ip",
            "label": "Whitelist IP",
            "ok": api_ok,
            "detail": (
                "API balance OK"
                if api_ok
                else (
                    "IP diblokir — daftar IP public server"
                    if out.get("api_status") == "ip_blocked"
                    else "Belum terverifikasi"
                )
            ),
        },
        {
            "id": "pin",
            "label": "PIN & Password",
            "ok": pin_ready,
            "detail": "Siap untuk POST /trx" if pin_ready else "Wajib diisi untuk transfer",
        },
        {
            "id": "tf",
            "label": "Transfer Auto WD",
            "ok": bool(out.get("tf_ready")),
            "detail": "Siap TF + approve" if out.get("tf_ready") else "Menunggu saldo API & PIN",
        },
    ]
