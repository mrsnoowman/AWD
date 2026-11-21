$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

if (-not (Test-Path .\.venv\Scripts\python.exe)) {
  python -m venv .venv
  .\.venv\Scripts\python.exe -m pip install -U pip
  .\.venv\Scripts\python.exe -m pip install -r requirements.txt
}

if (-not (Test-Path .\.env)) {
  Write-Host "Buat .env dulu (lihat .env.example) — isi CLIENT_ID + CLIENT_KEY dari admin."
  exit 1
}

$env:PYTHONPATH = "."
& .\.venv\Scripts\python.exe main.py
