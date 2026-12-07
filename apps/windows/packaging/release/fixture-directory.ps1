# Compare the OS-reported LocalAppData paths, including Win32's verbatim drive spelling.
function Test-InstalledDirectory([string]$Observed, [string]$Expected) {
  if (!$Observed -or !$Expected) { return $false }
  $spellings = foreach ($name in @($Observed, $Expected)) {
    if ($name.StartsWith('\\?\', [StringComparison]::Ordinal)) { $name = $name.Substring(4) }
    if ($name -notmatch '^[a-z]:\\' -or ![IO.Directory]::Exists($name)) { return $false }
    [IO.Path]::GetFullPath($name).TrimEnd('\')
  }
  return $spellings[0] -ieq $spellings[1]
}
