from __future__ import annotations

import hashlib
import json
import secrets
import sqlite3
import string
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator
from urllib.parse import urlparse


def utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def hash_secret(raw: str) -> str:
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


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
                """
            )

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
        telegram_chat_ids: str = "",
        poll_interval_sec: float = 8,
        device_name: str = "auto-wd-worker",
        expires_at: str | None = None,
        portal_username: str | None = None,
    ) -> dict:
        now = utc_now()
        client_id = new_id("AWD")
        raw_key = new_client_key()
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
                    panel_login_url,panel_username,panel_password,panel_api_base,panel_notes,
                    telegram_chat_ids,poll_interval_sec,device_name,
                    portal_username,portal_password_hash,portal_password_plain,
                    active,expires_at,created_at,updated_at
                ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,?,?,?)""",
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
            "telegram_chat_ids",
            "poll_interval_sec",
            "device_name",
            "active",
            "expires_at",
            "portal_username",
        }
        patch = {k: v for k, v in fields.items() if k in allowed and v is not None}
        if "telegram_chat_ids" in patch:
            patch["telegram_chat_ids"] = ",".join(parse_chat_ids(str(patch["telegram_chat_ids"])))
        if "portal_username" in patch:
            patch["portal_username"] = str(patch["portal_username"]).strip().lower()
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
            cur = con.execute("DELETE FROM clients WHERE id=?", (client_id,))
            return cur.rowcount > 0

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
        if hash_secret(client_key) != data.get("client_key_hash"):
            return "INVALID_KEY", None
        if not data.get("bot_id"):
            return "BOT_NOT_ASSIGNED", None
        bot = self.get_bot(str(data["bot_id"]))
        if not bot or not bot.get("active"):
            return "BOT_DISABLED", None
        with self.connect() as con:
            brow = con.execute("SELECT * FROM bots WHERE id=?", (data["bot_id"],)).fetchone()
        if not brow or not (brow["telegram_token"] or "").strip():
            return "BOT_TOKEN_MISSING", None
        return None, {"client": self._client_public(data, include_secret=True), "bot": dict(brow)}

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
        if hash_secret(password or "") != data.get("portal_password_hash"):
            return None
        return self._client_public(data, include_secret=False)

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
            "telegram_chat_ids": row.get("telegram_chat_ids") or "",
            "poll_interval_sec": row.get("poll_interval_sec") or 8,
            "device_name": row.get("device_name") or "",
            "portal_username": row.get("portal_username") or "",
            "active": bool(row.get("active")),
            "expires_at": row.get("expires_at"),
            "last_seen_at": row.get("last_seen_at"),
            "last_device": row.get("last_device"),
            "created_at": row.get("created_at"),
            "updated_at": row.get("updated_at"),
        }
        if include_secret:
            out["panel_password"] = row.get("panel_password") or ""
            out["portal_password_plain"] = row.get("portal_password_plain") or ""
        return out

    # ── withdrawals history ───────────────────────────────────
    def upsert_withdrawal(self, client_id: str, row: dict[str, Any]) -> dict:
        txid = str(row.get("id") or row.get("txid") or "").strip()
        if not txid:
            raise ValueError("txid wajib")
        now = utc_now()
        dest = row.get("destination_bank_account") or row.get("bank") or {}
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
            "raw_json": json.dumps(row, ensure_ascii=False)[:8000],
            "updated_at": now,
        }
        with self.connect() as con:
            existing = con.execute(
                "SELECT id, first_seen_at FROM withdrawals WHERE client_id=? AND txid=?",
                (client_id, txid),
            ).fetchone()
            if existing:
                con.execute(
                    """UPDATE withdrawals SET
                        username=?, amount=?, status=?, fund_method=?,
                        bank_code=?, account_number=?, account_name=?,
                        requested_at=?, raw_json=?, updated_at=?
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
                        payload["raw_json"],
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
                        bank_code,account_number,account_name,requested_at,
                        raw_json,first_seen_at,updated_at
                    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)""",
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
                        payload["raw_json"],
                        now,
                        now,
                    ),
                )
                first = now
        return {**payload, "first_seen_at": first}

    def list_withdrawals(
        self,
        client_id: str,
        *,
        limit: int = 100,
        status: str | None = None,
    ) -> list[dict[str, Any]]:
        sql = "SELECT * FROM withdrawals WHERE client_id=?"
        args: list[Any] = [client_id]
        if status:
            sql += " AND status=?"
            args.append(status)
        sql += " ORDER BY updated_at DESC LIMIT ?"
        args.append(max(1, min(int(limit), 500)))
        with self.connect() as con:
            rows = con.execute(sql, args).fetchall()
        return [dict(r) for r in rows]

    def stats(self) -> dict[str, Any]:
        with self.connect() as con:
            bots = con.execute("SELECT COUNT(1) FROM bots").fetchone()[0]
            clients = con.execute("SELECT COUNT(1) FROM clients").fetchone()[0]
            active = con.execute("SELECT COUNT(1) FROM clients WHERE active=1").fetchone()[0]
            wd = con.execute("SELECT COUNT(1) FROM withdrawals").fetchone()[0]
            pending = con.execute(
                "SELECT COUNT(1) FROM withdrawals WHERE status IN ('pending','0')"
            ).fetchone()[0]
        return {
            "bots": bots,
            "clients": clients,
            "clients_active": active,
            "withdrawals": wd,
            "withdrawals_pending": pending,
        }
