from __future__ import annotations

from typing import Any


def fmt_rp(amount: Any) -> str:
    digits = "".join(ch for ch in str(amount or "0") if ch.isdigit()) or "0"
    try:
        n = int(digits)
    except ValueError:
        n = 0
    return f"Rp {n:,}".replace(",", ".")


def escape(v: Any) -> str:
    s = str(v if v is not None else "")
    return s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def withdraw_message(row: dict[str, Any]) -> str:
    dest = row.get("destination_bank_account") or row.get("bank") or {}
    bank = dest.get("bank_code") or dest.get("code") or row.get("fund_method") or "-"
    acc = dest.get("account_number") or "-"
    name = dest.get("account_name") or "-"
    return "\n".join(
        [
            "💸 <b>WITHDRAW</b>",
            "──────────────",
            f"<b>Member</b>  · <code>{escape(row.get('username') or '-')}</code>",
            f"<b>Nominal</b> · <b>{escape(fmt_rp(row.get('amount')))}</b>",
            f"<b>Tujuan</b>  · {escape(bank)} · <code>{escape(acc)}</code>",
            f"<b>a.n.</b>    · {escape(name)}",
            f"<b>Trx</b>     · <code>{escape(row.get('id') or '-')}</code>",
            f"<b>Waktu</b>  · {escape(row.get('requested_at') or '-')}",
            "──────────────",
            "🟡 <b>Pending</b> — menunggu proses",
        ]
    )


def status_message(row: dict[str, Any], label: str) -> str:
    return "\n".join(
        [
            "💸 <b>WITHDRAW UPDATE</b>",
            "──────────────",
            f"<b>Member</b> · <code>{escape(row.get('username') or '-')}</code>",
            f"<b>Nominal</b> · <b>{escape(fmt_rp(row.get('amount')))}</b>",
            f"<b>Trx</b>    · <code>{escape(row.get('id') or '-')}</code>",
            "──────────────",
            f"<b>Status</b> · {escape(label)}",
        ]
    )
