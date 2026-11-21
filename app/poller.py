from __future__ import annotations

import logging
import threading
from typing import Any

from .license import push_withdrawals
from .panel_client import PanelError

log = logging.getLogger(__name__)


class WithdrawPoller:
    """Poll pending withdraw saja, notif Telegram + simpan history ke admin."""

    def __init__(self, panel: Any, bot: Any, settings: Any, interval: float = 8.0):
        self.panel = panel
        self.bot = bot
        self.settings = settings
        self.interval = max(3.0, float(interval or 8))
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None
        self._known: set[str] = set()
        self._snapshots: dict[str, dict] = {}

    def start(self) -> None:
        if self._thread and self._thread.is_alive():
            return
        self._stop.clear()
        self._thread = threading.Thread(target=self._loop, name="awd-wd-poller", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()
        if self._thread:
            self._thread.join(timeout=5)

    def seed_existing(self) -> None:
        try:
            rows = self.panel.list_pending_withdraw()
        except PanelError as e:
            log.warning("seed withdraw failed: %s", e)
            return
        for row in rows:
            key = f"withdraw:{row.get('id')}"
            self._known.add(key)
            self._snapshots[key] = row
        try:
            push_withdrawals(self.settings, rows)
        except Exception:
            pass
        log.info("seed withdraw pending=%s", len(rows))

    def _loop(self) -> None:
        while not self._stop.is_set():
            try:
                self.tick()
            except Exception:
                log.exception("poller tick error")
            self._stop.wait(self.interval)

    def tick(self) -> None:
        try:
            rows = self.panel.list_pending_withdraw()
        except PanelError as e:
            log.warning("list withdraw failed: %s", e)
            return

        current: set[str] = set()
        for row in rows:
            key = f"withdraw:{row.get('id')}"
            current.add(key)
            self._snapshots[key] = row
            if key in self._known:
                continue
            self._known.add(key)
            log.info(
                "NEW withdraw id=%s member=%s amount=%s",
                row.get("id"),
                row.get("username"),
                row.get("amount"),
            )
            self.bot.notify_withdraw(row)
            push_withdrawals(self.settings, [row])

        # sync semua pending ke history (status tetap pending)
        if rows:
            push_withdrawals(self.settings, rows)

        gone = [k for k in list(self._known) if k.startswith("withdraw:") and k not in current]
        for key in gone:
            if key in getattr(self.bot, "_finalized", set()):
                self._known.discard(key)
                self._snapshots.pop(key, None)
                continue
            _, txid = key.split(":", 1)
            snap = self._snapshots.get(key) or {"id": txid}
            label = "SUDAH DIPROSES ✅"
            try:
                label = self.panel.status_label({**snap, "status": "1", "flag_approve": "1"})
            except Exception:
                pass
            done = {**snap, "status": "1", "flag_approve": "1"}
            self.bot.finalize_withdraw(txid, label, done)
            push_withdrawals(self.settings, [done])
            self._known.discard(key)
            self._snapshots.pop(key, None)

        if len(self._known) > 5000:
            self._known = set(list(self._known)[-2000:])
