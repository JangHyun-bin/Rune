$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or !$env:RUNNER_TEMP) {
  throw "Only install packages on an ephemeral runner."
}

$bundle = "src-tauri\target\release\bundle"
$nsis = Get-ChildItem -LiteralPath "$bundle\nsis" -Filter "*-setup.exe" | Select-Object -First 1
$msi = Get-ChildItem -LiteralPath "$bundle\msi" -Filter "*.msi" | Select-Object -First 1
if (!$nsis -or !$msi) { throw "Missing Windows NSIS or MSI package." }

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
