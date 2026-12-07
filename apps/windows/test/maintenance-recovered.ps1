# A separate install test stages and verifies the signed target before invoking this fixture.
param(
  [Parameter(Mandatory)][string]$Image,
  [Parameter(Mandatory)][string]$TargetVersion,
  [Parameter(Mandatory)][ValidateSet('Cancel','Busy')][string]$Decision
)
$ErrorActionPreference = 'Stop'
if (!$IsWindows -or ![Environment]::UserInteractive -or $env:ATD_WINDOWS_ISOLATED_TESTS -cne '1') {
  throw 'The recovered-task fixture needs a disposable interactive Windows session.'
}
$layout = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Atd\current'
$imagePath = (Resolve-Path -LiteralPath $Image).Path
if ($imagePath -ine (Join-Path $layout 'Atd.exe') -or (Get-Process -Name Atd -ErrorAction SilentlyContinue)) {
  throw 'Unexpected installed shell or pre-existing session.'
}
if (!(Test-Path -LiteralPath (Join-Path (Split-Path $layout) 'packages\atd-pending.json'))) {
  throw 'Expected the genuine pending-update receipt for the signed target.'
}
. (Join-Path $PSScriptRoot '../packaging/release/approve-update-fixture.ps1')
$work = Join-Path ([IO.Path]::GetTempPath()) ('atd-refusal-' + [Guid]::NewGuid().ToString('n'))
New-Item -ItemType Directory -Path $work | Out-Null
$vars = @{
  AI_AGENT_DATA_DIR = (Join-Path $work 'data')
  AI_ATD_HOME = (Join-Path $work 'home')
  AI_WINDOWS_SANDBOX_HELPER = (Join-Path $layout 'atd-sandbox-helper.exe')
  AI_AGENT_TEMP_PROVIDER = 'openai-compatible'
  AI_AGENT_TEMP_API_KEY = 'disposable-loopback-fixture'
  AI_AGENT_TEMP_MODEL = 'fake-model'
}
function Start-Fixture([string]$File, [string[]]$Arguments, [bool]$InputPipe) {
  $start = [Diagnostics.ProcessStartInfo]::new($File)
  $start.UseShellExecute = $false
  $start.RedirectStandardInput = $InputPipe
  $start.RedirectStandardOutput = $true
  $start.RedirectStandardError = $true
  foreach ($arg in $Arguments) { $start.ArgumentList.Add($arg) }
  foreach ($entry in $vars.GetEnumerator()) { $start.Environment[$entry.Key] = $entry.Value }
  $p = [Diagnostics.Process]::Start($start)
  return @{Process=$p; Output=$p.StandardOutput.ReadToEndAsync(); Error=$p.StandardError.ReadToEndAsync()}
}
function Wait-ObjectFile([string]$File, $Owner, [int]$Seconds) {
  $limit = [DateTime]::UtcNow.AddSeconds($Seconds)
  while (!(Test-Path -LiteralPath $File)) {
    if ($Owner.Process.HasExited) { throw "Fixture exited $($Owner.Process.ExitCode) before $File. $($Owner.Error.Result)" }
    if ([DateTime]::UtcNow -ge $limit) { throw "Missing fixture marker $File." }
    Start-Sleep -Milliseconds 80
  }
}
$hostNode = (Get-Command node.exe -CommandType Application).Source
$seed = $null
$cli = $null
$shell = $null
$node = $null
try {
  $seed = Start-Fixture $hostNode @((Join-Path $PSScriptRoot 'maintenance-work.mjs'), $layout, $work) $true
  $ready = Join-Path $work 'seed.json'
  Wait-ObjectFile $ready $seed 90
  $url = (Get-Content -Raw -LiteralPath $ready | ConvertFrom-Json).url
  if ($url -cnotmatch '^http://127\.0\.0\.1:[1-9]\d{0,4}/v1$') { throw 'Invalid loopback model URL.' }
  $vars.AI_AGENT_TEMP_BASE_URL = $url
  $cli = Start-Fixture $imagePath @('--install-pending-update','--no-restart') $false
  $deadline = [DateTime]::UtcNow.AddSeconds(45)
  do {
    $children = @(Get-CimInstance Win32_Process -Filter "ParentProcessId=$($cli.Process.Id) AND Name='Atd.exe'" |
      Where-Object { $_.ExecutablePath -ieq $imagePath -and $_.CommandLine -match '(?:^|\s)--pending-update-session(?:\s|$)' })
    if ($children.Count -gt 1 -or $cli.Process.HasExited) { throw 'Unexpected maintenance shell process.' }
    if ($children.Count -eq 1) { $shell = Get-Process -Id $children[0].ProcessId; $null = $shell.Handle; break }
    Start-Sleep -Milliseconds 80
  } while ([DateTime]::UtcNow -lt $deadline)
  if (!$shell) { throw 'Missing owned maintenance window process.' }
  Wait-ObjectFile (Join-Path $work 'active') $seed 90
  $endpoint = Get-Content -Raw -LiteralPath (Join-Path $vars.AI_AGENT_DATA_DIR 'endpoint.json') | ConvertFrom-Json
  $owner = Get-CimInstance Win32_Process -Filter "ProcessId=$($endpoint.pid)"
  if ($owner.ParentProcessId -ne $shell.Id -or $owner.ExecutablePath -ine (Join-Path $layout 'resources\node\node.exe')) {
    throw 'The recovered work does not belong to this supervised bundled service.'
  }
  $node = Get-Process -Id $endpoint.pid
  $null = $node.Handle
  $message = "Restart Atd to install $TargetVersion" + '? Atd will defer while tasks are running.'
  $deadline = [DateTime]::UtcNow.AddSeconds(75)
  do {
    if ($shell.HasExited -or $cli.Process.HasExited) { throw 'The update exited before native consent.' }
    if ([AtdFixtureConsent]::Select([uint32]$shell.Id, $message, $Decision -ceq 'Busy')) { break }
    Start-Sleep -Milliseconds 80
  } while ([DateTime]::UtcNow -lt $deadline)
  if (!$cli.Process.WaitForExit(180000)) { throw 'The maintenance decision did not complete.' }
  $reason = if ($Decision -ceq 'Busy') { 'Atd has running tasks or pending requests. Finish them and try the update again.' } else { 'Update cancelled.' }
  $stderr = $cli.Error.GetAwaiter().GetResult().Trim()
  if ($cli.Process.ExitCode -ne 1 -or $cli.Output.Result.Trim() -or $stderr -cne "Atd PID $($shell.Id): $reason") {
    throw "Unexpected $Decision result ($($cli.Process.ExitCode)): $stderr"
  }
  if ($shell.HasExited -or $node.HasExited) { throw 'Rejected maintenance stopped the supervised work.' }
  $seed.Process.StandardInput.WriteLine((@{pid=$node.Id} | ConvertTo-Json -Compress))
  $seed.Process.StandardInput.Close()
  if (!$seed.Process.WaitForExit(110000) -or $seed.Process.ExitCode -ne 0) {
    if ($seed.Process.HasExited) { Write-Host $seed.Error.Result }
    throw 'Recovered work and the following submission did not both complete.'
  }
  if ($shell.HasExited -or $node.HasExited) { throw 'The original shell or recovered service exited.' }
  Write-Host "$Decision native exit 1 ($stderr). $($seed.Output.Result.Trim())"
} finally {
  foreach ($child in @($cli, $seed)) {
    if ($child) {
      if (!$child.Process.HasExited) { $child.Process.Kill($true); [void]$child.Process.WaitForExit(10000) }
      $child.Process.Dispose()
    }
  }
  if ($shell) {
    if (!$shell.HasExited -and $shell.Path -ieq $imagePath) { $shell.Kill($true); [void]$shell.WaitForExit(10000) }
    $shell.Dispose()
  }
  if ($node) {
    if (!$node.WaitForExit(10000)) { throw 'The fixture service job survived the shell.' }
    $node.Dispose()
  }
  Remove-Item -LiteralPath $work -Recurse -Force
}
