from __future__ import annotations

import logging
import re
from typing import Any
from urllib.parse import urljoin

import httpx

from .captcha import solve_captcha_bytes
from .config import Settings
from .panel_client import PanelError

log = logging.getLogger(__name__)

UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
)

DEPOSIT_TYPES = {"2", "7", "8", "10"}
WITHDRAW_TYPES = {"3", "9", "29"}


def is_ggengine_host(host_or_url: str) -> bool:
    s = (host_or_url or "").lower()
    return any(m in s for m in ("ggengine", "bo-ggengine", "assetsgg", "globalgaming"))


def _parse_account(raw: str) -> dict[str, str]:
    parts = [p.strip() for p in str(raw or "").split("/") if p.strip()]
    if len(parts) >= 3:
        return {
            "account_name": parts[0],
            "bank_code": parts[1],
            "account_number": parts[2],
        }
    if len(parts) == 2:
        return {"account_name": parts[0], "bank_code": parts[1], "account_number": ""}
    if len(parts) == 1:
        return {"account_name": parts[0], "bank_code": "-", "account_number": ""}
    return {"account_name": "-", "bank_code": "-", "account_number": ""}


def _csrf_from_html(html: str) -> str | None:
    m = re.search(
        r'<meta\s+name=["\']csrf-token["\']\s+content=["\']([^"\']+)["\']',
        html,
        re.I,
    )
    if m:
        return m.group(1)
    m = re.search(r'name=["\']_token["\']\s+value=["\']([^"\']+)', html, re.I)
    return m.group(1) if m else None


def _captcha_src_from_html(html: str, base: str) -> str | None:
    m = re.search(r'src=["\']([^"\']*captcha[^"\']*)["\']', html, re.I)
    if not m:
        return None
    return urljoin(base.rstrip("/") + "/", m.group(1))


