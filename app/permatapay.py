from __future__ import annotations

import hashlib
import json
import logging
import re
import time
from dataclasses import dataclass
from datetime import date, timedelta
from typing import Any

import httpx

log = logging.getLogger(__name__)

# Status final sukses / gagal (lihat docs)
STATUS_OK = {20}
STATUS_FAIL = {40, 43, 45, 46, 47, 50, 52, 53, 54, 55, 56, 58, 61, 69}
STATUS_PENDING = {0, 1, 2, 200}

# Kode produk → nama tampilan (untuk dropdown admin)
PRODUCT_LABELS: dict[str, str] = {
    "ALLOP": "Allo", "ANZP": "ANZ", "BALIP": "BPD Bali", "BANTENP": "BPD Banten",
    "BCAP": "BCA", "BCASJ": "BCA Syariah", "BIIP": "BII", "BJBP": "BJB",
    "BJBSP": "BJB Syariah", "BJJP": "Jasa Jakarta", "BNIP": "BNI", "BPDP": "BPD Aceh",
    "BRIP": "BRI", "BSIP": "BSI", "BTNP": "BTN", "BTNSP": "BTN Syariah", "BTPNP": "BTPN",
    "BUKOPIP": "Bukopin", "CIMBP": "CIMB", "CITIP": "Citibank", "DANAMONP": "Danamon",
    "DBSP": "DBS", "DIYP": "BPD DIY", "DKIP": "DKI Jakarta", "EKAP": "Eka Bank",
    "GANESHP": "Ganesha", "HSBCP": "HSBC", "ICBCP": "ICBC", "JAGOP": "Jago",
    "JAMBIP": "Jambi", "JATENGP": "Jateng", "JATIMP": "Jatim", "JENIUSP": "Jenius",
    "KALBARP": "Kalbar", "KALSELP": "Kalsel", "KALTENGP": "Kalteng", "KALTIMP": "Kaltim",
    "KROMP": "Krom", "LAMPP": "Lampung", "MALUKUP": "Maluku", "MANDIRIP": "Mandiri",
    "MANTASP": "Mandiri Taspen", "MASPIOP": "Maspion", "MEGAP": "Mega",
    "MEGASP": "Mega Syariah", "MYBANKP": "MyBank", "MYPDP": "Mayapada", "NOBUP": "Nobu",
    "OCBCP": "OCBC", "PANINP": "Panin", "PERMATAP": "Permata", "SEABANKP": "Seabank",
    "SINARP": "Sinarmas", "SULSELP": "Sulselbar", "SULTENGP": "Sulteng", "SULTRAP": "Sultra",
    "SULUTP": "Sulutgo", "SUMSELP": "Sumsel Babel", "SUMUTP": "Sumut", "SUPERP": "Superbank",
    "UOBP": "UOB", "YUDHAP": "Neo",
    "DANAP": "DANA", "GOPAYP": "GoPay", "LINKP": "LINK", "OVOP": "OVO", "SHOPEYP": "ShopeePay",
}

