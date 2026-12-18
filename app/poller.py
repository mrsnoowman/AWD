from __future__ import annotations

import logging
import re
import threading
import time
from typing import Any

from .license import (
    claim_portal_actions,
    fetch_tf_timeouts,
    fetch_tf_webhook,
    mark_tf_confirming,
    push_withdrawals,
    report_action_result,
    report_awd_progress,
    sync_open_withdrawals,
)
from .panel_client import PanelError
from .permatapay import STATUS_FAIL, STATUS_OK, PermataPayClient, PermataPayError

log = logging.getLogger(__name__)


def _destination_rejected(err: BaseException) -> bool:
    """API menolak tujuan. Bukan saldo kurang, timeout, atau gangguan sementara."""
    text = str(err).lower()
    if "timeout menunggu hasil" in text or "sudah terpakai" in text or "(46)" in text:
        return False
    if "saldo" in text and ("kurang" in text or "tidak cukup" in text):
        return False
    payload = getattr(err, "payload", None)
    status = 0
    if isinstance(payload, dict):
        try:
            status = int(payload.get("status") or 0)
        except (TypeError, ValueError):
            status = 0
    if status in {43, 45, 46, 47, 55}:
        return False
    if any(part in text for part in ("nomor tujuan salah", "tujuan salah", "rekening tidak valid", "nomor tidak valid", "tidak terdaftar")):
        return True
    return status in {52, 53, 54}


def _already_off_pending(err: BaseException) -> bool:
    """Baris sudah tidak ada di antrian panel. Uangnya tidak dikirim ulang."""
    return "tidak ditemukan di pending" in str(err).lower()


def _panel_confirm_blocked(err: BaseException) -> bool:
    """Panel menolak confirm permanen (hak / double-confirm). Retry tidak akan membantu."""
    text = str(err).lower()
    return any(
        part in text
        for part in (
            "process denied",
            "double-confirm",
            "double confirm",
            "need double confirm",
            "cek hak confirm",
            "cek hak operator",
            "hak confirm/reject",
        )
    )


def _tf_ok_panel_blocked_msg(trxid: str, err: BaseException) -> str:
    detail = re.sub(r"\s+", " ", str(err or "")).strip()[:180]
    trx = str(trxid or "").strip()
    head = f"TF sukses trxid={trx}." if trx else "TF sudah sukses."
    return (
        f"{head} Panel menolak confirm (Process denied / Need Double Confirm). "
        f"Confirm manual di panel — jangan approve ulang. ({detail})"
    )[:500]


def _parse_amount(v: Any) -> int:
    digits = re.sub(r"[^\d]", "", str(v or ""))
    return int(digits) if digits else 0


def _dest_from_row(row: dict) -> tuple[str, str, str]:
    """bank_code, account_number, account_name dari baris WD."""
    dest = row.get("destination_bank_account") or {}
    if not isinstance(dest, dict):
        dest = {}
    bank = (
        str(dest.get("bank_code") or "")
        or str((row.get("bank") or {}).get("code") or "")
        or str((row.get("bank") or {}).get("name") or "")
        or str(row.get("fund_method") or "")
    )
    number = str(dest.get("account_number") or row.get("account_number") or "")
    name = str(dest.get("account_name") or row.get("account_name") or "")
    # raw ggengine: "Name / Bank / 123"
    raw = row.get("_raw") or {}
    if (not number or not bank) and isinstance(raw, dict):
        blob = str(raw.get("account_user") or "")
        parts = [p.strip() for p in blob.split("/") if p.strip()]
        if len(parts) >= 3:
            name = name or parts[0]
            bank = bank or parts[1]
            number = number or parts[2]
        elif len(parts) == 2:
            bank = bank or parts[0]
            number = number or parts[1]
    return bank.strip(), re.sub(r"\D", "", number), name.strip()


