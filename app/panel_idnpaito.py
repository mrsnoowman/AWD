from __future__ import annotations

import hashlib
import logging
import os
import re
from typing import Any
from urllib.parse import parse_qs, urlparse

import httpx

from .config import Settings
from .panel_client import PanelError, fmt_rp

log = logging.getLogger(__name__)

UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
)
_COUNT_RE = re.compile(
    r"Memo\s*\(\s*(\d+)\s*\)\s*,\s*Deposit\s*\(\s*(\d+)\s*\)\s*,\s*Withdraw\s*\(\s*(\d+)\s*\)",
    re.I,
)
_SECRET_RE = re.compile(r'var\s+secretcode\s*=\s*"([^"]+)"', re.I)
_PIN_RE = re.compile(r"(?:^|[\s|;,])PIN\s*[:=]?\s*(\d{4,8})(?:\b|$)", re.I)
_MONEY_LINK_RE = re.compile(r"agen_playermoneyx\.php\?action=([12])&code=([a-f0-9]+)", re.I)
_BANK_RE = re.compile(
    r"\b(BCA|BRI|BNI|MANDIRI|CIMB|DANAMON|PERMATA|SEABANK|JAGO|BSI|BTN|"
    r"MEGA|BNC|OCBC|PANIN|BTPN|OVO|DANA|GOPAY|LINKAJA|SHOPEEPAY|QRIS)\b",
    re.I,
)
_DT_RE = re.compile(r"20\d{2}-\d{2}-\d{2}(?:\s+\d{2}:\d{2}(?::\d{2})?)?")


def _passkey_from_url(login_url: str) -> str:
    raw = login_url if "://" in (login_url or "") else f"https://{login_url}"
    qs = parse_qs(urlparse(raw).query or "")
    vals = qs.get("passkey") or qs.get("key") or []
    return (vals[0] if vals else "").strip()


def _pin_from_notes(notes: str) -> str:
    m = _PIN_RE.search(notes or "")
    if m:
        return m.group(1)
    return (os.getenv("PANEL_PIN") or "").strip()


def _base_origin(login_url: str) -> str:
    raw = login_url if "://" in (login_url or "") else f"https://{login_url}"
    p = urlparse(raw)
    if not p.scheme or not p.netloc:
        raise PanelError(f"URL panel tidak valid: {login_url!r}")
    return f"{p.scheme}://{p.netloc}"


def _plain(html: str) -> str:
    t = re.sub(r"<script[\s\S]*?</script>", " ", html or "", flags=re.I)
    t = re.sub(r"<style[\s\S]*?</style>", " ", t, flags=re.I)
    t = re.sub(r"<[^>]+>", " ", t)
    return re.sub(r"\s+", " ", t).strip()


def _digits(raw: Any) -> str:
    return re.sub(r"[^\d]", "", str(raw or "")) or "0"


def _attr(attrs: str, name: str) -> str | None:
    m = re.search(
        rf"""\b{name}\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))""",
        attrs or "",
        re.I,
    )
    if not m:
        return None
    return next(g for g in m.groups() if g is not None)


def _form_action_code(html: str, action: str) -> str:
    """Code di <form action=...>, bukan code link sort/menu."""
    m = re.search(
        rf"""<form[^>]*\baction=["'][^"']*?action={re.escape(action)}&code=([a-f0-9]+)""",
        html or "",
        re.I,
    )
    return m.group(1) if m else ""


def _first_link_code(html: str, action: str) -> str:
    m = re.search(
        rf"agen_playermoneyx\.php\?action={re.escape(action)}&code=([a-f0-9]+)",
        html or "",
        re.I,
    )
    return m.group(1) if m else ""


def _form_around(html: str, rid: str) -> str:
    low = (html or "").lower()
    needle = f'name="id_{rid}"'.lower()
    idx = low.find(needle)
    if idx < 0:
        idx = low.find(f"name='id_{rid}'".lower())
    if idx < 0:
        return ""
    start = low.rfind("<form", 0, idx)
    end = low.find("</form>", idx)
    if start < 0 or end < 0:
        return ""
    return html[start:end]


