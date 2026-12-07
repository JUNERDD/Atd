Set-StrictMode -Version Latest

function Start-ControlledProcess(
    [string] $File, [string[]] $Arguments, [string] $Root,
    [hashtable] $Environment = @{}, [switch] $Stdio
) {
    $start = [Diagnostics.ProcessStartInfo]::new($File)
    $start.WorkingDirectory = $Root
    $start.UseShellExecute = $false
    $start.Environment.Clear()
    foreach ($name in 'SystemRoot', 'WINDIR') {
        $value = [Environment]::GetEnvironmentVariable($name)
        if ($value) { $start.Environment[$name] = $value }
    }
    foreach ($name in $Environment.Keys) { $start.Environment[$name] = $Environment[$name] }
    foreach ($argument in $Arguments) { $start.ArgumentList.Add($argument) }
    if ($Stdio) {
        $start.CreateNoWindow = $true
        $start.RedirectStandardInput = $true
        $start.RedirectStandardOutput = $true
        $start.RedirectStandardError = $true
        $start.StandardInputEncoding = [Text.UTF8Encoding]::new($false)
        $start.StandardOutputEncoding = [Text.UTF8Encoding]::new($false)
    }
    $process = [Diagnostics.Process]::Start($start)
    try {
        # Obtain the actual process handle before asking for pid or creation time.
        $null = $process.SafeHandle
        return [pscustomobject] @{
            Process = $process
            Created = $process.StartTime
            Image   = $File
            Stdio   = $Stdio.IsPresent
            Error   = if ($Stdio) { $process.StandardError.ReadToEndAsync() } else { $null }
        }
    } catch {
        if (!$process.HasExited) { $process.Kill($true) }
        $process.Dispose()
        throw
    }
}

function Stop-ControlledProcess($Child, [switch] $CloseWindow) {
    if (!$Child) { return }
    $process = $Child.Process
    try {
        if (!$process.HasExited -and $Child.Stdio) { $process.StandardInput.Close() }
        if (!$process.HasExited -and $CloseWindow) { $null = $process.CloseMainWindow() }
        if (!$process.WaitForExit(1500)) {
            $process.Kill($true)
            if (!$process.WaitForExit(5000)) { throw 'A controlled fixture process did not exit.' }
        }
    } finally { $process.Dispose() }
}

function Read-ControlledLine($Child, [int] $TimeoutMs) {
    $line = $Child.Process.StandardOutput.ReadLineAsync()
    if (!$line.Wait($TimeoutMs)) { throw 'The fixture process did not answer in time.' }
    if ($null -eq $line.Result -or $line.Result.Length -gt 16777216) {
        $stderr = if ($Child.Error -and $Child.Error.IsCompletedSuccessfully) {
            $Child.Error.Result.Substring(0, [Math]::Min(1000, $Child.Error.Result.Length))
        } else { '' }
        throw "The fixture process returned no valid message. $stderr"
    }
    return $line.Result
}

function Open-FixtureOrigin([IO.FileStream] $Node, [string] $Runner, [string] $Root) {
    $web = Join-Path $Runner 'serve.mjs'
    $html = Join-Path $Runner 'managed-page.html'
    $process = Start-ControlledProcess $Node.Name @(
        '--permission', '--no-global-search-paths', '--preserve-symlinks', '--preserve-symlinks-main',
        "--allow-fs-read=$web", "--allow-fs-read=$html", $web
    ) $Root -Stdio
    try {
        $url = Read-ControlledLine $process 6000
        if ($url -cnotmatch '^http://127\.0\.0\.1:[1-9][0-9]{0,4}/fixture$') {
            throw 'The fixture web server did not announce a numeric IPv4 loopback URL.'
        }
        $uri = [uri] $url
        if ($uri.Port -le 0 -or $uri.Port -gt 65535) { throw 'Invalid fixture server port.' }
        return [pscustomobject] @{ Child = $process; Url = $uri }
    } catch {
        Stop-ControlledProcess $process
        throw
    }
}

function Assert-BrowserOwnsPort($Browser, [int] $Port) {
    if ($Browser.Process.HasExited -or $Browser.Process.StartTime -ne $Browser.Created -or
        $Browser.Process.MainModule.FileName -ine $Browser.Image) {
        throw 'The browser process identity has expired.'
    }
    $listeners = @(Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue |
        Where-Object { $_.LocalAddress -in '127.0.0.1', '0.0.0.0' })
    if ($listeners.Count -ne 1 -or $listeners[0].LocalAddress -ne '127.0.0.1' -or
        $listeners[0].OwningProcess -ne $Browser.Process.Id) {
        throw 'The signed Chromium process did not own the exact loopback listener.'
    }
}

function Get-OwnedBrowserSocket($Browser, [string] $Profile) {
    $marker = Join-Path $Profile 'DevToolsActivePort'
    $deadline = [DateTime]::UtcNow.AddSeconds(15)
    $lines = @()
    do {
        if ($Browser.Process.HasExited) { throw 'The isolated Chromium fixture exited early.' }
        if ([IO.File]::Exists($marker)) {
            $item = Get-Item -LiteralPath $marker -Force
            if ($item.Length -gt 1024 -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
                throw 'The isolated Chromium marker is invalid.'
            }
            try { $lines = @([IO.File]::ReadAllLines($marker)) } catch [IO.IOException] { $lines = @() }
            if ($lines.Count -eq 2) { break }
        }
        Start-Sleep -Milliseconds 50
    } while ([DateTime]::UtcNow -lt $deadline)
    if (!$lines -or $lines.Count -ne 2 -or $lines[0] -cnotmatch '^[1-9][0-9]{0,4}$' -or
        $lines[1] -cnotmatch '^/devtools/browser/[a-zA-Z0-9-]{1,128}$') {
        throw 'Chromium never yielded a valid isolated profile endpoint.'
    }
    $port = [int] $lines[0]
    if ($port -gt 65535) { throw 'The isolated Chromium listener port is invalid.' }
    Assert-BrowserOwnsPort $Browser $port
    $version = Invoke-RestMethod -Uri "http://127.0.0.1:$port/json/version" -TimeoutSec 3 -NoProxy -MaximumRedirection 0
    $expected = "ws://127.0.0.1:$port$($lines[1])"
    Assert-BrowserOwnsPort $Browser $port
    if ($version.webSocketDebuggerUrl -cne $expected) {
        throw 'The Chromium endpoint did not match its held profile and process.'
    }
    return [pscustomobject] @{ Url = $expected; Port = $port }
}