# Nama bank / e-wallet (lowercase) → kode produk PermataPay (sumber: daftar kode H2H)
DEFAULT_PRODUCT_MAP = {
    # Bank
    "allo": "ALLOP",
    "anz": "ANZP",
    "bpd bali": "BALIP",
    "bpd banten": "BANTENP",
    "bca": "BCAP",
    "bca syariah": "BCASJ",
    "bii": "BIIP",
    "bjb": "BJBP",
    "bjb syariah": "BJBSP",
    "jasa jakarta": "BJJP",
    "bni": "BNIP",
    "bpd aceh": "BPDP",
    "bri": "BRIP",
    "bsi": "BSIP",
    "btn": "BTNP",
    "btn syariah": "BTNSP",
    "btpn": "BTPNP",
    "bukopin": "BUKOPIP",
    "cimb": "CIMBP",
    "cimb niaga": "CIMBP",
    "citibank": "CITIP",
    "danamon": "DANAMONP",
    "dbs": "DBSP",
    "bpd diy": "DIYP",
    "dki jakarta": "DKIP",
    "eka bank": "EKAP",
    "ganesha": "GANESHP",
    "hsbc": "HSBCP",
    "icbc": "ICBCP",
    "jago": "JAGOP",
    "jambi": "JAMBIP",
    "jateng": "JATENGP",
    "jatim": "JATIMP",
    "jenius": "JENIUSP",
    "kalbar": "KALBARP",
    "kalsel": "KALSELP",
    "kalteng": "KALTENGP",
    "kaltim": "KALTIMP",
    "krom": "KROMP",
    "lampung": "LAMPP",
    "maluku": "MALUKUP",
    "mandiri": "MANDIRIP",
    "mandiri taspen": "MANTASP",
    "maspion": "MASPIOP",
    "mega": "MEGAP",
    "mega syariah": "MEGASP",
    "mybank": "MYBANKP",
    "mayapada": "MYPDP",
    "nobu": "NOBUP",
    "ocbc": "OCBCP",
    "panin": "PANINP",
    "permata": "PERMATAP",
    "seabank": "SEABANKP",
    "sinarmas": "SINARP",
    "sulselbar": "SULSELP",
    "sulteng": "SULTENGP",
    "sultra": "SULTRAP",
    "sulut": "SULUTP",
    "sumsel babel": "SUMSELP",
    "sumut": "SUMUTP",
    "superbank": "SUPERP",
    "uob": "UOBP",
    "neo": "YUDHAP",
    # E-wallet
    "dana": "DANAP",
    "gopay": "GOPAYP",
    "link": "LINKP",
    "linkaja": "LINKP",
    "ovo": "OVOP",
    "shopeepay": "SHOPEYP",
    "shopee": "SHOPEYP",
}


class PermataPayError(RuntimeError):
    def __init__(self, message: str, payload: Any = None):
        super().__init__(message)
        self.payload = payload


@dataclass(frozen=True)
class PermataPayConfig:
    base_url: str
    username: str
    apikey: str
    member_id: str
    pin: str
    password: str
    product_map: dict[str, str]
    # Sebagian besar TF sukses selesai <35s. Timeout lebih pendek melepas
    # antrian portal (reject/approve lain) — sisanya lewat jalur confirming.
    poll_timeout_sec: float = 55.0
    poll_interval_sec: float = 2.5

    @property
    def enabled(self) -> bool:
        return bool(self.username and self.apikey and self.member_id)


def _md5(s: str) -> str:
    return hashlib.md5(s.encode("utf-8")).hexdigest()


def _parse_product_map(raw: str) -> dict[str, str]:
    out = dict(DEFAULT_PRODUCT_MAP)
    text = (raw or "").strip()
    if not text:
        return out
    if text.startswith("{"):
        try:
            data = json.loads(text)
            if isinstance(data, dict):
                for k, v in data.items():
                    out[str(k).strip().lower()] = str(v).strip()
        except Exception:
            log.warning("PERMATAPAY_PRODUCT_MAP JSON invalid")
        return out
    for part in text.replace(";", ",").split(","):
        if ":" not in part:
            continue
        k, v = part.split(":", 1)
        k, v = k.strip().lower(), v.strip()
        if k and v:
            out[k] = v
    return out


def load_permatapay_config() -> PermataPayConfig:
    import os

    base = (os.getenv("PERMATAPAY_BASE_URL") or "https://permatapay.com/access/api/v1/").strip()
    if not base.endswith("/"):
        base += "/"
    return PermataPayConfig(
        base_url=base,
        username=(os.getenv("PERMATAPAY_USERNAME") or "").strip(),
        apikey=(os.getenv("PERMATAPAY_APIKEY") or "").strip(),
        member_id=(os.getenv("PERMATAPAY_MEMBER_ID") or "").strip(),
        pin=(os.getenv("PERMATAPAY_PIN") or "").strip(),
        password=(os.getenv("PERMATAPAY_PASSWORD") or "").strip(),
        product_map=_parse_product_map(os.getenv("PERMATAPAY_PRODUCT_MAP") or ""),
        poll_timeout_sec=float(os.getenv("PERMATAPAY_POLL_TIMEOUT_SEC") or 90),
        poll_interval_sec=float(os.getenv("PERMATAPAY_POLL_INTERVAL_SEC") or 3),
    )


