# Configura o bot local (uma vez so). As chaves ficam em .secrets\bot-local.env,
# fora do git, e nao aparecem na tela nem no chat.
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$dir = Join-Path $root ".secrets"
$file = Join-Path $dir "bot-local.env"
New-Item -ItemType Directory -Force $dir | Out-Null

function Read-Secret([string]$label) {
  $s = Read-Host -AsSecureString $label
  $b = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)
  try { return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($b).Trim() } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($b) }
}

$old = @{}
if (Test-Path $file) {
  Get-Content $file | ForEach-Object { if ($_ -match '^\s*([A-Z0-9_]+)\s*=\s*(.*)$') { $old[$Matches[1]] = $Matches[2] } }
  Copy-Item $file "$file.bak-$(Get-Date -Format yyyyMMdd-HHmmss)"
}

Write-Host ""
Write-Host "Configuracao do bot no PC (Enter vazio = manter o que ja estava)" -ForegroundColor Cyan
$url = Read-Host "1) Project URL do Supabase (https://xxxx.supabase.co)"
if (-not $url) { $url = $old["SUPABASE_URL"] }
$sb = Read-Secret "2) Chave secreta do Supabase (sb_secret_...) - cole e Enter (nao aparece)"
if (-not $sb) { $sb = $old["SUPABASE_SECRET_KEY"] }
$or = Read-Secret "3) Chave do OpenRouter (sk-or-...) - opcional, Enter pula"
if (-not $or) { $or = $old["OPENROUTER_API_KEY"] }

$key = $old["TOKEN_ENCRYPTION_KEY"]
if (-not $key) {
  $bytes = New-Object byte[] 36
  [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  $key = [Convert]::ToBase64String($bytes)
}

$lines = @(
  "SUPABASE_URL=$url",
  "SUPABASE_SECRET_KEY=$sb",
  "TOKEN_ENCRYPTION_KEY=$key"
)
if ($or) { $lines += "OPENROUTER_API_KEY=$or" }
foreach ($k in $old.Keys) { if ($k -notin @("SUPABASE_URL","SUPABASE_SECRET_KEY","TOKEN_ENCRYPTION_KEY","OPENROUTER_API_KEY")) { $lines += "$k=$($old[$k])" } }
[IO.File]::WriteAllLines($file, $lines)

Write-Host ""
Write-Host "Salvo em $file" -ForegroundColor Green
Write-Host ("Supabase URL: " + ($(if ($url) { "ok" } else { "FALTANDO" })))
Write-Host ("Chave Supabase: " + ($(if ($sb) { "ok" } else { "FALTANDO" })))
Write-Host ("OpenRouter: " + ($(if ($or) { "ok" } else { "sem (textos da IA desligados)" })))
Write-Host "Pode fechar esta janela e avisar o Claude."
