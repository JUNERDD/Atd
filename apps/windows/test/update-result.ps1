# This acceptance test runs with PowerShell 7 on every host and uses only a temporary directory.
$ErrorActionPreference = 'Stop'
$dir = Join-Path ([IO.Path]::GetTempPath()) ('atd-observer-fixture-' + [guid]::NewGuid().ToString('n'))
New-Item -ItemType Directory -Path $dir | Out-Null
$read = Join-Path $PSScriptRoot '../packaging/release/wait-update-result.ps1'
$file = Join-Path $dir 'result.json'
$writer = $null
try {
  [IO.File]::WriteAllText($file, '')
  $writer = Start-ThreadJob -ArgumentList $file -ScriptBlock {
    param($file)
    Start-Sleep -Milliseconds 300
    [IO.File]::WriteAllText($file, '{"version":"1.2.3",')
    Start-Sleep -Milliseconds 300
    [IO.File]::AppendAllText($file, '"status":"installed","sdkExit":0}' + [char]10)
  }
  $outcome = & $read -File $file -Version '1.2.3' -TimeoutSeconds 15
  if ($outcome.status -cne 'installed' -or $outcome.sdkExit -ne 0) { throw 'The delayed observer was lost.' }
  Receive-Job -Job $writer -Wait -ErrorAction Stop
  foreach ($case in @(
    @('{"version":"1.2.3","status":"failed","sdkExit":7,"error":"SDK refused"}', '*SDK refused*'),
    @('{"version":"1.2.4","status":"installed","sdkExit":0}', '*unexpected version*'),
    @('{"version":"1.2.3","status":"installed","sdkExit":null}', '*did not confirm*')
  )) {
    [IO.File]::WriteAllText($file, $case[0] + [char]10)
    $errorText = $null
    try { & $read -File $file -Version '1.2.3' -TimeoutSeconds 2 | Out-Null } catch { $errorText = $_.Exception.Message }
    if (!$errorText -or $errorText -notlike $case[1]) { throw "Unexpected terminal result: $errorText" }
  }
  Write-Host '4/4 completion cases passed: delayed split write, failed SDK, wrong version and missing SDK success.'
} finally {
  if ($writer) { Remove-Job $writer -Force }
  Remove-Item -LiteralPath $dir -Recurse -Force
}
