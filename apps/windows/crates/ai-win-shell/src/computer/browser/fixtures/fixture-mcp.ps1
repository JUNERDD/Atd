Set-StrictMode -Version Latest

function Invoke-FixtureMcp(
    $Worker, $Browser, [int] $Port, [int] $Id,
    [string] $Method, [hashtable] $Parameters
) {
    Assert-BrowserOwnsPort $Browser $Port
    $wire = @{ jsonrpc = '2.0'; id = $Id; method = $Method; params = $Parameters }
    $Worker.Process.StandardInput.WriteLine(($wire | ConvertTo-Json -Depth 15 -Compress))
    $Worker.Process.StandardInput.Flush()
    $deadline = [DateTime]::UtcNow.AddSeconds(16)
    do {
        $remaining = [int] [Math]::Ceiling(($deadline - [DateTime]::UtcNow).TotalMilliseconds)
        if ($remaining -le 0) { throw "The browser worker request $Id timed out." }
        $response = ConvertFrom-Json -AsHashtable (Read-ControlledLine $Worker $remaining)
        if ($response['jsonrpc'] -cne '2.0') { throw "Invalid JSON-RPC response to request $Id." }
        if (!$response.Contains('id') -and $response['method'] -clike 'notifications/*') { continue }
        if ($response['id'] -ne $Id) { throw "Unexpected browser worker reply to request $Id." }
        Assert-BrowserOwnsPort $Browser $Port
        return $response
    } while ($true)
}

function Invoke-FixtureTool(
    $Worker, $Browser, [int] $Port, [int] $Id, [string] $Name, [hashtable] $Arguments
) {
    return Invoke-FixtureMcp $Worker $Browser $Port $Id 'tools/call' @{ name = $Name; arguments = $Arguments }
}

function Get-FixedToolResult($Response, [string] $Name) {
    if ($Response['error'] -or !$Response['result'] -or $Response['result']['isError'] -eq $true) {
        throw "The real worker did not complete $Name."
    }
    return $Response['result']['structuredContent']
}

