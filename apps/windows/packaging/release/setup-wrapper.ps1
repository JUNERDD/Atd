param(
  [Parameter(Mandatory)] [string] $SignedSetup,
  [Parameter(Mandatory)] [string] $Output,
  [Parameter(Mandatory)] [string] $SignedIntegrator,
  [Parameter(Mandatory)] [ValidatePattern('^(0|[1-9][0-9]{0,4})\.(0|[1-9][0-9]{0,4})\.(0|[1-9][0-9]{0,4})(-rc\.[1-9][0-9]{0,4})?\z')] [string] $Version,
  [Parameter(Mandatory)] [ValidatePattern('^[a-f0-9]{64}\z')] [string] $Leaf,
  [Parameter(Mandatory)] [ValidateSet('x64','arm64')] [string] $Arch,
  [Parameter(Mandatory)] [string] $Scratch
)
$ErrorActionPreference = 'Stop'
$vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
$vs = & $vswhere -latest -products '*' -property installationPath
if ($LASTEXITCODE -ne 0 -or !$vs) { throw 'Visual Studio build tools were not found.' }
Import-Module (Join-Path $vs 'Common7\Tools\Microsoft.VisualStudio.DevShell.dll')
Enter-VsDevShell -VsInstallPath $vs -SkipAutomaticLocation -DevCmdArguments "-arch=$Arch -host_arch=x64"
$payload = (Resolve-Path -LiteralPath $SignedSetup).Path.Replace('\', '\\')
$worker = (Resolve-Path -LiteralPath $SignedIntegrator).Path.Replace('\', '\\')
$resource = Join-Path $Scratch 'setup.res'
$rcFile = Join-Path $Scratch 'setup.rc'
$header = Join-Path $Scratch 'setup-publisher.h'
$setupSha256 = (Get-FileHash -LiteralPath $SignedSetup -Algorithm SHA256).Hash.ToLowerInvariant()
$integratorSha256 = (Get-FileHash -LiteralPath $SignedIntegrator -Algorithm SHA256).Hash.ToLowerInvariant()
@(
  "#define ATD_SETUP_PUBLISHER L`"$Leaf`""
  "#define ATD_SETUP_SHA256 L`"$setupSha256`""
  "#define ATD_SETUP_INTEGRATOR_SHA256 L`"$integratorSha256`""
  "#define ATD_SETUP_VERSION L`"$Version`""
) | Set-Content -LiteralPath $header -Encoding Ascii
@(
  ('301 RCDATA "' + $payload + '"')
  ('302 RCDATA "' + $worker + '"')
) | Set-Content -LiteralPath $rcFile -Encoding Unicode
& rc.exe /nologo "/fo$resource" $rcFile
if ($LASTEXITCODE -ne 0) { throw 'Could not embed the signed Velopack Setup.' }
$source = Join-Path $PSScriptRoot 'confirming-setup.c'
& cl.exe /nologo /W4 /WX /O2 /MT /DUNICODE /D_UNICODE "/I$Scratch" "/Fo$Scratch\confirming-setup.obj" `
  "/Fe$Output" $source $resource /link /SUBSYSTEM:WINDOWS wintrust.lib crypt32.lib bcrypt.lib ole32.lib shell32.lib user32.lib uuid.lib ntdll.lib advapi32.lib
if ($LASTEXITCODE -ne 0) { throw 'Could not link the confirming Setup wrapper.' }

$fixtureSource = Join-Path $PSScriptRoot '../../test/setup-admission.c'
$fixture = Join-Path $Scratch 'setup-admission.exe'
& cl.exe /nologo /W4 /WX /O2 /MT /DUNICODE /D_UNICODE "/Fo$Scratch\setup-admission.obj" `
  "/Fe$fixture" $fixtureSource /link advapi32.lib
if ($LASTEXITCODE -ne 0) { throw 'Could not compile the native installer admission fixture.' }
$id = [guid]::NewGuid().ToString('N')
& $fixture (Join-Path $Scratch "$id-empty") (Join-Path $Scratch "$id-moved")
if ($LASTEXITCODE -ne 0) { throw "Installer directory or transaction admission failed ($LASTEXITCODE)." }
