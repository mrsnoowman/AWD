from __future__ import annotations

import logging
import signal
import sys
import time
from pathlib import Path

from app.config import load_settings, require_runtime_ready
from app.license import ensure_license_and_config, refresh_admin_settings, send_heartbeat
from app.panel_client import PanelError, create_panel_client
from app.permatapay import PermataPayClient, load_permatapay_config
from app.poller import WithdrawPoller
from app.telegram_bot import NullBot, TelegramBot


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

    telegram_on = bool((settings.telegram_bot_token or "").strip())

    log.info("Toko       : %s (%s)", settings.client_id, settings.client_name or "-")
    log.info("Panel host : %s", settings.panel_host)
    log.info("User       : %s", settings.panel_username)
    log.info("Mode       : worker panel saja%s", " + Telegram" if telegram_on else " (tanpa Telegram)")
    if settings.auto_wd_enabled:
        log.info("Auto WD    : ON  %s – %s", settings.auto_wd_min, settings.auto_wd_max)
    else:
        log.info("Auto WD    : OFF (approve via portal)")

    pay_cfg = load_permatapay_config()
    pay: PermataPayClient | None = None
    if pay_cfg.enabled:
        pay = PermataPayClient(pay_cfg)
        pin_ok = bool(pay_cfg.pin and pay_cfg.password)
        log.info(
            "PermataPay : ON  user=%s member=%s pin=%s",
            pay_cfg.username,
            pay_cfg.member_id,
            "OK" if pin_ok else "MISSING",
        )
        if not pin_ok:
            log.warning("Isi PERMATAPAY_PIN + PERMATAPAY_PASSWORD di .env agar TF /trx bisa jalan")
        try:
            bal = pay.balance()
            log.info("PermataPay saldo: %s", bal.get("saldo"))
        except Exception as e:
            log.warning("PermataPay cek saldo gagal (lanjut): %s", e)
    else:
        log.warning("PermataPay : OFF — TF Auto WD tidak aktif sampai kredensial diisi")

    panel = create_panel_client(settings)
    bot: TelegramBot | NullBot
    if telegram_on:
        bot = TelegramBot(settings, panel)
    else:
        bot = NullBot()
    poller = WithdrawPoller(panel, bot, settings, settings.poll_interval_sec, pay=pay)

    stop = False

    def refresh_runtime() -> bool:
        nonlocal settings, bot
        updated, cfg = refresh_admin_settings(settings)
        if cfg and cfg.get("stop"):
            log.error("Lisensi dicabut (%s)", cfg.get("error"))
            return False
        if not updated:
            return True
        settings = updated
        poller.settings = settings
        poller.interval = max(3.0, float(settings.poll_interval_sec or 8))
        if isinstance(bot, TelegramBot):
            bot.s = settings
            bot.sync_allowed_chats(settings.telegram_chat_ids)
        return True

    def _stop(*_a):
        nonlocal stop
        stop = True

    signal.signal(signal.SIGINT, _stop)
    signal.signal(signal.SIGTERM, _stop)

    def publish_session(state: dict | None = None) -> None:
        if state:
            panel.session_state = state
        data = send_heartbeat(settings, session=getattr(panel, "session_state", None))
        challenge = (data or {}).get("challenge") if isinstance(data, dict) else None
        if challenge and hasattr(panel, "accept_challenge"):
            panel.accept_challenge(challenge)

    if hasattr(panel, "on_session"):
        panel.on_session = publish_session

    logged_in = False
    while not stop and not logged_in:
        try:
            panel.login()
            logged_in = True
        except PanelError as e:
            log.error("Login panel gagal: %s", e)
            publish_session()
            for _ in range(6):
                if stop:
                    break
                time.sleep(2)
                publish_session()
    if not logged_in:
        return 1

    if isinstance(bot, TelegramBot):
        try:
            me = bot.api("getMe")
            log.info("Telegram bot @%s ready", me.get("username"))
        except Exception as e:
            log.warning("Telegram nonaktif (token invalid): %s — lanjut tanpa Telegram", e)
            bot.close()
            bot = NullBot()
            poller.bot = bot
        else:
            try:
                bot.register_bot_menu()
            except Exception as e:
                log.warning("set commands gagal: %s", e)
            bot.broadcast(
                f"✅ <b>AutoWD online</b>\n"
                f"Toko <code>{settings.client_name or settings.client_id}</code>\n"
                f"Panel <code>{settings.panel_host}</code>"
            )

    poller.seed_existing()
    poller.start()
    log.info("Polling withdraw + aksi portal / Auto WD…")
    send_heartbeat(settings)
    last_hb = time.monotonic()

    while not stop:
        if isinstance(bot, TelegramBot):
            bot.poll_updates_once()
        if time.monotonic() - last_hb >= 20:
            publish_session()
            if not refresh_runtime():
                break
            last_hb = time.monotonic()
        time.sleep(0.2 if isinstance(bot, TelegramBot) else 1.0)

    log.info("Shutting down…")
    poller.stop()
    if isinstance(bot, TelegramBot):
        bot.broadcast("⏹ AutoWD dimatikan")
    bot.close()
    panel.close()
    if pay:
        pay.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
