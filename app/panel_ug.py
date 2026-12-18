from __future__ import annotations

import json
import logging
import os
import re
import time
from pathlib import Path
from typing import Any
from urllib.parse import quote, urljoin, urlparse

import httpx

from .captcha import solve_captcha_bytes
from .config import Settings
from .panel_client import PanelError, fmt_rp

log = logging.getLogger(__name__)

UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
)
_PIN_RE = re.compile(r"(?:^|[\s|;,])PIN\s*[:=]?\s*(\d{4,8})(?:\b|$)", re.I)
_OPEN_STATUSES = {
    "in progress",
    "need double confirm",
    "pending",
    "pending auto approve",
}


def _pin_from_notes(notes: str) -> str:
    m = _PIN_RE.search(notes or "")
    if m:
        return m.group(1)
    digits = re.sub(r"\D", "", notes or "")
    if 4 <= len(digits) <= 8:
        return digits
    return (os.getenv("PANEL_PIN") or "").strip()


def _base_origin(login_url: str) -> str:
    raw = login_url if "://" in (login_url or "") else f"https://{login_url}"
    p = urlparse(raw)
    if not p.scheme or not p.netloc:
        raise PanelError(f"URL panel tidak valid: {login_url!r}")
    return f"{p.scheme}://{p.netloc}"


def _csrf_from_html(html: str) -> str:
    m = re.search(r'name=["\']_token["\'][^>]*value=["\']([^"\']+)', html or "", re.I)
    if m:
        return m.group(1)
    m = re.search(r'csrf-token"\s+content="([^"]+)"', html or "", re.I)
    return m.group(1) if m else ""


def _plain(html: str) -> str:
    t = re.sub(r"<script[\s\S]*?</script>", " ", html or "", flags=re.I)
    t = re.sub(r"<style[\s\S]*?</style>", " ", t, flags=re.I)
    t = re.sub(r"<[^>]+>", " ", t)
    return re.sub(r"\s+", " ", t).strip()


def _digits(raw: Any) -> str:
    return re.sub(r"[^\d]", "", str(raw or "")) or "0"


