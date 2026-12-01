# Starts the zero-dependency static server that ships with this app.
#
# Defaults to port 80 so the app opens at a clean http://localhost/ — unlike Linux/macOS,
# Windows does NOT reserve ports below 1024 for administrators, so no elevation is needed.
# Pass a different port as the first argument if 80 is already taken (IIS, another dev server):
#   powershell -ExecutionPolicy Bypass -File build\serve.ps1 8080
#
# Usage:
#   powershell -ExecutionPolicy Bypass -File build\serve.ps1
param([int]$Port = 80)

$ErrorActionPreference = "Stop"
$ROOT = Split-Path -Parent $PSScriptRoot

# Prefer an explicit Node install on PATH; fall back to the well-known Program Files location so
# the script still works in shells where Node's directory was never added to PATH.
$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) { $node = "C:\Program Files\nodejs\node.exe" }
if (-not (Test-Path $node)) {
  Write-Error "Node.js tidak ditemukan. Install Node.js dulu, atau jalankan dengan bun: bun run build/serve.js"
}

Write-Host "Menyajikan Mushaf Hifz dari $ROOT"
Write-Host "  -> http://localhost$(if ($Port -ne 80) { ":$Port" })/"
Write-Host "(Ctrl+C untuk berhenti)"
& $node (Join-Path $ROOT "build\serve.js") $Port
