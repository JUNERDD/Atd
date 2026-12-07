# Run from the repository root in a disposable Windows fixture user session.
# Supply only vendor-installed fixture binaries and an official unpacked Chromium snapshot.
# The runner does not launch browsers or open their profile files.
param (
    [Parameter(Mandatory)][ValidateSet("Win10", "Win11")][string]$ExpectedWindows,
    [Parameter(Mandatory)][ValidateSet("x64", "arm64")][string]$ExpectedArchitecture,
    [Parameter(Mandatory)][string]$Chrome,
    [Parameter(Mandatory)][string]$Edge,
    [Parameter(Mandatory)][string]$Brave,
    [Parameter(Mandatory)][string]$Chromium,
    [Parameter(Mandatory)][uint32]$ArcFixturePid
)

$ErrorActionPreference = "Stop"
$os = Get-CimInstance Win32_OperatingSystem
$build = [int]$os.BuildNumber
if ($os.ProductType -ne 1 -or
    ($ExpectedWindows -eq "Win10" -and ($build -lt 19044 -or $build -ge 22000)) -or
    ($ExpectedWindows -eq "Win11" -and $build -lt 22621)) {
    throw "Unexpected Windows build $build for $ExpectedWindows"
}

$architecture = [System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture.ToString()
if ($architecture -ine $ExpectedArchitecture) {
    throw "Unexpected native architecture $architecture, expected $ExpectedArchitecture"
}
$target = @{
    x64 = "x86_64-pc-windows-msvc"
    arm64 = "aarch64-pc-windows-msvc"
}[$ExpectedArchitecture]

$inputs = @{
    ATD_TEST_CHROME_EXE = $Chrome
    ATD_TEST_EDGE_EXE = $Edge
    ATD_TEST_BRAVE_EXE = $Brave
    ATD_TEST_CHROMIUM_EXE = $Chromium
}
foreach ($inputName in $inputs.Keys) {
    $file = Get-Item -LiteralPath $inputs[$inputName]
    if ($file.PSIsContainer -or $file.Extension -ine ".exe") {
        throw "$inputName must be an existing executable file"
    }
    [Environment]::SetEnvironmentVariable($inputName, $file.FullName, "Process")
}
$env:ATD_TEST_ARC_PID = "$ArcFixturePid"

cargo test --locked --target $target -p ai-win-chrome-host --test browser_products -- --ignored --nocapture
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

cargo test --locked --target $target -p ai-win-chrome-host --test browser_stdio -- --nocapture
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

cargo test --locked --target $target -p ai-win-shell discovers_each_profile_and_uses_four_current_user_host_keys
exit $LASTEXITCODE