function Test-IsolatedBrowserWorker($Worker, $Browser, $Socket, [uri] $Allowed, [uri] $Foreign) {
    $port = $Socket.Port
    $hello = Invoke-FixtureMcp $Worker $Browser $port 1 'initialize' @{
        protocolVersion = '2025-06-18'
        capabilities = @{}
        clientInfo = @{ name = 'Atd managed browser fixture'; version = '1' }
    }
    if ($hello['error'] -or $hello['result']['protocolVersion'] -cne '2025-06-18' -or
        $hello['result']['serverInfo']['name'] -cne 'atd-computer-browser-worker') {
        throw 'The attested browser worker did not negotiate the real MCP protocol.'
    }
    $Worker.Process.StandardInput.WriteLine('{"jsonrpc":"2.0","method":"notifications/initialized"}')
    $Worker.Process.StandardInput.Flush()
    $identity = Get-FixedToolResult (Invoke-FixtureTool $Worker $Browser $port 2 'capabilities' @{}) 'capabilities'
    $expected = @(
        'list_pages', 'observe', 'fill', 'press', 'scroll', 'wait', 'navigate', 'key', 'select',
        'upload', 'downloads', 'cancel', 'preview_start', 'preview_read', 'preview_stop',
        'page_focus', 'open_page', 'restore_windows'
    )
    if ($identity['worker'] -cne '0.6.0' -or $identity['playwrightCore'] -cne '1.65.1' -or
        @($identity['tools']).Count -ne $expected.Count -or
        @(Compare-Object $expected @($identity['tools']) -CaseSensitive).Count -ne 0) {
        throw 'The browser worker capabilities do not match the M6 worker contract.'
    }

    $list = Get-FixedToolResult (Invoke-FixtureTool $Worker $Browser $port 3 'list_pages' @{
        operationId = 'fixture-list'
    }) 'list_pages'
    $pages = @($list['pages'] | Where-Object { $_['url'] -ceq $Allowed.AbsoluteUri -and -not $_['openerId'] })
    if ($list['ok'] -ne $true -or $pages.Count -ne 1 -or $pages[0]['pageId'] -cnotmatch '^[A-Za-z0-9_-]{1,128}$') {
        throw 'The worker did not resolve the one isolated fixture page.'
    }
    $page = $pages[0]['pageId']
    $origins = @($Allowed.GetLeftPart([UriPartial]::Authority))
    $tree = Get-FixedToolResult (Invoke-FixtureTool $Worker $Browser $port 4 'observe' @{
        operationId = 'fixture-tree'; pageId = $page; allowedOrigins = $origins; screenshot = $false
    }) 'observe'
    $button = @($tree['elements'] | Where-Object {
        $_['role'] -ceq 'button' -and $_['name'] -ceq 'Add marker' -and $_['enabled'] -eq $true
    })
    if ($tree['ok'] -ne $true -or $tree['dispatched'] -ne $false -or $tree['url'] -cne $Allowed.AbsoluteUri -or
        $tree['navigationGeneration'] -lt 1 -or $tree['observationVersion'] -lt 1 -or $button.Count -ne 1 -or
        ($tree | ConvertTo-Json -Depth 12 -Compress).Contains('synthetic-password-value')) {
        throw 'The real worker did not return a read-only snapshot with masked protected input.'
    }
    $pressed = Get-FixedToolResult (Invoke-FixtureTool $Worker $Browser $port 5 'press' @{
        operationId = 'fixture-press'; pageId = $page; allowedOrigins = $origins
        observationVersion = $tree['observationVersion']; ref = $button[0]['ref']
        requireEnabled = $true; expectedNewText = 'Marker added'
    }) 'press'
    if ($pressed['ok'] -ne $true -or $pressed['dispatched'] -ne $true -or !$pressed['baselineId']) {
        throw 'The worker did not positively acknowledge a normal enabled button click.'
    }
    $changed = Get-FixedToolResult (Invoke-FixtureTool $Worker $Browser $port 6 'wait' @{
        operationId = 'fixture-result'; pageId = $page; allowedOrigins = $origins; timeoutMs = 2500
        condition = @{ kind = 'exactTextLine'; text = 'Marker added'; baselineId = $pressed['baselineId'] }
    }) 'wait'
    if ($changed['ok'] -ne $true -or $changed['satisfied'] -ne $true -or
        $changed['dispatched'] -ne $false -or $changed['navigationGeneration'] -ne $tree['navigationGeneration']) {
        throw 'The ordinary button did not produce fresh visible feedback on the same document.'
    }

    $outside = Invoke-FixtureTool $Worker $Browser $port 7 'open_page' @{
        operationId = 'fixture-outside'; url = $Foreign.AbsoluteUri; allowedOrigins = $origins
    }
    $denial = $outside['result']['structuredContent']
    if ($outside['result']['isError'] -ne $true -or $denial['ok'] -ne $false -or
        $denial['dispatched'] -ne $false -or $denial['error']['code'] -cne 'unsupported') {
        throw 'The worker did not refuse a different loopback origin before creating a target.'
    }
    $unknown = Invoke-FixtureTool $Worker $Browser $port 8 'fixture.unregistered_tool' @{}
    if (!$unknown['error'] -and $unknown['result']['isError'] -ne $true) {
        throw 'The worker accepted a tool outside its registered MCP capabilities.'
    }
    $last = Get-FixedToolResult (Invoke-FixtureTool $Worker $Browser $port 9 'list_pages' @{
        operationId = 'fixture-list-after-denials'
    }) 'list_pages after denials'
    if (@($last['pages'] | Where-Object { $_['url'] -ceq $Foreign.AbsoluteUri }).Count -ne 0 -or
        @($last['pages'] | Where-Object { $_['pageId'] -ceq $page -and $_['url'] -ceq $Allowed.AbsoluteUri }).Count -ne 1) {
        throw 'A refusal changed the browser page set.'
    }
    $metrics = Invoke-RestMethod -Uri ([uri]::new($Foreign, '/fixture-status')) -NoProxy -TimeoutSec 3 -MaximumRedirection 0
    if ($metrics.requests -ne 0) { throw 'Chromium contacted the refused fixture origin.' }
}
