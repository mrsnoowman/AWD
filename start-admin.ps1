$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

if (-not (Test-Path .\.venv\Scripts\python.exe)) {
  python -m venv .venv
  .\.venv\Scripts\python.exe -m pip install -U pip
  .\.venv\Scripts\python.exe -m pip install -r requirements.txt
}

if (-not (Test-Path .\.env)) {
  Copy-Item .\.env.example .\.env
}

Write-Host "AutoWD Admin → http://127.0.0.1:8091/admin/"
Write-Host "Portal toko  → http://127.0.0.1:8091/portal/"
Set-Location .\admin
& ..\.venv\Scripts\python.exe server.py
