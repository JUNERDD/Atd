param(
  [Parameter(Mandatory)][string]$File,
  [Parameter(Mandatory)][string]$Version,
  [ValidateRange(1,1800)][int]$TimeoutSeconds = 1200
)
$ErrorActionPreference = 'Stop'
$deadline = [DateTime]::UtcNow.AddSeconds($TimeoutSeconds)
while ([DateTime]::UtcNow -lt $deadline) {
  $text = ''
  try {
    $share = [IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete
    $stream = [IO.File]::Open($File, [IO.FileMode]::Open, [IO.FileAccess]::Read, $share)
    try {
      if ($stream.Length -gt 16384) { throw 'Oversize update completion record.' }
      $reader = [IO.StreamReader]::new($stream, [Text.UTF8Encoding]::new($false,$true))
      try { $text = $reader.ReadToEnd() } finally { $reader.Dispose() }
    } finally { $stream.Dispose() }
  } catch [IO.FileNotFoundException] {
    # An atomic producer has not published its result yet.
  }
  if ($text -and $text.EndsWith([char]10)) {
    $result = ConvertFrom-Json -InputObject $text -AsHashtable
    if ($result.version -cne $Version -or !$result.Contains('sdkExit')) {
      throw 'Update completion record has an unexpected version or missing SDK result.'
    }
    if ($result.status -ceq 'failed') { throw "External update verification failed. $($result.error)" }
    if ($result.status -cne 'installed' -or $result.sdkExit -isnot [long] -or $result.sdkExit -ne 0) {
      throw 'The external observer did not confirm a successful installation.'
    }
    return $result
  }
  Start-Sleep -Milliseconds 100
}
throw "Timed out waiting for the completed update record for $Version."
