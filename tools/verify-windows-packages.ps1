$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or !$env:RUNNER_TEMP) {
  throw "Only install packages on an ephemeral runner."
}

$bundle = "src-tauri\target\release\bundle"
$version = (Get-Content -Raw package.json | ConvertFrom-Json).version
$nsis = Get-Item -LiteralPath "$bundle\nsis\Rune_${version}_x64-setup.exe"
$msi = Get-Item -LiteralPath "$bundle\msi\Rune_${version}_x64_en-US.msi"

$roots = @("$env:LOCALAPPDATA\Rune", "$env:ProgramFiles\Rune")
function Get-InstalledRune {
  $roots | Where-Object { Test-Path -LiteralPath $_ } | ForEach-Object {
    Get-ChildItem -LiteralPath $_ -Recurse -File -Filter "rune.exe"
  } | Select-Object -First 1
}

function Test-RuneLaunch([string]$kind) {
  $app = Get-InstalledRune
  if (!$app) { throw "Missing Rune after $kind installation." }
  $process = Start-Process -FilePath $app.FullName -PassThru
  Start-Sleep -Seconds 8
  if ($process.HasExited) { throw "Rune exited after $kind installation." }
  Stop-Process -Id $process.Id -Force
  $process.WaitForExit()
  Write-Host "Verified $kind install and launch at $($app.FullName)"
}

function Invoke-RuneMsi([string]$operation) {
  $arguments = @("/$operation", ('"{0}"' -f $msi.FullName), "/qn", "/norestart")
  $result = Start-Process -FilePath msiexec.exe -ArgumentList $arguments -Wait -PassThru
  if ($result.ExitCode -ne 0) { throw "msiexec /$operation exited with $($result.ExitCode)." }
}

if (Get-InstalledRune) { throw "Expected a clean Windows runner." }
Invoke-RuneMsi "i"
try { Test-RuneLaunch "MSI" } finally { Invoke-RuneMsi "x" }
if (Get-InstalledRune) { throw "MSI uninstall left the Rune executable behind." }
$install = Start-Process -FilePath $nsis.FullName -ArgumentList "/S" -Wait -PassThru
if ($install.ExitCode -ne 0) { throw "NSIS exited with $($install.ExitCode)." }
Test-RuneLaunch "NSIS"

# The next check starts with the released 1.0.3 installer.
$uninstaller = "$env:LOCALAPPDATA\Rune\uninstall.exe"
if (!(Test-Path -LiteralPath $uninstaller)) { throw 'Missing NSIS uninstaller.' }
$uninstall = Start-Process -FilePath $uninstaller -ArgumentList "/S" -Wait -PassThru
if ($uninstall.ExitCode -ne 0) { throw "Uninstall exited with $($uninstall.ExitCode)." }
for ($attempt = 0; $attempt -lt 30 -and (Get-InstalledRune); $attempt++) { Start-Sleep -Seconds 1 }
if (Get-InstalledRune) { throw 'NSIS uninstall left the Rune executable behind.' }
