# Liga o bot de vendas no PC e aponta o Telegram para ele.
#  1) compila frontend/api (o mesmo codigo da Vercel)
#  2) sobe o servidor em 127.0.0.1:8787 (se ja nao estiver de pe)
#  3) abre o endereco publico pelo Tailscale Funnel
#  4) aponta os bots da Cleuza para o PC (a Oracle so assume se o PC cair)
param([switch]$SemWebhook)
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$front = Join-Path $root "frontend"
$logs = Join-Path $PSScriptRoot "logs"
New-Item -ItemType Directory -Force $logs | Out-Null
$port = 8787
$public = "https://leandrolopes.tail5ce6a0.ts.net"

function Test-Saude([string]$u) {
  try { return (Invoke-RestMethod -TimeoutSec 8 "$u/saude").ok -eq $true } catch { return $false }
}

Write-Host "1/4 compilando..."
& (Join-Path $front "node_modules\.bin\tsc.cmd") -p (Join-Path $front "tsconfig.bot.json")
Set-Content -Path (Join-Path $front ".bot-build\package.json") -Value '{"type":"module"}' -Encoding ascii

Write-Host "2/4 servidor..."
if (-not (Test-Saude "http://127.0.0.1:$port")) {
  $env:PUBLIC_APP_URL = $public
  $env:BOT_HOST_NAME = "pc"
  $stamp = Get-Date -Format yyyyMMdd
  Start-Process -WindowStyle Hidden -FilePath "node" -ArgumentList "`"$PSScriptRoot\server.mjs`"" `
    -RedirectStandardOutput (Join-Path $logs "bot-$stamp.log") -RedirectStandardError (Join-Path $logs "bot-$stamp.err.log")
  Start-Sleep -Seconds 3
  if (-not (Test-Saude "http://127.0.0.1:$port")) { throw "O servidor nao subiu. Veja $logs" }
}

Write-Host "3/4 endereco publico (Tailscale Funnel)..."
& tailscale funnel --bg $port | Out-Null
Start-Sleep -Seconds 2
if (-not (Test-Saude $public)) { throw "O Funnel nao respondeu em $public (Funnel ligado na conta do Tailscale?)" }

if (-not $SemWebhook) {
  Write-Host "4/4 apontando os bots da Cleuza para o PC..."
  & node (Join-Path $PSScriptRoot "webhook.mjs") $public cleuza
}
Write-Host "Bot no ar: $public" -ForegroundColor Green
