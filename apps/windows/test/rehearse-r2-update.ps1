#Requires -Version 7.0
param(
    [Parameter(Mandatory)] [string] $BaseDirectory,
    [Parameter(Mandatory)] [string] $TargetDirectory,
    [Parameter(Mandatory)] [string] $BaseVersion,
    [Parameter(Mandatory)] [string] $TargetVersion,
    [Parameter(Mandatory)] [ValidatePattern('^[1-9][0-9]{0,19}-[1-9][0-9]{0,5}\z')] [string] $RunId,
    [Parameter(Mandatory)] [ValidateSet('Full','Delta')] [string] $Route,
    [Parameter(Mandatory)] [string] $EvidenceFile
)
$ErrorActionPreference = 'Stop'
if (!$IsWindows -or ![Environment]::UserInteractive -or $env:ATD_WINDOWS_ISOLATED_TESTS -cne '1') {
    throw 'Use a disposable Windows client desktop with the rehearsal environment profile.'
}
$report = [IO.Path]::GetFullPath($EvidenceFile)
if (Test-Path -LiteralPath $report) { throw 'Use a new evidence file.' }
$arch = [Runtime.InteropServices.RuntimeInformation]::OSArchitecture.ToString().ToLowerInvariant()
if ($arch -cnotin 'x64','arm64' -or (node -p 'process.arch').Trim() -cne $arch) {
    throw 'The rehearsal requires the native architecture of the Windows client.'
}
$release = Join-Path $PSScriptRoot '../packaging/release'
$scratch = Join-Path ([IO.Path]::GetTempPath()) ("atd-update-rehearsal-" + [guid]::NewGuid())
$log = [ordered]@{ rehearsalId = $RunId; arch = $arch; route = $Route; base = $BaseVersion; target = $TargetVersion; passed = $false }
function Candidate([string] $Version, [string] $Directory, [string] $Layout) {
    if ($Version -cnotmatch '^\d+\.\d+\.\d+(?:-rc\.\d+)?\z') { throw 'Invalid rehearsal version.' }
    $stem = "Atd-$Version-win-$arch"
    $dir = (Resolve-Path -LiteralPath $Directory).Path
    $trustFile = Join-Path $dir "$stem.trust.json"
    $catFile = Join-Path $dir "$stem.cat"
    $full = Join-Path $dir "$stem-full.nupkg"
    $setup = Join-Path $dir "$stem-Setup.exe"
    $trust = Get-Content -Raw -LiteralPath $trustFile | ConvertFrom-Json -AsHashtable
    & (Join-Path $release 'verify-signer.ps1') -File $catFile -Leaf $trust.leafSha256 | Out-Host
    foreach ($file in @($full, $trustFile)) {
        & signtool.exe verify /pa /c $catFile $file | Out-Host
        if ($LASTEXITCODE -ne 0) { throw "Catalog rejected $file." }
    }
    if ($trust.rehearsalId -cne $RunId -or $trust.packageId -cne 'Atd' -or $trust.version -cne $Version -or
        $trust.arch -cne $arch -or $trust.packages["$stem-full.nupkg"][0] -ine (Get-FileHash -LiteralPath $full).Hash) {
        throw 'The signed rehearsal package identity, run or bytes differ.'
    }
    & (Join-Path $release 'verify-signer.ps1') -File $setup -Leaf $trust.leafSha256 | Out-Host
    & (Join-Path $release 'extract-package.ps1') -File $full -Destination $Layout
    return @{ layout = $Layout; full = $full; setup = $setup; leaf = $trust.leafSha256; directory = $dir }
}
try {
    New-Item -ItemType Directory -Path $scratch | Out-Null
    $base = Candidate $BaseVersion $BaseDirectory (Join-Path $scratch 'base')
    $target = Candidate $TargetVersion $TargetDirectory (Join-Path $scratch 'target')
    $manifest = [IO.Compression.ZipFile]::OpenRead((Join-Path $target.layout 'Atd.Base.msix'))
    try {
        $entry = $manifest.GetEntry('AppxManifest.xml')
        $reader = [IO.StreamReader]::new($entry.Open())
        try { [xml] $xml = $reader.ReadToEnd() } finally { $reader.Dispose() }
    } finally { $manifest.Dispose() }
    $publisher = $xml.Package.Identity.Publisher
    if ($publisher -cne $env:ATD_AZURE_PUBLISHER_SUBJECT) { throw 'Unexpected rehearsal publisher.' }
    $module = [uri]::new((Resolve-Path -LiteralPath (Join-Path $release 'identity.mjs')).Path).AbsoluteUri
    $publisherId = (node --input-type=module --eval 'console.log((await import(process.argv[1])).publisherId(process.argv[2]))' $module $publisher).Trim()
    if ($LASTEXITCODE -ne 0) { throw 'Could not derive rehearsal package publisher identity.' }
    $detail = Join-Path $scratch 'installed.json'
    $options = @{
        Setup = $target.setup; FullPackage = $target.full; Version = $TargetVersion; Leaf = $target.leaf
        PublisherId = $publisherId; EvidenceReport = $detail; CandidateLayout = $target.layout
        PreviousLookup = 'verified'; PreviousSetup = $base.setup; PreviousVersion = $BaseVersion
        PreviousLeaf = $base.leaf; PreviousCandidateLayout = $base.layout
        UpgradePackage = $target.full; UpgradeEvidenceDirectory = $target.directory
        RequireUpgrade = $true; R2Route = $Route; RehearsalRun = $RunId
    }
    & (Join-Path $PSScriptRoot 'release/installation-smoke.ps1') @options
    $audit = Get-Content -LiteralPath $detail -Raw | ConvertFrom-Json
    if ($audit.upgrade -cne 'prepared-applied' -or !$audit.verifiedDownload -or !$audit.immediateReinstallVerified) {
        throw 'The installed rehearsal did not confirm the full transaction.'
    }
    $log.result = $audit
    $log.passed = $true
} catch {
    $log.error = $_.Exception.Message
    throw
} finally {
    $log | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $report -Encoding utf8NoBOM
    Remove-Item -LiteralPath $scratch -Recurse -Force -ErrorAction SilentlyContinue
}