class GGEnginePanelClient:
    """Laravel session client for bo-ggengine Instant Transaction (withdraw)."""

    def __init__(self, settings: Settings):
        self.s = settings
        base = (settings.panel_login_url or f"https://{settings.panel_host}").rstrip("/")
        self.base = base
        self.token: str | None = None
        self.user_info: dict[str, Any] = {}
        self._csrf: str | None = None
        self._device_id: str = ""
        self._by_txid: dict[str, dict[str, Any]] = {}
        self._http = httpx.Client(
            base_url=base,
            timeout=30.0,
            follow_redirects=True,
            headers={
                "User-Agent": UA,
                "Accept": "application/json, text/plain, */*",
                "Origin": base,
                "Referer": f"{base}/",
                "X-Requested-With": "XMLHttpRequest",
            },
        )

    def close(self) -> None:
        self._http.close()

    def _headers(self) -> dict[str, str]:
        h: dict[str, str] = {"Content-Type": "application/json"}
        if self._csrf:
            h["X-CSRF-TOKEN"] = self._csrf
        return h

    def _refresh_csrf(self, path: str = "/") -> None:
        r = self._http.get(path, headers={"Accept": "text/html"})
        token = _csrf_from_html(r.text)
        if token:
            self._csrf = token

    def _looks_logged_out(self, r: httpx.Response) -> bool:
        if r.status_code in (401, 403, 419, 440):
            return True
        ctype = (r.headers.get("content-type") or "").lower()
        if "application/json" in ctype:
            return False
        text = (r.text or "")[:800].lower()
        return "form-login" in text or "insert_captcha" in text or "loggssi" in text

    def _post(self, path: str, body: dict | None = None, *, auth: bool = True) -> Any:
        if auth and not self.token:
            self.login()
        r = self._http.post(path, json=body or {}, headers=self._headers())
        if auth and self._looks_logged_out(r):
            log.warning("ggengine session expired (%s), re-login…", r.status_code)
            self.token = None
            self.login()
            r = self._http.post(path, json=body or {}, headers=self._headers())
        try:
            data = r.json()
        except Exception as e:
            raise PanelError("Panel tidak merespons dengan benar. Silakan coba lagi.") from e
        if isinstance(data, dict) and data.get("rcode") is not None:
            code = str(data.get("rcode"))
            if code not in {"00", "0"}:
                msg = str(data.get("message") or data.get("msg") or "").strip()
                if not msg or msg.startswith("{") or "rcode" in msg.lower():
                    msg = "Permintaan ditolak oleh panel."
                raise PanelError(msg, data)
        return data

    def _resolve_device_id(self) -> str:
        if self._device_id:
            return self._device_id
        try:
            r = self._http.get("https://www.cloudflare.com/cdn-cgi/trace", timeout=10.0)
            for line in r.text.splitlines():
                if line.startswith("ip="):
                    self._device_id = line.split("=", 1)[1].strip()
                    break
        except Exception as e:
            log.debug("cloudflare ip failed: %s", e)
        if not self._device_id:
            self._device_id = "127.0.0.1"
        return self._device_id

    def _set_session(self, state: str, message: str) -> None:
        self.session_state = {"state": state, "message": message}
        cb = getattr(self, "on_session", None)
        if callable(cb):
            try:
                cb(dict(self.session_state))
            except Exception:
                log.debug("gg session notify failed", exc_info=True)

    def login(self, max_attempts: int = 8) -> str:
        last_err = "login gagal"
        self.session_state = getattr(self, "session_state", {"state": "unknown", "message": ""})
        self._set_session("logged_out", "Session panel putus, login ulang…")
        device_id = self._resolve_device_id()
        for i in range(1, max_attempts + 1):
            self.token = None
            try:
                self._http.cookies.clear()
            except Exception:
                pass
            r = self._http.get("/", headers={"Accept": "text/html"})
            cap_url = _captcha_src_from_html(r.text, self.base)
            if not cap_url:
                try:
                    self._http.cookies.clear()
                except Exception:
                    pass
                r = self._http.get(
                    "/",
                    headers={"Accept": "text/html"},
                    follow_redirects=False,
                )
                if r.status_code in (301, 302, 303, 307, 308):
                    try:
                        self._http.cookies.clear()
                    except Exception:
                        pass
                    r2 = self._http.get("/login", headers={"Accept": "text/html"})
                    if _captcha_src_from_html(r2.text, self.base):
                        r = r2
                    else:
                        r = self._http.get("/", headers={"Accept": "text/html"})
                elif "insert_captcha" not in (r.text or "").lower():
                    r = self._http.get("/login", headers={"Accept": "text/html"})
            csrf = _csrf_from_html(r.text)
            if not csrf:
                last_err = "csrf token tidak ditemukan di halaman login"
                continue
            self._csrf = csrf
            cap_url = _captcha_src_from_html(r.text, self.base)
            if not cap_url:
                last_err = "captcha image tidak ditemukan"
                continue
            img = self._http.get(cap_url, headers={"Accept": "image/*,*/*", "Referer": f"{self.base}/"})
            if img.status_code >= 400 or not img.content:
                last_err = f"gagal unduh captcha HTTP {img.status_code}"
                continue
            verify = re.sub(r"\D", "", solve_captcha_bytes(img.content) or "")
            if len(verify) < 3:
                last_err = f"OCR captcha lemah ({verify!r})"
                log.warning("ggengine captcha attempt %s ocr=%r", i, verify)
                continue
            try:
                res = self._http.post(
                    "/loggssi",
                    json={
                        "username": self.s.panel_username,
                        "password": self.s.panel_password,
                        "device_id": device_id,
                        "captcha": verify,
                    },
                    headers=self._headers(),
                )
                data = res.json()
            except Exception as e:
                last_err = f"login request error: {e}"
                continue

            if str(data.get("rcode")) == "01":
                last_err = str(data.get("message") or "login ditolak")
                log.warning("ggengine login attempt %s: %s (captcha=%s)", i, last_err, verify)
                continue
            if str(data.get("rcode")) not in ("00", "0"):
                last_err = str(data.get("message") or data)
                continue

            payload = data.get("data") or {}
            if str(payload.get("blocked")) == "1":
                raise PanelError("Akun panel diblokir", data)

            session_body = {
                **payload,
                "data_menu": data.get("data_menu"),
                "data_special": data.get("data_special"),
            }
            save = self._http.post(
                "/saveSession",
                data=session_body,
                headers={
                    "X-CSRF-TOKEN": self._csrf or "",
                    "X-Requested-With": "XMLHttpRequest",
                    "Accept": "application/json",
                    "Origin": self.base,
                    "Referer": f"{self.base}/",
                },
            )
            try:
                save_json = save.json()
            except Exception:
                save_json = {}
            if save.status_code >= 400 or (
                isinstance(save_json, dict)
                and save_json.get("status") not in (None, 200, "200", "success")
                and str(save_json.get("message", "")).lower() not in ("success", "")
            ):
                last_err = f"saveSession gagal: HTTP {save.status_code} {save.text[:200]}"
                log.warning("ggengine saveSession attempt %s: %s", i, last_err)
                continue

            self.token = str(payload.get("session_token") or "session")
            self.user_info = {
                "username": payload.get("username") or self.s.panel_username,
                "account_type": "ggengine",
                "branch_id": payload.get("branch_id"),
                "name": payload.get("name"),
            }
            self._refresh_csrf("/dashboard")
            log.info(
                "ggengine login OK as %s (device=%s)",
                self.user_info.get("username"),
                device_id,
            )
            self._set_session("ok", "Session panel aktif")
            return self.token
        self._set_session("error", last_err)
        raise PanelError(last_err)

    def _kind_of(self, row: dict) -> str | None:
        tt = str(row.get("transaction_type") or "")
        if tt in DEPOSIT_TYPES:
            return "deposit"
        if tt in WITHDRAW_TYPES:
            return "withdraw"
        fm = str(row.get("fund_method") or "").lower()
        if "deposit" in fm or "credit" in fm:
            return "deposit"
        if "withdraw" in fm or "debit" in fm:
            return "withdraw"
        return None

    @staticmethod
    def _is_qris(row: dict) -> bool:
        blob = " ".join(
            str(row.get(k) or "")
            for k in (
                "fund_method",
                "account_admin",
                "account_user",
                "payment_method",
                "bank_name",
                "notes",
                "reference",
                "promo_name",
            )
        ).lower()
        if "qris" in blob:
            return True
        faq = str(row.get("flag_approve_qris") or "").strip()
        return faq in {"0", "1", "2", "3"}

    def _normalize(self, row: dict) -> dict[str, Any]:
        txid = str(row.get("txid") or "")
        username = str(row.get("username") or "")
        user_acc = _parse_account(str(row.get("account_user") or ""))
        admin_acc = _parse_account(str(row.get("account_admin") or ""))
        kind = self._kind_of(row) or "deposit"
        dest = user_acc if kind == "withdraw" else admin_acc
        src = admin_acc if kind == "withdraw" else user_acc
        is_qris = self._is_qris(row)
        out = {
            "id": txid,
            "member_account_id": username or txid,
            "username": username,
            "amount": str(row.get("amount") or "0").replace(".", "").replace(",", ""),
            "amount_display": row.get("amount"),
            "status": "pending" if str(row.get("flag_approve")) == "0" else str(row.get("flag_approve")),
            "requested_at": row.get("datetime") or "",
            "destination_bank_account": dest,
            "from_bank_account": src,
            "bank": {"code": dest.get("bank_code"), "name": dest.get("bank_code")},
            "transaction_type": row.get("transaction_type"),
            "fund_method": row.get("fund_method"),
            "gameplayid": row.get("gameplayid"),
            "gameplaynum": row.get("gameplaynum"),
            "promo_id": row.get("promo_id"),
            "promo_type": row.get("promo_type"),
            "branch_id": row.get("branch_id"),
            "phonenumber": row.get("phonenumber") or "",
            "id_tier": row.get("id_tier"),
            "notes": row.get("notes"),
            "is_qris": is_qris,
            "needs_action": (kind == "withdraw") or (not is_qris),
            "flag_approve": row.get("flag_approve"),
            "flag_approve_qris": row.get("flag_approve_qris"),
            "qr_status": row.get("qr_status"),
            "approved_by": row.get("approved_by"),
            "_kind": kind,
            "_raw": row,
            "_vendor": "ggengine",
        }
        if txid:
            self._by_txid[txid] = out
        return out

    def list_pending_withdraw(self) -> list[dict]:
        data = self._post(
            "/getInstantTransaction",
            {"transaction_type": "0", "fund_method": ["0"]},
        )
        rows = list((data or {}).get("data") or [])
        out: list[dict] = []
        for row in rows:
            if str(row.get("flag_approve")) != "0":
                continue
            if self._kind_of(row) != "withdraw":
                continue
            out.append(self._normalize(row))
        return out

    def status_label(self, row: dict | None) -> str:
        if not row:
            return "STATUS TIDAK DIKETAHUI"
        flag = str(
            (row.get("_raw") or {}).get("flag_approve")
            or row.get("flag_approve")
            or row.get("status")
            or ""
        )
        if flag == "1":
            return "APPROVE ✅"
        if flag in {"2", "3", "rejected", "reject"}:
            return "REJECT ❌"
        return "PENDING 🟡"

    def _pick_wd_bank(self, id_tier: str, *, method: str = "bank") -> dict[str, str]:
        data = self._post(
            "/getDataBankSingle",
            {"transaction_type": "3", "id_tier": ""},
        )
        banks = list((data or {}).get("data") or [])

        def _is_qris_bank(b: dict) -> bool:
            blob = f"{b.get('payment_method') or ''} {b.get('bank_name') or ''}".lower()
            return "qris" in blob

        want_qris = str(method or "bank").lower() in {
            "qris",
            "wd_qris",
            "auto",
            "approve_qris",
            "approve_auto_withdraw",
        }
        matched = [b for b in banks if str(b.get("id_wallet_admin") or "") == str(id_tier or "")]
        pool = [b for b in matched if _is_qris_bank(b)] if want_qris else [b for b in matched if not _is_qris_bank(b)]
        if not pool:
            pool = [b for b in banks if _is_qris_bank(b)] if want_qris else [b for b in banks if not _is_qris_bank(b)]
        pick = (pool or matched or banks or [None])[0]
        if not pick:
            return {}
        return {
            "id_wallet_admin": str(pick.get("id_wallet") or pick.get("id_wallet_admin") or ""),
            "type_wallet_admin": str(pick.get("type_wallet") or ""),
            "admin_bank_type": str(pick.get("bank_name") or ""),
            "admin_account_number": str(pick.get("account_number") or ""),
            "admin_account_name": str(pick.get("account_name") or ""),
            "id_vendor": str(pick.get("id_vendor") or ""),
            "payment_method": str(pick.get("payment_method") or ""),
        }

    def process_action(
        self,
        request_id: str,
        action: str,
        *,
        reason: str = "",
        member_account_id: str = "",
    ) -> dict:
        txid = str(request_id)
        act = str(action or "").strip().lower()
        is_approve = act in {"approve", "1", "approve_qris", "approve_wd_qris", "approve_auto_withdraw"}
        is_reject = act in {"reject", "2", "cancel"}
        if not (is_approve or is_reject):
            raise PanelError(f"Aksi tidak dikenal: {action}")

        row = self._by_txid.get(txid)
        if not row:
            self.list_pending_withdraw()
            row = self._by_txid.get(txid)
        if not row:
            raise PanelError(f"TXID {txid} tidak ada di pending withdraw")

        raw = row.get("_raw") or {}
        flag = "1" if is_approve else "2"
        notes = reason or ("Ditolak via AutoWD" if flag == "2" else (raw.get("notes") or "-"))
        bank: dict[str, str] = {}
        tt = str(raw.get("transaction_type") or "")
        if flag == "1" and tt in WITHDRAW_TYPES:
            prefer = (
                "qris"
                if act in {"approve_qris", "approve_auto_withdraw", "approve_wd_qris"}
                else "bank"
            )
            bank = self._pick_wd_bank(str(raw.get("id_tier") or ""), method=prefer)
            if not bank.get("id_wallet_admin"):
                raise PanelError(
                    f"Wallet WD {'QRIS' if prefer == 'qris' else 'manual'} tidak tersedia di panel"
                )

        item = {
            "username": raw.get("username") or row.get("username") or member_account_id,
            "amount": raw.get("amount") or row.get("amount_display") or row.get("amount"),
            "promo_id": str(raw.get("promo_id") or "0"),
            "promo_type": str(raw.get("promo_type") or "0"),
            "txid": txid,
            "flag": flag,
            "transaction_type": str(raw.get("transaction_type") or ""),
            "gameplayid": raw.get("gameplayid") or "",
            "gameplaynum": str(raw.get("gameplaynum") or ""),
            "device_id": self._resolve_device_id(),
            "notes": notes,
            "id_wallet_admin": bank.get("id_wallet_admin", ""),
            "type_wallet_admin": bank.get("type_wallet_admin", ""),
            "admin_bank_type": bank.get("admin_bank_type", ""),
            "admin_account_number": bank.get("admin_account_number", ""),
            "admin_account_name": bank.get("admin_account_name", ""),
            "id_vendor": bank.get("id_vendor", ""),
            "is_revert": 1,
        }

        res = self._post("/confirmInstantTransaction", {"data": [item]})
        if isinstance(res, list):
            for v in res:
                if str(v.get("rcode")) != "00":
                    raise PanelError(str(v.get("message") or "confirm gagal"), v)
        elif isinstance(res, dict) and res.get("rcode") is not None and str(res.get("rcode")) not in ("00", "0"):
            raise PanelError(str(res.get("message") or "confirm gagal"), res)

        label = "APPROVE ✅" if is_approve else "REJECT ❌"
        out = {
            **row,
            "status": flag,
            "flag_approve": flag,
            "_action_label": label,
            "_confirm": res,
        }
        self._by_txid.pop(txid, None)
        return out
