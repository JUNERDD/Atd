param(
  [ValidateSet('x64','arm64')] [Parameter(Mandatory)] [string] $Arch,
  [switch] $InstallerTools,
  [switch] $ServiceComponent
)
$ErrorActionPreference = 'Stop'
$native = @{ AMD64 = 'x64'; ARM64 = 'arm64' }[$env:PROCESSOR_ARCHITECTURE]
if ($native -cne $Arch -or (node -p 'process.arch').Trim() -cne $Arch) {
  throw "The Windows runner and Node must both be native $Arch."
}
$target = @{ x64 = 'x86_64-pc-windows-msvc'; arm64 = 'aarch64-pc-windows-msvc' }[$Arch]
rustup toolchain install
if ($LASTEXITCODE -ne 0) { throw 'Could not install the repository Rust toolchain.' }
if (!(rustc -vV | Select-String -SimpleMatch "host: $target")) {
  throw "The active Rust toolchain must be native $target."
}
$wantPnpm = (Get-Content -Raw package.json | ConvertFrom-Json).packageManager -replace '^pnpm@', ''
if ((pnpm --version).Trim() -cne $wantPnpm) { throw "Expected pnpm $wantPnpm." }

$toolDir = Join-Path $env:RUNNER_TEMP 'atd-windows-tools'
New-Item -ItemType Directory -Path $toolDir | Out-Null
$env:ATD_NATIVE_WINDOWS_TOOLS = $toolDir
$rgDir = node --input-type=module -e "import { prepareRipgrep } from './apps/windows/packaging/release/ripgrep.mjs'; console.log(await prepareRipgrep(process.env.ATD_NATIVE_WINDOWS_TOOLS, {checkPath:false}));" |
  Select-Object -Last 1
if ($LASTEXITCODE -ne 0 -or !$rgDir) { throw 'Native ripgrep preparation failed.' }
& (Join-Path $rgDir 'rg.exe') --version
if ($LASTEXITCODE -ne 0) { throw 'The native ripgrep fixture does not run.' }
Add-Content -LiteralPath $env:GITHUB_PATH -Value $rgDir

# The SDK servicing tools can be x64 on an ARM64 image. Node, Rust and every
# staged application binary are native and are checked independently.
$kits = (Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows Kits\Installed Roots').KitsRoot10
$sdk = Get-ChildItem (Join-Path $kits 'bin') -Directory |
  Where-Object { $_.Name -match '^10\.0\.\d+\.\d+$' } |
  Sort-Object { [version]$_.Name } -Descending |
  ForEach-Object { Join-Path $_.FullName 'x64' } |
  Where-Object { (Test-Path (Join-Path $_ 'makeappx.exe')) -and
                 (Test-Path (Join-Path $_ 'signtool.exe')) -and
                 (!($InstallerTools -or $ServiceComponent) -or (Test-Path (Join-Path $_ 'makecat.exe'))) } |
  Select-Object -First 1
if (!$sdk) { throw 'The Windows SDK packaging and signing tools were not found.' }
Add-Content -LiteralPath $env:GITHUB_PATH -Value $sdk
if ($InstallerTools -or $ServiceComponent) {
  $vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
  $vs = & $vswhere -latest -products '*' -property installationPath
  if ($LASTEXITCODE -ne 0 -or !$vs) { throw 'Visual Studio build tools were not found.' }
  $vcVersion = (Get-Content -Raw -LiteralPath (Join-Path $vs 'VC\Auxiliary\Build\Microsoft.VCToolsVersion.default.txt')).Trim()
  $vc = Join-Path $vs "VC\Tools\MSVC\$vcVersion"
  $compilers = [ordered]@{}
  foreach ($hostArch in @('Hostarm64', 'Hostx64', 'Hostx86')) {
    foreach ($name in @('cl.exe', 'link.exe', 'lib.exe')) {
      $file = Join-Path $vc "bin\$hostArch\$Arch\$name"
      if (Test-Path -LiteralPath $file -PathType Leaf) {
        $compilers["$hostArch/$name"] = (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant()
      }
    }
  }
  if ($compilers.Count -lt 3) { throw 'The native architecture MSVC tools were not found.' }
  $sdkVersion = Split-Path (Split-Path $sdk -Parent) -Leaf
  $libraries = [ordered]@{}
  foreach ($item in @("um/$Arch/kernel32.lib", "um/$Arch/ntdll.lib", "ucrt/$Arch/ucrt.lib")) {
    $file = Join-Path $kits "Lib/$sdkVersion/$item"
    $libraries[$item] = (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant()
  }
  $toolchain = [ordered]@{
    image = $env:ImageOS
    imageVersion = $env:ImageVersion
    pnpm = $wantPnpm
    msvcVersion = $vcVersion
    msvc = $compilers
    sdkVersion = $sdkVersion
    sdk = $libraries
    ripgrep = (Get-FileHash -LiteralPath (Join-Path $rgDir 'rg.exe') -Algorithm SHA256).Hash.ToLowerInvariant()
  }
  $receipt = Join-Path $toolDir 'native-toolchain.json'
  $toolchain | ConvertTo-Json -Compress | Set-Content -LiteralPath $receipt -Encoding utf8NoBOM
  Add-Content -LiteralPath $env:GITHUB_ENV -Value "ATD_WINDOWS_NATIVE_TOOLCHAIN=$receipt"
}
if ($InstallerTools) {
  $vpk = Join-Path $toolDir 'velopack'
  dotnet tool install vpk --version 1.2.161 --tool-path $vpk
  if ($LASTEXITCODE -ne 0) { throw 'Could not install Velopack tooling.' }
  Add-Content -LiteralPath $env:GITHUB_PATH -Value $vpk
}
