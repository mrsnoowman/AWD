from __future__ import annotations

import hashlib
import json
import re
import secrets
import sqlite3
import string
import time
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator
from urllib.parse import urlparse

# reveal_awd_paid() dipanggil tiap poll portal (~8s). Throttle agar tidak
# scan webhook+UPDATE berulang saat tidak ada perubahan bermakna.
_REVEAL_TTL_SEC = 30.0
_reveal_at: dict[str, float] = {}


def utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def _id_amount(raw: str) -> int | None:
    digits = re.sub(r"\D", "", raw or "")
    return int(digits) if digits else None


def _ticket_amounts(message: str) -> tuple[int | None, int | None]:
    """Ambil nominal & saldo akhir dari teks webhook tiket.

    Format bisa titik (5.000.516) atau koma (5,000,265). Parser lama
    hanya menerima titik, jadi nominal koma terpotong jadi Rp 5 / Rp 6.
    """
    added = None
    saldo_after = None
    added_m = re.search(r"ditambahkan\s+Rp\.?\s*([\d.,]+)", message or "", re.I)
    if added_m:
        added = _id_amount(added_m.group(1))
    after_m = re.search(r"=\s*([\d.,]+)", message or "")
    if after_m:
        saldo_after = _id_amount(after_m.group(1))
    return added, saldo_after


_PP_FAIL_STATUSES = {40, 43, 45, 46, 47, 50, 52, 55}
_MANUAL_CREDIT_NOTE = "Saldo masuk (TF manual)."


def _deposit_status_int(status: Any) -> int | None:
    if status is None:
        return None
    text = str(status).strip()
    if not text or not text.lstrip("-").isdigit():
        return None
    try:
        return int(text)
    except (TypeError, ValueError):
        return None


def _deposit_is_credited(
    *,
    status: Any = None,
    message: str = "",
    saldo_after: Any = None,
) -> bool:
    msg = str(message or "")
    if saldo_after is not None and str(saldo_after).strip() != "":
        return True
    st = _deposit_status_int(status)
    if st == 20:
        return True
    if re.search(r"ditambahkan", msg, re.I):
        return True
    if re.search(r"saldo sudah masuk", msg, re.I):
        return True
    return False


def _deposit_is_failed(*, status: Any = None, message: str = "") -> bool:
    st = _deposit_status_int(status)
    if st in _PP_FAIL_STATUSES:
        return True
    msg = str(message or "")
    if re.search(r"kadaluarsa", msg, re.I) and not re.search(r"sebelum tiket kadaluarsa", msg, re.I):
        return True
    return False


def _deposit_is_waiting(
    *,
    status: Any = None,
    message: str = "",
    saldo_after: Any = None,
) -> bool:
    if _deposit_is_credited(status=status, message=message, saldo_after=saldo_after):
        return False
    if _deposit_is_failed(status=status, message=message):
        return False
    return True


def hash_secret(raw: str) -> str:
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def hash_eq(stored: str | None, raw: str) -> bool:
    have = str(stored or "")
    got = hash_secret(raw or "")
    if len(have) != len(got):
        return False
    return secrets.compare_digest(have, got)


def new_id(prefix: str, n: int = 10) -> str:
    alphabet = string.ascii_uppercase + string.digits
    body = "".join(secrets.choice(alphabet) for _ in range(n))
    return f"{prefix}-{body}"


def new_client_key() -> str:
    return f"awd_{secrets.token_urlsafe(32)}"


def new_portal_password(n: int = 12) -> str:
    alphabet = string.ascii_letters + string.digits
    return "".join(secrets.choice(alphabet) for _ in range(n))


def panel_host(url: str) -> str:
    raw = (url or "").strip()
    if not raw:
        return ""
    if "://" not in raw:
        raw = "https://" + raw
    return urlparse(raw).hostname or raw


def _wd_is_approved(status: str) -> bool:
    return str(status or "").strip().lower() in {"1", "approved", "approve", "ok"}


def _wd_is_rejected(status: str) -> bool:
    return str(status or "").strip().lower() in {"2", "3", "rejected", "reject"}


# UG txid alfanumerik (00WKT…); IDN tetap numerik. Jangan batasi group-2 ke \d+ saja.
_AWD_REF = re.compile(r"^AWD-([A-Za-z0-9]{4,8})-([A-Za-z0-9]+)$")


_GENERIC_TF_ERROR = (
    "sudah pernah dicoba",
    "masih dicek",
    "tidak ada di antrian",
)


def _explain_tf_error(raw: str) -> str:
    """Ubah pesan gagal transfer menjadi kalimat yang bisa dibaca operator."""
    text = re.sub(r"\s+", " ", str(raw or "")).strip()
    if not text:
        return ""
    low = text.lower()
    if "nomor tujuan salah" in low or "tujuan salah" in low:
        return "Nomor tujuan salah. Cek rekening atau e-wallet."
    if "tidak valid" in low and "rekening" in low:
        return "Nomor tujuan tidak valid."
    if "nomor rekening tujuan kosong" in low:
        return "Nomor rekening tujuan kosong."
    if "saldo" in low and ("kurang" in low or "tidak cukup" in low):
        return "Saldo transfer tidak cukup."
    if "belum dihubungkan" in low:
        return "Akun saldo toko belum dihubungkan."
    if "pin" in low and "password" in low:
        return "PIN atau password akun saldo belum diisi."
    if "tf sukses" in low and ("process denied" in low or "double confirm" in low or "menolak confirm" in low):
        return "Transfer sudah sukses. Panel menolak confirm (Need Double Confirm) — selesaiin manual di panel, jangan approve ulang."
    if "process denied" in low or "need double confirm" in low or "double-confirm" in low:
        return "Panel menolak confirm (Process denied / Need Double Confirm). Pakai akun yang punya hak, jangan approve ulang jika uang sudah terkirim."
    if "timeout menunggu hasil" in low:
        return "Transfer masih dicek. Tunggu hasilnya, jangan approve ulang."
    if "timed out" in low or "timeout" in low or "read operation" in low:
        return "Koneksi ke panel timeout. Cek status di panel; jangan approve ulang jika uang sudah terkirim."
    if "tidak ditemukan di pending" in low:
        return "Transaksi sudah tidak ada di antrian panel. Kemungkinan sudah diproses."
    if "masih pending di panel" in low or "cek hak" in low:
        return "Panel menolak approve. Cek hak operator / double-confirm di panel."
    if "sudah terpakai" in low or "(46)" in low or "status=46" in low:
        return "Transfer ini sudah pernah dicoba dan gagal. Approve ulang tidak mengirim lagi."
    cleaned = re.sub(r"\d{6,}", lambda m: "…" + m.group(0)[-4:], text)
    cleaned = re.sub(r"(?i)\b(permatapay|danap|bcap|gopayp|mandirip|brip|bnip|seabankp)\b", "", cleaned)
    cleaned = re.sub(r"(?i)^saldo\s+", "", cleaned)
    cleaned = re.sub(r"(?i)\s*sal\s+[\d.].*$", "", cleaned)
    cleaned = re.sub(r"\s+", " ", cleaned).strip(" .:-")
    if cleaned.lower().startswith("gagal"):
        cleaned = cleaned[5:].strip(" .")
    return (cleaned or "Transfer gagal.")[:180]


def _best_tf_error(errors: list[str]) -> str:
    explained = [_explain_tf_error(item) for item in errors if str(item or "").strip()]
    explained = [item for item in explained if item]
    if not explained:
        return ""
    for msg in explained:
        low = msg.lower()
        if not any(part in low for part in _GENERIC_TF_ERROR):
            return msg
    return explained[0]


def _resolve_handled_by(status: str, incoming: Any, existing: str = "") -> str:
    """auto/manual = diproses lewat panel AWD. panel = selesai di panel IDN, tidak masuk history."""
    via = str(incoming or "").strip().lower()
    prev = str(existing or "").strip().lower()
    if via not in {"auto", "manual", "panel"}:
        via = ""
    if via in {"auto", "manual"}:
        return via
    if prev in {"auto", "manual"}:
        return prev
    if via == "panel" or _wd_is_approved(status) or _wd_is_rejected(status):
        return "panel"
    return ""


def parse_chat_ids(raw: str | None) -> list[str]:
    out: list[str] = []
    seen: set[str] = set()
    for part in (raw or "").replace(";", ",").split(","):
        part = part.strip()
        if part and part.lstrip("-").isdigit() and part not in seen:
            seen.add(part)
            out.append(part)
    return out