def _checked_submit(
    html: str,
    rid: str,
    *,
    approve: bool,
    reason: str = "",
    username: str = "",
) -> dict[str, str]:
    """Samakan POST dengan operator: centang baris dulu, baru Accept/Reject.

    Checkbox tanpa value dikirim browser sebagai "on", tapi fungsi check() di
    panel mengisi value 1 sebelum submit. Server mengabaikan Accept kalau
    id_{trx} tidak ikut (baris tidak dicentang).
    """
    form = _form_around(html, rid)
    if not form:
        raise PanelError(f"Form centang trx {rid} tidak ditemukan di halaman withdraw")
    data: dict[str, str] = {}
    submit_name = ""
    submit_value = "Accept" if approve else "Reject"
    for m in re.finditer(r"<(input|button)\b([^>]*)>", form, re.I):
        tag = m.group(1).lower()
        attrs = m.group(2)
        name = _attr(attrs, "name") or ""
        if not name:
            continue
        typ = (_attr(attrs, "type") or "").lower()
        value = _attr(attrs, "value")
        if value is None:
            value = ""
        if typ in {"checkbox", "radio"}:
            if name == f"id_{rid}":
                data[name] = "1"
            continue
        if typ == "submit" or tag == "button":
            val_l = value.lower()
            if approve and val_l in {"accept", "approve", "acc"}:
                submit_name, submit_value = name, value or "Accept"
            elif (not approve) and val_l in {"reject", "rej", "tolak"}:
                submit_name, submit_value = name, value or "Reject"
            continue
        data[name] = value
    data[f"id_{rid}"] = "1"
    if username:
        data["namauser"] = username
    if not submit_name:
        submit_name = "acc" if approve else "rej"
        submit_value = "Accept" if approve else "Reject"
    data[submit_name] = submit_value
    if reason and not approve:
        data.setdefault("info", reason)
        data.setdefault("keterangan", reason)
    return data


