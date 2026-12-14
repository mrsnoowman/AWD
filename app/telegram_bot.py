from __future__ import annotations

import logging
from typing import Any

import httpx

from .config import Settings
from .formatters import status_message, withdraw_message
from .panel_client import PanelError

log = logging.getLogger(__name__)


class NullBot:
    """No-op notifier — mode tanpa Telegram."""

    def __init__(self) -> None:
        self.s = None
        self._finalized: set[str] = set()
        self._seen: set[str] = set()

    def close(self) -> None:
        return

    def sync_allowed_chats(self, chats: frozenset[int] | set[int]) -> None:
        return

    def notify_withdraw(self, row: dict, *, reverted: bool = False) -> None:
        return

    def finalize_withdraw(self, txid: str, label: str, row: dict | None = None) -> None:
        self._finalized.add(f"withdraw:{txid}")

    def register_bot_menu(self) -> None:
        return

    def broadcast(self, text: str) -> None:
        return

    def poll_updates_once(self) -> None:
        return

    def api(self, method: str, payload: dict | None = None) -> dict:
        return {}


class TelegramBot:
    def __init__(self, settings: Settings, panel: Any):
        self.s = settings
        self.panel = panel
        self._http = httpx.Client(timeout=30.0)
        self._offset = 0
        self._seen: set[str] = set()
        self._finalized: set[str] = set()
        self._tx_messages: dict[str, list[dict[str, int]]] = {}
        self._allowed = set(settings.telegram_chat_ids)

    def close(self) -> None:
        self._http.close()

    def sync_allowed_chats(self, chats: frozenset[int] | set[int]) -> None:
        self._allowed = set(chats)

    @property
    def api_base(self) -> str:
        return f"https://api.telegram.org/bot{self.s.telegram_bot_token}"

    def api(self, method: str, payload: dict | None = None) -> dict:
        r = self._http.post(f"{self.api_base}/{method}", json=payload or {})
        data = r.json()
        if not data.get("ok"):
            raise RuntimeError(data.get("description") or f"Telegram {method} failed")
        return data.get("result") or {}

    def send(self, chat_id: int, text: str, reply_markup: dict | None = None) -> dict:
        payload: dict[str, Any] = {
            "chat_id": chat_id,
            "text": text,
            "parse_mode": "HTML",
            "disable_web_page_preview": True,
        }
        if reply_markup:
            payload["reply_markup"] = reply_markup
        return self.api("sendMessage", payload)

    def edit(self, chat_id: int, message_id: int, text: str) -> None:
        try:
            self.api(
                "editMessageText",
                {
                    "chat_id": chat_id,
                    "message_id": message_id,
                    "text": text,
                    "parse_mode": "HTML",
                    "disable_web_page_preview": True,
                },
            )
        except Exception as e:
            log.debug("editMessage failed: %s", e)

    def broadcast(self, text: str) -> None:
        for chat_id in sorted(self._allowed):
            try:
                self.send(chat_id, text)
            except Exception as e:
                log.warning("broadcast to %s failed: %s", chat_id, e)

    def register_bot_menu(self) -> None:
        self.api(
            "setMyCommands",
            {
                "commands": [
                    {"command": "start", "description": "Status bot AutoWD"},
                    {"command": "pending", "description": "List withdraw pending"},
                    {"command": "help", "description": "Bantuan"},
                ]
            },
        )

    def notify_withdraw(self, row: dict, *, reverted: bool = False) -> None:
        key = f"withdraw:{row.get('id')}"
        if key in self._seen or key in self._finalized:
            return
        self._seen.add(key)
        text = withdraw_message(row)
        if reverted:
            text = "♻️ <b>REVERT</b> — WD muncul lagi\n\n" + text
        for chat_id in sorted(self._allowed):
            try:
                msg = self.send(chat_id, text)
                self._tx_messages.setdefault(key, []).append(
                    {"chat_id": chat_id, "message_id": int(msg.get("message_id") or 0)}
                )
            except Exception as e:
                log.error("notify WD to %s failed: %s", chat_id, e)

    def finalize_withdraw(self, txid: str, label: str, row: dict | None = None) -> None:
        key = f"withdraw:{txid}"
        self._finalized.add(key)
        snap = row or self.panel._pending_cache.get(str(txid)) or {"id": txid}
        text = status_message(snap, label)
        for ref in self._tx_messages.get(key, []):
            self.edit(int(ref["chat_id"]), int(ref["message_id"]), text)

    def poll_updates_once(self) -> None:
        try:
            updates = self.api(
                "getUpdates",
                {"offset": self._offset, "timeout": 20, "allowed_updates": ["message"]},
            )
        except Exception as e:
            log.warning("getUpdates failed: %s", e)
            return
        for upd in updates or []:
            self._offset = max(self._offset, int(upd.get("update_id", 0)) + 1)
            msg = upd.get("message") or {}
            chat = msg.get("chat") or {}
            chat_id = int(chat.get("id") or 0)
            text = (msg.get("text") or "").strip()
            if not chat_id or not text.startswith("/"):
                continue
            if self._allowed and chat_id not in self._allowed:
                self.send(
                    chat_id,
                    f"Tidak diizinkan.\nChat ID: <code>{chat_id}</code>\n"
                    "Daftarkan di AutoWD Admin → toko → Chat ID.",
                )
                continue
            cmd = text.split()[0].split("@")[0].lower()
            if cmd in {"/start", "/help"}:
                self.send(
                    chat_id,
                    "🤖 <b>AutoWD Bot</b>\n"
                    f"Toko · <code>{self.s.client_name or self.s.client_id}</code>\n"
                    f"Panel · <code>{self.s.panel_host}</code>\n"
                    f"User · <code>{self.s.panel_username}</code>\n\n"
                    "Bot ini memantau <b>withdrawal</b> dari panel admin.\n"
                    "/pending — list WD pending",
                )
            elif cmd == "/pending":
                try:
                    rows = self.panel.list_pending_withdraw()
                except PanelError as e:
                    self.send(chat_id, f"❌ {e}")
                    continue
                if not rows:
                    self.send(chat_id, "Tidak ada withdraw pending.")
                    continue
                self.send(chat_id, f"Ada <b>{len(rows)}</b> withdraw pending:")
                for row in rows[:20]:
                    self.send(chat_id, withdraw_message(row))
