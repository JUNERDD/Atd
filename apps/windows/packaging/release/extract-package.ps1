param(
  [Parameter(Mandatory)] [string] $File,
  [Parameter(Mandatory)] [string] $Destination
)
$ErrorActionPreference = 'Stop'
$target = [IO.Path]::GetFullPath($Destination) + [IO.Path]::DirectorySeparatorChar
if (Test-Path -LiteralPath $target) { throw 'The staging destination must be new.' }
$archive = [IO.Compression.ZipFile]::OpenRead((Resolve-Path -LiteralPath $File).Path)
try {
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
