Set-StrictMode -Version Latest

function Resolve-LocalFileSystemPath([string] $Path) {
    $full = [IO.Path]::GetFullPath($Path)
    if ($full -cnotmatch '^[a-zA-Z]:\\' -or $full.Substring(2).Contains(':')) {
        throw 'Fixture inputs must be local Windows paths.'
    }
    if ([System.IO.DriveInfo]::new([IO.Path]::GetPathRoot($full)).DriveType -ne 'Fixed') {
        throw 'Fixture inputs must reside on a local fixed drive.'
    }
    for ($found = $full; $found; $found = [IO.Path]::GetDirectoryName($found)) {
        $item = Get-Item -LiteralPath $found -Force
        if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
            throw 'Fixture inputs must not traverse a reparse point.'
        }
    }
    return $full
}

function Get-StreamSha256([IO.FileStream] $File) {
    $File.Position = 0
    try { return [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($File)) }
    finally { $File.Position = 0 }
}

function Assert-Hash([string] $Actual, [string] $Expected, [string] $Label) {
    if ($Expected -notmatch '^[a-f0-9]{64}$' -or $Actual -ine $Expected) {
        throw "$Label SHA-256 did not match its trusted fixture input."
    }
}

function Open-PinnedFile([string] $Path, [string] $Sha256, [long] $Maximum, [string] $Label) {
    $canonical = Resolve-LocalFileSystemPath $Path
    $file = [IO.File]::Open($canonical, 'Open', 'Read', 'Read')
    try {
        if ($file.Length -gt $Maximum) { throw "$Label exceeds the fixture size limit." }
        if ($Sha256) { Assert-Hash (Get-StreamSha256 $file) $Sha256 $Label }
        return $file
    } catch {
        $file.Dispose()
        throw
    }
}

function Assert-Authenticode([IO.FileStream] $File, [string] $SignerSha256, [string] $Organization) {
    $signature = Get-AuthenticodeSignature -LiteralPath $File.Name
    if ($signature.Status -ne 'Valid' -or !$signature.SignerCertificate) {
        throw "Authenticode did not verify $([IO.Path]::GetFileName($File.Name))."
    }
    if ($Organization -and $signature.SignerCertificate.Subject -notmatch
        ('(?:^|,\s*)O\s*=\s*' + [regex]::Escape($Organization) + '(?:,|$)')) {
        throw 'Authenticode returned an unexpected Chromium signing organization.'
    }
    if ($SignerSha256) {
        $leaf = [Security.Cryptography.SHA256]::HashData($signature.SignerCertificate.RawData)
        Assert-Hash ([Convert]::ToHexString($leaf)) $SignerSha256 'Chromium publisher'
    }
}

function Open-VerifiedPayload(
    [string] $Root, [string] $ManifestSha256,
    [Collections.Generic.List[IO.FileStream]] $Held
) {
    $rootPath = Resolve-LocalFileSystemPath $Root
    $manifest = Open-PinnedFile (Join-Path $rootPath 'addon.json') $ManifestSha256 1048576 'Add-on manifest'
    $Held.Add($manifest)
    $reader = [IO.StreamReader]::new($manifest, [Text.Encoding]::UTF8, $true, 1024, $true)
    try { $package = ConvertFrom-Json -AsHashtable ($reader.ReadToEnd()) }
    finally { $reader.Dispose() }
    $arch = switch ([Runtime.InteropServices.RuntimeInformation]::OSArchitecture.ToString()) {
        'X64' { 'x64' }
        'Arm64' { 'arm64' }
        default { throw 'This fixture supports Windows x64 and arm64.' }
    }
    if ($package.schemaVersion -ne 1 -or $package.id -ne 'computer-browser' -or
        $package.platform -ne 'win32' -or $package.arch -ne $arch -or
        $package.entries.Count -ne 1 -or $package.entries.worker -cne 'worker.mjs' -or
        @($package.executables).Count -ne 0 -or
        @($package.files).Count -lt 1 -or @($package.files).Count -gt 2000) {
        throw 'The attested add-on manifest does not describe this Windows browser worker.'
    }
    $seen = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    $files = [Collections.Generic.List[string]]::new()
    [long] $total = 0
    foreach ($entry in $package.files) {
        $relative = [string] $entry.path
        if ($relative.Length -gt 512 -or $relative -cnotmatch '^[A-Za-z0-9._@+-]+(/[A-Za-z0-9._@+-]+)*$' -or
            ($relative -split '/' | Where-Object { $_.EndsWith('.') }) -or
            $relative -ieq 'addon.json' -or !$seen.Add($relative) -or $entry.sha256 -notmatch '^[a-f0-9]{64}$') {
            throw 'The attested add-on has an invalid or repeated asset.'
        }
        if ($entry.size -lt 0 -or $entry.size -gt 536870912) { throw 'Invalid add-on asset size.' }
        $total += $entry.size
        if ($total -gt 536870912) { throw 'Total add-on assets exceed the fixture size limit.' }
        $asset = Open-PinnedFile (Join-Path $rootPath $relative) $entry.sha256 $entry.size 'Add-on asset'
        $Held.Add($asset)
        if ($asset.Length -ne $entry.size) { throw 'An add-on asset has the wrong size.' }
        $files.Add($asset.Name)
    }
    if (!$seen.Contains('worker.mjs') -or !$seen.Contains('node_modules/playwright-core/package.json')) {
        throw 'The attested worker or its Playwright dependency is missing.'
    }
    return [pscustomobject] @{ Root = $rootPath; Entry = (Join-Path $rootPath 'worker.mjs'); Files = $files }
}