class PermataPayClient:
    """Client H2H PermataPay — transfer WD ke rekening tujuan via POST /trx."""

    def __init__(self, cfg: PermataPayConfig):
        self.cfg = cfg
        self._fee_cache: dict[str, tuple[int, float]] = {}
        self._http = httpx.Client(
            base_url=cfg.base_url,
            timeout=60.0,
            transport=httpx.HTTPTransport(local_address="0.0.0.0"),
            headers={"Content-Type": "application/json", "Accept": "application/json"},
        )

    def close(self) -> None:
        self._http.close()

    def _post(self, path: str, body: dict) -> dict:
        r = self._http.post(path.lstrip("/"), json=body)
        try:
            data = r.json()
        except Exception as e:
            raise PermataPayError(f"PermataPay non-JSON HTTP {r.status_code}: {r.text[:200]}") from e
        if not isinstance(data, dict):
            raise PermataPayError(f"PermataPay respons tidak valid: {data!r}")
        return data

    def balance(self) -> dict:
        sign = _md5(self.cfg.username + self.cfg.apikey + self.cfg.member_id)
        data = self._post(
            "balance",
            {"username": self.cfg.username, "memberID": self.cfg.member_id, "sign": sign},
        )
        if int(data.get("status") or 0) not in STATUS_OK and data.get("saldo") is None:
            raise PermataPayError(str(data.get("message") or data.get("status_desc") or "cek saldo gagal"), data)
        return data

    def resolve_product(self, bank_code: str) -> str:
        key = re.sub(r"\s+", " ", str(bank_code or "").strip().lower())
        if not key:
            raise PermataPayError("Kode bank kosong — tidak bisa mapping produk PermataPay")
        # Sudah berupa kode produk resmi (mis. BCAP, BCASJ) → pakai langsung
        code = key.upper().replace(" ", "")
        if code in set(self.cfg.product_map.values()):
            return code
        if key in self.cfg.product_map:
            return self.cfg.product_map[key]
        # fuzzy contains
        for k, v in self.cfg.product_map.items():
            if k in key or key in k:
                return v
        # fallback: uppercase token tanpa spasi
        token = re.sub(r"[^a-z0-9]", "", key).upper()
        if token:
            return self.cfg.product_map.get(token.lower(), token)
        raise PermataPayError(f"Produk PermataPay tidak ditemukan untuk bank={bank_code!r}")

    def product_fee(self, product: str) -> int:
        """Biaya admin produk, dari transfer sukses terakhir: harga − qty.

        Cache 10 menit. None tidak dipakai — kalau belum ada sampel, TF ditahan.
        """
        code = str(product or "").strip().upper()
        if not code:
            raise PermataPayError("Kode produk kosong — fee tidak bisa dicek")
        now = time.monotonic()
        hit = self._fee_cache.get(code)
        if hit and now - hit[1] < 600:
            return hit[0]
        today = date.today()
        data = self.get_trx_history(
            tgl_awal=(today - timedelta(days=30)).isoformat(),
            tgl_akhir=today.isoformat(),
            limit=1000,
        )
        items = data.get("result") if isinstance(data, dict) and isinstance(data.get("result"), list) else []
        best_at = ""
        best_fee: int | None = None
        for it in items:
            if not isinstance(it, dict):
                continue
            prod = str(it.get("kode_produk") or it.get("product") or "").strip().upper()
            if prod != code:
                continue
            try:
                st = int(it.get("status") or 0)
                qty = int(float(it.get("qty") or 0))
                harga = int(float(it.get("harga") or 0))
            except (TypeError, ValueError):
                continue
            if st not in STATUS_OK or qty < 10_000 or harga < qty:
                continue
            at = str(it.get("tgl_entri") or it.get("tgl_status") or "")
            fee = harga - qty
            if best_fee is None or at >= best_at:
                best_at = at
                best_fee = fee
        if best_fee is None:
            raise PermataPayError(
                f"Fee PermataPay untuk {code} belum ketahuan. "
                "Butuh minimal 1 transfer sukses produk ini dulu."
            )
        self._fee_cache[code] = (best_fee, now)
        log.info("fee PermataPay %s = %s (riwayat %s)", code, best_fee, best_at or "-")
        return best_fee

    @staticmethod
    def make_ref_id(client_id: str, txid: str) -> str:
        raw = f"AWD-{client_id[-6:]}-{txid}"
        safe = re.sub(r"[^A-Za-z0-9_\-]", "", raw)[:40]
        return safe or f"AWD-{int(time.time())}"

    def transfer(
        self,
        *,
        product: str,
        dest: str,
        amount: int,
        ref_id: str,
    ) -> dict:
        if not self.cfg.enabled:
            raise PermataPayError("PermataPay belum dikonfigurasi (username/apikey/memberID)")
        if not self.cfg.pin or not self.cfg.password:
            raise PermataPayError(
                "PERMATAPAY_PIN / PERMATAPAY_PASSWORD belum diisi di .env — wajib untuk POST /trx"
            )
        dest_clean = re.sub(r"\D", "", str(dest or ""))
        if len(dest_clean) < 5:
            raise PermataPayError(f"Nomor rekening tujuan tidak valid: {dest!r}")
        if amount < 10_000:
            raise PermataPayError(f"Nominal TF terlalu kecil ({amount}) — min API 10.000")
        if amount > 2_000_000:
            raise PermataPayError(f"Nominal TF terlalu besar ({amount}) — max API 2.000.000")

        sign = _md5(self.cfg.username + self.cfg.apikey + ref_id)
        body = {
            "username": self.cfg.username,
            "product": str(product).strip(),
            "qty": str(int(amount)),
            "dest": dest_clean,
            "refID": ref_id,
            "memberID": self.cfg.member_id,
            "pin": self.cfg.pin,
            "password": self.cfg.password,
            "sign": sign,
        }
        log.info(
            "permatapay /trx product=%s dest=%s…%s amount=%s ref=%s",
            product,
            dest_clean[:4],
            dest_clean[-3:],
            amount,
            ref_id,
        )
        data = self._post("trx", body)
        st = int(data.get("status") or 0)
        # 46 = double ref → ambil status existing
        if st in STATUS_FAIL and st != 46:
            raise PermataPayError(
                str(data.get("message") or data.get("status_desc") or f"TF gagal status={st}"),
                data,
            )
        return data

    def get_trx(self, trxid: int | str) -> dict:
        tid = str(trxid)
        sign = _md5(self.cfg.username + self.cfg.apikey + tid)
        data = self._post("GetTrx", {"username": self.cfg.username, "trxid": int(tid) if tid.isdigit() else tid, "sign": sign})
        return data

    def get_trx_history(
        self,
        *,
        tgl_awal: str,
        tgl_akhir: str,
        limit: int = 50,
    ) -> dict:
        """POST /GetTrxHistory — tgl_awal/tgl_akhir format YYYY-MM-DD."""
        if not self.cfg.enabled:
            raise PermataPayError("PermataPay belum dikonfigurasi")
        lim = max(1, min(1000, int(limit or 50)))
        sign = _md5(self.cfg.username + self.cfg.apikey + self.cfg.member_id)
        return self._post(
            "GetTrxHistory",
            {
                "username": self.cfg.username,
                "kode_reseller": self.cfg.member_id,
                "tgl_awal": str(tgl_awal).strip(),
                "tgl_akhir": str(tgl_akhir).strip(),
                "limit": lim,
                "sign": sign,
            },
        )

    def create_deposit_ticket(self, amount: int) -> dict:
        """POST /saldo — buat tiket deposit top-up saldo mitra."""
        if not self.cfg.enabled:
            raise PermataPayError("PermataPay belum dikonfigurasi")
        if not self.cfg.pin or not self.cfg.password:
            raise PermataPayError("PIN/password belum diisi — wajib untuk tiket deposit")
        amt = int(amount)
        if amt < 10_000:
            raise PermataPayError("Nominal deposit minimal Rp 10.000")
        if amt > 100_000_000:
            raise PermataPayError("Nominal deposit terlalu besar")
        sign = _md5(self.cfg.username + self.cfg.apikey + str(amt))
        return self._post(
            "saldo",
            {
                "username": self.cfg.username,
                "memberid": self.cfg.member_id,
                "amount": str(amt),
                "pin": self.cfg.pin,
                "password": self.cfg.password,
                "sign": sign,
            },
        )

    @staticmethod
    def _dest_fail_message(row: dict | None) -> str:
        """Pesan tujuan salah dari payload meski status belum final."""
        if not isinstance(row, dict):
            return ""
        text = " ".join(
            str(row.get(k) or "")
            for k in ("message", "statusDesc", "status_desc", "sn")
        ).lower()
        needles = (
            "nomor tujuan salah",
            "tujuan salah",
            "rekening tidak valid",
            "nomor tidak valid",
            "tidak terdaftar",
        )
        return next((n for n in needles if n in text), "")

    def wait_final(self, trxid: int | str | None, *, seed: dict | None = None) -> dict:
        """Poll GetTrx sampai status final. Jika trxid belum ada, pakai seed status."""
        if seed:
            st = int(seed.get("status") or 0)
            if st in STATUS_OK:
                return seed
            if st in STATUS_FAIL and st != 46:
                raise PermataPayError(
                    str(seed.get("message") or seed.get("status_desc") or f"TF gagal status={st}"),
                    seed,
                )
            dest = self._dest_fail_message(seed)
            if dest:
                raise PermataPayError(str(seed.get("message") or seed.get("status_desc") or dest), seed)
        if not trxid:
            # belum ada trxid — anggap masih proses; tanpa poll id kita tidak bisa cek
            raise PermataPayError(
                "TF diterima tanpa trxid — tunggu webhook / cek manual di PermataPay",
                seed,
            )

        deadline = time.monotonic() + max(10.0, self.cfg.poll_timeout_sec)
        last: dict = seed or {}
        while time.monotonic() < deadline:
            try:
                data = self.get_trx(trxid)
            except Exception as e:
                log.warning("GetTrx %s error: %s", trxid, e)
                time.sleep(self.cfg.poll_interval_sec)
                continue
            result = data.get("result") if isinstance(data.get("result"), dict) else data
            last = result if isinstance(result, dict) else {"raw": data}
            st = int(last.get("status") or 0)
            if st in STATUS_OK:
                return last
            if st in STATUS_FAIL:
                raise PermataPayError(
                    str(last.get("statusDesc") or last.get("status_desc") or last.get("message") or f"TF gagal {st}"),
                    last,
                )
            dest = self._dest_fail_message(last if isinstance(last, dict) else None)
            if dest:
                raise PermataPayError(
                    str(last.get("message") or last.get("statusDesc") or last.get("status_desc") or dest),
                    last if isinstance(last, dict) else {"message": dest},
                )
            time.sleep(self.cfg.poll_interval_sec)
        raise PermataPayError(f"Timeout menunggu hasil TF trxid={trxid}", last)

    def transfer_and_wait(
        self,
        *,
        bank_code: str,
        account_number: str,
        amount: int,
        ref_id: str,
    ) -> dict:
        product = self.resolve_product(bank_code)
        submitted = self.transfer(
            product=product,
            dest=account_number,
            amount=amount,
            ref_id=ref_id,
        )
        trxid = submitted.get("trxid") or submitted.get("kode")
        st = int(submitted.get("status") or 0)
        if st == 46:
            # Ref yang sama sudah pernah dikirim. Jangan anggap transfer baru.
            log.info("TF ref sudah ada (46), tidak kirim ulang ref=%s trxid=%s", ref_id, trxid or "-")
            if not trxid:
                raise PermataPayError(
                    f"Ref {ref_id} sudah terpakai (46) tetapi trxid tidak kembali",
                    submitted,
                )
            final = self.wait_final(trxid)
            return {
                **final,
                "trxid": final.get("kode") or trxid,
                "refid": ref_id,
                "_product": product,
                "_duplicate": True,
                "_final": True,
            }
        if st in STATUS_OK:
            return {**submitted, "_product": product, "_final": True}
        final = self.wait_final(trxid, seed=submitted)
        return {**final, "trxid": final.get("kode") or trxid, "refid": ref_id, "_product": product, "_final": True}
