#Requires -Version 7.4
[CmdletBinding()]
param(
    [Parameter(Mandatory)] [string] $ChromiumExe,
    [Parameter(Mandatory)] [ValidatePattern('^[a-fA-F0-9]{64}$')] [string] $ChromiumPublisherSha256,
    [Parameter(Mandatory)] [string] $NodeExe,
    [Parameter(Mandatory)] [ValidatePattern('^[a-fA-F0-9]{64}$')] [string] $NodeSha256,
    [Parameter(Mandatory)] [string] $AddonRoot,
    [Parameter(Mandatory)] [ValidatePattern('^[a-fA-F0-9]{64}$')] [string] $ManifestSha256,
    [switch] $VerifyInputsOnly
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if (!$IsWindows) { throw 'Run the real managed browser fixture on Windows 10 or Windows 11.' }
. (Join-Path $PSScriptRoot 'fixture-inputs.ps1')
. (Join-Path $PSScriptRoot 'fixture-process.ps1')
. (Join-Path $PSScriptRoot 'fixture-mcp.ps1')

$files = [Collections.Generic.List[IO.FileStream]]::new()
$root = [IO.Path]::Combine([IO.Path]::GetTempPath(), 'atd-managed-fixture-' + [guid]::NewGuid().ToString('N'))
$first = $second = $browser = $worker = $null
try {
    if ([IO.Path]::GetFileName($NodeExe) -ine 'node.exe') { throw 'Use the signed packaged node.exe.' }
    $node = Open-PinnedFile $NodeExe $NodeSha256 536870912 'Packaged Node'
    $files.Add($node)
    Assert-Authenticode $node '' ''
    $vendor = switch ([IO.Path]::GetFileName($ChromiumExe).ToLowerInvariant()) {
        'chrome.exe' { 'Google LLC' }
        'msedge.exe' { 'Microsoft Corporation' }
        default { throw 'Use a signed Chromium fixture executable from Chrome or Edge.' }
    }
    $chrome = Open-PinnedFile $ChromiumExe '' 536870912 'Chromium executable'
    $files.Add($chrome)
    Assert-Authenticode $chrome $ChromiumPublisherSha256 $vendor
    $payload = Open-VerifiedPayload $AddonRoot $ManifestSha256 $files
    if ($VerifyInputsOnly) {
        Write-Output "Passed: signed Chromium and Node, attested add-on manifest and $($payload.Files.Count) assets."
        return
    }

    $null = [IO.Directory]::CreateDirectory($root)
    $root = Resolve-LocalFileSystemPath $root
    $profile = Join-Path $root 'profile'
    $scratch = Join-Path $root 'worker'
    $uploads = Join-Path $scratch 'resources'
    $null = [IO.Directory]::CreateDirectory($profile)
    $null = [IO.Directory]::CreateDirectory($uploads)
    $null = [IO.Directory]::CreateDirectory((Join-Path $scratch 'computer/downloads/.staging'))
    $first = Open-FixtureOrigin $node $PSScriptRoot $root
    $second = Open-FixtureOrigin $node $PSScriptRoot $root
    if ($first.Url.Port -eq $second.Url.Port) { throw 'Fixture origins must have different ports.' }

    $browser = Start-ControlledProcess $chrome.Name @(
        "--user-data-dir=$profile", '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1',
        '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-sync',
        '--disable-background-mode', '--disable-background-networking', '--disable-component-update',
        '--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
        '--new-window', $first.Url.AbsoluteUri
    ) $root @{
        TEMP = $root; TMP = $root; USERPROFILE = $root; LOCALAPPDATA = $root; APPDATA = $root
    }
    $socket = Get-OwnedBrowserSocket $browser $profile
    $permissions = @($payload.Files | ForEach-Object { "--allow-fs-read=$_" })
    $wildcard = Join-Path $scratch '*'
    $worker = Start-ControlledProcess $node.Name (@(
        '--permission', '--no-global-search-paths', '--preserve-symlinks', '--preserve-symlinks-main',
        "--allow-fs-read=$wildcard", "--allow-fs-write=$wildcard"
    ) + $permissions + @($payload.Entry)) $payload.Root @{
        ATD_CDP_WS = $socket.Url; ATD_UPLOAD_ROOT = $uploads; TEMP = $scratch; TMP = $scratch
    } -Stdio
    Test-IsolatedBrowserWorker $worker $browser $socket $first.Url $second.Url
} finally {
    $processes = @($worker, $browser)
    if ($second) { $processes += $second.Child }
    if ($first) { $processes += $first.Child }
    $cleanupError = $null
    foreach ($child in $processes) {
        if ($child) {
            try { Stop-ControlledProcess $child -CloseWindow:($child -eq $browser) }
            catch { $cleanupError = $_ }
        }
    }
    foreach ($file in $files) { $file.Dispose() }
    if ([IO.Directory]::Exists($root)) { Remove-Item -LiteralPath $root -Recurse -Force }
    if ($cleanupError) { throw $cleanupError }
}
Write-Output 'Passed: attested worker MCP, isolated page listing and read, ordinary button, fresh visible feedback, cross-origin and unknown-tool refusals.'
