# Publie la version du package.json sur GitHub (Yvss91/vinheim-launcher) : les launchers installes se mettent a jour seuls.
# Avant : monter "version" dans package.json. Usage : powershell -ExecutionPolicy Bypass -File scripts\Publier-Version.ps1
$ErrorActionPreference = 'Stop'
Set-Location (Split-Path $PSScriptRoot -Parent)
$version = (Get-Content package.json -Raw | ConvertFrom-Json).version
$tag = "v$version"
cmd /c "gh release view $tag --repo Yvss91/vinheim-launcher >nul 2>&1"
if ($LASTEXITCODE -eq 0) { throw "La release $tag existe deja : monte la version dans package.json." }

# Aucune adresse de serveur figee dans le build publie : elle vient du panel
Remove-Item Env:VINHEIM_SERVER_HOST, Env:VINHEIM_SERVER_PORT, Env:VINHEIM_SERVER_QUERY_PORT -ErrorAction SilentlyContinue
npm.cmd run package
if ($LASTEXITCODE -ne 0) { throw 'Echec du build.' }

$exe = "dist\Vinheim-Launcher-$version-Setup.exe"

# Garde-fou : la 0.3.2 est partie avec un app.asar vide (launcher qui ne demarre plus).
# On ouvre l'installateur et on refuse de publier si le code de l'appli est absent ou vide.
$7z = @("$env:ProgramFiles\7-Zip\7z.exe", 'node_modules\electron-winstaller\vendor\7z.exe') | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $7z) { throw '7-Zip introuvable : impossible de verifier l''installateur.' }
$check = Join-Path $env:TEMP "vinheim-check-$version"
Remove-Item $check -Recurse -Force -ErrorAction SilentlyContinue
& $7z e -y "-o$check" $exe '$PLUGINSDIR\app-64.7z' | Out-Null
$line = & $7z l "$check\app-64.7z" | Select-String 'resources\\app\.asar$'
Remove-Item $check -Recurse -Force -ErrorAction SilentlyContinue
$asarSize = if ($line -and $line.Line -match '\.{4}A\s+(\d+)') { [long]$Matches[1] } else { 0 }
if ($asarSize -lt 1MB) { throw "Installateur casse : app.asar fait $asarSize octets. Ferme le launcher, relance le script." }
Write-Host "Installateur verifie (app.asar : $([math]::Round($asarSize / 1MB, 1)) Mo)."
# Copie au nom fixe : le site pointe une fois pour toutes sur
# https://github.com/Yvss91/vinheim-launcher/releases/latest/download/Vinheim-Launcher-Setup.exe
# (toujours la derniere version, rien a changer sur le site ni sur le VPS a chaque publication).
$stable = 'dist\Vinheim-Launcher-Setup.exe'
Copy-Item $exe $stable -Force
# latest.yml + blockmap = ce que lisent les launchers installes pour se mettre a jour
gh release create $tag $exe "$exe.blockmap" dist\latest.yml $stable --repo Yvss91/vinheim-launcher --title "Vinheim Launcher $version" --notes "Mise a jour automatique pour les launchers deja installes. Nouvelle installation : telecharge le Setup.exe (SmartScreen : Informations complementaires, puis Executer quand meme)."
if ($LASTEXITCODE -ne 0) { throw 'Echec de la release GitHub.' }
Write-Host "Version $version publiee."
