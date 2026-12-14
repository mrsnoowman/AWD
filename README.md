# AutoWD Bot

Sistem **Auto Withdraw**: panel admin + bot Telegram yang login ke panel admin toko dan memantau transaksi **withdrawal** saja.

## Komponen

1. **Manage panel** (path rahasia, default `/awd-manage/`) — kelola toko
2. **Portal toko** (`/portal/`) — history WD, Approve/Reject, setting Auto WD
3. **Worker** — login ke panel admin toko, poll WD, Auto WD / aksi portal (Telegram **opsional**)

Path UI manage diubah lewat `ADMIN_UI_PATH` di `.env`. Root `/` → portal; `/admin` sengaja 404.

## Alur setup

1. Jalankan manage panel
2. **Toko baru** → isi URL/user/pass panel admin (bot Telegram boleh kosong)  
   → dapat `CLIENT_ID`, `CLIENT_KEY`, plus **username/password portal**
3. Worker `.env` hanya butuh ID + Key + license server
4. Pemilik toko login `/portal/` — Approve/Reject atau aktifkan Auto WD
5. (Opsional nanti) sambungkan bot Telegram di menu Bots

## Jalankan admin

```powershell
cd C:\MrSnowman\AutoWDBot
.\start-admin.ps1
```

- Admin: http://127.0.0.1:8091/awd-manage/  (`admin` / `password`) — ubah path di `ADMIN_UI_PATH`
- Portal: http://127.0.0.1:8091/portal/

## Jalankan worker

`.env`:

```env
CLIENT_ID=AWD-XXXXXXXXXX
CLIENT_KEY=awd_...
LICENSE_SERVER_URL=http://127.0.0.1:8091
DEVICE_NAME=auto-wd-worker
LOG_LEVEL=INFO
```

```powershell
.\start-worker.ps1
```

## Auto WD + PermataPay

Alur transfer rekening tujuan (H2H [PermataPay](https://permatapay.com/docs)):

| Kondisi | Perilaku |
| --- | --- |
| Nominal **dalam** min–max Auto WD | Worker **TF** ke rek tujuan → setelah sukses **approve** di panel |
| Nominal **di atas** max | Tunggu **Approve** di portal → worker **TF** → approve panel |
| Reject di portal | Reject di panel (tanpa TF) |

Isi di `.env`:

```env
PERMATAPAY_USERNAME=...
PERMATAPAY_APIKEY=...
PERMATAPAY_MEMBER_ID=...
PERMATAPAY_PIN=...
PERMATAPAY_PASSWORD=...
```

Webhook (opsional, daftarkan ke PermataPay): `POST http://<host>:8091/api/permatapay/webhook`

IP public server harus di-whitelist di akun PermataPay.

## Scope saat ini

- Poll withdraw + Auto WD (TF PermataPay + approve panel)
- Portal Approve/Reject
- History WD per toko
- Vendor panel: **ggengine**, **idnpaito / agwl / monaco**
