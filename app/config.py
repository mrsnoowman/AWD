from __future__ import annotations

import os
from dataclasses import dataclass, replace
from pathlib import Path
from urllib.parse import urlparse

from dotenv import load_dotenv


def _is_idnpaito_host(host: str) -> bool:
    h = (host or "").lower()
    return any(m in h for m in ("idnpaito", "agwl", "monaco"))


def _is_ggengine_host(host: str) -> bool:
    h = (host or "").lower()
    return any(m in h for m in ("ggengine", "bo-ggengine", "assetsgg", "globalgaming"))


def _is_ug_host(host: str) -> bool:
    h = (host or "").lower()
    return any(m in h for m in ("ugadmin", "ultimategaming", "ug-admin"))


def derive_api_base(login_url: str) -> str:
    raw = login_url if "://" in login_url else f"https://{login_url}"
    parsed = urlparse(raw)
    host = parsed.hostname or ""
    if not host:
        raise ValueError(f"URL panel invalid: {login_url!r}")
    return f"{parsed.scheme or 'https'}://{host}"


def _parse_chat_ids(raw: str) -> frozenset[int]:
    chats: set[int] = set()
    for part in (raw or "").replace(";", ",").split(","):
        part = part.strip()
        if part:
            chats.add(int(part))
    return frozenset(chats)


@dataclass(frozen=True)
class Settings:
    panel_login_url: str
    panel_host: str
    panel_api_base: str
    panel_username: str
    panel_password: str
    telegram_bot_token: str
    telegram_chat_ids: frozenset[int]
    poll_interval_sec: float
    device_name: str
    log_level: str
    client_id: str
    client_key: str
    license_server_url: str
    bot_name: str = ""
    client_name: str = ""
    panel_notes: str = ""
    panel_vendor: str = ""
    auto_wd_enabled: bool = False
    auto_wd_min: int = 0
    auto_wd_max: int = 0
    fee_payer: str = "store"


def load_settings(env_path: str | None = None) -> Settings:
    load_dotenv(env_path, override=False)
    client_id = (os.getenv("CLIENT_ID") or "").strip()
    client_key = (os.getenv("CLIENT_KEY") or "").strip()
    if not client_id or not client_key:
        raise SystemExit(
            "CLIENT_ID dan CLIENT_KEY wajib di .env.\n"
            "Buat toko di AutoWD Admin lalu tempel ID + Key."
        )
    login = (os.getenv("PANEL_LOGIN_URL") or "").strip()
    if login and "://" not in login:
        login = "https://" + login
    host = urlparse(login).hostname or "" if login else ""
    api = (os.getenv("PANEL_API_BASE") or "").strip().rstrip("/")
    if login and not api:
        try:
            api = derive_api_base(login)
        except ValueError:
            api = ""
    license_server = (os.getenv("LICENSE_SERVER_URL") or "http://127.0.0.1:8091").strip().rstrip("/")
    try:
        chats = _parse_chat_ids(os.getenv("TELEGRAM_CHAT_IDS") or "")
    except ValueError as e:
        raise SystemExit(f"TELEGRAM_CHAT_IDS invalid: {e}") from e
    return Settings(
        panel_login_url=login.rstrip("/") if login else "",
        panel_host=host,
        panel_api_base=api,
        panel_username=(os.getenv("PANEL_USERNAME") or "").strip(),
        panel_password=os.getenv("PANEL_PASSWORD") or "",
        telegram_bot_token=(os.getenv("TELEGRAM_BOT_TOKEN") or "").strip(),
        telegram_chat_ids=chats,
        poll_interval_sec=float(os.getenv("POLL_INTERVAL_SEC") or 8),
        device_name=(os.getenv("DEVICE_NAME") or "auto-wd-worker").strip(),
        log_level=(os.getenv("LOG_LEVEL") or "INFO").strip(),
        client_id=client_id,
        client_key=client_key,
        license_server_url=license_server,
        panel_notes=(os.getenv("PANEL_NOTES") or "").strip(),
    )


def apply_admin_config(settings: Settings, cfg: dict) -> Settings:
    client = cfg.get("client") or {}
    bot = cfg.get("bot") or {}
    login = (client.get("panel_login_url") or settings.panel_login_url or "").strip()
    if login and "://" not in login:
        login = "https://" + login
    host = urlparse(login).hostname or "" if login else settings.panel_host
    api = (client.get("panel_api_base") or "").strip().rstrip("/")
    if login and not api:
        try:
            api = derive_api_base(login)
        except ValueError:
            api = settings.panel_api_base
    chats = settings.telegram_chat_ids
    raw_chats = client.get("telegram_chat_ids") or ""
    if raw_chats:
        try:
            chats = _parse_chat_ids(str(raw_chats))
        except ValueError:
            pass
    return replace(
        settings,
        panel_login_url=login,
        panel_host=host,
        panel_api_base=api or settings.panel_api_base,
        panel_username=str(client.get("panel_username") or settings.panel_username),
        panel_password=str(client.get("panel_password") or settings.panel_password),
        panel_notes=str(client.get("panel_notes") or settings.panel_notes),
        panel_vendor=str(client.get("panel_vendor") or getattr(settings, "panel_vendor", "") or "").strip().lower(),
        telegram_bot_token=str(bot.get("telegram_token") or settings.telegram_bot_token),
        telegram_chat_ids=chats,
        poll_interval_sec=float(client.get("poll_interval_sec") or settings.poll_interval_sec),
        device_name=str(client.get("device_name") or settings.device_name),
        bot_name=str(bot.get("name") or settings.bot_name),
        client_name=str(client.get("name") or settings.client_name),
        auto_wd_enabled=bool(client.get("auto_wd_enabled")),
        auto_wd_min=int(client.get("auto_wd_min") or 0),
        auto_wd_max=int(client.get("auto_wd_max") or 0),
        fee_payer=(str(client.get("fee_payer") or "store").strip().lower() or "store"),
    )


def require_runtime_ready(settings: Settings) -> None:
    missing = []
    if not settings.panel_login_url:
        missing.append("panel_login_url")
    if not settings.panel_username:
        missing.append("panel_username")
    if not settings.panel_password:
        missing.append("panel_password")
    if missing:
        raise SystemExit("Config belum lengkap dari manage panel: " + ", ".join(missing))


def _panel_vendor(settings: Settings) -> str:
    return (getattr(settings, "panel_vendor", "") or "").strip().lower()


def is_idnpaito(settings: Settings) -> bool:
    vendor = _panel_vendor(settings)
    if vendor in {"idn", "idnpaito", "agwl", "monaco"}:
        return True
    if vendor:
        return False
    return _is_idnpaito_host(settings.panel_host or settings.panel_login_url)


def is_ggengine(settings: Settings) -> bool:
    vendor = _panel_vendor(settings)
    if vendor in {"ggengine", "gg"}:
        return True
    if vendor:
        return False
    return _is_ggengine_host(settings.panel_host or settings.panel_login_url)


def is_ug(settings: Settings) -> bool:
    vendor = _panel_vendor(settings)
    if vendor in {"ug", "ultimate", "ultimategaming"}:
        return True
    if vendor:
        return False
    return _is_ug_host(settings.panel_host or settings.panel_login_url)
