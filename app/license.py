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
        "BOT_DISABLED",
        "BOT_NOT_ASSIGNED",
        "BOT_TOKEN_MISSING",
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


def send_heartbeat(settings: Settings) -> None:
    url = settings.license_server_url.rstrip("/") + "/api/license/heartbeat"
    try:
        httpx.post(
            url,
            json={
                "client_id": settings.client_id,
                "client_key": settings.client_key,
                "device_name": settings.device_name,
            },
            timeout=10.0,
        )
    except Exception as e:
        log.debug("heartbeat failed: %s", e)


def push_withdrawals(settings: Settings, items: list[dict]) -> None:
    if not items:
        return
    url = settings.license_server_url.rstrip("/") + "/api/worker/withdrawals"
    try:
        r = httpx.post(
            url,
            json={
                "client_id": settings.client_id,
                "client_key": settings.client_key,
                "items": items,
            },
            timeout=20.0,
        )
        if r.status_code >= 400:
            log.warning("push withdrawals failed: %s", r.text[:200])
    except Exception as e:
        log.warning("push withdrawals error: %s", e)
