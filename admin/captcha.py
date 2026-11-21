"""Simple 5-digit login captcha with SVG challenge."""
from __future__ import annotations

import html
import secrets
import time
from dataclasses import dataclass
from threading import Lock

CAPTCHA_TTL_SEC = 180
CAPTCHA_LEN = 5


@dataclass
class CaptchaEntry:
    code: str
    expires_at: float


_lock = Lock()
_store: dict[str, CaptchaEntry] = {}


def _purge_locked(now: float | None = None) -> None:
    ts = now if now is not None else time.time()
    for k in [k for k, v in _store.items() if v.expires_at <= ts]:
        _store.pop(k, None)


def create_captcha() -> dict[str, str]:
    captcha_id = secrets.token_urlsafe(12)
    code = "".join(str(secrets.randbelow(10)) for _ in range(CAPTCHA_LEN))
    with _lock:
        _purge_locked()
        _store[captcha_id] = CaptchaEntry(code=code, expires_at=time.time() + CAPTCHA_TTL_SEC)
    return {"captcha_id": captcha_id, "svg": render_captcha_svg(code)}


def verify_and_consume(captcha_id: str | None, answer: str | None) -> tuple[bool, str]:
    cid = (captcha_id or "").strip()
    ans = "".join(ch for ch in str(answer or "") if ch.isdigit())
    if not cid or len(ans) != CAPTCHA_LEN:
        return False, "CAPTCHA_REQUIRED"
    with _lock:
        _purge_locked()
        entry = _store.pop(cid, None)
    if not entry:
        return False, "CAPTCHA_EXPIRED"
    if not secrets.compare_digest(entry.code, ans):
        return False, "CAPTCHA_INVALID"
    return True, "OK"


def render_captcha_svg(code: str) -> str:
    digits = list(str(code).zfill(CAPTCHA_LEN)[:CAPTCHA_LEN])
    width, height = 280, 64
    uid = secrets.token_hex(3)
    lines = []
    for _ in range(6):
        x1, y1 = secrets.randbelow(width), secrets.randbelow(height)
        x2, y2 = secrets.randbelow(width), secrets.randbelow(height)
        op = 0.12 + secrets.randbelow(18) / 100
        lines.append(
            f'<line x1="{x1}" y1="{y1}" x2="{x2}" y2="{y2}" '
            f'stroke="#38bdf8" stroke-opacity="{op:.2f}" stroke-width="1"/>'
        )
    chars = []
    for i, d in enumerate(digits):
        x = 28 + i * 48 + secrets.randbelow(6)
        y = 42 + secrets.randbelow(8) - 4
        rot = secrets.randbelow(18) - 9
        chars.append(
            f'<text x="{x}" y="{y}" fill="#e2e8f0" font-size="28" font-family="monospace" '
            f'font-weight="700" transform="rotate({rot} {x} {y})">{html.escape(d)}</text>'
        )
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" '
        f'viewBox="0 0 {width} {height}" role="img" aria-label="captcha">'
        f"<defs><linearGradient id='g{uid}' x1='0' y1='0' x2='1' y2='1'>"
        f"<stop offset='0%' stop-color='#0f172a'/><stop offset='100%' stop-color='#1e293b'/>"
        f"</linearGradient></defs>"
        f"<rect width='100%' height='100%' rx='10' fill='url(#g{uid})'/>"
        + "".join(lines)
        + "".join(chars)
        + "</svg>"
    )
