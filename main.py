from __future__ import annotations

import logging
import signal
import sys
import time
from pathlib import Path

from app.config import load_settings, require_runtime_ready
from app.license import ensure_license_and_config, refresh_admin_settings, send_heartbeat
from app.panel_client import PanelError, create_panel_client
from app.poller import WithdrawPoller
from app.telegram_bot import TelegramBot


def setup_logging(level: str) -> None:
    logging.basicConfig(
        level=getattr(logging, level.upper(), logging.INFO),
        format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
        datefmt="%H:%M:%S",
    )


def main() -> int:
    root = Path(__file__).resolve().parent
    settings = load_settings(str(root / ".env"))
    setup_logging(settings.log_level)
    log = logging.getLogger("main")

    settings, _cfg = ensure_license_and_config(settings)
    require_runtime_ready(settings)

    log.info("Toko       : %s (%s)", settings.client_id, settings.client_name or "-")
    log.info("Bot        : %s", settings.bot_name or "-")
    log.info("Panel host : %s", settings.panel_host)
    log.info("User       : %s", settings.panel_username)
    log.info(
        "Chats      : %s",
        ",".join(str(c) for c in sorted(settings.telegram_chat_ids)) or "(kosong)",
    )

    panel = create_panel_client(settings)
    bot = TelegramBot(settings, panel)
    poller = WithdrawPoller(panel, bot, settings, settings.poll_interval_sec)

    stop = False

    def refresh_runtime() -> bool:
        nonlocal settings
        updated, cfg = refresh_admin_settings(settings)
        if cfg and cfg.get("stop"):
            log.error("Lisensi dicabut (%s)", cfg.get("error"))
            return False
        if not updated:
            return True
        settings = updated
        bot.s = settings
        bot.sync_allowed_chats(settings.telegram_chat_ids)
        poller.settings = settings
        poller.interval = max(3.0, float(settings.poll_interval_sec or 8))
        return True

    def _stop(*_a):
        nonlocal stop
        stop = True

    signal.signal(signal.SIGINT, _stop)
    signal.signal(signal.SIGTERM, _stop)

    try:
        panel.login()
    except PanelError as e:
        log.error("Login panel gagal: %s", e)
        return 1

    try:
        me = bot.api("getMe")
        log.info("Telegram bot @%s ready", me.get("username"))
    except Exception as e:
        log.error("Telegram token invalid: %s", e)
        return 1

    try:
        bot.register_bot_menu()
    except Exception as e:
        log.warning("set commands gagal: %s", e)

    poller.seed_existing()
    poller.start()
    bot.broadcast(
        f"✅ <b>AutoWD online</b>\n"
        f"Toko <code>{settings.client_name or settings.client_id}</code>\n"
        f"Panel <code>{settings.panel_host}</code>\n"
        f"Mode · pantau <b>Withdraw</b> saja"
    )
    log.info("Listening Telegram + polling withdraw…")
    send_heartbeat(settings)
    last_hb = time.monotonic()

    while not stop:
        bot.poll_updates_once()
        if time.monotonic() - last_hb >= 20:
            send_heartbeat(settings)
            if not refresh_runtime():
                break
            last_hb = time.monotonic()
        time.sleep(0.2)

    log.info("Shutting down…")
    poller.stop()
    bot.broadcast("⏹ AutoWD dimatikan")
    bot.close()
    panel.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
