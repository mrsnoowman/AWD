from __future__ import annotations

import logging
from typing import Any

from .config import Settings, is_ggengine, is_idnpaito, is_ug

log = logging.getLogger(__name__)


class PanelError(RuntimeError):
    def __init__(self, message: str, payload: Any = None):
        super().__init__(message)
        self.payload = payload


def fmt_rp(amount: Any) -> str:
    digits = "".join(ch for ch in str(amount or "0") if ch.isdigit()) or "0"
    try:
        n = int(digits)
    except ValueError:
        n = 0
    return f"Rp {n:,}".replace(",", ".")


def create_panel_client(settings: Settings):
    if is_ug(settings):
        from .panel_ug import UGPanelClient

        log.info("vendor=ug base=%s", settings.panel_login_url)
        return UGPanelClient(settings)
    if is_ggengine(settings):
        from .panel_ggengine import GGEnginePanelClient

        log.info("vendor=ggengine base=%s", settings.panel_login_url)
        return GGEnginePanelClient(settings)
    if is_idnpaito(settings):
        from .panel_idnpaito import IdnPaitoPanelClient

        log.info("vendor=idnpaito base=%s", settings.panel_login_url)
        return IdnPaitoPanelClient(settings)
    raise PanelError(
        f"Vendor panel belum didukung untuk AutoWD: {settings.panel_host}. "
        "Saat ini: ug / ggengine / idnpaito / agwl / monaco."
    )
