# Cria o atalho que liga o robo da Naiaflow (escondido) quando o Windows inicia.
# Recriado em 17/12/2026 depois da troca do SSD.
$root = Split-Path -Parent $PSScriptRoot
$vbs = (Get-ChildItem -LiteralPath (Join-Path $root "worker") -Filter "Iniciar autom*escondida*.vbs" | Select-Object -First 1).FullName
$lnk = Join-Path ([Environment]::GetFolderPath('Startup')) "Luna Studio - automacao.lnk"
$w = New-Object -ComObject WScript.Shell
$sc = $w.CreateShortcut($lnk)
$sc.TargetPath = $vbs
$sc.WorkingDirectory = Join-Path $root "worker"
$sc.Save()
Write-Host "Atalho de inicio: $(Test-Path $lnk) -> $lnk"
