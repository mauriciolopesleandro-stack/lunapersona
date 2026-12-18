# Liga o bot de vendas no PC e aponta o Telegram para ele. Pode rodar quantas
# vezes quiser (o vigia roda a cada 5 min): se ja esta tudo de pe, nao mexe.
#  1) sobe o servidor em 127.0.0.1:8787 (compila frontend/api antes, so se precisar subir)
#  2) abre o endereco publico pelo Tailscale Funnel
#  3) aponta os bots da Cleuza para o PC, se ainda nao apontam (a Oracle so assume se o PC cair)
param([switch]$SemWebhook)
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$front = Join-Path $root "frontend"
$logs = Join-Path $PSScriptRoot "logs"
New-Item -ItemType Directory -Force $logs | Out-Null
$port = 8787
$public = "https://leandrolopes-1.tail5ce6a0.ts.net"  # 17/12/2026: PC novo (SSD trocado); o antigo era leandrolopes
Write-Host "--- $(Get-Date -Format s)"

function Test-Saude([string]$u) {
  try { return (Invoke-RestMethod -TimeoutSec 8 "$u/saude").ok -eq $true } catch { return $false }
}

if (-not (Test-Saude "http://127.0.0.1:$port")) {
  Write-Host "1/3 compilando e subindo o servidor..."
  & (Join-Path $front "node_modules\.bin\tsc.cmd") -p (Join-Path $front "tsconfig.bot.json")
  Set-Content -Path (Join-Path $front ".bot-build\package.json") -Value '{"type":"module"}' -Encoding ascii
  $env:PUBLIC_APP_URL = $public
  $env:BOT_HOST_NAME = "pc"
  $stamp = Get-Date -Format yyyyMMdd-HHmmss
  Start-Process -WindowStyle Hidden -FilePath "node" -ArgumentList "`"$PSScriptRoot\server.mjs`"" `
    -RedirectStandardOutput (Join-Path $logs "bot-$stamp.log") -RedirectStandardError (Join-Path $logs "bot-$stamp.err.log")
  Start-Sleep -Seconds 3
  if (-not (Test-Saude "http://127.0.0.1:$port")) { throw "O servidor nao subiu. Veja $logs" }
} else { Write-Host "1/3 servidor ja estava de pe" }

if (-not (Test-Saude $public)) {
  Write-Host "2/3 abrindo o endereco publico (Tailscale Funnel)..."
  & tailscale funnel --bg $port | Out-Null
  # o certificado HTTPS do Funnel pode levar alguns segundos na primeira vez
  $ok = $false
  for ($i = 0; $i -lt 12 -and -not $ok; $i++) { Start-Sleep -Seconds 5; $ok = Test-Saude $public }
  if (-not $ok) { throw "O Funnel nao respondeu em $public (Funnel ligado na conta do Tailscale?)" }
} else { Write-Host "2/3 endereco publico ok" }

if (-not $SemWebhook) {
  Write-Host "3/3 conferindo para onde os bots da Cleuza apontam..."
  & node (Join-Path $PSScriptRoot "webhook.mjs") $public cleuza --se-preciso
}
Write-Host "Bot no ar: $public"

# Fanvue: sobe os +18 novos do canal (so faz algo se estiver ligado: fanvue-publicar.mjs --ligar)
if (Test-Path (Join-Path $root ".secrets\fanvue-token.json")) {
  try { & node (Join-Path $PSScriptRoot "fanvue-publicar.mjs") 2>&1 | Out-File -Append -Encoding utf8 (Join-Path $logs "fanvue.log") } catch { Write-Host "fanvue: $_" }
}
