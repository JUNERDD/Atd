param(
  [Parameter(Mandatory)] [string] $File,
  [Parameter(Mandatory)] [string] $Destination,
  [switch] $PerUser
)
$ErrorActionPreference = 'Stop'
$target = [IO.Path]::GetFullPath($Destination) + [IO.Path]::DirectorySeparatorChar
if (Test-Path -LiteralPath $target) { throw 'The staging destination must be new.' }
$archive = [IO.Compression.ZipFile]::OpenRead((Resolve-Path -LiteralPath $File).Path)
try {
  if ($PerUser) {
    $specs = @($archive.Entries | Where-Object { $_.FullName.EndsWith('.nuspec', [StringComparison]::OrdinalIgnoreCase) })
    if ($specs.Count -ne 1 -or $specs[0].FullName -cne 'Atd.nuspec') { throw 'Expected a single Atd.nuspec in the per-user package.' }
    $settings = [Xml.XmlReaderSettings]::new()
    $settings.DtdProcessing = [Xml.DtdProcessing]::Prohibit
    $settings.MaxCharactersInDocument = 1048576
    $stream = $specs[0].Open()
    try {
      $reader = [Xml.XmlReader]::Create($stream, $settings)
      try {
        $doc = [Xml.XmlDocument]::new()
        $doc.XmlResolver = $null
        $doc.Load($reader)
      } finally { $reader.Dispose() }
    } finally { $stream.Dispose() }
    foreach ($item in $doc.SelectNodes("//*[local-name()='runtimeDependencies']")) {
      if (![string]::IsNullOrWhiteSpace($item.InnerText)) {
        throw 'The per-user Atd package declares machine prerequisites.'
      }
    }
  }
  $members = @($archive.Entries | Where-Object { $_.FullName.StartsWith('lib/', [StringComparison]::Ordinal) -and $_.Name })
  $frameworks = @($members | ForEach-Object { $_.FullName.Split('/')[1] } | Sort-Object -Unique)
  if ($frameworks.Count -ne 1) { throw 'Expected one framework directory in the full Velopack package.' }
  foreach ($member in $members) {
    $relative = $member.FullName.Split('/', 3)[2]
    $parts = $relative.Split('/')
    if (!$relative -or $relative.Contains('\') -or $relative.Contains(':') -or
        @($parts | Where-Object { $_ -eq '' -or $_ -eq '.' -or $_ -eq '..' }).Count) {
      throw 'Invalid member in Velopack payload.'
    }
    $file = [IO.Path]::GetFullPath([IO.Path]::Combine($target, $relative))
    if (!$file.StartsWith($target, [StringComparison]::OrdinalIgnoreCase)) {
      throw 'Archive member escapes the payload root.'
    }
    [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($file)) | Out-Null
    [IO.Compression.ZipFileExtensions]::ExtractToFile($member, $file, $false)
  }
} finally {
  $archive.Dispose()
}