class IdnPaitoPanelClient:
    """Login Monaco/idnpaito + poll pending withdraw saja."""

    ACTION_WITHDRAW = "2"

    def __init__(self, settings: Settings):
        self.s = settings
        self.token: str | None = None
        self.base = _base_origin(settings.panel_login_url or settings.panel_api_base or "")
        self.passkey = _passkey_from_url(settings.panel_login_url)
        self.pin = _pin_from_notes(getattr(settings, "panel_notes", "") or "")
        self._secret_codes: list[str] = []
        self._money_codes: dict[str, str] = {}
        self._money_denied = False
        self._pending_cache: dict[str, dict[str, Any]] = {}
        self._withdraw_code = ""
        self.session_state = {"state": "unknown", "message": ""}
        self.on_session = None
        self._http = httpx.Client(
            base_url=self.base,
            timeout=45.0,
            follow_redirects=True,
            transport=httpx.HTTPTransport(local_address="0.0.0.0"),
            headers={"User-Agent": UA, "Accept": "text/html,application/xhtml+xml"},
        )

    def close(self) -> None:
        self._http.close()

    def _headers(self, *, referer: str | None = None) -> dict[str, str]:
        return {
            "User-Agent": UA,
            "Origin": self.base,
            "Referer": referer or f"{self.base}/index.php",
        }

    def _set_session(self, state: str, message: str) -> None:
        self.session_state = {"state": state, "message": message}
        cb = self.on_session
        if callable(cb):
            try:
                cb(dict(self.session_state))
            except Exception:
                log.debug("idn session notify failed", exc_info=True)

    def accept_challenge(self, challenge: dict | None) -> None:
        kind = str((challenge or {}).get("kind") or "")
        code = re.sub(r"\D", "", str((challenge or {}).get("code") or ""))
        if kind == "pin" and 4 <= len(code) <= 8:
            self.pin = code
            log.info("idn PIN diterima dari AWD manage")

    def _looks_logged_out(self, text: str) -> bool:
        t = text or ""
        return (
            'name="entered_login"' in t
            or "vb_login_md5password" in t
            or ("Masukan" in t and "PIN" in t and "input_pin" in t)
        )

    def _get(self, path: str, *, params: dict | None = None, referer: str | None = None) -> httpx.Response:
        if not self.token:
            self.login()
        r = self._http.get(path, params=params, headers=self._headers(referer=referer))
        if self._looks_logged_out(r.text or ""):
            self.token = None
            self._set_session("logged_out", "Session panel putus, login ulang…")
            self.login()
            r = self._http.get(path, params=params, headers=self._headers(referer=referer))
        return r

    def _post_form(
        self,
        path: str,
        data: dict,
        *,
        params: dict | None = None,
        referer: str | None = None,
    ) -> httpx.Response:
        headers = {
            **self._headers(referer=referer),
            "Content-Type": "application/x-www-form-urlencoded",
        }
        return self._http.post(path, params=params, data=data, headers=headers)

    def login(self) -> str:
        user = self.s.panel_username
        password = self.s.panel_password
        if not user or not password:
            self._set_session("error", "Username/password panel kosong")
            raise PanelError("Username/password panel kosong")
        self._set_session("logged_out", "Session panel putus, login ulang…")
        md5 = hashlib.md5(password.encode()).hexdigest()
        last_err = "login failed"
        for attempt in range(2):
            try:
                if self.passkey:
                    self._http.get(f"/?passkey={self.passkey}", headers=self._headers())
                self._http.get("/index.php", headers=self._headers())
                self._post_form(
                    "/index.php",
                    {
                        "entered_login": user,
                        "entered_password": "",
                        "vb_login_md5password": md5,
                        "vb_login_md5password_utf": md5,
                        "vb_login_md5password_ori": password,
                    },
                )
                self._http.cookies.set("lastuser", user, domain=urlparse(self.base).hostname or "", path="/")
                if self.pin:
                    self._post_form("/index.php", {"pin": self.pin, "input_pin": "Submit"})
                # verify
                sm = self._http.get("/jalan_sm.php", headers=self._headers(referer=f"{self.base}/index.php"))
                if self._looks_logged_out(sm.text or ""):
                    if "input_pin" in (sm.text or "") and not self.pin:
                        self._set_session("need_pin", "Panel minta PIN. Isi PIN di AWD manage.")
                        raise PanelError("Panel minta PIN")
                    self._set_session("error", "Login ditolak / session gagal")
                    raise PanelError("Login ditolak / session gagal")
                self.token = f"idnpaito:{user}"
                self._set_session("ok", "Session panel aktif")
                self._refresh_secret_codes()
                log.info("idnpaito login OK as %s money_denied=%s", user, self._money_denied)
                return self.token
            except (httpx.HTTPError, PanelError) as e:
                last_err = str(e)
                log.warning("login attempt %s: %s", attempt + 1, e)
        raise PanelError(last_err)

    def _refresh_secret_codes(self) -> None:
        r = self._http.get("/agent_bt.php", headers=self._headers(referer=f"{self.base}/index.php"))
        text = r.text or ""
        m = _SECRET_RE.search(text)
        if m:
            self._secret_codes = [c.strip() for c in m.group(1).split(",") if c.strip()]
        live = re.search(r"agen_playermoneyx\.php\?code=([a-f0-9]+)", text, re.I)
        if live:
            code = live.group(1)
            self._secret_codes = [code] + [c for c in self._secret_codes if c != code]
        self._probe_money_access()

    def _next_code(self) -> str | None:
        if not self._secret_codes:
            self._refresh_secret_codes()
        if not self._secret_codes:
            return None
        return self._secret_codes[0]

    def _probe_money_access(self) -> None:
        code = self._next_code()
        if not code:
            self._money_denied = True
            return
        r = self._http.get(
            "/agen_playermoneyx.php",
            params={"code": code},
            headers=self._headers(referer=f"{self.base}/agent_bt.php"),
        )
        text = r.text or ""
        if "Tidak Boleh Diakses" in text:
            self._money_denied = True
            log.warning("akun tidak punya akses Transaksi Baru")
            return
        self._money_denied = False
        self._ingest_money_codes(text)

    def _ingest_money_codes(self, html: str) -> None:
        for action, code in _MONEY_LINK_RE.findall(html or ""):
            kind = "deposit" if action == "1" else "withdraw"
            self._money_codes[kind] = code

    def _poll_counts(self) -> dict[str, int]:
        r = self._get("/jalan_sm.php", referer=f"{self.base}/index.php")
        text = r.text or ""
        m = _COUNT_RE.search(text) or _COUNT_RE.search(_plain(text))
        if m:
            return {"memo": int(m.group(1)), "deposit": int(m.group(2)), "withdraw": int(m.group(3))}
        wm = re.search(r"Withdraw\s*\(\s*(\d+)\s*\)", text, re.I)
        return {"memo": 0, "deposit": 0, "withdraw": int(wm.group(1)) if wm else 0}

    def _fetch_withdraw_html(self) -> str | None:
        if self._money_denied:
            return None
        bt = self._get("/agent_bt.php", referer=f"{self.base}/index.php").text or ""
        live = re.search(r"agen_playermoneyx\.php\?code=([a-f0-9]+)", bt, re.I)
        if not live:
            return None
        landing = self._get(
            "/agen_playermoneyx.php",
            params={"code": live.group(1)},
            referer=f"{self.base}/agent_bt.php",
        ).text or ""
        if "Tidak Boleh Diakses" in landing:
            self._money_denied = True
            return None
        self._ingest_money_codes(landing)
        code = _first_link_code(landing, self.ACTION_WITHDRAW) or self._money_codes.get("withdraw") or ""
        if not code:
            return landing
        text = self._get(
            "/agen_playermoneyx.php",
            params={"action": self.ACTION_WITHDRAW, "code": code},
            referer=f"{self.base}/agen_playermoneyx.php",
        ).text or ""
        self._ingest_money_codes(text)
        # Form withdraw punya code sendiri. Link sort/menu di halaman yang sama beda code
        # dan tidak lolos validasi Accept. Pakai code di action form.
        form_code = _form_action_code(text, self.ACTION_WITHDRAW)
        if form_code and form_code != code:
            code = form_code
            text = self._get(
                "/agen_playermoneyx.php",
                params={"action": self.ACTION_WITHDRAW, "code": code},
                referer=f"{self.base}/agen_playermoneyx.php",
            ).text or ""
            self._ingest_money_codes(text)
            form_code = _form_action_code(text, self.ACTION_WITHDRAW) or code
        self._withdraw_code = form_code or code
        return text

    @staticmethod
    def _parse_bank_blob(blob: str) -> dict[str, str]:
        s = re.sub(r"\s+", " ", (blob or "")).strip()
        if not s:
            return {}
        # Tanggal panel (2026-12-11 18:56:20) ikut deretan angka. Jangan dipakai sebagai rekening.
        cleaned = _DT_RE.sub(" ", s)
        m = _BANK_RE.search(cleaned)
        code = m.group(1).upper() if m else ""
        acc_no = ""
        for chunk in re.findall(r"\d[\d\-\s]{6,}\d", cleaned):
            digits = re.sub(r"\D", "", chunk)
            if 8 <= len(digits) <= 20:
                acc_no = digits
                break
        name = ""
        parts = [p.strip() for p in s.split(",") if p.strip()]
        if len(parts) >= 3 and re.search(r"[A-Za-z]", parts[-1]):
            name = parts[-1]
        out = {"bank_code": code or "-", "code": code or "-", "name": code or "-"}
        if acc_no:
            out["account_number"] = acc_no
        if name:
            out["account_name"] = name
        return out

    def _parse_money_rows(self, html: str) -> list[dict[str, Any]]:
        if "No New Request" in (html or ""):
            return []
        rows: list[dict[str, Any]] = []
        header_words = {
            "no", "user", "date", "amount", "balance", "bank", "asal", "info", "tools",
            "deposit", "withdraw", "manual", "report", "accept", "reject",
        }
        for tr in re.findall(r"<tr[^>]*>([\s\S]*?)</tr>", html or "", re.I):
            m_txid = re.search(r'name=["\']id_(\d+)["\']', tr, re.I)
            if not m_txid:
                continue
            txid = m_txid.group(1)
            plain = _plain(tr)
            m_amt = re.search(
                r'(?:id|name)=["\']amountc\d*["\'][^>]*value=["\']([^"\']+)["\']'
                r'|value=["\']([^"\']+)["\'][^>]*(?:id|name)=["\']amountc\d*["\']',
                tr,
                re.I,
            )
            amount = _digits(m_amt.group(1) or m_amt.group(2)) if m_amt else ""
            if not amount:
                m2 = re.search(r"(\d{1,3}(?:[.,]\d{3})+|\d{4,})", plain)
                amount = _digits(m2.group(1)) if m2 else "0"
            username = ""
            m_user = re.search(r"admin_change\.php\?[^'\"]*user=([^&'\"]+)", tr, re.I)
            if m_user:
                username = m_user.group(1).strip()
            if not username:
                for t in plain.split():
                    if re.fullmatch(r"[A-Za-z][A-Za-z0-9_.-]{2,24}", t) and t.lower() not in header_words:
                        username = t
                        break
            m_date = re.search(r"(20\d{2}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2})", plain)
            m_to = re.search(r"To\s*:\s*(.+)$", plain, re.I)
            m_from = re.search(r"From\s*:\s*(.+?)(?:\s*To\s*:|$)", plain, re.I)
            dest = self._parse_bank_blob(m_to.group(1) if m_to else plain)
            src = self._parse_bank_blob(m_from.group(1) if m_from else "")
            bank = dest or src
            secret = self._money_codes.get("withdraw") or self._money_codes.get("withdraw_secret") or ""
            m_sec = re.search(r'name=["\']secretcode["\'][^>]*value=["\']([^"\']+)', tr, re.I)
            if m_sec:
                secret = m_sec.group(1)
            m_id2 = re.search(r'name=["\']id2_(\d+)["\']', tr, re.I)
            row = {
                "id": txid,
                "member_account_id": username or txid,
                "username": username or "-",
                "amount": amount or "0",
                "amount_display": fmt_rp(amount or "0"),
                "status": "pending",
                "flag_approve": "0",
                "requested_at": m_date.group(1) if m_date else "",
                "destination_bank_account": dest or bank,
                "from_bank_account": src,
                "bank": bank,
                "fund_method": (bank.get("bank_code") or ""),
                "needs_action": True,
                "_raw": {
                    "kind": "withdraw",
                    "html_snip": plain[:240],
                    "secretcode": secret,
                    "id2": m_id2.group(1) if m_id2 else "",
                    "username": username or "",
                    "fund_method": bank.get("bank_code") or "",
                    "flag_approve": "0",
                },
            }
            rows.append(row)
            self._pending_cache[txid] = row
        return rows

    def list_pending_withdraw(self) -> list[dict]:
        self._withdraw_list_trusted = False
        counts = self._poll_counts()
        n = int(counts.get("withdraw") or 0)
        if self._money_denied:
            if n > 0:
                return [self._alert_row(n)]
            return []
        html = self._fetch_withdraw_html()
        if html is None:
            self._withdraw_list_trusted = False
            return [self._alert_row(n)] if n > 0 else []
        rows = self._parse_money_rows(html)
        if rows:
            self._withdraw_list_trusted = True
            return rows
        if n > 0:
            self._withdraw_list_trusted = False
            return [self._alert_row(n)]
        self._withdraw_list_trusted = True
        return []

    def _alert_row(self, count: int) -> dict[str, Any]:
        txid = "alert:withdraw"
        row = {
            "id": txid,
            "username": f"{count} pending",
            "amount": str(count),
            "status": "pending",
            "flag_approve": "0",
            "requested_at": "",
            "destination_bank_account": {},
            "bank": {},
            "fund_method": "Ada WD di panel",
            "needs_action": False,
            "_alert_only": True,
            "_raw": {"kind": "withdraw", "count": count},
        }
        self._pending_cache[txid] = row
        return row

    def status_label(self, row: dict | None) -> str:
        if not row:
            return "STATUS TIDAK DIKETAHUI"
        if row.get("_alert_only"):
            return "PENDING 🟡"
        flag = str((row.get("_raw") or {}).get("flag_approve") or row.get("status") or "")
        if flag == "1":
            return "APPROVE ✅"
        if flag in {"2", "3"}:
            return "REJECT ❌"
        return "PENDING 🟡"

    def process_action(
        self,
        request_id: str,
        action: str,
        *,
        reason: str = "",
        member_account_id: str = "",
    ) -> dict:
        rid = str(request_id)
        if rid.startswith("alert:"):
            raise PanelError(
                "Detail transaksi belum terbaca di panel. Buka Transaksi Baru / pastikan worker sudah sync baris WD."
            )
        if self._money_denied:
            raise PanelError("Akun panel tidak diizinkan membuka halaman Transaksi Baru")

        act = (action or "").lower().strip()
        is_approve = act in {"approve", "1"}
        is_reject = act in {"reject", "2", "cancel"}
        if not (is_approve or is_reject):
            raise PanelError(f"Aksi tidak dikenal: {action}")

        html = self._fetch_withdraw_html()
        if not html:
            raise PanelError("Gagal membuka halaman withdraw panel")
        parsed_row = None
        for parsed in self._parse_money_rows(html):
            if str(parsed.get("id")) == rid:
                parsed_row = parsed
                break
        if not parsed_row:
            raise PanelError(f"Trx {rid} tidak ditemukan di pending panel (mungkin sudah diproses).")

        raw = dict(parsed_row.get("_raw") or {})
        code = (self._withdraw_code or _form_action_code(html, self.ACTION_WITHDRAW) or "").strip()
        if not code:
            raise PanelError("Kode halaman withdraw tidak tersedia untuk approve/reject.")

        username = str(raw.get("username") or parsed_row.get("username") or member_account_id or "")
        data = _checked_submit(
            html,
            rid,
            approve=is_approve,
            reason=reason,
            username=username,
        )
        referer = f"{self.base}/agen_playermoneyx.php?action={self.ACTION_WITHDRAW}&code={code}"
        posted = self._post_form(
            "/agen_playermoneyx.php",
            data,
            params={"action": self.ACTION_WITHDRAW, "code": code},
            referer=referer,
        )
        if self._looks_logged_out(posted.text or ""):
            self.token = None
            self.login()
            posted = self._post_form(
                "/agen_playermoneyx.php",
                data,
                params={"action": self.ACTION_WITHDRAW, "code": code},
                referer=referer,
            )
        alerts = re.findall(r"alert\(\s*['\"]([^'\"]{0,180})", posted.text or "")

        html2 = self._fetch_withdraw_html() or ""
        still = {str(r.get("id")) for r in self._parse_money_rows(html2)}
        if rid in still:
            hint = f" Panel: {alerts[0]}" if alerts else ""
            raise PanelError(
                f"Gagal {act} trx {rid}: masih pending di panel.{hint} "
                "Cek hak Accept/Reject operator & assignment rekening."
            )

        flag = "1" if is_approve else "2"
        label = "APPROVE ✅" if is_approve else "REJECT ❌"
        out = dict(parsed_row)
        out["status"] = flag
        out["flag_approve"] = flag
        out["_raw"] = {**raw, "flag_approve": flag}
        out["_action_label"] = label
        self._pending_cache.pop(rid, None)
        return out