class UGPanelClient:
    """Ultimate Gaming (UG) backoffice — withdraw_only + confirm/reject."""

    def __init__(self, settings: Settings):
        self.s = settings
        self.token: str | None = None
        self.base = _base_origin(settings.panel_login_url or settings.panel_api_base or "")
        self.pin = _pin_from_notes(getattr(settings, "panel_notes", "") or "")
        self._csrf = ""
        self._otp_token = ""
        self._pending_cache: dict[str, dict[str, Any]] = {}
        self.session_state = {"state": "unknown", "message": ""}
        self.on_session = None
        self._withdraw_list_trusted = False
        self._http = httpx.Client(
            base_url=self.base,
            timeout=45.0,
            follow_redirects=True,
            headers={
                "User-Agent": UA,
                "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            },
        )
        self._load_cookies()

    def close(self) -> None:
        try:
            self._save_cookies()
        finally:
            self._http.close()

    def _session_dir(self) -> Path:
        root = Path(__file__).resolve().parents[1]
        path = root / "data" / "worker_sessions"
        path.mkdir(parents=True, exist_ok=True)
        return path

    def _cookie_path(self) -> Path:
        cid = (self.s.client_id or "ug").strip() or "ug"
        return self._session_dir() / f"{cid}.ug.cookies.json"

    def _otp_inbox_path(self) -> Path:
        cid = (self.s.client_id or "ug").strip() or "ug"
        return self._session_dir() / f"{cid}.ug_otp.txt"

    def _otp_state_path(self) -> Path:
        cid = (self.s.client_id or "ug").strip() or "ug"
        return self._session_dir() / f"{cid}.ug_otp_state.json"

    def _load_cookies(self) -> None:
        path = self._cookie_path()
        if not path.exists():
            return
        try:
            raw = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(raw, dict):
                for name, value in raw.items():
                    self._http.cookies.set(str(name), str(value), domain=urlparse(self.base).hostname or "")
            elif isinstance(raw, list):
                for item in raw:
                    if not isinstance(item, dict):
                        continue
                    name = str(item.get("name") or "")
                    value = str(item.get("value") or "")
                    if name:
                        self._http.cookies.set(name, value, domain=urlparse(self.base).hostname or "")
            log.info("ug cookies loaded from %s", path.name)
        except Exception as e:
            log.warning("ug load cookies failed: %s", e)

    def _save_cookies(self) -> None:
        try:
            jar = {c.name: c.value for c in self._http.cookies.jar}
            self._cookie_path().write_text(json.dumps(jar), encoding="utf-8")
        except Exception as e:
            log.warning("ug save cookies failed: %s", e)

    def _headers(self, *, referer: str | None = None, ajax: bool = False) -> dict[str, str]:
        h = {
            "User-Agent": UA,
            "Origin": self.base,
            "Referer": referer or f"{self.base}/",
        }
        if ajax:
            h["X-Requested-With"] = "XMLHttpRequest"
            if self._csrf:
                h["X-CSRF-TOKEN"] = self._csrf
        return h

    def _looks_login(self, text: str, url: str = "") -> bool:
        t = text or ""
        u = (url or "").lower()
        if "/request_otp" in u or "/secure-pin" in u:
            return True
        if 'id="loginform"' in t or 'name="u"' in t and 'name="p"' in t and 'name="v"' in t:
            return True
        if "Secure Pin Code" in t and "second-password" in t:
            return True
        if "OTP Verification" in t:
            return True
        return False

    def _session_ok(self) -> bool:
        try:
            r = self._http.get("/dashboard", headers=self._headers(ajax=False))
        except httpx.HTTPError:
            return False
        if self._looks_login(r.text or "", str(r.url)):
            return False
        if "Welcome Agent" in (r.text or "") or "Dashboard" in (r.text or ""):
            self._csrf = _csrf_from_html(r.text) or self._csrf
            return True
        return False

    def _set_session(self, state: str, message: str) -> None:
        self.session_state = {"state": state, "message": message}
        cb = self.on_session
        if callable(cb):
            try:
                cb(dict(self.session_state))
            except Exception:
                log.debug("ug session notify failed", exc_info=True)

    def accept_challenge(self, challenge: dict | None) -> None:
        kind = str((challenge or {}).get("kind") or "")
        code = re.sub(r"\D", "", str((challenge or {}).get("code") or ""))
        if kind == "otp" and len(code) == 6:
            self._otp_inbox_path().write_text(code, encoding="utf-8")
            log.info("ug OTP diterima dari AWD manage")
        elif kind == "pin" and 4 <= len(code) <= 8:
            self.pin = code
            log.info("ug PIN diterima dari AWD manage")

    def _read_otp_inbox(self) -> str:
        env_otp = (os.getenv("PANEL_OTP") or os.getenv("UG_OTP") or "").strip()
        if env_otp:
            return re.sub(r"\D", "", env_otp)[:6]
        path = self._otp_inbox_path()
        if not path.exists():
            return ""
        try:
            code = re.sub(r"\D", "", path.read_text(encoding="utf-8", errors="replace"))[:6]
            if len(code) == 6:
                path.unlink(missing_ok=True)
                return code
        except Exception:
            pass
        return ""

    def _write_otp_state(self, *, token: str, message: str) -> None:
        payload = {
            "need_otp": True,
            "token": token,
            "message": message,
            "at": int(time.time()),
            "inbox": str(self._otp_inbox_path()),
        }
        self._otp_state_path().write_text(json.dumps(payload), encoding="utf-8")

    def login(self, max_attempts: int = 6) -> str:
        if self._session_ok():
            self.token = f"ug:{self.s.panel_username}"
            self._set_session("ok", "Session panel aktif")
            return self.token

        self._set_session("logged_out", "Session panel putus, login ulang…")
        user = (self.s.panel_username or "").strip()
        password = self.s.panel_password or ""
        if not user or not password:
            self._set_session("error", "Username/password panel kosong")
            raise PanelError("Username/password panel UG kosong")
        if not self.pin:
            self._set_session("need_pin", "Panel minta PIN. Isi PIN di AWD manage.")
            raise PanelError("PIN panel UG kosong — isi di AWD manage")

        last_err = "login gagal"
        for attempt in range(1, max_attempts + 1):
            try:
                self._http.cookies.clear()
            except Exception:
                pass
            try:
                page = self._http.get("/", headers=self._headers())
                self._csrf = _csrf_from_html(page.text)
                if not self._csrf:
                    last_err = "csrf login tidak ditemukan"
                    continue
                img = self._http.get(
                    "/captcha?",
                    headers={**self._headers(referer=f"{self.base}/"), "Accept": "image/*,*/*"},
                )
                if img.status_code >= 400 or not img.content:
                    last_err = f"gagal unduh captcha HTTP {img.status_code}"
                    continue
                captcha = re.sub(r"\D", "", solve_captcha_bytes(img.content) or "")
                if len(captcha) < 4:
                    last_err = f"OCR captcha lemah ({captcha!r})"
                    log.warning("ug captcha attempt %s ocr=%r", attempt, captcha)
                    continue

                login_res = self._http.post(
                    "/login",
                    data={"_token": self._csrf, "u": user, "p": password, "v": captcha},
                    headers={
                        **self._headers(referer=f"{self.base}/"),
                        "Content-Type": "application/x-www-form-urlencoded",
                        "X-Requested-With": "XMLHttpRequest",
                    },
                )
                try:
                    data = login_res.json()
                except Exception:
                    data = {}
                if str(data.get("s")) != "s":
                    last_err = str(data.get("m") or data or login_res.text[:180])
                    log.warning("ug login attempt %s: %s", attempt, last_err)
                    continue

                # PIN
                pin_page = self._http.get("/secure-pin-code", headers=self._headers(referer=f"{self.base}/"))
                self._csrf = _csrf_from_html(pin_page.text) or self._csrf
                pin_payload = {"_token": self._csrf, "p": self.pin}
                # beberapa tema kirim juga pincode[0..5]
                for i, ch in enumerate(self.pin[:6]):
                    pin_payload[f"pincode[{i}]"] = ch
                pin_res = self._http.post(
                    "/second-password",
                    data=pin_payload,
                    headers={
                        **self._headers(referer=f"{self.base}/secure-pin-code"),
                        "Content-Type": "application/x-www-form-urlencoded",
                        "X-Requested-With": "XMLHttpRequest",
                    },
                )
                try:
                    pin_data = pin_res.json()
                except Exception:
                    pin_data = {}
                status = str(pin_data.get("s") or "")
                if status == "f":
                    raise PanelError(str(pin_data.get("m") or "PIN ditolak"))
                if status == "l":
                    raise PanelError(str(pin_data.get("m") or "Akun panel suspended"))
                if status == "request_otp" or "/request_otp" in str(pin_res.url):
                    self._complete_otp()
                elif not self._session_ok():
                    # kadang redirect tanpa JSON
                    otp_page = self._http.get("/request_otp", headers=self._headers())
                    if "OTP Verification" in (otp_page.text or ""):
                        self._complete_otp()
                    elif not self._session_ok():
                        last_err = str(pin_data.get("m") or "session setelah PIN belum siap")
                        continue

                if not self._session_ok():
                    last_err = "session dashboard belum valid setelah login"
                    continue

                self.token = f"ug:{user}"
                self._save_cookies()
                self._otp_state_path().unlink(missing_ok=True)
                self._set_session("ok", "Session panel aktif")
                log.info("ug login OK as %s", user)
                return self.token
            except PanelError:
                raise
            except Exception as e:
                last_err = str(e)
                log.warning("ug login attempt %s error: %s", attempt, e)
        self._set_session("error", last_err)
        raise PanelError(f"Login UG gagal: {last_err}")

    def _complete_otp(self) -> None:
        page = self._http.get("/request_otp", headers=self._headers())
        self._csrf = _csrf_from_html(page.text) or self._csrf
        m = re.search(r"g_token\s*=\s*[`'\"]([a-f0-9]+)[`'\"]", page.text or "", re.I)
        token = m.group(1) if m else self._otp_token
        if not token:
            # fallback: from previous state
            try:
                st = json.loads(self._otp_state_path().read_text(encoding="utf-8"))
                token = str(st.get("token") or "")
            except Exception:
                token = ""
        if not token:
            raise PanelError("UG minta OTP tapi token OTP tidak ditemukan di halaman")

        self._otp_token = token
        self._write_otp_state(
            token=token,
            message="OTP UG dikirim ke email agen. Isi 6 digit di AWD manage.",
        )
        self._set_session("need_otp", "OTP dikirim ke email agen. Isi 6 digit di AWD manage.")

        code = self._read_otp_inbox()
        deadline = time.time() + 180
        while len(code) != 6 and time.time() < deadline:
            time.sleep(2)
            self._set_session("need_otp", "Menunggu OTP. Isi 6 digit di halaman Workers.")
            code = self._read_otp_inbox()
        if len(code) != 6:
            self._set_session("need_otp", "OTP belum masuk. Isi 6 digit di AWD manage, worker akan coba lagi.")
            raise PanelError("UG butuh OTP email. Isi 6 digit di AWD manage → Workers.")

        res = self._http.post(
            "/otp_validate",
            data={"otp": code, "token": token},
            headers={
                **self._headers(referer=f"{self.base}/request_otp", ajax=True),
                "Content-Type": "application/x-www-form-urlencoded",
            },
        )
        try:
            data = res.json()
        except Exception:
            data = {}
        if int(data.get("status") or 0) != 1:
            raise PanelError(str(data.get("message") or f"OTP ditolak: {data}"))
        # verify
        if not self._session_ok():
            raise PanelError("OTP OK tapi session dashboard gagal")
        self._save_cookies()
        self._otp_state_path().unlink(missing_ok=True)
        log.info("ug OTP OK")

    def submit_otp(self, code: str) -> str:
        """Dipakai setup manual: tembak OTP tanpa menunggu inbox file."""
        code = re.sub(r"\D", "", code or "")
        if len(code) != 6:
            raise PanelError("OTP harus 6 digit")
        self._otp_inbox_path().write_text(code, encoding="utf-8")
        # pastikan ada session di halaman OTP
        page = self._http.get("/request_otp", headers=self._headers())
        if "OTP Verification" not in (page.text or "") and self._session_ok():
            self.token = f"ug:{self.s.panel_username}"
            return self.token
        self._complete_otp()
        self.token = f"ug:{self.s.panel_username}"
        return self.token

    def _ensure(self) -> None:
        if not self.token or not self._session_ok():
            self.token = None
            self.login()

    def _fetch_withdraw_html(self) -> str:
        self._ensure()
        page = self._http.get(
            "/transactions/instant_transaction/withdraw_only",
            headers=self._headers(referer=f"{self.base}/dashboard"),
        )
        if self._looks_login(page.text or "", str(page.url)):
            self.token = None
            self.login()
            page = self._http.get(
                "/transactions/instant_transaction/withdraw_only",
                headers=self._headers(referer=f"{self.base}/dashboard"),
            )
        self._csrf = _csrf_from_html(page.text) or self._csrf
        # default query mirip form search (withdraw only)
        qs = (
            "transaction_type=2"
            "&view_redirect=withdraw"
            "&search_name="
            "&period="
            "&min_amount="
            "&max_amount="
        )
        # ambil serialize form bila ada
        m_form = re.search(
            r'<form[^>]+id=["\']searchtransaction["\'][^>]*>([\s\S]*?)</form>',
            page.text or "",
            re.I,
        )
        if m_form:
            pairs: list[str] = []
            for inp in re.finditer(
                r'<(?:input|select)[^>]*>',
                m_form.group(1),
                re.I,
            ):
                tag = inp.group(0)
                name = re.search(r'\bname=["\']([^"\']+)["\']', tag, re.I)
                if not name:
                    continue
                n = name.group(1)
                # Multi-select kosong (bank_id[], member_lvl_id[]) jangan dikirim.
                # UG menganggap bank_id[]= sebagai filter kosong, bukan "semua bank".
                if n.endswith("[]"):
                    continue
                if re.search(r'\btype=["\'](?:checkbox|radio)["\']', tag, re.I) and not re.search(
                    r"\bchecked\b", tag, re.I
                ):
                    continue
                val_m = re.search(r'\bvalue=["\']([^"\']*)["\']', tag, re.I)
                val = val_m.group(1) if val_m else ""
                pairs.append(f"{quote(n, safe='[]')}={quote(val, safe='')}")
            if pairs:
                qs = "&".join(pairs)
        ajax = self._http.get(
            f"/transactions/new_instant_transaction/ajax?{qs}",
            headers=self._headers(
                referer=f"{self.base}/transactions/instant_transaction/withdraw_only",
                ajax=True,
            ),
        )
        if ajax.status_code >= 400:
            raise PanelError(f"Gagal load WD UG HTTP {ajax.status_code}")
        return ajax.text or ""

    def _parse_bank(self, blob: str) -> dict[str, str]:
        text = re.sub(r"\s+", " ", blob or "").strip()
        bank = ""
        # UG e-wallet baris: "E-wallet / DANA" (bukan "Bank / …"). Ambil 1 token kode saja.
        m_bank = re.search(
            r"(?:Bank|E-?\s*wallet|Wallet)\s*/\s*([A-Za-z][A-Za-z0-9_-]*)",
            text,
            re.I,
        )
        if m_bank:
            bank = m_bank.group(1).strip()
            bank = re.sub(r"(?i)^BKESEA$", "", bank).strip()
        num = ""
        m_num = re.search(r"(\d{8,18})", text)
        if m_num:
            num = m_num.group(1)
        name = ""
        # Ambil kandidat terakhir "NAME / DANA 08…" — yang pertama sering tercemar label Game Wallet.
        for m in re.finditer(
            r"([A-Za-z][A-Za-z0-9 .,'-]{0,40}?)\s*/\s*[A-Za-z][A-Za-z0-9_-]*\s+\d{8,}",
            text,
        ):
            cand = re.sub(r"(?i)\bgame\s*wallet\b", " ", m.group(1))
            cand = re.sub(r"\b[0-9A-Za-z]{12,}\b", " ", cand)
            cand = re.sub(r"\s+", " ", cand).strip(" /-")
            if not cand or cand.lower() in {"wallet", "game", "bank", "e-wallet", "ewallet"}:
                continue
            # Bila masih ada sisa mash, pakai token terakhir (nama rekening).
            if " " in cand and re.search(r"[0-9]", cand):
                cand = cand.split()[-1]
            name = cand
        if not name:
            for m2 in re.finditer(r"([A-Za-z][A-Za-z0-9 .,'-]{1,40})\s+\d{8,}", text):
                cand = re.sub(r"(?i)\bgame\s*wallet\b", " ", m2.group(1))
                cand = re.sub(r"\s+", " ", cand).strip(" /-")
                if cand and cand.lower() not in {"wallet", "game", "bank"}:
                    name = cand.split()[-1] if " " in cand else cand
        name = re.sub(r"\s+", " ", name).strip(" /-")
        code = (bank or "").split()[0].upper() if bank else ""
        return {
            "bank_code": code or bank,
            "code": code or bank,
            "name": bank or code,
            "account_number": num,
            "account_name": name,
        }

    def _parse_rows(self, html: str) -> list[dict[str, Any]]:
        rows: list[dict[str, Any]] = []
        for tr in re.findall(r"<tr[^>]*>([\s\S]*?)</tr>", html or "", re.I):
            m_id = re.search(r"withdrawalform/([A-Za-z0-9]+)", tr, re.I)
            if not m_id:
                m_id = re.search(r'id=["\']id_([A-Za-z0-9]+)["\']', tr, re.I)
            if not m_id:
                continue
            txid = m_id.group(1)
            user_m = re.search(r'id=["\']trans_' + re.escape(txid) + r'["\']\s*>\s*([^<]+)', tr, re.I)
            username = (user_m.group(1).strip() if user_m else "")
            amt_m = re.search(r'id=["\']withd_' + re.escape(txid) + r'["\'][^>]*>\s*([^<]+)', tr, re.I)
            amount = _digits(amt_m.group(1) if amt_m else "")
            if amount == "0":
                plain = _plain(tr)
                m2 = re.search(r"(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d{4,})", plain)
                amount = _digits(m2.group(1)) if m2 else "0"
            status_m = re.search(r'label-[^"]+"\s*>\s*([^<]+)', tr, re.I)
            status_label = (status_m.group(1).strip() if status_m else "")
            status_l = status_label.lower()
            pending_hint = "pending auto approve" in tr.lower() or "pending auto approve" in status_l
            if status_l and status_l not in _OPEN_STATUSES and not pending_hint:
                # skip closed-looking labels
                if any(x in status_l for x in ("approved", "reject", "success", "complete", "done")):
                    continue
            date_m = re.search(r"(20\d{2}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2})", tr)
            requested_at = date_m.group(1) if date_m else ""
            # Kolom fund UG: "Bank / BCA" atau "E-wallet / DANA"
            fund = ""
            for td in re.findall(r"<td[^>]*>([\s\S]*?)</td>", tr, re.I):
                td_txt = re.sub(r"\s+", " ", _plain(td)).strip()
                m_fund = re.search(
                    r"(?:Bank|E-?\s*wallet|Wallet)\s*/\s*([A-Za-z][A-Za-z0-9_-]*)",
                    td_txt,
                    re.I,
                )
                if m_fund:
                    fund = m_fund.group(1).strip()
                    break
            if not fund:
                fund_m = re.search(
                    r"(?:Bank|E-?\s*wallet|Wallet)\s*/\s*([A-Za-z][A-Za-z0-9_-]*)",
                    tr,
                    re.I,
                )
                fund = fund_m.group(1).strip() if fund_m else ""
            # account cell often duplicates name + number
            bank = self._parse_bank(_plain(tr))
            # Kolom rekening UG: "syaifulbahri / DANA 0858…" lebih bersih dari plain seluruh baris.
            for td in re.findall(r"<td[^>]*>([\s\S]*?)</td>", tr, re.I):
                td_txt = re.sub(r"\s+", " ", _plain(td)).strip()
                m_acc = re.search(
                    r"^([A-Za-z][A-Za-z0-9 .,'-]{1,60}?)\s*/\s*([A-Za-z][A-Za-z0-9_-]*)\s+(\d{8,18})\s*$",
                    td_txt,
                )
                if not m_acc:
                    continue
                bank["account_name"] = m_acc.group(1).strip()
                bank["account_number"] = m_acc.group(3)
                if not fund:
                    fund = m_acc.group(2).strip()
                break
            if fund:
                fund_code = fund.split()[0].upper()
                if fund_code and fund_code not in {"GAME", "WALLET"}:
                    bank["bank_code"] = fund_code
                    bank["code"] = fund_code
                    bank["name"] = fund_code
            if fund and not bank.get("account_number"):
                bank = self._parse_bank(
                    f"E-wallet / {fund} {bank.get('account_number','')} {bank.get('account_name','')}"
                )

            confirm = ""
            m_c = re.search(
                rf'href=["\']([^"\']*instant_transaction/confirm/{re.escape(txid)})["\']',
                tr,
                re.I,
            )
            if m_c:
                confirm = m_c.group(1)
            reject = ""
            m_r = re.search(
                rf'data-url=["\']([^"\']*instant_transaction/reject/{re.escape(txid)})["\']',
                tr,
                re.I,
            )
            if m_r:
                reject = m_r.group(1)
            elif re.search(rf'instant_transaction/reject/{re.escape(txid)}', tr, re.I):
                reject = f"/transactions/instant_transaction/reject/{txid}"
            multi = ""
            m_multi = re.search(
                rf'<input[^>]*name=["\']multi\[\]["\'][^>]*value=["\']([^"\']+)["\']',
                tr,
                re.I,
            )
            if m_multi:
                multi = m_multi.group(1)
            row = {
                "id": txid,
                "member_account_id": username or txid,
                "username": username or "-",
                "amount": amount or "0",
                "amount_display": fmt_rp(amount or "0"),
                "status": "pending",
                "flag_approve": "0",
                "requested_at": requested_at,
                "destination_bank_account": bank,
                "bank": bank,
                "fund_method": bank.get("bank_code") or fund or "",
                "needs_action": True,
                "_raw": {
                    "kind": "withdraw",
                    "status_label": status_label,
                    "confirm_url": confirm
                    or f"/transactions/instant_transaction/confirm/{txid}",
                    "reject_url": reject
                    or f"/transactions/instant_transaction/reject/{txid}",
                    "multi": multi or txid,
                    "fund_method": bank.get("bank_code") or fund or "",
                    "flag_approve": "0",
                },
            }
            rows.append(row)
            self._pending_cache[txid] = row
        return rows

    def list_pending_withdraw(self) -> list[dict]:
        self._withdraw_list_trusted = False
        try:
            html = self._fetch_withdraw_html()
        except PanelError as e:
            log.warning("ug list withdraw failed: %s", e)
            return []
        rows = self._parse_rows(html)
        self._withdraw_list_trusted = True
        return rows

    def status_label(self, row: dict | None) -> str:
        if not row:
            return "STATUS TIDAK DIKETAHUI"
        flag = str((row.get("_raw") or {}).get("flag_approve") or row.get("status") or "")
        if flag == "1":
            return "APPROVE ✅"
        if flag in {"2", "3", "rejected", "reject"}:
            return "REJECT ❌"
        return "PENDING 🟡"

    def _still_pending(self, txid: str) -> bool:
        rows = self.list_pending_withdraw()
        return any(str(r.get("id")) == str(txid) for r in rows)

    def process_action(
        self,
        request_id: str,
        action: str,
        *,
        reason: str = "",
        member_account_id: str = "",
    ) -> dict:
        self._ensure()
        rid = str(request_id)
        act = (action or "").lower().strip()
        is_approve = act in {"approve", "1"}
        is_reject = act in {"reject", "2", "cancel"}
        if not (is_approve or is_reject):
            raise PanelError(f"Aksi tidak dikenal: {action}")

        row = self._pending_cache.get(rid)
        if not row:
            self.list_pending_withdraw()
            row = self._pending_cache.get(rid)
        if not row:
            raise PanelError(f"Trx {rid} tidak ditemukan di pending panel (mungkin sudah diproses).")

        raw = dict(row.get("_raw") or {})
        if is_approve:
            self._approve(rid, raw)
        else:
            self._reject(rid, raw, reason=reason or "Ditolak via AutoWD")

        if self._still_pending(rid):
            raise PanelError(
                f"Gagal {act} trx {rid}: masih pending di panel. "
                "Cek hak Confirm/Reject agen atau double-confirm."
            )

        flag = "1" if is_approve else "2"
        label = "APPROVE ✅" if is_approve else "REJECT ❌"
        out = dict(row)
        out["status"] = flag
        out["flag_approve"] = flag
        out["_raw"] = {**raw, "flag_approve": flag}
        out["_action_label"] = label
        self._pending_cache.pop(rid, None)
        return out

    def _approve(self, txid: str, raw: dict[str, Any]) -> None:
        confirm = str(raw.get("confirm_url") or f"/transactions/instant_transaction/confirm/{txid}")
        if confirm.startswith("http"):
            path = confirm
        else:
            path = confirm if confirm.startswith("/") else f"/{confirm}"
        url = f"{path}?view_redirect=withdraw"
        r = self._http.get(
            url,
            headers=self._headers(
                referer=f"{self.base}/transactions/instant_transaction/withdraw_only",
                ajax=True,
            ),
        )
        ok = False
        denied = ""
        try:
            data = r.json()
            ok = str(data.get("s") or "").lower() in {"success", "s", "ok"} or int(data.get("status") or 0) == 1
            if not ok and data.get("m"):
                denied = str(data.get("m") or "").strip()
                log.info("ug confirm response: %s", data)
        except Exception:
            data = {}
            # beberapa response HTML/redirect
            ok = r.status_code < 400 and "success" in (r.text or "").lower()

        if ok:
            return

        # fallback multi confirm (Need Double Confirm / tanpa tombol single)
        if not self._csrf:
            page = self._http.get(
                "/transactions/instant_transaction/withdraw_only",
                headers=self._headers(),
            )
            self._csrf = _csrf_from_html(page.text)
        multi_val = str(raw.get("multi") or txid)
        res = self._http.post(
            "/transactions/instant_transaction/multi_confirm",
            data={"_token": self._csrf, "multi[]": multi_val},
            headers={
                **self._headers(
                    referer=f"{self.base}/transactions/instant_transaction/withdraw_only",
                    ajax=True,
                ),
                "Content-Type": "application/x-www-form-urlencoded",
            },
        )
        try:
            payload = res.json()
        except Exception:
            payload = {}
        multi_ok = str(payload.get("s") or "").lower() in {"success", "s", "ok"}
        if multi_ok:
            return
        multi_msg = str(payload.get("m") or "").strip()
        if "process denied" in (denied or multi_msg).lower() or "double confirm" in (denied or multi_msg).lower():
            raise PanelError(
                f"Process denied / Need Double Confirm untuk trx {txid}. "
                "Cek hak Confirm/Reject agen atau double-confirm."
            )
        if res.status_code >= 400:
            raise PanelError(str(multi_msg or payload or res.text[:200] or "multi_confirm gagal"))

    def _reject(self, txid: str, raw: dict[str, Any], *, reason: str) -> None:
        if not self._csrf:
            page = self._http.get(
                "/transactions/instant_transaction/withdraw_only",
                headers=self._headers(),
            )
            self._csrf = _csrf_from_html(page.text)
        multi_val = str(raw.get("multi") or txid)
        # buka form reject massal lalu submit bila memungkinkan
        form = self._http.get(
            "/transactions/instant_transaction/multi_reject_form",
            params={"_token": self._csrf, "multi[]": multi_val},
            headers=self._headers(
                referer=f"{self.base}/transactions/instant_transaction/withdraw_only",
                ajax=True,
            ),
        )
        action = "/transactions/instant_transaction/multi_reject"
        m_act = re.search(r'<form[^>]*action=["\']([^"\']+)["\']', form.text or "", re.I)
        if m_act:
            action = m_act.group(1)
            if action.startswith("http"):
                action = urlparse(action).path
        csrf = _csrf_from_html(form.text) or self._csrf
        data = {"_token": csrf, "multi[]": multi_val, "remarks": reason, "remark": reason, "reason": reason}
        # ikutkan hidden inputs
        for inp in re.finditer(r"<input[^>]*>", form.text or "", re.I):
            tag = inp.group(0)
            name_m = re.search(r'\bname=["\']([^"\']+)["\']', tag, re.I)
            if not name_m:
                continue
            name = name_m.group(1)
            if name in data:
                continue
            val_m = re.search(r'\bvalue=["\']([^"\']*)["\']', tag, re.I)
            data[name] = val_m.group(1) if val_m else ""
        res = self._http.post(
            action,
            data=data,
            headers={
                **self._headers(
                    referer=f"{self.base}/transactions/instant_transaction/withdraw_only",
                    ajax=True,
                ),
                "Content-Type": "application/x-www-form-urlencoded",
            },
        )
        if res.status_code >= 400:
            # fallback single reject GET (beberapa tema langsung proses)
            reject = str(raw.get("reject_url") or f"/transactions/instant_transaction/reject/{txid}")
            path = reject if reject.startswith("/") else f"/{reject}"
            alt = self._http.get(
                f"{path}?view_redirect=withdraw",
                headers=self._headers(ajax=True),
            )
            if alt.status_code >= 400:
                raise PanelError(f"Reject UG gagal HTTP {res.status_code}/{alt.status_code}")
