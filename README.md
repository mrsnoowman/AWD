# AutoWD Bot

Sistem **Auto Withdraw**: panel admin + bot Telegram yang login ke panel admin toko dan memantau transaksi **withdrawal** saja.

## Komponen

1. **Admin panel** (`/admin/`) — kelola bot Telegram & toko (kredensial panel admin)
2. **Portal toko** (`/portal/`) — tiap toko dapat user sendiri untuk melihat history WD-nya
3. **Worker bot** — login ke panel admin toko, poll pending withdraw, notif Telegram, simpan history ke admin

## Alur setup

1. Jalankan admin
2. **Bot Telegram** → tambah bot (token BotFather)
3. **Toko baru** → pilih bot + isi URL/user/pass panel admin + Chat ID Telegram  
   → dapat `CLIENT_ID`, `CLIENT_KEY`, plus **username/password portal**
4. Worker `.env` hanya butuh ID + Key + license server
5. Pemilik toko login ke `/portal/` untuk lihat history WD

## Jalankan admin

```powershell
cd C:\MrSnowman\AutoWDBot
.\start-admin.ps1
```

- Admin: http://127.0.0.1:8091/admin/  (`admin` / `password`)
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

## Scope saat ini

- Poll **withdraw** saja (belum auto-approve)
- Notifikasi Telegram + `/pending`
- History WD tersimpan per toko (admin & portal)
- Vendor panel: **idnpaito / agwl / monaco** (PIN via notes `PIN 1111`)

## Berikutnya (belum)

- Auto approve / reject WD dari Telegram
- Vendor panel lain (GGEngine, dll)
