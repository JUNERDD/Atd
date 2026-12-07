param(
    [Parameter(Mandatory)][string] $Image,
    [Parameter(Mandatory)][string] $DataDirectory
)
$ErrorActionPreference = 'Stop'
if (!$IsWindows -or $env:ATD_WINDOWS_ISOLATED_TESTS -cne '1') {
    throw 'A disposable Windows fixture account is required.'
}
$imagePath = (Resolve-Path -LiteralPath $Image).Path
$data = (Resolve-Path -LiteralPath $DataDirectory).Path
$expected = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Atd/current/Atd.exe'
$sentinel = Join-Path $data 'keep-user-data'
if ($imagePath -ine [IO.Path]::GetFullPath($expected) -or
    $data -ine [IO.Path]::GetFullPath($env:AI_AGENT_DATA_DIR) -or
    !$data.StartsWith(([IO.Path]::GetTempPath()).TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase) -or
    !(Test-Path -LiteralPath $sentinel) -or (Get-Content -Raw -LiteralPath $sentinel).Trim() -cne 'fixture') {
    throw 'The installed image or isolated service directory does not match the fixture.'
}
if (Get-Process -Name Atd -ErrorAction SilentlyContinue) { throw 'The fixture requires a clean shell admission.' }
$start = [Diagnostics.ProcessStartInfo]::new($imagePath)
$start.UseShellExecute = $false
$start.RedirectStandardError = $true
$start.RedirectStandardOutput = $true
$start.ArgumentList.Add('--install-pending-update')
$start.ArgumentList.Add('--no-restart')
$request = [Diagnostics.Process]::Start($start)
$shell = $null
$service = $null
$handler = [Net.Http.HttpClientHandler]::new()
$handler.AllowAutoRedirect = $false
$handler.UseProxy = $false
$client = [Net.Http.HttpClient]::new($handler)
$client.Timeout = [TimeSpan]::FromSeconds(3)
try {
    $err = $request.StandardError.ReadToEndAsync()
    $out = $request.StandardOutput.ReadToEndAsync()
    if (!$request.WaitForExit(210000)) { throw 'The maintenance requester failed to finish.' }
    $reason = $err.GetAwaiter().GetResult().Trim()
    if ($request.ExitCode -ne 1 -or $reason -cnotmatch '^Atd PID (\d+): No authenticated pending update\.$') {
        throw "Expected a refused maintenance request, got $($request.ExitCode) ($reason)."
    }
    $shellId = [int]$Matches[1]
    if ($out.GetAwaiter().GetResult().Trim()) { throw 'A refused request emitted a success receipt.' }
    $shell = Get-Process -Id $shellId
    $observed = Get-CimInstance Win32_Process -Filter "ProcessId=$shellId"
    if ($shell.Path -ine $imagePath -or $observed.ParentProcessId -ne $request.Id -or
        $observed.CommandLine -notmatch '(?:^|\s)--pending-update-session(?:\s|$)') {
        throw 'The surviving process is not the normal shell created by this request.'
    }
    $snapshots = 0
    $first = $null
    $deadline = [DateTime]::UtcNow.AddSeconds(90)
    while ($snapshots -lt 2 -and [DateTime]::UtcNow -lt $deadline) {
        if ($shell.HasExited) { throw 'The normal shell exited after an update failure.' }
        Start-Sleep -Milliseconds 600
        $endpointPath = Join-Path $data 'endpoint.json'
        $tokenPath = Join-Path $data 'auth/token'
        if (!(Test-Path -LiteralPath $endpointPath) -or !(Test-Path -LiteralPath $tokenPath)) { continue }
        $endpoint = Get-Content -Raw -LiteralPath $endpointPath | ConvertFrom-Json
        $token = Get-Content -Raw -LiteralPath $tokenPath | ConvertFrom-Json
        if (!$token.token -or !$token.serviceId -or $endpoint.serviceId -cne $token.serviceId -or
            $endpoint.url -cnotmatch '^http://(127\.0\.0\.1|\[::1\]):([1-9]\d{0,4})/?$' -or
            $endpoint.epoch -le 0 -or $endpoint.pid -le 0) { throw 'Invalid isolated service endpoint.' }
        $owner = Get-CimInstance Win32_Process -Filter "ProcessId=$($endpoint.pid)"
        $node = Join-Path (Split-Path $imagePath) 'resources/node/node.exe'
        if ($owner.ParentProcessId -ne $shellId -or $owner.ExecutablePath -ine [IO.Path]::GetFullPath($node)) {
            throw 'The isolated endpoint does not belong to the supervised, bundled Node process.'
        }
        $client.DefaultRequestHeaders.Authorization = [Net.Http.Headers.AuthenticationHeaderValue]::new('Bearer', $token.token)
        $url = $endpoint.url.TrimEnd('/') + '/v1/status'
        $reply = $client.GetAsync($url).GetAwaiter().GetResult()
        try {
            if (!$reply.IsSuccessStatusCode) { throw "Authenticated status returned $([int]$reply.StatusCode)." }
            $status = $reply.Content.ReadAsStringAsync().GetAwaiter().GetResult() | ConvertFrom-Json
        } finally { $reply.Dispose() }
        if ($status.service.serviceId -cne $endpoint.serviceId -or $status.service.epoch -ne $endpoint.epoch -or
            $status.draining -isnot [bool] -or $status.draining -or $null -eq $status.activeRuns -or $status.activeRuns -ne 0) {
            throw 'The same idle service must remain ready following maintenance refusal.'
        }
        $generation = "$($endpoint.serviceId)/$($endpoint.pid)/$($endpoint.epoch)"
        if (!$first) { $first = $generation; $service = Get-Process -Id $endpoint.pid }
        if ($generation -cne $first -or $service.HasExited) { throw 'The supervised service generation changed.' }
        $snapshots++
    }
    if ($snapshots -ne 2) { throw 'The service did not stay available after maintenance refusal.' }
    Write-Host "Maintenance refusal exit 1. Shell PID $shellId and service PID $($service.Id) remained ready for $snapshots authenticated observations."
} finally {
    $client.Dispose()
    if (!$request.HasExited) { $request.Kill($true); $request.WaitForExit(10000) | Out-Null }
    $request.Dispose()
    if ($shell) {
        if (!$shell.HasExited -and $shell.Path -ieq $imagePath) { $shell.Kill($true) }
        if (!$shell.WaitForExit(10000)) { throw 'Isolated fixture shell did not exit.' }
        $shell.Dispose()
    }
    if ($service) {
        if (!$service.WaitForExit(10000)) { throw 'The isolated service job did not exit.' }
        $service.Dispose()
    }
}
