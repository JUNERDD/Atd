# Windows system integration

The external-location package for both Windows 10 21H2 and Windows 11 binds the installed root to
three executables. Their application IDs are `Atd`, `SandboxHelper`, and `ComputerDriver`.
The shell and driver use Windows Graphics Capture and the shell and helper use Windows OCR.
Windows still controls capture consent. The optional modern package has the same identity and a
higher package revision. It adds a Windows 11 22H2 Explorer command and can also declare the
optional Widgets Board provider.

## Installer contract

Set `ATD_WINDOWS_PACKAGE_PUBLISHER` to the signer certificate's complete subject and
`ATD_WINDOWS_TOAST_SIGNER_SHA256` to the SHA-256 digest of the DER certificate before building
Release. The build time package names are `com.junerdd.ai` and `com.junerdd.ai.dev`. The shell
application ID is fixed to `Atd`. The driver and OCR helper embed their own application IDs.

Build and stage the matching architecture before signing. The layout places `Atd.exe`,
`atd-sandbox-helper.exe`, `atd-computer-driver.exe` and `atd_explorer_ext.dll` in one directory.
Create each manifest with `manifest.mjs` and package the manifest with the matching architecture
and original Atd artwork. The Windows build stages `Assets/Logo.png` beside `Atd.exe`
and includes `Assets/WidgetPreview.png` for Board builds. Install these files under the same
external root as the executables. The `pack({ manifestOptions, output, layout, ... })` function
in `scripts/development-signing.mjs` reads the matching assets from that staged layout and
assembles an unsigned MSIX for a release installer to sign. The base package uses a lower
fourth version component than the Explorer variant. Both use the same first three version
components. Keep version ordering monotonic across updates. Use the same full publisher subject for the manifests and the signer.

Call the staged image from the installer after staging and verifying signatures.

```powershell
& $AtdExe --register-system-integration $BaseMsix $ExplorerMsix
& $AtdExe --probe-system-integration
& $AtdExe --unregister-system-integration
```

Use absolute local archive paths. The second archive is optional. PackageManager decides
whether it can install the modern package. Atd confirms the requested full package name,
publisher, external location and manifest kind, then checks the registered COM command
before removing its classic Explorer verb. If deployment fails while a prior modern
package remains installed, the installer receives an error and the prior registration
remains available. A confirmed absence or base package permits the classic verb.
Ownership conflicts and query failures leave menu registration alone.

Stop Atd and close Explorer menus before updates and uninstall. On the Windows fixture,
record the exit status and stderr from an identity-bearing `Atd.exe` that attempts to
upgrade or unregister its own package. If it returns `0x80073D02` (packages in use), wait
for that process to exit and repeat the operation from the installer's PowerShell process,
which has no Atd package identity. The fixture exercises the removal fallback when
Windows reports that error. For an installer upgrade, pass the preverified signed archive
as a path argument and check the exact full name before reconciling the verb.

```powershell
Add-AppxPackage -Path $NextMsix -ExternalLocation $Layout -ErrorAction Stop
$actual = Get-AppxPackage -Name $PackageName
if ($actual.PackageFullName -cne $NextPackageFullName) { throw 'Unexpected package after update.' }
$probe = & $AtdExe --probe-system-integration | ConvertFrom-Json
if ($LASTEXITCODE -ne 0 -or $probe.packageFullName -cne $NextPackageFullName -or
    (Resolve-Path -LiteralPath $probe.externalRoot).Path -ine (Resolve-Path -LiteralPath $Layout).Path) {
  throw 'Unexpected effective package registration.'
}
& $AtdExe --register-system-integration
if ($LASTEXITCODE -ne 0) { throw 'Could not reconcile the Explorer verb.' }
```

For uninstall, run `Remove-AppxPackage -Package $actual.PackageFullName -ErrorAction Stop`
from the installer. Query `Get-AppxPackage -Name $PackageName` again and require absence,
then run `Atd.exe --unregister-system-integration` to remove the owned classic verb and
startup command before deleting program files.

Release declares the Toast activation extension and its matching COM executable server.
The Debug manifest omits Toast activation. Shell, helper, driver and Explorer DLL signing
is independent from the package's signature. The application still verifies the installed
Toast activator's signer and runtime package identity.

## Development signing

Run the signing script only in a Windows development account from a Visual Studio developer
shell with the Windows SDK on PATH.

```powershell
$state = Join-Path $env:LOCALAPPDATA 'Atd Development\Windows Signing'
node apps/windows/scripts/development-signing.mjs --state-dir $state
Import-Certificate -FilePath (Join-Path $state 'AtdDevelopment.cer') -CertStoreLocation Cert:\CurrentUser\TrustedPeople
```

The script keeps its private key in the current user's personal certificate store. The state
directory holds the pinned public fingerprint and the exported public certificate. The import
above trusts that public certificate for this Windows account. The script checks the existing
identity and signs the staged images before creating their development receipts. Run it twice
and compare the SHA-256 of `identity.json` and `AtdDevelopment.cer` to verify reuse.

Use a newer three-part `--version` when replacing the same package profile. To test a lower
version or switch optional package variants at the same version, unregister the preceding one
first.

