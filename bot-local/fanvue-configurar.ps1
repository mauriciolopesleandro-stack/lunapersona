# Guarda o Client ID e o Client Secret do app do Fanvue no PC (.secrets/fanvue.env,
# fora do git). O segredo nao aparece na tela e nunca passa pelo chat.
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$dir = Join-Path $root ".secrets"
New-Item -ItemType Directory -Force $dir | Out-Null
$file = Join-Path $dir "fanvue.env"

Write-Host "Fanvue da Cleuza - credenciais do app" -ForegroundColor Cyan
$id = (Read-Host "1) Client ID (cole e Enter)").Trim()
$sec = Read-Host "2) Client Secret - cole e Enter (nao aparece)" -AsSecureString
$plain = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)).Trim()
if (-not $id -or -not $plain) { Write-Host "Faltou o ID ou o segredo. Nada foi salvo." -ForegroundColor Red; exit 1 }
if (Test-Path $file) { Copy-Item $file "$file.bak-$(Get-Date -Format yyyyMMdd-HHmmss)" }
Set-Content -Path $file -Encoding ascii -Value @("FANVUE_CLIENT_ID=$id", "FANVUE_CLIENT_SECRET=$plain", "FANVUE_REDIRECT=http://127.0.0.1:8790/callback")
Write-Host ""
Write-Host "Salvo em $file" -ForegroundColor Green
Write-Host "Client ID: ok   Client Secret: ok ($($plain.Length) caracteres)"
Write-Host "Pode fechar esta janela e avisar o Claude."