class WithdrawPoller:
    """Poll pending withdraw, Auto WD (+ PermataPay TF), aksi portal, history."""

    def __init__(
        self,
        panel: Any,
        bot: Any,
        settings: Any,
        interval: float = 8.0,
        pay: PermataPayClient | None = None,
    ):
        self.panel = panel
        self.bot = bot
        self.settings = settings
        self.pay = pay
        self.interval = max(3.0, float(interval or 8))
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None
        self._known: set[str] = set()
        self._snapshots: dict[str, dict] = {}
        self._auto_done: set[str] = set()
        self._tf_done: set[str] = set()  # sudah TF sukses via PermataPay
        self._tf_retry_at: dict[str, float] = {}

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

    @staticmethod
    def _with_panel_pos(rows: list[dict]) -> list[dict]:
        """Tandai urutan baris persis seperti antrian di panel (No. 1..N)."""
        out: list[dict] = []
        pos = 0
        for row in rows:
            item = dict(row or {})
            rid = str(item.get("id") or "")
            if rid.startswith("alert:") or item.get("_alert_only"):
                out.append(item)
                continue
            pos += 1
            item["panel_pos"] = pos
            out.append(item)
        return out

    def seed_existing(self) -> None:
        try:
            rows = self._with_panel_pos(self.panel.list_pending_withdraw())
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
        self._publish_open_ids(rows)
        log.info("seed withdraw pending=%s", len(rows))

    def _loop(self) -> None:
        while not self._stop.is_set():
            try:
                self.tick()
            except Exception:
                log.exception("poller tick error")
            self._stop.wait(self.interval)

    def tick(self) -> None:
        self._recover_tf_timeouts()
        self._process_portal_actions()
        try:
            rows = self._with_panel_pos(self.panel.list_pending_withdraw())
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

        if rows:
            push_withdrawals(self.settings, rows)

        self._publish_open_ids(rows)
        self._auto_transfer_in_range(rows)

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
            done = {**snap, "status": "1", "flag_approve": "1", "approved_by": "panel"}
            self.bot.finalize_withdraw(txid, label, done)
            push_withdrawals(self.settings, [done])
            self._known.discard(key)
            self._snapshots.pop(key, None)

        if len(self._known) > 5000:
            self._known = set(list(self._known)[-2000:])
        if len(self._auto_done) > 3000:
            self._auto_done = set(list(self._auto_done)[-1000:])
        if len(self._tf_done) > 3000:
            self._tf_done = set(list(self._tf_done)[-1000:])

    def _recover_tf_timeouts(self) -> None:
        """TF sudah terkirim tapi hasilnya telat. Cek ulang, jangan kirim uang kedua kali."""
        if not self.pay or not self.pay.cfg.enabled:
            return
        for item in fetch_tf_timeouts(self.settings):
            action_id = int(item.get("id") or 0)
            txid = str(item.get("txid") or "")
            trxid = str(item.get("trxid") or "")
            if not action_id or not txid or not trxid:
                continue
            data = None
            try:
                data = self.pay.get_trx(trxid)
            except PermataPayError as e:
                log.warning("cek ulang TF %s gagal, pakai webhook bila ada: %s", trxid, e)
            hook = fetch_tf_webhook(self.settings, trxid=trxid)
            if hook and hook.get("status") is not None:
                hook_st = int(hook.get("status") or 0)
                live = data.get("result") if isinstance(data, dict) and isinstance(data.get("result"), dict) else data
                live_st = int(live.get("status") or 0) if isinstance(live, dict) else 0
                if data is None or (hook_st in STATUS_OK | STATUS_FAIL and live_st not in STATUS_OK | STATUS_FAIL):
                    data = {"result": hook}
                    log.info("TF %s memakai hasil webhook status=%s", trxid, hook_st)
            if not isinstance(data, dict):
                continue
            result = data.get("result") if isinstance(data.get("result"), dict) else data
            if not isinstance(result, dict):
                continue
            st = int(result.get("status") or 0)
            if st in STATUS_OK:
                self._tf_done.add(txid)
                if time.monotonic() < self._tf_retry_at.get(txid, 0):
                    continue
                via = "auto" if str(item.get("source") or "") == "auto_wd" else "manual"
                try:
                    self._approve_on_panel(
                        txid,
                        {"id": txid},
                        label_prefix="AUTO WD TF" if via == "auto" else "APPROVE+TF",
                        approved_by=via,
                    )
                except PanelError as e:
                    if _already_off_pending(e):
                        report_action_result(self.settings, action_id, ok=True)
                        log.info("TF timeout sudah selesai di panel %s trxid=%s", txid, trxid)
                        continue
                    if _panel_confirm_blocked(e):
                        msg = _tf_ok_panel_blocked_msg(trxid, e)
                        report_action_result(self.settings, action_id, ok=False, error=msg)
                        log.warning("TF sukses tapi panel blokir confirm %s: %s", txid, e)
                        continue
                    log.warning("panel approve setelah TF %s: %s", txid, e)
                    self._tf_retry_at[txid] = time.monotonic() + 180
                    continue
                report_action_result(self.settings, action_id, ok=True)
                log.info("TF timeout pulih %s trxid=%s via=%s", txid, trxid, via)
            elif st in STATUS_FAIL:
                report_action_result(
                    self.settings,
                    action_id,
                    ok=False,
                    error=str(result.get("statusDesc") or result.get("message") or f"TF gagal {st}"),
                )
            else:
                mark_tf_confirming(self.settings, action_id, f"Timeout menunggu hasil TF trxid={trxid}")

    def _publish_open_ids(self, rows: list[dict]) -> None:
        if not getattr(self.panel, "_withdraw_list_trusted", False):
            return
        ids = [
            str(row.get("id") or "")
            for row in rows
            if row.get("id") and not str(row.get("id")).startswith("alert:")
        ]
        try:
            sync_open_withdrawals(self.settings, ids)
        except Exception:
            log.warning("sync open withdrawals failed", exc_info=True)

    def _in_auto_range(self, amount: int) -> bool:
        if not getattr(self.settings, "auto_wd_enabled", False):
            return False
        lo = int(getattr(self.settings, "auto_wd_min", 0) or 0)
        hi = int(getattr(self.settings, "auto_wd_max", 0) or 0)
        if hi <= 0:
            return False
        return lo <= amount <= hi

    def _transfer_wd(self, row: dict) -> dict:
        if not self.pay or not self.pay.cfg.enabled:
            raise PermataPayError("Akun saldo toko ini belum dihubungkan")
        txid = str(row.get("id") or "")
        if txid in self._tf_done:
            return {"skipped": True, "reason": "already_transferred"}
        bank, number, name = _dest_from_row(row)
        gross = _parse_amount(row.get("amount"))
        if not number:
            raise PermataPayError(f"WD {txid}: nomor rekening tujuan kosong")
        amount = gross
        fee = 0
        payer = str(getattr(self.settings, "fee_payer", "store") or "store").strip().lower()
        if payer == "member":
            product = self.pay.resolve_product(bank or "BCA")
            fee = int(self.pay.product_fee(product))
            amount = gross - fee
            if amount < 10_000:
                raise PermataPayError(
                    f"WD {txid}: setelah potong fee Rp {fee} sisa Rp {amount} di bawah minimum transfer"
                )
            log.info(
                "fee member WD %s produk=%s wd=%s fee=%s tf=%s",
                txid,
                product,
                gross,
                fee,
                amount,
            )
        ref_id = self.pay.make_ref_id(str(getattr(self.settings, "client_id", "AWD") or "AWD"), txid)
        log.info(
            "TF WD %s → %s/%s (%s) Rp %s ref=%s",
            txid,
            bank or "?",
            number[-4:] if len(number) >= 4 else number,
            name or "-",
            amount,
            ref_id,
        )
        result = self.pay.transfer_and_wait(
            bank_code=bank or "BCA",
            account_number=number,
            amount=amount,
            ref_id=ref_id,
        )
        self._tf_done.add(txid)
        return result

    def _approve_on_panel(
        self,
        txid: str,
        row: dict | None = None,
        *,
        label_prefix: str = "APPROVE",
        approved_by: str = "manual",
    ) -> dict:
        result = self.panel.process_action(txid, "approve")
        result["approved_by"] = "auto" if approved_by == "auto" else "manual"
        label = result.get("_action_label") or f"{label_prefix} ✅"
        self.bot.finalize_withdraw(txid, label, result)
        push_withdrawals(self.settings, [result])
        self._known.discard(f"withdraw:{txid}")
        self._snapshots.pop(f"withdraw:{txid}", None)
        return result

    def _reject_failed_transfer(self, txid: str, action_id: int, err: BaseException) -> None:
        """Transfer ditolak API karena tujuan tidak valid. Reject di panel, jangan kirim ulang."""
        reason = "Nomor tujuan salah"
        log.warning("TF %s ditolak API, reject otomatis: %s", txid, err)
        try:
            result = self.panel.process_action(txid, "reject", reason=reason)
            result["approved_by"] = "manual"
            label = result.get("_action_label") or "REJECT ❌"
            self.bot.finalize_withdraw(txid, label, result)
            push_withdrawals(self.settings, [result])
            self._known.discard(f"withdraw:{txid}")
            self._snapshots.pop(f"withdraw:{txid}", None)
            self._tf_done.add(txid)
            log.info("auto-reject %s karena nomor tujuan salah", txid)
        except PanelError as pe:
            if _already_off_pending(pe):
                self._tf_done.add(txid)
                log.info("auto-reject %s: baris sudah tidak pending", txid)
            else:
                log.warning("auto-reject panel %s gagal: %s", txid, pe)
        if action_id:
            report_action_result(self.settings, action_id, ok=False, error=str(err))

    def _process_portal_actions(self) -> None:
        actions = claim_portal_actions(self.settings, limit=10)
        # Safety net: reject lebih dulu meski claim sudah mengurutkan.
        actions.sort(
            key=lambda a: (
                0 if str(a.get("action") or "") == "reject" else 1,
                int(a.get("id") or 0),
            )
        )
        for act in actions:
            action_id = int(act.get("id") or 0)
            txid = str(act.get("txid") or "")
            action = str(act.get("action") or "")
            reason = str(act.get("reason") or "")
            if not action_id or not txid:
                continue
            try:
                if action == "approve":
                    snap = self._snapshots.get(f"withdraw:{txid}") or {"id": txid, "txid": txid}
                    # Di atas max (atau Auto WD off): Approve di portal → TF dulu → validasi panel
                    try:
                        tf = self._transfer_wd(snap)
                        log.info("portal approve TF OK %s → %s", txid, tf.get("trxid") or tf.get("refid"))
                    except PermataPayError as e:
                        log.warning("portal approve TF gagal %s: %s", txid, e)
                        if str(e).startswith("Timeout menunggu hasil TF"):
                            mark_tf_confirming(self.settings, action_id, str(e))
                        elif _destination_rejected(e):
                            self._reject_failed_transfer(txid, action_id, e)
                        else:
                            report_action_result(self.settings, action_id, ok=False, error=str(e))
                        continue
                    trxid = str(tf.get("trxid") or tf.get("kode") or "")
                    try:
                        self._approve_on_panel(txid, snap, label_prefix="APPROVE+TF", approved_by="manual")
                    except PanelError as e:
                        log.warning("portal approve panel %s gagal (TF sudah sukses, tidak kirim ulang): %s", txid, e)
                        if _already_off_pending(e):
                            report_action_result(self.settings, action_id, ok=True)
                            log.info("portal approve %s sudah tidak pending, TF tidak dikirim ulang", txid)
                        elif trxid:
                            mark_tf_confirming(
                                self.settings,
                                action_id,
                                f"Timeout menunggu hasil TF trxid={trxid}",
                            )
                        else:
                            report_action_result(self.settings, action_id, ok=False, error=str(e))
                        continue
                    except Exception as e:
                        # httpx timeout dll. setelah TF sukses — jangan dianggap gagal kirim uang.
                        log.warning(
                            "portal approve panel %s error setelah TF sukses (tidak kirim ulang): %s",
                            txid,
                            e,
                        )
                        if trxid:
                            mark_tf_confirming(
                                self.settings,
                                action_id,
                                f"Timeout menunggu hasil TF trxid={trxid}",
                            )
                        else:
                            report_action_result(
                                self.settings,
                                action_id,
                                ok=False,
                                error="Koneksi ke panel timeout setelah transfer. Jangan approve ulang.",
                            )
                        continue
                    report_action_result(self.settings, action_id, ok=True)
                    log.info("portal action approve %s OK (TF+panel)", txid)
                else:
                    result = self.panel.process_action(txid, action, reason=reason)
                    result["approved_by"] = "manual"
                    label = result.get("_action_label") or "REJECT ❌"
                    self.bot.finalize_withdraw(txid, label, result)
                    push_withdrawals(self.settings, [result])
                    report_action_result(self.settings, action_id, ok=True)
                    self._known.discard(f"withdraw:{txid}")
                    self._snapshots.pop(f"withdraw:{txid}", None)
                    log.info("portal action %s %s OK", action, txid)
            except PanelError as e:
                log.warning("portal action %s %s failed: %s", action, txid, e)
                report_action_result(self.settings, action_id, ok=False, error=str(e))
            except Exception as e:
                log.exception("portal action error")
                report_action_result(self.settings, action_id, ok=False, error=str(e))

    def _auto_transfer_in_range(self, rows: list[dict]) -> None:
        """Nominal di rentang Auto WD: TF PermataPay → approve panel."""
        if not getattr(self.settings, "auto_wd_enabled", False):
            return
        lo = int(getattr(self.settings, "auto_wd_min", 0) or 0)
        hi = int(getattr(self.settings, "auto_wd_max", 0) or 0)
        if hi <= 0:
            return
        for row in rows:
            txid = str(row.get("id") or "")
            if not txid or txid.startswith("alert:") or row.get("_alert_only"):
                continue
            if txid in self._auto_done or txid in getattr(self.bot, "_finalized", set()):
                continue
            amt = _parse_amount(row.get("amount"))
            if amt < lo or amt > hi:
                # di atas max → tunggu Approve manual di portal
                continue
            self._auto_done.add(txid)
            report_awd_progress(self.settings, txid, "Auto WD: mengirim transfer…")
            pp_trx = ""
            try:
                tf = self._transfer_wd(row)
                pp_trx = str(tf.get("trxid") or tf.get("kode") or "")
                log.info(
                    "auto-wd TF OK %s amount=%s (range %s-%s) trxid=%s",
                    txid,
                    amt,
                    lo,
                    hi,
                    pp_trx,
                )
                if pp_trx:
                    report_awd_progress(
                        self.settings,
                        txid,
                        f"Auto WD: transfer terkirim, menunggu approve panel (TRX-{pp_trx})",
                    )
                self._approve_on_panel(txid, row, label_prefix="AUTO WD TF", approved_by="auto")
                report_awd_progress(self.settings, txid, "", clear=True, ok=True)
            except PermataPayError as e:
                log.warning("auto-wd TF %s failed: %s", txid, e)
                err = str(e)
                if _destination_rejected(e):
                    report_awd_progress(self.settings, txid, err, clear=True, ok=False)
                    self._reject_failed_transfer(txid, 0, e)
                elif err.startswith("Timeout menunggu hasil TF"):
                    # Uang mungkin sudah terkirim — jangan TF ulang; biarkan recovery + ref 46.
                    m = re.search(r"trxid=(\d+)", err)
                    if m:
                        self._tf_done.add(txid)
                    report_awd_progress(self.settings, txid, err)
                elif "sudah terpakai (46)" in err:
                    # Ref bentrok tanpa trxid: anggap sudah pernah TF, jangan spam kirim ulang.
                    self._tf_done.add(txid)
                    report_awd_progress(self.settings, txid, f"Auto WD: {err}", clear=True, ok=False)
                else:
                    report_awd_progress(self.settings, txid, f"Auto WD: {err}", clear=True, ok=False)
                    self._auto_done.discard(txid)
            except PanelError as e:
                log.warning("auto-wd panel approve %s failed (TF mungkin sudah sukses): %s", txid, e)
                if _already_off_pending(e):
                    report_awd_progress(self.settings, txid, "", clear=True, ok=True)
                elif _panel_confirm_blocked(e):
                    # TF sudah sukses; hak panel tidak cukup. Jangan loop "masih dicek".
                    if pp_trx:
                        self._tf_done.add(txid)
                    report_awd_progress(
                        self.settings,
                        txid,
                        _tf_ok_panel_blocked_msg(pp_trx, e),
                        clear=True,
                        ok=False,
                    )
                elif pp_trx:
                    # Sementara: samakan format recovery supaya worker cek TF lalu approve lagi.
                    report_awd_progress(
                        self.settings,
                        txid,
                        f"Timeout menunggu hasil TF trxid={pp_trx}",
                    )
                else:
                    report_awd_progress(
                        self.settings,
                        txid,
                        f"Auto WD: transfer sudah terkirim, menunggu konfirmasi panel ({e})",
                    )
            except Exception as e:
                self._auto_done.discard(txid)
                report_awd_progress(self.settings, txid, f"Auto WD: gagal memproses ({e})", clear=True, ok=False)
                log.exception("auto-wd error")
