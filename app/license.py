from __future__ import annotations

import logging

import httpx

from .config import Settings, apply_admin_config

log = logging.getLogger(__name__)

LICENSE_STOP_ERRORS = frozenset(
    {
        "CLIENT_DISABLED",
        "CLIENT_EXPIRED",
        "CLIENT_NOT_FOUND",
        "INVALID_KEY",
    }
)


def ensure_license_and_config(settings: Settings) -> tuple[Settings, dict]:
    url = settings.license_server_url.rstrip("/") + "/api/license/config"
    try:
        r = httpx.post(
            url,
            json={
                "client_id": settings.client_id,
                "client_key": settings.client_key,
                "device_name": settings.device_name,
            },
            timeout=15.0,
        )
    except httpx.HTTPError as e:
        raise SystemExit(f"Tidak bisa hubungi license server {url}: {e}") from e
    data = r.json() if r.content else {}
    if r.status_code >= 400 or not data.get("ok"):
        err = data.get("error") or f"HTTP_{r.status_code}"
        raise SystemExit(f"Lisensi ditolak: {err}")
    merged = apply_admin_config(settings, data)
    log.info(
        "Lisensi OK — toko %s (%s) · bot %s",
        (data.get("client") or {}).get("id"),
        (data.get("client") or {}).get("name"),
        (data.get("bot") or {}).get("name"),
    )
    return merged, data


def refresh_admin_settings(settings: Settings) -> tuple[Settings | None, dict | None]:
    url = settings.license_server_url.rstrip("/") + "/api/license/config"
    try:
        r = httpx.post(
            url,
            json={
                "client_id": settings.client_id,
                "client_key": settings.client_key,
                "device_name": settings.device_name,
            },
            timeout=15.0,
        )
        data = r.json() if r.content else {}
    except Exception as e:
        log.warning("refresh config failed: %s", e)
        return None, None
    if not data.get("ok"):
        err = data.get("error") or "UNKNOWN"
        return None, {"stop": err in LICENSE_STOP_ERRORS, "error": err}
    return apply_admin_config(settings, data), data


def send_heartbeat(settings: Settings, session: dict | None = None) -> dict | None:
    url = settings.license_server_url.rstrip("/") + "/api/license/heartbeat"
    payload = {
        "client_id": settings.client_id,
        "client_key": settings.client_key,
        "device_name": settings.device_name,
    }
    if session:
        payload["panel_session"] = str(session.get("state") or "")[:32]
        payload["panel_session_msg"] = str(session.get("message") or "")[:240]
    try:
        r = httpx.post(url, json=payload, timeout=10.0)
        return r.json() if r.content else {"ok": True}
    except Exception as e:
        log.debug("heartbeat failed: %s", e)
        return None


def sync_open_withdrawals(settings: Settings, pending_ids: list[str]) -> None:
    """Pending yang sudah hilang dari panel toko dikeluarkan dari rekap portal."""
    url = settings.license_server_url.rstrip("/") + "/api/worker/withdrawals/open"
    try:
        r = httpx.post(
            url,
            json={
                "client_id": settings.client_id,
                "client_key": settings.client_key,
                "pending_ids": pending_ids,
            },
            timeout=15.0,
        )
        if r.status_code >= 400:
            log.warning("sync open withdrawals failed: %s", r.text[:200])
    except Exception as e:
        log.warning("sync open withdrawals error: %s", e)


def push_withdrawals(settings: Settings, items: list[dict]) -> None:
    if not items:
        return
    url = settings.license_server_url.rstrip("/") + "/api/worker/withdrawals"
    # Admin endpoint menerima max 500/item batch; potong agar antrian besar (>200) tidak hilang.
    chunk_size = 500
    try:
        for i in range(0, len(items), chunk_size):
            chunk = items[i : i + chunk_size]
            r = httpx.post(
                url,
                json={
                    "client_id": settings.client_id,
                    "client_key": settings.client_key,
                    "items": chunk,
                },
                timeout=45.0,
            )
            if r.status_code >= 400:
                log.warning("push withdrawals failed: %s", r.text[:200])
                return
    except Exception as e:
        log.warning("push withdrawals error: %s", e)


def fetch_tf_webhook(settings: Settings, *, trxid: str = "", refid: str = "") -> dict | None:
    url = settings.license_server_url.rstrip("/") + "/api/worker/tf-webhook"
    try:
        r = httpx.post(
            url,
            json={
                "client_id": settings.client_id,
                "client_key": settings.client_key,
                "trxid": trxid or "",
                "refid": refid or "",
            },
            timeout=15.0,
        )
        data = r.json() if r.content else {}
        if r.status_code >= 400 or not data.get("ok"):
            return None
        item = data.get("item")
        return item if isinstance(item, dict) else None
    except Exception as e:
        log.warning("fetch tf webhook failed: %s", e)
        return None


def fetch_tf_timeouts(settings: Settings) -> list[dict]:
    url = settings.license_server_url.rstrip("/") + "/api/worker/actions/timeouts"
    try:
        r = httpx.post(
            url,
            json={
                "client_id": settings.client_id,
                "client_key": settings.client_key,
                "device_name": settings.device_name,
            },
            timeout=15.0,
        )
        data = r.json() if r.content else {}
        if r.status_code >= 400 or not data.get("ok"):
            return []
        return list(data.get("items") or [])
    except Exception as e:
        log.warning("fetch tf timeouts failed: %s", e)
        return []


def mark_tf_confirming(settings: Settings, action_id: int, error: str = "") -> None:
    url = settings.license_server_url.rstrip("/") + "/api/worker/actions/confirming"
    try:
        httpx.post(
            url,
            json={
                "client_id": settings.client_id,
                "client_key": settings.client_key,
                "action_id": action_id,
                "error": error or "",
            },
            timeout=15.0,
        )
    except Exception as e:
        log.warning("mark tf confirming failed: %s", e)


def report_awd_progress(
    settings: Settings,
    txid: str,
    message: str,
    *,
    clear: bool = False,
    ok: bool | None = None,
) -> None:
    url = settings.license_server_url.rstrip("/") + "/api/worker/awd-progress"
    try:
        httpx.post(
            url,
            json={
                "client_id": settings.client_id,
                "client_key": settings.client_key,
                "txid": txid,
                "message": message or "",
                "clear": clear,
                "ok": ok,
            },
            timeout=15.0,
        )
    except Exception as e:
        log.warning("report awd progress failed: %s", e)


def claim_portal_actions(settings: Settings, *, limit: int = 10) -> list[dict]:
    url = settings.license_server_url.rstrip("/") + "/api/worker/actions/claim"
    try:
        r = httpx.post(
            url,
            json={
                "client_id": settings.client_id,
                "client_key": settings.client_key,
                "limit": limit,
            },
            timeout=15.0,
        )
        data = r.json() if r.content else {}
        if r.status_code >= 400 or not data.get("ok"):
            return []
        return list(data.get("items") or [])
    except Exception as e:
        log.warning("claim actions failed: %s", e)
        return []


def report_action_result(settings: Settings, action_id: int, *, ok: bool, error: str = "") -> None:
    url = settings.license_server_url.rstrip("/") + "/api/worker/actions/result"
    try:
        httpx.post(
            url,
            json={
                "client_id": settings.client_id,
                "client_key": settings.client_key,
                "action_id": action_id,
                "ok": ok,
                "error": error or "",
            },
            timeout=15.0,
        )
    except Exception as e:
        log.warning("report action result failed: %s", e)