## Widgets Board

Board support requires the Cargo feature `ai-win-shell/win11-widgets-board`, the Board
manifest and the official Microsoft runtime framework for the staged architecture. The
Windows App SDK 2.1.3 meta package pairs Widgets 2.0.5 with Runtime 2.1.3. The development
signer obtains the actual name, publisher, architecture and version from the current user's
registered `Microsoft.WindowsAppRuntime.2` framework.

```powershell
node apps/windows/scripts/build.mjs --widgets-board --picker-preview $CanonicalWidgetPng
node apps/windows/scripts/development-signing.mjs --state-dir $state --widgets-board --picker-preview $CanonicalWidgetPng
```

The preview argument is a local export of the canonical picker image. Installation of the
SDK runtime is a prerequisite only for this variant. The portable Rust ABI projection uses
Microsoft.Windows.Widgets.winmd from Microsoft.WindowsAppSDK.Widgets 2.0.5, SHA-256
`f3b410a5772de1ef0945719bb4d9cd24e78a21928ecd0f6703c2a9996cd88bca`. Interface IDs and method
order were checked against windows-bindgen 0.65.0 output. Windows calls the COM class via
its declared executable. The provider projects one declared app widget per slot at the
requested size and shows an Atd entry card while content is unavailable.

## Isolated Windows verification

Use a disposable Windows account or VM with a signed staged app, WebView2 Evergreen and at
least one Windows OCR language. Run the package fixture on Win10 21H2 and Win11 22H2 or
later, for native x64 and arm64. Set the expected menu to Classic for the base package or on
Win10, and Modern for the Explorer variant on Win11. Use a PNG containing `ATD FIXTURE` to
exercise recognition in the actual helper.

```powershell
$env:ATD_M7_ISOLATED_WINDOWS_TEST = '1'
.\apps\windows\test\m7-native.ps1 -Layout $Layout -BaseMsix $BaseMsix -ExplorerMsix $ExplorerMsix -PublicCertificate $PublicCertificate -ExpectedMenu Modern -OcrImage $FixturePng
cargo test --locked -p ai-win-shell app::single_instance::native_tests::simultaneous_activations_reach_the_background_inbox_while_the_sta_is_busy -- --ignored --exact
```

For a Board package also pass `-WidgetsBoard`. For Debug the fixture compares the SHA-256
of the DER certificate with the persistent `identity.json` next to the public certificate
(or supplied with `-DevelopmentIdentity`) and with each of the four staged PE signers.
Run a negative case with another test certificate carrying the same subject and the
original `-DevelopmentIdentity`. It must fail before trusting the mismatched certificate.

The activation test checks that 24 separate Atd processes get acknowledgments while the main
thread leaves its receive queue untouched, then compares the distinct tickets on that queue.

Register again for the following interactive cases. Use a separate synthetic Atd service and
data directory in the same disposable account. Keep Explorer and Windows Widgets in that account.

- Select 14 generated text files and 13 directories together. Invoke the modern command once.
  Assert that the service receives 14 file imports and 13 folder registrations in requests of
  at most ten. Confirm results go to the draft and the draft retains its existing per-type limit.
  Repeat through the classic verb, with the shell open, with the shell closed, and while the
  test service delays its first reply. Verify one import per selected item and no silent loss.
- In Explorer, inspect files, directories, a mixed selection and virtual items such as This PC.
  Confirm the right-click surface has a single applicable Atd verb, displays the profile's icon
  and refuses virtual and malformed selections.
- Pin a real fixture app widget and an icon-only app outside the 16 launcher entries. Resize
  from each corner, change widget and family through the pin menu, and move between scaling
  factors and monitor origins. Check the per-app snapshot, source-specific instance payload,
  PNG preview, physical drag, Escape cancellation, and click to the same app's route. Verify
  ordinary windows stay above both cards, capture includes the cards, and Win+D reveals them.
  Restart and remove the fixture app. Check that the position restores and the deleted app
  disappears from DesktopPins and the instance payload.
- Open Win+W, add the provider, change Board size, hide and show the Board, and delete the slot.
  Confirm rendered card data and real Create, Update, Activate, Deactivate and Delete paths.
  Stop the fixture service, add the provider from an empty cache, and verify its Open Atd action.
  Force a transient service or Widgets SDK error and verify the last published click still
  opens the previous route while the registration and known Board rows recover.
- For Release, approve startup, disable it from the system Startup Apps settings, and inspect
  the Windows Doctor enabled field. Verify `--launched-at-login` leaves the panel and welcome
  guide hidden, with a working tray. Use Debug to verify the Release Run value and approval
  blob stay unchanged. Exercise a cold Release toast click and confirm the installed shell
  activates through the declared class.
- Capture a recording, pause, resume, stop and cancel it, then repeat with a failing source.
  Run `powercfg /requests` during each stage. Repeat with a live long task and with an
  interrupted service. Confirm Atd's SYSTEM and DISPLAY requests disappear when work ends,
  and that sleep and wake trigger a fresh idle report without stuck modifiers. Exercise regular
  and programmatic capture and the separately requested borderless consent on the respective PE.
