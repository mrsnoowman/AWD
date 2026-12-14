from __future__ import annotations

import base64
import logging

import ddddocr

log = logging.getLogger(__name__)
_ocr: ddddocr.DdddOcr | None = None


def _get_ocr() -> ddddocr.DdddOcr:
    global _ocr
    if _ocr is None:
        _ocr = ddddocr.DdddOcr(show_ad=False)
    return _ocr


def solve_captcha_bytes(raw: bytes) -> str:
    text = (_get_ocr().classification(raw) or "").strip()
    log.debug("captcha ocr=%r bytes=%s", text, len(raw))
    return text


def solve_captcha_image(image_b64_or_data_url: str) -> str:
    raw_b64 = image_b64_or_data_url.split(",", 1)[-1]
    raw = base64.b64decode(raw_b64)
    return solve_captcha_bytes(raw)
