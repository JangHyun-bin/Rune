$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or !$env:RUNNER_TEMP) { throw 'Expected an ephemeral runner.' }
$file = "$env:LOCALAPPDATA\Rune\rune.exe"
$version = (Get-Content -Raw package.json | ConvertFrom-Json).version
$expected = ($version -split '-')[0]
$process = $null
for ($attempt = 0; $attempt -lt 90; $attempt++) {
  $process = Get-Process -Name rune -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $file -and $_.MainWindowHandle -ne 0 } | Select-Object -First 1
  if ($process) { break }
  Start-Sleep -Seconds 1
}
if (!$process) { throw 'The NSIS update did not relaunch the installed app.' }
$actual = (Get-Item -LiteralPath $file).VersionInfo.ProductVersion
if ($actual -notin @($version, $expected, "$expected.0")) { throw "Unexpected product version $actual after update" }
Start-Sleep -Seconds 5
if ($process.HasExited) { throw 'The updated Rune exited early.' }
Stop-Process -Id $process.Id -Force
$process.WaitForExit()
Write-Host "Verified NSIS updater relaunch of Rune $actual from $file"