class Store:
    def __init__(self, db_path: Path):
        self.db_path = Path(db_path)
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._init_schema()
        self._migrate_manual_deposit_credits()

    @contextmanager
    def connect(self) -> Iterator[sqlite3.Connection]:
        con = sqlite3.connect(self.db_path)
        con.row_factory = sqlite3.Row
        con.execute("PRAGMA foreign_keys = ON")
        try:
            yield con
            con.commit()
        except Exception:
            con.rollback()
            raise
        finally:
            con.close()

    def _init_schema(self) -> None:
        with self.connect() as con:
            con.executescript(
                """
                CREATE TABLE IF NOT EXISTS bots (
                  id TEXT PRIMARY KEY,
                  name TEXT NOT NULL,
                  telegram_token TEXT NOT NULL,
                  telegram_username TEXT DEFAULT '',
                  notes TEXT DEFAULT '',
                  active INTEGER NOT NULL DEFAULT 1,
                  created_at TEXT NOT NULL,
                  updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS clients (
                  id TEXT PRIMARY KEY,
                  name TEXT NOT NULL,
                  notes TEXT DEFAULT '',
                  client_key_hash TEXT NOT NULL,
                  bot_id TEXT,
                  panel_login_url TEXT DEFAULT '',
                  panel_username TEXT DEFAULT '',
                  panel_password TEXT DEFAULT '',
                  panel_api_base TEXT DEFAULT '',
                  panel_notes TEXT DEFAULT '',
                  telegram_chat_ids TEXT DEFAULT '',
                  poll_interval_sec REAL NOT NULL DEFAULT 8,
                  device_name TEXT DEFAULT 'auto-wd-worker',
                  portal_username TEXT UNIQUE,
                  portal_password_hash TEXT,
                  portal_password_plain TEXT DEFAULT '',
                  active INTEGER NOT NULL DEFAULT 1,
                  expires_at TEXT,
                  last_seen_at TEXT,
                  last_device TEXT,
                  created_at TEXT NOT NULL,
                  updated_at TEXT NOT NULL,
                  FOREIGN KEY(bot_id) REFERENCES bots(id)
                );

                CREATE TABLE IF NOT EXISTS withdrawals (
                  id INTEGER PRIMARY KEY AUTOINCREMENT,
                  client_id TEXT NOT NULL,
                  txid TEXT NOT NULL,
                  username TEXT DEFAULT '',
                  amount TEXT DEFAULT '0',
                  status TEXT DEFAULT 'pending',
                  fund_method TEXT DEFAULT '',
                  bank_code TEXT DEFAULT '',
                  account_number TEXT DEFAULT '',
                  account_name TEXT DEFAULT '',
                  requested_at TEXT DEFAULT '',
                  raw_json TEXT DEFAULT '{}',
                  first_seen_at TEXT NOT NULL,
                  updated_at TEXT NOT NULL,
                  UNIQUE(client_id, txid),
                  FOREIGN KEY(client_id) REFERENCES clients(id)
                );

                CREATE INDEX IF NOT EXISTS idx_wd_client ON withdrawals(client_id, updated_at DESC);
                CREATE INDEX IF NOT EXISTS idx_clients_portal ON clients(portal_username);

                CREATE TABLE IF NOT EXISTS portal_actions (
                  id INTEGER PRIMARY KEY AUTOINCREMENT,
                  client_id TEXT NOT NULL,
                  txid TEXT NOT NULL,
                  action TEXT NOT NULL,
                  reason TEXT DEFAULT '',
                  status TEXT NOT NULL DEFAULT 'queued',
                  error TEXT DEFAULT '',
                  source TEXT DEFAULT 'portal',
                  created_at TEXT NOT NULL,
                  updated_at TEXT NOT NULL,
                  FOREIGN KEY(client_id) REFERENCES clients(id)
                );
                CREATE INDEX IF NOT EXISTS idx_actions_client ON portal_actions(client_id, status, id);

                CREATE TABLE IF NOT EXISTS permatapay_webhooks (
                  id INTEGER PRIMARY KEY AUTOINCREMENT,
                  event TEXT DEFAULT '',
                  refid TEXT DEFAULT '',
                  trxid TEXT DEFAULT '',
                  member_id TEXT DEFAULT '',
                  status INTEGER,
                  status_desc TEXT DEFAULT '',
                  price TEXT DEFAULT '',
                  sn TEXT DEFAULT '',
                  message TEXT DEFAULT '',
                  signature_ok INTEGER NOT NULL DEFAULT 1,
                  raw_json TEXT DEFAULT '{}',
                  created_at TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_pp_wh_created ON permatapay_webhooks(created_at DESC);
                CREATE INDEX IF NOT EXISTS idx_pp_wh_ref ON permatapay_webhooks(refid);

                CREATE TABLE IF NOT EXISTS pp_deposits (
                  id INTEGER PRIMARY KEY AUTOINCREMENT,
                  client_id TEXT NOT NULL,
                  refid TEXT NOT NULL,
                  amount INTEGER,
                  status INTEGER,
                  status_desc TEXT DEFAULT '',
                  message TEXT DEFAULT '',
                  saldo_after INTEGER,
                  created_at TEXT NOT NULL,
                  updated_at TEXT NOT NULL,
                  UNIQUE(client_id, refid)
                );
                CREATE INDEX IF NOT EXISTS idx_pp_dep_client ON pp_deposits(client_id, id DESC);

                CREATE TABLE IF NOT EXISTS portal_sessions (
                  token TEXT PRIMARY KEY,
                  client_id TEXT NOT NULL,
                  created_at TEXT NOT NULL,
                  last_seen_at TEXT NOT NULL,
                  FOREIGN KEY(client_id) REFERENCES clients(id)
                );
                CREATE INDEX IF NOT EXISTS idx_portal_sessions_client ON portal_sessions(client_id);
                CREATE INDEX IF NOT EXISTS idx_portal_sessions_seen ON portal_sessions(last_seen_at);

                CREATE TABLE IF NOT EXISTS app_meta (
                  key TEXT PRIMARY KEY,
                  value TEXT NOT NULL DEFAULT '',
                  updated_at TEXT NOT NULL
                );
                """
            )
            # migrations for existing DBs
            for col, ddl in (
                ("auto_wd_enabled", "INTEGER NOT NULL DEFAULT 0"),
                ("auto_wd_min", "INTEGER NOT NULL DEFAULT 0"),
                ("auto_wd_max", "INTEGER NOT NULL DEFAULT 0"),
                ("fee_payer", "TEXT NOT NULL DEFAULT 'store'"),
                ("pp_username", "TEXT DEFAULT ''"),
                ("pp_apikey", "TEXT DEFAULT ''"),
                ("pp_member_id", "TEXT DEFAULT ''"),
                ("pp_pin", "TEXT DEFAULT ''"),
                ("pp_password", "TEXT DEFAULT ''"),
                ("panel_vendor", "TEXT DEFAULT ''"),
                ("panel_session", "TEXT DEFAULT ''"),
                ("panel_session_msg", "TEXT DEFAULT ''"),
                ("panel_session_at", "TEXT"),
                ("panel_challenge", "TEXT DEFAULT ''"),
                ("panel_challenge_kind", "TEXT DEFAULT ''"),
            ):
                try:
                    con.execute(f"ALTER TABLE clients ADD COLUMN {col} {ddl}")
                except sqlite3.OperationalError:
                    pass
            try:
                con.execute(
                    "ALTER TABLE withdrawals ADD COLUMN approved_by TEXT NOT NULL DEFAULT ''"
                )
            except sqlite3.OperationalError:
                pass
            try:
                con.execute(
                    "ALTER TABLE withdrawals ADD COLUMN panel_pos INTEGER NOT NULL DEFAULT 0"
                )
            except sqlite3.OperationalError:
                pass
            con.execute(
                """UPDATE clients SET panel_vendor='idn'
                   WHERE COALESCE(panel_vendor,'')=''
                     AND (
                       lower(panel_login_url) LIKE '%idnpaito%'
                       OR lower(panel_login_url) LIKE '%agwl%'
                       OR lower(panel_login_url) LIKE '%monaco%'
                     )"""
            )
            con.execute(
                """UPDATE clients SET panel_vendor='ggengine'
                   WHERE COALESCE(panel_vendor,'')=''
                     AND (
                       lower(panel_login_url) LIKE '%ggengine%'
                       OR lower(panel_login_url) LIKE '%bo-ggengine%'
                       OR lower(panel_login_url) LIKE '%globalgaming%'
                     )"""
            )
            con.execute(
                """UPDATE clients SET panel_vendor='ug'
                   WHERE COALESCE(panel_vendor,'')=''
                     AND (
                       lower(panel_login_url) LIKE '%ugadmin%'
                       OR lower(panel_login_url) LIKE '%ultimategaming%'
                     )"""
            )
            # Hanya label 'panel' untuk yang benar-benar tanpa jejak AWD.
            # Jangan timpa 'manual'/'auto' — termasuk auto-reject setelah TF gagal
            # (aksi approve berstatus failed, bukan reject done).
            con.execute(
                """UPDATE withdrawals SET approved_by='panel'
                   WHERE txid LIKE 'alert:%'
                      OR (
                        COALESCE(approved_by,'') = ''
                        AND lower(status) IN ('1','approved','approve','2','3','rejected','reject')
                        AND NOT EXISTS (
                          SELECT 1 FROM portal_actions a
                          WHERE a.client_id = withdrawals.client_id
                            AND a.txid = withdrawals.txid
                            AND a.source = 'portal'
                        )
                      )"""
            )
            # Pulihkan reject/approve AWD yang sempat tertimpa jadi 'panel'.
            # Hanya aksi 'done' — approve failed lalu selesai di panel IDN bukan "Approve manual" AWD.
            con.execute(
                """UPDATE withdrawals SET approved_by='manual'
                   WHERE approved_by='panel'
                     AND lower(status) IN ('1','approved','approve','2','3','rejected','reject')
                     AND EXISTS (
                       SELECT 1 FROM portal_actions a
                       WHERE a.client_id = withdrawals.client_id
                         AND a.txid = withdrawals.txid
                         AND a.source = 'portal'
                         AND a.action IN ('approve','reject')
                         AND a.status='done'
                     )"""
            )
            # Koreksi data lama: sempat ditandai manual hanya karena approve gagal.
            con.execute(
                """UPDATE withdrawals SET approved_by='panel'
                   WHERE approved_by='manual'
                     AND lower(status) IN ('1','approved','approve','2','3','rejected','reject')
                     AND NOT EXISTS (
                       SELECT 1 FROM portal_actions a
                       WHERE a.client_id = withdrawals.client_id
                         AND a.txid = withdrawals.txid
                         AND a.source = 'portal'
                         AND a.action IN ('approve','reject')
                         AND a.status='done'
                     )"""
            )
            con.execute(
                "CREATE INDEX IF NOT EXISTS idx_wd_client_status ON withdrawals(client_id, status)"
            )
            con.execute(
                "CREATE INDEX IF NOT EXISTS idx_actions_client_txid ON portal_actions(client_id, txid, id DESC)"
            )
            con.execute(
                "CREATE INDEX IF NOT EXISTS idx_pp_wh_member_status ON permatapay_webhooks(member_id, status)"
            )

    def _get_meta(self, key: str) -> str:
        with self.connect() as con:
            row = con.execute("SELECT value FROM app_meta WHERE key=?", (key,)).fetchone()
        return str(row["value"]) if row else ""

    def _set_meta(self, key: str, value: str) -> None:
        now = utc_now()
        with self.connect() as con:
            con.execute(
                """INSERT INTO app_meta(key, value, updated_at) VALUES (?,?,?)
                   ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at""",
                (key, value, now),
            )

    def _migrate_manual_deposit_credits(self) -> None:
        """Satu kali: tiket menunggu TF (gangguan PermataPay / TF manual) → saldo sudah masuk."""
        flag = "pp_deposits_manual_settle_v1"
        if self._get_meta(flag) == "1":
            return
        self.settle_waiting_pp_deposits()
        self._set_meta(flag, "1")

    # ── bots ──────────────────────────────────────────────────
    def list_bots(self) -> list[dict[str, Any]]:
        with self.connect() as con:
            rows = con.execute("SELECT * FROM bots ORDER BY created_at DESC").fetchall()
        return [self._bot_public(dict(r)) for r in rows]

    def get_bot(self, bot_id: str) -> dict[str, Any] | None:
        with self.connect() as con:
            row = con.execute("SELECT * FROM bots WHERE id=?", (bot_id,)).fetchone()
        return self._bot_public(dict(row)) if row else None

    def create_bot(self, *, name: str, telegram_token: str, telegram_username: str = "", notes: str = "") -> dict:
        now = utc_now()
        bot_id = new_id("BOT")
        with self.connect() as con:
            con.execute(
                """INSERT INTO bots (id,name,telegram_token,telegram_username,notes,active,created_at,updated_at)
                   VALUES (?,?,?,?,?,1,?,?)""",
                (bot_id, name.strip(), telegram_token.strip(), telegram_username.strip().lstrip("@"), notes, now, now),
            )
        return self.get_bot(bot_id)  # type: ignore

    def update_bot(self, bot_id: str, **fields: Any) -> dict | None:
        allowed = {"name", "telegram_token", "telegram_username", "notes", "active"}
        patch = {k: v for k, v in fields.items() if k in allowed and v is not None}
        if "telegram_username" in patch:
            patch["telegram_username"] = str(patch["telegram_username"]).lstrip("@")
        if not patch:
            return self.get_bot(bot_id)
        cols = ", ".join(f"{k}=?" for k in patch)
        vals = list(patch.values()) + [utc_now(), bot_id]
        with self.connect() as con:
            con.execute(f"UPDATE bots SET {cols}, updated_at=? WHERE id=?", vals)
        return self.get_bot(bot_id)

    def delete_bot(self, bot_id: str) -> bool:
        with self.connect() as con:
            used = con.execute("SELECT COUNT(1) FROM clients WHERE bot_id=?", (bot_id,)).fetchone()[0]
            if used:
                raise ValueError("Bot masih dipakai toko")
            cur = con.execute("DELETE FROM bots WHERE id=?", (bot_id,))
            return cur.rowcount > 0

    def _bot_public(self, row: dict) -> dict:
        token = row.get("telegram_token") or ""
        return {
            **row,
            "active": bool(row.get("active")),
            "telegram_token_masked": (token[:8] + "…" + token[-4:]) if len(token) > 14 else "***",
        }

    # ── clients / toko ────────────────────────────────────────
    def list_clients(self) -> list[dict[str, Any]]:
        with self.connect() as con:
            rows = con.execute("SELECT * FROM clients ORDER BY created_at DESC").fetchall()
        return [self._client_public(dict(r), include_secret=False) for r in rows]

    def get_client(self, client_id: str, *, include_secret: bool = False) -> dict | None:
        with self.connect() as con:
            row = con.execute("SELECT * FROM clients WHERE id=?", (client_id,)).fetchone()
        return self._client_public(dict(row), include_secret=include_secret) if row else None

    def create_client(
        self,
        *,
        name: str,
        bot_id: str | None = None,
        notes: str = "",
        panel_login_url: str = "",
        panel_username: str = "",
        panel_password: str = "",
        panel_api_base: str = "",
        panel_notes: str = "",
        panel_vendor: str = "",
        telegram_chat_ids: str = "",
        poll_interval_sec: float = 8,
        device_name: str = "auto-wd-worker",
        expires_at: str | None = None,
        portal_username: str | None = None,
    ) -> dict:
        now = utc_now()
        client_id = new_id("AWD")
        raw_key = new_client_key()
        if not (bot_id or "").strip():
            bot_id = None
        portal_user = (portal_username or "").strip() or self._suggest_portal_user(name)
        portal_pass = new_portal_password()
        with self.connect() as con:
            # pastikan portal username unik
            base = portal_user
            n = 1
            while con.execute("SELECT 1 FROM clients WHERE portal_username=?", (portal_user,)).fetchone():
                n += 1
                portal_user = f"{base}{n}"
            con.execute(
                """INSERT INTO clients (
                    id,name,notes,client_key_hash,bot_id,
                    panel_login_url,panel_username,panel_password,panel_api_base,panel_notes,panel_vendor,
                    telegram_chat_ids,poll_interval_sec,device_name,
                    portal_username,portal_password_hash,portal_password_plain,
                    active,expires_at,created_at,updated_at
                ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,?,?,?)""",
                (
                    client_id,
                    name.strip(),
                    notes,
                    hash_secret(raw_key),
                    bot_id,
                    panel_login_url.strip(),
                    panel_username.strip(),
                    panel_password,
                    panel_api_base.strip(),
                    panel_notes,
                    (panel_vendor or "").strip().lower(),
                    ",".join(parse_chat_ids(telegram_chat_ids)),
                    float(poll_interval_sec or 8),
                    device_name or "auto-wd-worker",
                    portal_user,
                    hash_secret(portal_pass),
                    portal_pass,
                    expires_at,
                    now,
                    now,
                ),
            )
        out = self.get_client(client_id, include_secret=True) or {}
        out["client_key"] = raw_key
        out["portal_password"] = portal_pass
        return out

    def update_client(self, client_id: str, **fields: Any) -> dict | None:
        allowed = {
            "name",
            "notes",
            "bot_id",
            "panel_login_url",
            "panel_username",
            "panel_password",
            "panel_api_base",
            "panel_notes",
            "panel_vendor",
            "telegram_chat_ids",
            "poll_interval_sec",
            "device_name",
            "active",
            "expires_at",
            "portal_username",
        }
        patch = {}
        for k, v in fields.items():
            if k not in allowed:
                continue
            if k == "bot_id":
                patch[k] = None if not str(v or "").strip() else v
                continue
            if v is None:
                continue
            patch[k] = v
        if "telegram_chat_ids" in patch:
            patch["telegram_chat_ids"] = ",".join(parse_chat_ids(str(patch["telegram_chat_ids"])))
        if "portal_username" in patch:
            patch["portal_username"] = str(patch["portal_username"]).strip().lower()
        if "panel_vendor" in patch:
            patch["panel_vendor"] = str(patch["panel_vendor"] or "").strip().lower()
        if not patch:
            return self.get_client(client_id, include_secret=True)
        cols = ", ".join(f"{k}=?" for k in patch)
        vals = list(patch.values()) + [utc_now(), client_id]
        with self.connect() as con:
            con.execute(f"UPDATE clients SET {cols}, updated_at=? WHERE id=?", vals)
        return self.get_client(client_id, include_secret=True)

    def reset_portal_password(self, client_id: str) -> dict | None:
        pwd = new_portal_password()
        with self.connect() as con:
            cur = con.execute(
                "UPDATE clients SET portal_password_hash=?, portal_password_plain=?, updated_at=? WHERE id=?",
                (hash_secret(pwd), pwd, utc_now(), client_id),
            )
            if cur.rowcount <= 0:
                return None
        out = self.get_client(client_id, include_secret=True) or {}
        out["portal_password"] = pwd
        return out

    def rotate_client_key(self, client_id: str) -> dict | None:
        raw = new_client_key()
        with self.connect() as con:
            cur = con.execute(
                "UPDATE clients SET client_key_hash=?, updated_at=? WHERE id=?",
                (hash_secret(raw), utc_now(), client_id),
            )
            if cur.rowcount <= 0:
                return None
        out = self.get_client(client_id, include_secret=True) or {}
        out["client_key"] = raw
        return out

    def delete_client(self, client_id: str) -> bool:
        with self.connect() as con:
            con.execute("DELETE FROM withdrawals WHERE client_id=?", (client_id,))
            con.execute("DELETE FROM portal_actions WHERE client_id=?", (client_id,))
            con.execute("DELETE FROM pp_deposits WHERE client_id=?", (client_id,))
            con.execute("DELETE FROM portal_sessions WHERE client_id=?", (client_id,))
            cur = con.execute("DELETE FROM clients WHERE id=?", (client_id,))
            return cur.rowcount > 0

    def set_panel_session(self, client_id: str, state: str, message: str = "") -> None:
        now = utc_now()
        with self.connect() as con:
            con.execute(
                """UPDATE clients
                   SET panel_session=?, panel_session_msg=?, panel_session_at=?, updated_at=?
                   WHERE id=?""",
                ((state or "")[:32], (message or "")[:240], now, now, client_id),
            )

    def set_panel_challenge(self, client_id: str, kind: str, code: str) -> None:
        kind = "otp" if (kind or "").strip().lower() == "otp" else "pin"
        digits = re.sub(r"\D", "", code or "")
        if kind == "otp" and len(digits) != 6:
            raise ValueError("OTP harus 6 digit")
        if kind == "pin" and not (4 <= len(digits) <= 8):
            raise ValueError("PIN harus 4–8 digit")
        now = utc_now()
        with self.connect() as con:
            if kind == "pin":
                row = con.execute(
                    "SELECT panel_notes FROM clients WHERE id=?",
                    (client_id,),
                ).fetchone()
                notes = (row["panel_notes"] if row else "") or ""
                if re.search(r"PIN\s*[:=]?\s*\d{4,8}", notes, re.I):
                    notes = re.sub(
                        r"PIN\s*[:=]?\s*\d{4,8}",
                        f"PIN {digits}",
                        notes,
                        count=1,
                        flags=re.I,
                    )
                else:
                    notes = (notes.rstrip() + f"\nPIN {digits}").strip()
                con.execute(
                    """UPDATE clients
                       SET panel_notes=?, panel_challenge=?, panel_challenge_kind=?, updated_at=?
                       WHERE id=?""",
                    (notes, digits, kind, now, client_id),
                )
            else:
                con.execute(
                    """UPDATE clients
                       SET panel_challenge=?, panel_challenge_kind=?, updated_at=?
                       WHERE id=?""",
                    (digits, kind, now, client_id),
                )

    def take_panel_challenge(self, client_id: str) -> dict | None:
        with self.connect() as con:
            row = con.execute(
                "SELECT panel_challenge, panel_challenge_kind FROM clients WHERE id=?",
                (client_id,),
            ).fetchone()
            if not row:
                return None
            code = (row["panel_challenge"] or "").strip()
            kind = (row["panel_challenge_kind"] or "").strip()
            if not code:
                return None
            con.execute(
                "UPDATE clients SET panel_challenge='', panel_challenge_kind='' WHERE id=?",
                (client_id,),
            )
        return {"kind": kind or "otp", "code": code}

    def touch_client(self, client_id: str, device_name: str | None = None) -> None:
        with self.connect() as con:
            if device_name:
                con.execute(
                    "UPDATE clients SET last_seen_at=?, last_device=?, updated_at=? WHERE id=?",
                    (utc_now(), device_name, utc_now(), client_id),
                )
            else:
                con.execute(
                    "UPDATE clients SET last_seen_at=?, updated_at=? WHERE id=?",
                    (utc_now(), utc_now(), client_id),
                )

    def validate_client(self, client_id: str, client_key: str) -> tuple[str | None, dict | None]:
        with self.connect() as con:
            row = con.execute("SELECT * FROM clients WHERE id=?", (client_id,)).fetchone()
        if not row:
            return "CLIENT_NOT_FOUND", None
        data = dict(row)
        if not data.get("active"):
            return "CLIENT_DISABLED", None
        exp = (data.get("expires_at") or "").strip()
        if exp and exp < utc_now()[:10]:
            return "CLIENT_EXPIRED", None
        if not hash_eq(data.get("client_key_hash"), client_key):
            return "INVALID_KEY", None
        # Telegram bot opsional — worker cukup panel credentials
        bot_row: dict[str, Any] = {
            "id": "",
            "name": "",
            "telegram_token": "",
            "telegram_username": "",
            "active": 0,
        }
        if data.get("bot_id"):
            with self.connect() as con:
                brow = con.execute("SELECT * FROM bots WHERE id=?", (data["bot_id"],)).fetchone()
            if brow and brow["active"] and (brow["telegram_token"] or "").strip():
                bot_row = dict(brow)
        return None, {"client": self._client_public(data, include_secret=True), "bot": bot_row}

    def portal_login(self, username: str, password: str) -> dict | None:
        user = (username or "").strip().lower()
        with self.connect() as con:
            row = con.execute(
                "SELECT * FROM clients WHERE lower(portal_username)=? AND active=1",
                (user,),
            ).fetchone()
        if not row:
            return None
        data = dict(row)
        if not hash_eq(data.get("portal_password_hash"), password or ""):
            return None
        return self._client_public(data, include_secret=False)

    def create_portal_session(self, client_id: str) -> str:
        token = secrets.token_urlsafe(32)
        now = utc_now()
        with self.connect() as con:
            con.execute(
                """INSERT INTO portal_sessions(token, client_id, created_at, last_seen_at)
                   VALUES (?,?,?,?)""",
                (token, client_id, now, now),
            )
        return token

    def resolve_portal_session(self, token: str) -> str | None:
        tok = (token or "").strip()
        if not tok:
            return None
        now = utc_now()
        with self.connect() as con:
            row = con.execute(
                """SELECT s.client_id
                   FROM portal_sessions s
                   JOIN clients c ON c.id = s.client_id
                   WHERE s.token=? AND c.active=1""",
                (tok,),
            ).fetchone()
            if not row:
                return None
            con.execute(
                "UPDATE portal_sessions SET last_seen_at=? WHERE token=?",
                (now, tok),
            )
            return str(row["client_id"])

    def delete_portal_session(self, token: str) -> None:
        tok = (token or "").strip()
        if not tok:
            return
        with self.connect() as con:
            con.execute("DELETE FROM portal_sessions WHERE token=?", (tok,))

    def prune_portal_sessions(self, *, keep_days: int = 30) -> int:
        from datetime import timedelta

        days = max(1, int(keep_days or 30))
        cutoff = (datetime.now(timezone.utc) - timedelta(days=days)).replace(microsecond=0).isoformat()
        with self.connect() as con:
            cur = con.execute(
                "DELETE FROM portal_sessions WHERE last_seen_at < ?",
                (cutoff,),
            )
            return int(cur.rowcount or 0)

    def _suggest_portal_user(self, name: str) -> str:
        base = "".join(ch.lower() for ch in (name or "toko") if ch.isalnum())[:16] or "toko"
        return base

    def _client_public(self, row: dict, *, include_secret: bool) -> dict:
        out = {
            "id": row["id"],
            "name": row["name"],
            "notes": row.get("notes") or "",
            "bot_id": row.get("bot_id"),
            "panel_login_url": row.get("panel_login_url") or "",
            "panel_host": panel_host(row.get("panel_login_url") or ""),
            "panel_username": row.get("panel_username") or "",
            "panel_api_base": row.get("panel_api_base") or "",
            "panel_notes": row.get("panel_notes") or "",
            "panel_vendor": (row.get("panel_vendor") or "").strip().lower(),
            "telegram_chat_ids": row.get("telegram_chat_ids") or "",
            "poll_interval_sec": row.get("poll_interval_sec") or 8,
            "device_name": row.get("device_name") or "",
            "portal_username": row.get("portal_username") or "",
            "auto_wd_enabled": bool(row.get("auto_wd_enabled")),
            "auto_wd_min": int(row.get("auto_wd_min") or 0),
            "auto_wd_max": int(row.get("auto_wd_max") or 0),
            "fee_payer": (row.get("fee_payer") or "store").strip().lower() or "store",
            "active": bool(row.get("active")),
            "expires_at": row.get("expires_at"),
            "last_seen_at": row.get("last_seen_at"),
            "last_device": row.get("last_device"),
            "panel_session": row.get("panel_session") or "",
            "panel_session_msg": row.get("panel_session_msg") or "",
            "panel_session_at": row.get("panel_session_at"),
            "panel_challenge_pending": bool((row.get("panel_challenge") or "").strip()),
            "created_at": row.get("created_at"),
            "updated_at": row.get("updated_at"),
        }
        if include_secret:
            out["panel_password"] = row.get("panel_password") or ""
            out["portal_password_plain"] = row.get("portal_password_plain") or ""
        return out

    def update_portal_settings(
        self,
        client_id: str,
        *,
        auto_wd_enabled: bool | None = None,
        auto_wd_min: int | None = None,
        auto_wd_max: int | None = None,
        fee_payer: str | None = None,
    ) -> dict | None:
        patch: dict[str, Any] = {}
        if fee_payer is not None:
            payer = (fee_payer or "store").strip().lower()
            if payer not in {"store", "member"}:
                raise ValueError("Fee option harus toko atau member")
            patch["fee_payer"] = payer
        if auto_wd_enabled is not None:
            patch["auto_wd_enabled"] = 1 if auto_wd_enabled else 0
        if auto_wd_min is not None:
            patch["auto_wd_min"] = max(0, int(auto_wd_min))
        if auto_wd_max is not None:
            patch["auto_wd_max"] = max(0, int(auto_wd_max))
        if not patch:
            return self.get_client(client_id)
        if "auto_wd_min" in patch or "auto_wd_max" in patch:
            row = self.get_client(client_id) or {}
            lo = int(patch.get("auto_wd_min", row.get("auto_wd_min") or 0))
            hi = int(patch.get("auto_wd_max", row.get("auto_wd_max") or 0))
            if hi and lo and hi < lo:
                raise ValueError("Nominal max harus ≥ min")
        cols = ", ".join(f"{k}=?" for k in patch)
        vals = list(patch.values()) + [utc_now(), client_id]
        with self.connect() as con:
            cur = con.execute(f"UPDATE clients SET {cols}, updated_at=? WHERE id=?", vals)
            if cur.rowcount <= 0:
                return None
        return self.get_client(client_id)

    def get_pp_secrets(self, client_id: str) -> dict[str, str] | None:
        with self.connect() as con:
            row = con.execute(
                "SELECT pp_username, pp_apikey, pp_member_id, pp_pin, pp_password FROM clients WHERE id=?",
                (client_id,),
            ).fetchone()
        if not row:
            return None
        data = dict(row)
        return {
            "username": (data.get("pp_username") or "").strip(),
            "apikey": (data.get("pp_apikey") or "").strip(),
            "member_id": (data.get("pp_member_id") or "").strip(),
            "pin": (data.get("pp_pin") or "").strip(),
            "password": (data.get("pp_password") or "").strip(),
        }

    def pp_account_public(self, client_id: str) -> dict[str, Any] | None:
        secrets = self.get_pp_secrets(client_id)
        if secrets is None:
            return None
        return {
            "configured": bool(secrets["username"] and secrets["apikey"] and secrets["member_id"]),
            "pin_ready": bool(secrets["pin"] and secrets["password"]),
            "username": secrets["username"],
            "member_id": secrets["member_id"],
        }

    def save_pp_account(
        self,
        client_id: str,
        *,
        username: str,
        apikey: str,
        member_id: str,
        pin: str,
        password: str,
    ) -> dict[str, Any] | None:
        current = self.get_pp_secrets(client_id)
        if current is None:
            return None
        username = (username or "").strip() or current["username"]
        member_id = (member_id or "").strip() or current["member_id"]
        apikey = (apikey or "").strip() or current["apikey"]
        pin = (pin or "").strip() or current["pin"]
        password = (password or "").strip() or current["password"]
        if not username or not apikey or not member_id:
            raise ValueError("Username, API key, dan Member ID wajib diisi")
        if not pin or not password:
            raise ValueError("PIN dan password akun saldo wajib diisi")
        now = utc_now()
        with self.connect() as con:
            con.execute(
                """UPDATE clients
                   SET pp_username=?, pp_apikey=?, pp_member_id=?, pp_pin=?, pp_password=?, updated_at=?
                   WHERE id=?""",
                (username, apikey, member_id, pin, password, now, client_id),
            )
        return self.pp_account_public(client_id)

    def list_pp_accounts(self) -> list[dict[str, Any]]:
        with self.connect() as con:
            rows = con.execute(
                """SELECT id, name, portal_username, active,
                          pp_username, pp_apikey, pp_member_id, pp_pin, pp_password
                   FROM clients ORDER BY name COLLATE NOCASE"""
            ).fetchall()
        items: list[dict[str, Any]] = []
        for row in rows:
            data = dict(row)
            username = (data.get("pp_username") or "").strip()
            apikey = (data.get("pp_apikey") or "").strip()
            member_id = (data.get("pp_member_id") or "").strip()
            items.append(
                {
                    "id": data["id"],
                    "name": data["name"],
                    "portal_username": data.get("portal_username") or "",
                    "active": bool(data.get("active")),
                    "configured": bool(username and apikey and member_id),
                    "pin_ready": bool((data.get("pp_pin") or "").strip() and (data.get("pp_password") or "").strip()),
                    "username": username,
                    "member_id": member_id,
                }
            )
        return items

    def pp_apikey_for_member(self, member_id: str) -> str:
        member = (member_id or "").strip()
        if not member:
            return ""
        with self.connect() as con:
            row = con.execute(
                """SELECT pp_apikey FROM clients
                   WHERE pp_member_id=? AND pp_apikey IS NOT NULL AND trim(pp_apikey) != ''
                   LIMIT 1""",
                (member,),
            ).fetchone()
        return str(row["pp_apikey"]).strip() if row else ""

    def list_pp_apikeys(self) -> list[str]:
        with self.connect() as con:
            rows = con.execute(
                "SELECT pp_apikey FROM clients WHERE pp_apikey IS NOT NULL AND trim(pp_apikey) != ''"
            ).fetchall()
        keys: list[str] = []
        for row in rows:
            key = str(row["pp_apikey"] or "").strip()
            if key and key not in keys:
                keys.append(key)
        return keys

    def change_portal_password(self, client_id: str, current: str, new_password: str) -> dict | None:
        with self.connect() as con:
            row = con.execute("SELECT * FROM clients WHERE id=?", (client_id,)).fetchone()
            if not row:
                return None
            data = dict(row)
            if not hash_eq(data.get("portal_password_hash"), current or ""):
                raise ValueError("Password lama salah")
            pwd = (new_password or "").strip()
            if len(pwd) < 6:
                raise ValueError("Password baru minimal 6 karakter")
            con.execute(
                "UPDATE clients SET portal_password_hash=?, portal_password_plain=?, updated_at=? WHERE id=?",
                (hash_secret(pwd), pwd, utc_now(), client_id),
            )
        return self.get_client(client_id)

    def enqueue_action(
        self,
        client_id: str,
        *,
        txid: str,
        action: str,
        reason: str = "",
        source: str = "portal",
    ) -> dict:
        act = (action or "").strip().lower()
        if act not in {"approve", "reject"}:
            raise ValueError("Aksi harus approve/reject")
        rid = str(txid or "").strip()
        if not rid or rid.startswith("alert:"):
            raise ValueError("Trx tidak valid")
        if act == "approve" and rid in self.awd_paid_map(client_id):
            raise ValueError("Withdraw ini sudah pernah ditransfer. Jangan approve ulang.")
        now = utc_now()
        with self.connect() as con:
            wd = con.execute(
                "SELECT status FROM withdrawals WHERE client_id=? AND txid=?",
                (client_id, rid),
            ).fetchone()
            if wd and _wd_is_approved(str(wd["status"] or "")):
                raise ValueError("Withdraw ini sudah disetujui. Jangan kirim ulang.")
            done = con.execute(
                """SELECT id FROM portal_actions
                   WHERE client_id=? AND txid=? AND action='approve' AND status='done'
                   LIMIT 1""",
                (client_id, rid),
            ).fetchone()
            if act == "approve" and done:
                raise ValueError("Approve untuk trx ini sudah selesai. Jangan kirim ulang.")
            existing = con.execute(
                """SELECT id, status, error FROM portal_actions
                   WHERE client_id=? AND txid=?
                     AND (
                       status IN ('queued','processing','confirming')
                       OR (status='failed' AND error LIKE 'Timeout menunggu hasil TF%')
                     )
                   LIMIT 1""",
                (client_id, rid),
            ).fetchone()
            if existing:
                if str(existing["status"]) == "failed":
                    raise ValueError("Transfer sedang dikonfirmasi. Tunggu sebentar, jangan approve ulang.")
                raise ValueError("Trx sudah ada di antrian aksi")
            cur = con.execute(
                """INSERT INTO portal_actions
                   (client_id,txid,action,reason,status,error,source,created_at,updated_at)
                   VALUES (?,?,?,?, 'queued', '', ?, ?, ?)""",
                (client_id, rid, act, reason or "", source, now, now),
            )
            action_id = int(cur.lastrowid)
            # tandai history sebagai processing
            con.execute(
                "UPDATE withdrawals SET status=?, updated_at=? WHERE client_id=? AND txid=?",
                ("processing", now, client_id, rid),
            )
        return self.get_action(action_id) or {"id": action_id, "status": "queued"}

    def get_action(self, action_id: int) -> dict | None:
        with self.connect() as con:
            row = con.execute("SELECT * FROM portal_actions WHERE id=?", (action_id,)).fetchone()
        return dict(row) if row else None

    def list_queued_actions(self, client_id: str, *, limit: int = 20) -> list[dict]:
        with self.connect() as con:
            rows = con.execute(
                """SELECT * FROM portal_actions
                   WHERE client_id=? AND status='queued'
                   ORDER BY id ASC LIMIT ?""",
                (client_id, max(1, min(int(limit), 50))),
            ).fetchall()
        return [dict(r) for r in rows]

    def claim_queued_actions(self, client_id: str, *, limit: int = 20) -> list[dict]:
        now = utc_now()
        out: list[dict] = []
        with self.connect() as con:
            # Reject dulu — jangan tertahan di belakang approve yang menunggu TF.
            rows = con.execute(
                """SELECT * FROM portal_actions
                   WHERE client_id=? AND status='queued'
                   ORDER BY CASE WHEN action='reject' THEN 0 ELSE 1 END, id ASC
                   LIMIT ?""",
                (client_id, max(1, min(int(limit), 50))),
            ).fetchall()
            for row in rows:
                con.execute(
                    "UPDATE portal_actions SET status='processing', updated_at=? WHERE id=? AND status='queued'",
                    (now, row["id"]),
                )
                data = dict(row)
                data["status"] = "processing"
                out.append(data)
        return out

    def finish_action(
        self,
        action_id: int,
        *,
        ok: bool,
        error: str = "",
        client_id: str | None = None,
        client_key: str | None = None,
    ) -> dict | None:
        row = self.get_action(action_id)
        if not row:
            return None
        if client_id and row["client_id"] != client_id:
            return None
        if client_key:
            err, _ = self.validate_client(client_id or row["client_id"], client_key)
            if err:
                return None
        now = utc_now()
        status = "done" if ok else "failed"
        via = "auto" if str(row.get("source") or "") == "auto_wd" else "manual"
        with self.connect() as con:
            con.execute(
                "UPDATE portal_actions SET status=?, error=?, updated_at=? WHERE id=?",
                (status, (error or "")[:500], now, action_id),
            )
            if ok and row["action"] == "approve":
                con.execute(
                    """UPDATE withdrawals SET status=?, approved_by=?, updated_at=?
                       WHERE client_id=? AND txid=?""",
                    ("1", via, now, row["client_id"], row["txid"]),
                )
            elif ok:
                con.execute(
                    """UPDATE withdrawals SET status=?, approved_by=?, updated_at=?
                       WHERE client_id=? AND txid=?""",
                    ("2", via, now, row["client_id"], row["txid"]),
                )
            else:
                con.execute(
                    """UPDATE withdrawals SET status=?, approved_by='', updated_at=?
                       WHERE client_id=? AND txid=? AND status='processing'""",
                    ("pending", now, row["client_id"], row["txid"]),
                )
        return self.get_action(action_id)

    def list_tf_timeouts(self, client_id: str) -> list[dict[str, Any]]:
        with self.connect() as con:
            rows = con.execute(
                """SELECT id, txid, error, status, source FROM portal_actions
                   WHERE client_id=?
                     AND status IN ('failed', 'confirming')
                     AND error LIKE 'Timeout menunggu hasil TF trxid=%'
                   ORDER BY id ASC LIMIT 20""",
                (client_id,),
            ).fetchall()
        out: list[dict[str, Any]] = []
        for row in rows:
            err = str(row["error"] or "")
            trxid = err.split("trxid=", 1)[-1].split()[0].strip()
            if not trxid.isdigit():
                continue
            out.append({
                "id": int(row["id"]),
                "txid": row["txid"],
                "trxid": trxid,
                "status": row["status"],
                "source": str(row["source"] or ""),
            })
        return out

    def mark_action_confirming(self, action_id: int, *, error: str = "", client_id: str | None = None) -> bool:
        now = utc_now()
        with self.connect() as con:
            row = con.execute(
                "SELECT client_id, txid FROM portal_actions WHERE id=?",
                (action_id,),
            ).fetchone()
            if not row:
                return False
            if client_id and row["client_id"] != client_id:
                return False
            con.execute(
                "UPDATE portal_actions SET status='confirming', error=?, updated_at=? WHERE id=?",
                ((error or "")[:500], now, action_id),
            )
            con.execute(
                """UPDATE withdrawals SET status='processing', updated_at=?
                   WHERE client_id=? AND txid=?""",
                (now, row["client_id"], row["txid"]),
            )
        return True

    def set_awd_progress(
        self,
        client_id: str,
        txid: str,
        message: str,
        *,
        clear: bool = False,
        ok: bool | None = None,
    ) -> dict | None:
        """Tandai progress Auto WD di portal_actions agar portal bisa menampilkan baris yang sedang dikerjakan."""
        rid = str(txid or "").strip()
        if not rid or rid.startswith("alert:"):
            return None
        now = utc_now()
        msg = (message or "").strip()[:500]
        with self.connect() as con:
            existing = con.execute(
                """SELECT id, status FROM portal_actions
                   WHERE client_id=? AND txid=? AND source='auto_wd'
                     AND status IN ('queued','processing','confirming')
                   ORDER BY id DESC LIMIT 1""",
                (client_id, rid),
            ).fetchone()
            if clear:
                if existing:
                    status = "done" if ok is not False else "failed"
                    con.execute(
                        "UPDATE portal_actions SET status=?, error=?, updated_at=? WHERE id=?",
                        (status, msg if ok is False else "", now, existing["id"]),
                    )
                if ok is False:
                    con.execute(
                        """UPDATE withdrawals SET status='pending', updated_at=?
                           WHERE client_id=? AND txid=? AND lower(status) IN ('processing','queued')""",
                        (now, client_id, rid),
                    )
                return self.get_action(int(existing["id"])) if existing else None

            if not msg:
                msg = "Auto WD sedang memproses…"
            if existing:
                con.execute(
                    "UPDATE portal_actions SET status='confirming', error=?, updated_at=? WHERE id=?",
                    (msg, now, existing["id"]),
                )
                action_id = int(existing["id"])
            else:
                cur = con.execute(
                    """INSERT INTO portal_actions
                       (client_id,txid,action,reason,status,error,source,created_at,updated_at)
                       VALUES (?,?, 'approve', '', 'confirming', ?, 'auto_wd', ?, ?)""",
                    (client_id, rid, msg, now, now),
                )
                action_id = int(cur.lastrowid)
            con.execute(
                """UPDATE withdrawals SET status='processing', updated_at=?
                   WHERE client_id=? AND txid=?
                     AND lower(COALESCE(status,'')) IN ('pending','0','processing','queued','')""",
                (now, client_id, rid),
            )
        return self.get_action(action_id)

    def has_open_awd_progress(self, client_id: str, txid: str) -> bool:
        rid = str(txid or "").strip()
        if not rid:
            return False
        with self.connect() as con:
            row = con.execute(
                """SELECT 1 FROM portal_actions
                   WHERE client_id=? AND txid=? AND source='auto_wd'
                     AND status IN ('queued','processing','confirming')
                   LIMIT 1""",
                (client_id, rid),
            ).fetchone()
        return bool(row)

    # ── withdrawals history ───────────────────────────────────
    def upsert_withdrawal(self, client_id: str, row: dict[str, Any]) -> dict:
        txid = str(row.get("id") or row.get("txid") or "").strip()
        if not txid:
            raise ValueError("txid wajib")
        now = utc_now()
        dest = row.get("destination_bank_account") or row.get("bank") or {}
        try:
            panel_pos = int(row.get("panel_pos") if row.get("panel_pos") is not None else 0)
        except (TypeError, ValueError):
            panel_pos = 0
        payload = {
            "client_id": client_id,
            "txid": txid,
            "username": str(row.get("username") or ""),
            "amount": str(row.get("amount") or "0"),
            "status": str(row.get("status") or row.get("flag_approve") or "pending"),
            "fund_method": str(row.get("fund_method") or ""),
            "bank_code": str(dest.get("bank_code") or dest.get("code") or ""),
            "account_number": str(dest.get("account_number") or ""),
            "account_name": str(dest.get("account_name") or ""),
            "requested_at": str(row.get("requested_at") or ""),
            "panel_pos": panel_pos,
            "raw_json": json.dumps(row, ensure_ascii=False)[:8000],
            "updated_at": now,
        }
        with self.connect() as con:
            existing = con.execute(
                "SELECT id, first_seen_at, approved_by, panel_pos FROM withdrawals WHERE client_id=? AND txid=?",
                (client_id, txid),
            ).fetchone()
            existing = dict(existing) if existing else None
        prev = str(existing["approved_by"] or "") if existing else ""
        approved_by = _resolve_handled_by(payload["status"], row.get("approved_by"), prev)
        if approved_by not in {"auto", "manual"} and (
            _wd_is_approved(payload["status"]) or _wd_is_rejected(payload["status"])
        ):
            via = self.awd_paid_map(client_id).get(txid)
            if via:
                approved_by = via
        # Jangan reset posisi antrian panel bila payload tidak membawa urutan (aksi approve/dll).
        if "panel_pos" not in row and existing is not None:
            try:
                payload["panel_pos"] = int(existing.get("panel_pos") or 0)
            except (TypeError, ValueError):
                payload["panel_pos"] = 0
        # Jangan turunkan status processing Auto WD jadi pending saat worker push ulang dari panel.
        if str(payload["status"]).strip().lower() in {"pending", "0", ""} and self.has_open_awd_progress(
            client_id, txid
        ):
            payload["status"] = "processing"
        with self.connect() as con:
            if existing:
                con.execute(
                    """UPDATE withdrawals SET
                        username=?, amount=?, status=?, fund_method=?,
                        bank_code=?, account_number=?, account_name=?,
                        requested_at=?, panel_pos=?, raw_json=?, approved_by=?, updated_at=?
                       WHERE client_id=? AND txid=?""",
                    (
                        payload["username"],
                        payload["amount"],
                        payload["status"],
                        payload["fund_method"],
                        payload["bank_code"],
                        payload["account_number"],
                        payload["account_name"],
                        payload["requested_at"],
                        payload["panel_pos"],
                        payload["raw_json"],
                        approved_by,
                        now,
                        client_id,
                        txid,
                    ),
                )
                first = existing["first_seen_at"]
            else:
                con.execute(
                    """INSERT INTO withdrawals (
                        client_id,txid,username,amount,status,fund_method,
                        bank_code,account_number,account_name,requested_at,panel_pos,
                        raw_json,approved_by,first_seen_at,updated_at
                    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                    (
                        client_id,
                        txid,
                        payload["username"],
                        payload["amount"],
                        payload["status"],
                        payload["fund_method"],
                        payload["bank_code"],
                        payload["account_number"],
                        payload["account_name"],
                        payload["requested_at"],
                        payload["panel_pos"],
                        payload["raw_json"],
                        approved_by,
                        now,
                        now,
                    ),
                )
                first = now
        return {**payload, "approved_by": approved_by, "first_seen_at": first}

    def wd_transfer_index(self, client_id: str) -> list[dict[str, Any]]:
        """Username, nama, dan rekening WD toko, untuk dilabeli di riwayat transfer.

        Batasi baris terbaru — toko besar punya ribuan WD historis; annotate
        History TF tidak perlu seluruh arsip.
        """
        with self.connect() as con:
            rows = con.execute(
                """SELECT txid, username, bank_code, account_number, account_name, amount
                   FROM withdrawals
                   WHERE client_id=? AND txid NOT LIKE 'alert:%'
                   ORDER BY updated_at DESC
                   LIMIT 2500""",
                (client_id,),
            ).fetchall()
        return [dict(r) for r in rows]

    def awd_paid_map(self, client_id: str) -> dict[str, str]:
        """txid yang uangnya sudah dikirim panel ini. manual = Approve portal, auto = Auto WD."""
        suffix = (client_id or "")[-6:]
        if len(suffix) < 6:
            return {}
        with self.connect() as con:
            refs = con.execute(
                """SELECT DISTINCT refid FROM permatapay_webhooks
                   WHERE status=20 AND refid LIKE ?""",
                (f"AWD-{suffix}-%",),
            ).fetchall()
            actions = con.execute(
                """SELECT DISTINCT txid FROM portal_actions
                   WHERE client_id=? AND action='approve' AND status='done'""",
                (client_id,),
            ).fetchall()
        manual = {str(row["txid"]) for row in actions if row["txid"]}
        paid: dict[str, str] = {}
        for row in refs:
            matched = _AWD_REF.match(str(row["refid"] or ""))
            if not matched or matched.group(1) != suffix:
                continue
            txid = matched.group(2)
            paid[txid] = "manual" if txid in manual else "auto"
        return paid

    def reveal_awd_paid(self, client_id: str) -> int:
        """WD yang sudah ditransfer panel ini tidak boleh tersembunyi sebagai proses panel IDN."""
        cid = (client_id or "").strip()
        if not cid:
            return 0
        now_mono = time.monotonic()
        last = _reveal_at.get(cid, 0.0)
        if now_mono - last < _REVEAL_TTL_SEC:
            return 0
        _reveal_at[cid] = now_mono
        paid = self.awd_paid_map(cid)
        if not paid:
            return 0
        now = utc_now()
        changed = 0
        with self.connect() as con:
            for txid, via in paid.items():
                cur = con.execute(
                    """UPDATE withdrawals
                       SET approved_by=?, updated_at=?
                       WHERE client_id=? AND txid=?
                         AND txid NOT LIKE 'alert:%'
                         AND COALESCE(approved_by,'') NOT IN ('auto','manual')""",
                    (via, now, cid, txid),
                )
                changed += int(cur.rowcount or 0)
        return changed

    def list_withdrawals(
        self,
        client_id: str,
        *,
        limit: int = 100,
        status: str | None = None,
    ) -> list[dict[str, Any]]:
        self.reveal_awd_paid(client_id)
        # Jangan SELECT raw_json — payload portal Astratoto ~286KB/200 baris.
        sql = """SELECT id, client_id, txid, username, amount, status, fund_method,
                        bank_code, account_number, account_name, requested_at,
                        first_seen_at, updated_at, approved_by, panel_pos
                 FROM withdrawals
                 WHERE client_id=?
                   AND txid NOT LIKE 'alert:%'
                   AND (
                     lower(status) IN ('pending','0','processing','queued')
                     OR approved_by IN ('auto','manual')
                   )"""
        args: list[Any] = [client_id]
        if status:
            sql += " AND status=?"
            args.append(status)
        # Urutan mengikuti antrian panel (panel_pos), lalu waktu request.
        sql += """ ORDER BY
                    CASE
                      WHEN lower(status) IN ('pending','0','processing','queued') THEN 0
                      ELSE 1
                    END,
                    CASE
                      WHEN lower(status) IN ('pending','0','processing','queued')
                           AND COALESCE(panel_pos, 0) > 0 THEN panel_pos
                      ELSE 2147483647
                    END ASC,
                    CASE WHEN requested_at IS NULL OR trim(requested_at)='' THEN 1 ELSE 0 END,
                    requested_at ASC,
                    id ASC
                  LIMIT ?"""
        args.append(max(1, min(int(limit), 1000)))
        with self.connect() as con:
            rows = con.execute(sql, args).fetchall()
        items = [dict(r) for r in rows]
        self._attach_action_errors(client_id, items)
        return items

    def _attach_action_errors(self, client_id: str, items: list[dict[str, Any]]) -> None:
        """Alasan gagal transfer, termasuk setelah WD di-reject."""
        for item in items:
            item["action_error"] = ""
            item["action_error_id"] = 0
            item["awd_busy"] = False
        if not items:
            return
        txids = sorted({str(it.get("txid") or "") for it in items if it.get("txid")})
        if not txids:
            return
        placeholders = ",".join("?" for _ in txids)
        with self.connect() as con:
            rows = con.execute(
                f"""SELECT id, txid, action, status, error, source FROM portal_actions
                    WHERE client_id=? AND txid IN ({placeholders})
                    ORDER BY id DESC""",
                [client_id, *txids],
            ).fetchall()
        succeeded: set[str] = set()
        failed: dict[str, list[str]] = {}
        failed_id: dict[str, int] = {}
        awd_busy: set[str] = set()
        for row in rows:
            txid = str(row["txid"] or "")
            if not txid:
                continue
            action = str(row["action"] or "")
            status = str(row["status"] or "")
            source = str(row["source"] or "")
            if action == "approve" and status == "done":
                succeeded.add(txid)
            if (
                action == "approve"
                and source == "auto_wd"
                and status in {"queued", "processing", "confirming"}
            ):
                awd_busy.add(txid)
            if action == "approve" and status in {"failed", "confirming"} and row["error"]:
                failed.setdefault(txid, []).append(str(row["error"]))
                failed_id.setdefault(txid, int(row["id"] or 0))
        approved = {"1", "approved", "approve", "ok"}
        for item in items:
            txid = str(item.get("txid") or "")
            if txid in awd_busy and txid not in succeeded:
                item["awd_busy"] = True
                if str(item.get("status") or "").strip().lower() in {"pending", "0", ""}:
                    item["status"] = "processing"
            if txid in succeeded or txid not in failed:
                continue
            message = _best_tf_error(failed[txid])
            if str(item.get("status") or "").strip().lower() in approved and "masih dicek" in message.lower():
                continue
            item["action_error"] = message
            item["action_error_id"] = failed_id.get(txid, 0)

    def hide_external_pending(self, client_id: str, open_ids: list[str]) -> int:
        """Pending yang sudah tidak ada di panel, dan bukan aksi AWD, keluar dari rekap."""
        now = utc_now()
        ids = [
            str(x).strip()
            for x in open_ids
            if str(x).strip() and not str(x).strip().startswith("alert:")
        ]
        with self.connect() as con:
            if ids:
                marks = ",".join("?" * len(ids))
                cur = con.execute(
                    f"""UPDATE withdrawals
                        SET status='1', approved_by='panel', updated_at=?
                        WHERE client_id=?
                          AND lower(status) IN ('pending','0')
                          AND COALESCE(approved_by,'') NOT IN ('auto','manual')
                          AND txid NOT LIKE 'alert:%'
                          AND txid NOT IN ({marks})""",
                    [now, client_id, *ids],
                )
            else:
                cur = con.execute(
                    """UPDATE withdrawals
                       SET status='1', approved_by='panel', updated_at=?
                       WHERE client_id=?
                         AND lower(status) IN ('pending','0')
                         AND COALESCE(approved_by,'') NOT IN ('auto','manual')
                         AND txid NOT LIKE 'alert:%'""",
                    (now, client_id),
                )
            changed = int(cur.rowcount or 0)
        self.reveal_awd_paid(client_id)
        return changed

    def stats(self) -> dict[str, Any]:
        with self.connect() as con:
            client_ids = [row[0] for row in con.execute("SELECT id FROM clients").fetchall()]
        for cid in client_ids:
            self.reveal_awd_paid(cid)
        with self.connect() as con:
            bots = con.execute("SELECT COUNT(1) FROM bots").fetchone()[0]
            clients = con.execute("SELECT COUNT(1) FROM clients").fetchone()[0]
            active = con.execute("SELECT COUNT(1) FROM clients WHERE active=1").fetchone()[0]
            scope = """txid NOT LIKE 'alert:%'
                       AND (
                         lower(status) IN ('pending','0','processing','queued')
                         OR approved_by IN ('auto','manual')
                       )"""
            wd = con.execute(f"SELECT COUNT(1) FROM withdrawals WHERE {scope}").fetchone()[0]
            pending = con.execute(
                f"""SELECT COUNT(1) FROM withdrawals
                    WHERE {scope} AND lower(status) IN ('pending','0','processing','queued')"""
            ).fetchone()[0]
            approved = con.execute(
                f"""SELECT COUNT(1) FROM withdrawals
                    WHERE {scope} AND lower(status) IN ('1','approved','approve')"""
            ).fetchone()[0]
            rejected = con.execute(
                f"""SELECT COUNT(1) FROM withdrawals
                    WHERE {scope} AND lower(status) IN ('2','3','rejected','reject')"""
            ).fetchone()[0]
            amounts = con.execute(
                f"""SELECT amount, approved_by FROM withdrawals
                    WHERE {scope} AND lower(status) IN ('1','approved','approve')"""
            ).fetchall()
        approved_amount = 0
        auto_amount = 0
        manual_amount = 0
        auto_count = 0
        manual_count = 0
        for row in amounts:
            digits = "".join(ch for ch in str(row[0] or "") if ch.isdigit())
            if not digits:
                continue
            nominal = int(digits)
            approved_amount += nominal
            if str(row[1] or "") == "auto":
                auto_amount += nominal
                auto_count += 1
            elif str(row[1] or "") == "manual":
                manual_amount += nominal
                manual_count += 1
        return {
            "bots": bots,
            "clients": clients,
            "clients_active": active,
            "withdrawals": wd,
            "withdrawals_pending": pending,
            "withdrawals_approved": approved,
            "withdrawals_rejected": rejected,
            "withdrawals_approved_amount": approved_amount,
            "withdrawals_auto_amount": auto_amount,
            "withdrawals_manual_amount": manual_amount,
            "withdrawals_auto_count": auto_count,
            "withdrawals_manual_count": manual_count,
        }

    # ── PermataPay webhook audit ──────────────────────────────
    def add_permatapay_webhook(
        self,
        *,
        event: str = "",
        refid: str = "",
        trxid: str = "",
        member_id: str = "",
        status: int | None = None,
        status_desc: str = "",
        price: str = "",
        sn: str = "",
        message: str = "",
        signature_ok: bool = True,
        raw_json: str = "{}",
    ) -> dict[str, Any]:
        now = utc_now()
        with self.connect() as con:
            cur = con.execute(
                """
                INSERT INTO permatapay_webhooks(
                  event, refid, trxid, member_id, status, status_desc,
                  price, sn, message, signature_ok, raw_json, created_at
                ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
                """,
                (
                    event or "",
                    refid or "",
                    str(trxid or ""),
                    member_id or "",
                    status,
                    status_desc or "",
                    str(price or ""),
                    sn or "",
                    (message or "")[:2000],
                    1 if signature_ok else 0,
                    raw_json or "{}",
                    now,
                ),
            )
            row_id = int(cur.lastrowid)
        return self.get_permatapay_webhook(row_id) or {"id": row_id}

    def get_permatapay_webhook(self, row_id: int) -> dict[str, Any] | None:
        with self.connect() as con:
            row = con.execute(
                "SELECT * FROM permatapay_webhooks WHERE id=?", (int(row_id),)
            ).fetchone()
        return dict(row) if row else None

    def list_permatapay_webhooks(self, *, limit: int = 50) -> list[dict[str, Any]]:
        lim = max(1, min(int(limit or 50), 200))
        with self.connect() as con:
            rows = con.execute(
                "SELECT * FROM permatapay_webhooks ORDER BY id DESC LIMIT ?",
                (lim,),
            ).fetchall()
        return [dict(r) for r in rows]

    def client_id_by_member(self, member_id: str) -> str | None:
        member = (member_id or "").strip()
        if not member:
            return None
        with self.connect() as con:
            row = con.execute(
                "SELECT id FROM clients WHERE trim(pp_member_id)=? ORDER BY active DESC, updated_at DESC LIMIT 1",
                (member,),
            ).fetchone()
        return str(row["id"]) if row else None

    def upsert_pp_deposit(
        self,
        client_id: str,
        *,
        refid: str,
        amount: int | None = None,
        status: int | None = None,
        status_desc: str = "",
        message: str = "",
        saldo_after: int | None = None,
        event_at: str | None = None,
    ) -> None:
        ref = (refid or "").strip()
        if not client_id or not ref:
            return
        ts = (event_at or "").strip() or utc_now()
        with self.connect() as con:
            con.execute(
                """
                INSERT INTO pp_deposits(
                  client_id, refid, amount, status, status_desc, message, saldo_after, created_at, updated_at
                ) VALUES (?,?,?,?,?,?,?,?,?)
                ON CONFLICT(client_id, refid) DO UPDATE SET
                  amount=COALESCE(excluded.amount, pp_deposits.amount),
                  status=COALESCE(excluded.status, pp_deposits.status),
                  status_desc=CASE WHEN excluded.status_desc!='' THEN excluded.status_desc ELSE pp_deposits.status_desc END,
                  message=CASE WHEN excluded.message!='' THEN excluded.message ELSE pp_deposits.message END,
                  saldo_after=COALESCE(excluded.saldo_after, pp_deposits.saldo_after),
                  created_at=CASE
                    WHEN pp_deposits.created_at IS NULL OR trim(pp_deposits.created_at)='' THEN excluded.created_at
                    WHEN excluded.created_at IS NOT NULL AND excluded.created_at < pp_deposits.created_at THEN excluded.created_at
                    ELSE pp_deposits.created_at
                  END,
                  updated_at=CASE
                    WHEN (
                      (excluded.message!='' AND excluded.message!=COALESCE(pp_deposits.message,''))
                      OR (excluded.saldo_after IS NOT NULL AND excluded.saldo_after IS NOT pp_deposits.saldo_after)
                      OR (excluded.amount IS NOT NULL AND excluded.amount IS NOT pp_deposits.amount)
                      OR (excluded.status IS NOT NULL AND excluded.status IS NOT pp_deposits.status)
                      OR (excluded.status_desc!='' AND excluded.status_desc!=COALESCE(pp_deposits.status_desc,''))
                    ) THEN excluded.updated_at
                    ELSE pp_deposits.updated_at
                  END
                """,
                (
                    client_id,
                    ref,
                    amount,
                    status,
                    status_desc or "",
                    (message or "")[:2000],
                    saldo_after,
                    ts,
                    ts,
                ),
            )

    def latest_deposit_saldo(self, client_id: str) -> int | None:
        with self.connect() as con:
            row = con.execute(
                """SELECT saldo_after FROM pp_deposits
                   WHERE client_id=? AND saldo_after IS NOT NULL
                   ORDER BY id DESC LIMIT 1""",
                (client_id,),
            ).fetchone()
        if not row or row["saldo_after"] is None:
            return None
        return int(row["saldo_after"])

    def list_pp_deposits(self, client_id: str, *, limit: int = 50) -> list[dict[str, Any]]:
        self.backfill_deposits(client_id)
        lim = max(1, min(int(limit or 50), 200))
        with self.connect() as con:
            rows = con.execute(
                """SELECT refid, amount, status, status_desc, message, saldo_after, created_at, updated_at
                   FROM pp_deposits WHERE client_id=?
                   ORDER BY COALESCE(updated_at, created_at) DESC, id DESC LIMIT ?""",
                (client_id, lim),
            ).fetchall()
        return [dict(r) for r in rows]

    def mark_pp_deposit_credited(
        self,
        client_id: str,
        refid: str,
        *,
        note: str = _MANUAL_CREDIT_NOTE,
    ) -> dict[str, Any] | None:
        cid = (client_id or "").strip()
        ref = (refid or "").strip()
        if not cid or not ref:
            return None
        now = utc_now()
        msg_note = (note or _MANUAL_CREDIT_NOTE).strip() or _MANUAL_CREDIT_NOTE
        with self.connect() as con:
            row = con.execute(
                """SELECT refid, amount, status, status_desc, message, saldo_after, created_at, updated_at
                   FROM pp_deposits WHERE client_id=? AND refid=?""",
                (cid, ref),
            ).fetchone()
            if not row:
                return None
            current = dict(row)
            if _deposit_is_credited(
                status=current.get("status"),
                message=str(current.get("message") or ""),
                saldo_after=current.get("saldo_after"),
            ):
                return current
            old_msg = str(current.get("message") or "").strip()
            if msg_note.lower() in old_msg.lower():
                new_msg = old_msg
            elif old_msg:
                new_msg = f"{old_msg} | {msg_note}"
            else:
                new_msg = msg_note
            con.execute(
                """UPDATE pp_deposits
                   SET status=20,
                       status_desc=?,
                       message=?,
                       updated_at=?
                   WHERE client_id=? AND refid=?""",
                ("Saldo masuk", new_msg[:2000], now, cid, ref),
            )
            updated = con.execute(
                """SELECT refid, amount, status, status_desc, message, saldo_after, created_at, updated_at
                   FROM pp_deposits WHERE client_id=? AND refid=?""",
                (cid, ref),
            ).fetchone()
        return dict(updated) if updated else None

    def settle_waiting_pp_deposits(
        self,
        client_id: str | None = None,
        *,
        note: str = _MANUAL_CREDIT_NOTE,
    ) -> dict[str, Any]:
        """Tandai tiket menunggu TF sebagai saldo sudah masuk (TF manual / gangguan gateway)."""
        cid = (client_id or "").strip()
        with self.connect() as con:
            if cid:
                rows = con.execute(
                    """SELECT client_id, refid, amount, status, status_desc, message, saldo_after
                       FROM pp_deposits WHERE client_id=? ORDER BY id ASC""",
                    (cid,),
                ).fetchall()
            else:
                rows = con.execute(
                    """SELECT client_id, refid, amount, status, status_desc, message, saldo_after
                       FROM pp_deposits ORDER BY id ASC"""
                ).fetchall()
        updated_refs: list[str] = []
        for row in rows:
            item = dict(row)
            if not _deposit_is_waiting(
                status=item.get("status"),
                message=str(item.get("message") or ""),
                saldo_after=item.get("saldo_after"),
            ):
                continue
            marked = self.mark_pp_deposit_credited(
                str(item.get("client_id") or ""),
                str(item.get("refid") or ""),
                note=note,
            )
            if marked:
                updated_refs.append(str(item.get("refid") or ""))
        return {
            "ok": True,
            "updated": len(updated_refs),
            "refids": updated_refs,
            "client_id": cid or "",
        }

    def _sync_deposit_times_from_webhooks(self, client_id: str, member: str) -> None:
        """Samakan created_at/updated_at deposit ke waktu webhook asli (bukan jam backfill)."""
        with self.connect() as con:
            refs = [
                str(r["refid"] or "")
                for r in con.execute(
                    "SELECT refid FROM pp_deposits WHERE client_id=?",
                    (client_id,),
                ).fetchall()
                if r["refid"]
            ]
            for ref in refs:
                hooks = con.execute(
                    """SELECT message, created_at FROM permatapay_webhooks
                       WHERE refid=? AND (?='' OR member_id=?)
                       ORDER BY id ASC""",
                    (ref, member, member),
                ).fetchall()
                times = [str(h["created_at"] or "").strip() for h in hooks if str(h["created_at"] or "").strip()]
                if not times:
                    continue
                first = min(times)
                credit_times = [
                    str(h["created_at"] or "").strip()
                    for h in hooks
                    if str(h["created_at"] or "").strip()
                    and re.search(r"ditambahkan", str(h["message"] or ""), re.I)
                ]
                last = max(credit_times) if credit_times else max(times)
                con.execute(
                    """UPDATE pp_deposits
                       SET created_at=?, updated_at=?
                       WHERE client_id=? AND refid=?""",
                    (first, last, client_id, ref),
                )

    def backfill_deposits(self, client_id: str) -> None:
        member = ""
        with self.connect() as con:
            row = con.execute(
                "SELECT pp_member_id FROM clients WHERE id=?",
                (client_id,),
            ).fetchone()
        if row:
            member = str(row["pp_member_id"] or "").strip()
        if not member:
            return
        with self.connect() as con:
            rows = con.execute(
                """SELECT refid, member_id, status, status_desc, message, created_at
                   FROM permatapay_webhooks
                   WHERE event='tiket' OR refid LIKE 'TKT-%'
                   ORDER BY id ASC"""
            ).fetchall()
        for item in rows:
            if str(item["member_id"] or "").strip() != member:
                continue
            added, saldo_after = _ticket_amounts(str(item["message"] or ""))
            self.upsert_pp_deposit(
                client_id,
                refid=str(item["refid"] or ""),
                amount=added,
                status=item["status"],
                status_desc=str(item["status_desc"] or ""),
                message=str(item["message"] or ""),
                saldo_after=saldo_after,
                event_at=str(item["created_at"] or "") or None,
            )
        self._sync_deposit_times_from_webhooks(client_id, member)

    def latest_transfer_webhook(self, *, trxid: str = "", refid: str = "") -> dict[str, Any] | None:
        trx = (trxid or "").strip()
        ref = (refid or "").strip()
        if not trx and not ref:
            return None
        with self.connect() as con:
            row = con.execute(
                """SELECT event, refid, trxid, status, status_desc, message, created_at
                   FROM permatapay_webhooks
                   WHERE event!='tiket' AND event!='test'
                     AND signature_ok=1
                     AND ((?!='' AND trxid=?) OR (?!='' AND refid=?))
                   ORDER BY id DESC LIMIT 1""",
                (trx, trx, ref, ref),
            ).fetchone()
        return dict(row) if row else None
