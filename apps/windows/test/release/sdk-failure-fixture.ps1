param(
    [Parameter(Mandatory)][ValidateSet('Apply','LostCurrent','CrashRecovery')][string] $Case,
    [Parameter(Mandatory)][string] $Setup,
    [Parameter(Mandatory)][string] $FullPackage,
    [Parameter(Mandatory)][string] $Leaf,
    [Parameter(Mandatory)][string] $CandidateLayout,
    [string] $PreviousSetup,
    [string] $PreviousVersion,
    [string] $TargetVersion,
    [string] $UpgradePackage,
    [string] $UpgradeEvidenceDirectory,
    [string] $RehearsalRun
)
$ErrorActionPreference = 'Stop'
if (!$IsWindows -or $env:ATD_WINDOWS_ISOLATED_TESTS -cne '1' -or
    !$env:AI_AGENT_DATA_DIR -or !$env:AI_ATD_HOME) {
    throw 'The signed SDK failure fixture requires an isolated Windows install and disposable data.'
}
$local = [Environment]::GetFolderPath('LocalApplicationData')
$root = Join-Path $local 'Atd'
$current = Join-Path $root 'current'
$registryPath = 'HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\Atd'
$arp = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Atd'
$signer = Join-Path $PSScriptRoot '../../packaging/release/verify-signer.ps1'
$rootUpdater = Join-Path $root 'Update.exe'
$rootStub = Join-Path $root 'Atd.exe'
$currentExe = Join-Path $current 'Atd.exe'
if (!(Test-Path -LiteralPath $rootUpdater -PathType Leaf) -or
    !(Test-Path -LiteralPath $rootStub -PathType Leaf) -or
    !(Test-Path -LiteralPath $currentExe -PathType Leaf) -or !(Test-Path -LiteralPath $arp)) {
    throw 'Confirm the installed Windows identity before running the SDK failure fixture.'
}

if (!('AtdSdkFailureNative' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;
using Microsoft.Win32.SafeHandles;

public static class AtdSdkFailureNative {
    private const uint TokenAccess = 0x008f; // ASSIGN_PRIMARY | DUPLICATE | IMPERSONATE | QUERY | ADJUST_DEFAULT
    private const uint TokenElevation = 20;
    private const uint TokenIntegrityLevel = 25;
    private const uint DisableMaxPrivilege = 1;
    private const uint LuaToken = 4;

    [StructLayout(LayoutKind.Sequential)]
    private struct Startup {
        public uint Size;
        public IntPtr Reserved, Desktop, Title;
        public uint X, Y, XSize, YSize, CharsX, CharsY, Fill, Flags;
        public ushort Show, ReservedSize;
        public IntPtr Reserved2, Input, Output, Error;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct Child {
        public IntPtr Process, Thread;
        public int Id, ThreadId;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct SidAttributes {
        public IntPtr Sid;
        public uint Attributes;
    }

    [DllImport("kernel32.dll")] private static extern IntPtr GetCurrentProcess();
    [DllImport("kernel32.dll", SetLastError = true)] private static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll", SetLastError = true)] private static extern bool TerminateProcess(IntPtr process, uint status);
    [DllImport("kernel32.dll", SetLastError = true)] private static extern uint ResumeThread(IntPtr thread);
    [DllImport("kernel32.dll")] private static extern IntPtr LocalFree(IntPtr memory);
    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool OpenProcessToken(IntPtr process, uint access, out SafeAccessTokenHandle token);
    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool GetTokenInformation(SafeAccessTokenHandle token, uint kind,
        out uint value, uint size, out uint returned);
    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool CreateRestrictedToken(SafeAccessTokenHandle token, uint flags,
        uint disabledCount, IntPtr disabled, uint deleteCount, IntPtr deleted,
        uint restrictedCount, IntPtr restricted, out SafeAccessTokenHandle result);
    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool ConvertStringSidToSid(string text, out IntPtr sid);
    [DllImport("advapi32.dll")] private static extern uint GetLengthSid(IntPtr sid);
    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool CopySid(uint length, IntPtr destination, IntPtr source);
    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool SetTokenInformation(SafeAccessTokenHandle token, uint kind, IntPtr value, uint size);
    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool CreateProcessAsUser(SafeAccessTokenHandle token, string image,
        StringBuilder command, IntPtr processAttributes, IntPtr threadAttributes, bool inherit,
        uint flags, IntPtr environment, string workingDirectory, ref Startup startup, out Child child);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern SafeFileHandle CreateFile(string path, uint access, uint share, IntPtr security, uint mode,
        uint flags, IntPtr templateFile);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern IntPtr LoadLibraryEx(string file, IntPtr reserved, uint flags);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern IntPtr FindResource(IntPtr module, IntPtr name, IntPtr type);
    [DllImport("kernel32.dll", SetLastError = true)] private static extern uint SizeofResource(IntPtr module, IntPtr resource);
    [DllImport("kernel32.dll", SetLastError = true)] private static extern IntPtr LoadResource(IntPtr module, IntPtr resource);
    [DllImport("kernel32.dll")] private static extern IntPtr LockResource(IntPtr data);
    [DllImport("kernel32.dll")] private static extern bool FreeLibrary(IntPtr module);

    private static void Check(bool ok, string operation) {
        if (!ok) throw new Win32Exception(Marshal.GetLastWin32Error(), operation);
    }

    private static bool Elevated(SafeAccessTokenHandle token) {
        Check(GetTokenInformation(token, TokenElevation, out uint value, 4, out _), "Query TokenElevation");
        return value != 0;
    }

    private static void AssertStandard(SafeAccessTokenHandle token) {
        using (var identity = new WindowsIdentity(token.DangerousGetHandle())) {
            if (Elevated(token) || new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator))
                throw new InvalidOperationException("The SDK process still has an elevated or administrator token.");
        }
    }

    private static SafeAccessTokenHandle Filter(SafeAccessTokenHandle source) {
        Check(CreateRestrictedToken(source, DisableMaxPrivilege | LuaToken,
            0, IntPtr.Zero, 0, IntPtr.Zero, 0, IntPtr.Zero, out var token), "Filter the test process token");
        try {
            Check(ConvertStringSidToSid("S-1-16-8192", out var medium), "Resolve medium integrity SID");
            try {
                uint sidSize = GetLengthSid(medium);
                int labelSize = Marshal.SizeOf<SidAttributes>();
                uint size = (uint)labelSize + sidSize;
                IntPtr buffer = Marshal.AllocHGlobal((int)size);
                try {
                    var label = new SidAttributes { Sid = IntPtr.Add(buffer, labelSize), Attributes = 0x20 };
                    Check(CopySid(sidSize, label.Sid, medium), "Copy medium integrity SID");
                    Marshal.StructureToPtr(label, buffer, false);
                    Check(SetTokenInformation(token, TokenIntegrityLevel, buffer, size), "Set medium integrity for SDK test");
                } finally { Marshal.FreeHGlobal(buffer); }
            } finally { LocalFree(medium); }
            AssertStandard(token);
            return token;
        } catch {
            token.Dispose();
            throw;
        }
    }

    private static void AssertProbe(string workRoot, string packages) {
        var probe = Path.Combine(workRoot, ".atd-sdk-fixture-write");
        using (var file = CreateFile(probe, 0x40000000, 0, IntPtr.Zero, 1, 0x04000100, IntPtr.Zero)) {
            int error = Marshal.GetLastWin32Error();
            if (!file.IsInvalid || error != 5)
                throw new InvalidOperationException("The SDK token did not receive ACCESS_DENIED creating a file at the fixture root.");
        }
        probe = Path.Combine(packages, ".atd-sdk-fixture-write");
        using (var file = CreateFile(probe, 0x40000000, 0, IntPtr.Zero, 1, 0x04000100, IntPtr.Zero))
            Check(!file.IsInvalid, "Create a file in the writable fixture package directory");
    }

    private static string Quote(string argument) {
        // These fixed fixture arguments contain no literal quotes and end in files or folder
        // names, so no trailing backslash needs rewriting for Windows argv rules.
        if (argument.Contains("\"") || argument.EndsWith("\\"))
            throw new ArgumentException("Invalid SDK fixture argument.");
        return "\"" + argument + "\"";
    }

    public static Process StartStandard(string image, string[] argv, string workingDirectory,
                                        string blockedRoot, string packages, string[] environment) {
        Check(OpenProcessToken(GetCurrentProcess(), TokenAccess, out var source), "Open SDK fixture token");
        using (source) {
            if (!Elevated(source)) {
                AssertStandard(source);
                AssertProbe(blockedRoot, packages);
                var info = new ProcessStartInfo(image) { UseShellExecute = false, WorkingDirectory = workingDirectory };
                info.Environment.Clear();
                foreach (var item in environment) {
                    int separator = item.IndexOf('=');
                    info.Environment[item.Substring(0, separator)] = item.Substring(separator + 1);
                }
                foreach (var item in argv) info.ArgumentList.Add(item);
                return Process.Start(info);
            }
            using (var token = Filter(source)) {
                WindowsIdentity.RunImpersonated(token, () => AssertProbe(blockedRoot, packages));
                var arguments = new List<string> { Quote(image) };
                foreach (var item in argv) arguments.Add(Quote(item));
                var command = new StringBuilder(String.Join(" ", arguments));
                var startup = new Startup { Size = (uint)Marshal.SizeOf<Startup>() };
                var block = Marshal.StringToHGlobalUni(String.Join("\0", environment) + "\0");
                try {
                    // CREATE_SUSPENDED | CREATE_UNICODE_ENVIRONMENT; inspect the child's actual
                    // token before allowing any code to run.
                    Check(CreateProcessAsUser(token, image, command, IntPtr.Zero, IntPtr.Zero,
                        false, 0x404, block, workingDirectory, ref startup, out var child), "Start the SDK with the standard fixture token");
                    Process process = null;
                    try {
                        Check(OpenProcessToken(child.Process, 8, out var actual), "Open the spawned SDK token");
                        using (actual) AssertStandard(actual);
                        process = Process.GetProcessById(child.Id);
                        _ = process.SafeHandle;
                        Check(ResumeThread(child.Thread) != uint.MaxValue, "Resume the SDK");
                        return process;
                    } catch {
                        TerminateProcess(child.Process, 1);
                        process?.Dispose();
                        throw;
                    } finally {
                        CloseHandle(child.Thread);
                        CloseHandle(child.Process);
                    }
                } finally { Marshal.FreeHGlobal(block); }
            }
        }
    }

    public static SafeFileHandle HoldExtraction(string directory) {
        // FILE_LIST_DIRECTORY; share read/write but exclude delete, which is needed for rename.
        var handle = CreateFile(directory, 1, 3, IntPtr.Zero, 3, 0x02000000, IntPtr.Zero);
        if (handle.IsInvalid) {
            int error = Marshal.GetLastWin32Error();
            handle.Dispose();
            throw new Win32Exception(error, "Hold the native SDK extraction directory");
        }
        using (var probe = CreateFile(directory, 0x10000, 7, IntPtr.Zero, 3, 0x02000000, IntPtr.Zero)) {
            int error = Marshal.GetLastWin32Error();
            if (!probe.IsInvalid || error != 32) {
                handle.Dispose();
                throw new InvalidOperationException("The SDK extraction directory did not deny DELETE with ERROR_SHARING_VIOLATION.");
            }
        }
        return handle;
    }

    public static void ExportInnerSetup(string setup, string destination) {
        // LOAD_LIBRARY_AS_DATAFILE maps PE resources without executing installer code.
        IntPtr module = LoadLibraryEx(setup, IntPtr.Zero, 2);
        Check(module != IntPtr.Zero, "Map the signed Setup resources");
        try {
            var resource = FindResource(module, (IntPtr)301, (IntPtr)10);
            Check(resource != IntPtr.Zero, "Find Setup's Velopack RCDATA");
            uint size = SizeofResource(module, resource);
            var loaded = LoadResource(module, resource);
            Check(size > 0 && size <= 512 * 1024 * 1024 && loaded != IntPtr.Zero, "Load bounded Velopack RCDATA");
            var data = LockResource(loaded);
            Check(data != IntPtr.Zero, "Read Velopack RCDATA");
            using (var output = new FileStream(destination, FileMode.CreateNew)) {
                var buffer = new byte[65536];
                for (int offset = 0; offset < (int)size; ) {
                    int count = Math.Min(buffer.Length, (int)size - offset);
                    Marshal.Copy(IntPtr.Add(data, offset), buffer, 0, count);
                    output.Write(buffer, 0, count);
                    offset += count;
                }
            }
        } finally { FreeLibrary(module); }
    }
}
'@
}

function Get-Digest([string] $Path) {
    (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant()
}
function Get-ArpDigest {
    $snapshot = Join-Path $scratch 'arp.reg'
    & (Join-Path ([Environment]::SystemDirectory) 'reg.exe') export $registryPath $snapshot /y | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Could not export the installed ARP key.' }
    Get-Digest $snapshot
}
function Get-InstallDigest {
    @($rootUpdater, $rootStub, $currentExe, (Join-Path $current 'sq.version')) |
        ForEach-Object { Get-Digest $_ }
    Get-ArpDigest
}
function New-ApplyArguments([string] $InstallRoot, [string] $Packages, [string] $Package, [string] $Log) {
    @('apply', '--root', $InstallRoot, '--packageDir', $Packages, '--package', $Package, '--norestart', '--silent', '--log', $Log)
}
function Start-IsolatedSdk([string] $Image, [string[]] $Arguments) {
    $start = [Diagnostics.ProcessStartInfo]::new($Image)
    $start.UseShellExecute = $false
    $start.WorkingDirectory = $scratch
    $start.Environment.Clear()
    foreach ($entry in $sdkEnvironment) {
        $name, $value = $entry -split '=', 2
        $start.Environment[$name] = $value
    }
    foreach ($argument in $Arguments) { $start.ArgumentList.Add($argument) }
    [Diagnostics.Process]::Start($start)
}
function Assert-SdkFailure([Diagnostics.Process] $Process, [string] $Log, [string] $Expected) {
    if (!$Process.HasExited -or $Process.ExitCode -eq 0 -or
        !(Test-Path -LiteralPath $Log -PathType Leaf)) {
        throw "Native SDK failed to produce the expected nonzero result and log for $Expected"
    }
    $observed = Get-Content -Raw -LiteralPath $Log
    Write-Host "Native SDK exit $($Process.ExitCode):"
    Write-Host $observed
    if (!$observed.Contains($Expected, [StringComparison]::Ordinal)) {
        throw "Native SDK did not report $Expected"
    }
    $observed
}
function Invoke-Repair([string] $Image, [string[]] $Arguments, [int] $Expected, [string] $Name) {
    $start = [Diagnostics.ProcessStartInfo]::new($Image)
    $start.UseShellExecute = $false
    $start.RedirectStandardError = $true
    $start.Environment.Clear()
    foreach ($entry in $sdkEnvironment) {
        $variable, $value = $entry -split '=', 2
        $start.Environment[$variable] = $value
    }
    foreach ($argument in $Arguments) { $start.ArgumentList.Add($argument) }
    $process = [Diagnostics.Process]::Start($start)
    try {
        $pendingErrors = $process.StandardError.ReadToEndAsync()
        if (!$process.WaitForExit(180000)) {
            $process.Kill($true)
            throw "$Name timed out."
        }
        $errors = $pendingErrors.GetAwaiter().GetResult()
        Write-Host "$Name -> $($process.ExitCode) $errors"
        if ($process.ExitCode -ne $Expected) { throw "$Name expected exit $Expected." }
        $errors
    } finally { $process.Dispose() }
}

function Test-UnwritableRoot([string] $Image, [string] $Package, [string] $Packages) {
    $blockedRoot = Join-Path $scratch 'blocked-root'
    $blockedCurrent = Join-Path $blockedRoot 'current'
    New-Item -ItemType Directory -Path $blockedCurrent | Out-Null
    Copy-Item -LiteralPath (Join-Path $current 'sq.version'), $currentExe -Destination $blockedCurrent
    Copy-Item -LiteralPath $rootUpdater, $rootStub -Destination $blockedRoot
    $oldExe = Get-Digest (Join-Path $blockedCurrent 'Atd.exe')
    $originalAcl = Get-Acl -LiteralPath $blockedRoot
    $acl = Get-Acl -LiteralPath $blockedRoot
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    try { $sid = $identity.User } finally { $identity.Dispose() }
    $deny = [Security.AccessControl.FileSystemAccessRule]::new($sid, 'CreateFiles', 'Deny')
    $acl.AddAccessRule($deny)
    $process = $null
    try {
        Set-Acl -LiteralPath $blockedRoot -AclObject $acl
        $watched = @(Get-Process -Name consent -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Id)
        $log = Join-Path $scratch 'unwritable.log'
        $arguments = New-ApplyArguments $blockedRoot $Packages $Package $log
        $process = [AtdSdkFailureNative]::StartStandard($Image, $arguments, $scratch, $blockedRoot, $Packages, $sdkEnvironment)
        Write-Host 'Native SDK started with a non-administrator, non-elevated token. Root creation was denied, and packages accepted a write.'
        $timer = [Diagnostics.Stopwatch]::StartNew()
        do {
            $unexpected = @(Get-Process -Name consent -ErrorAction SilentlyContinue |
                Where-Object { $_.Id -notin $watched })
            if ($unexpected.Count -ne 0) { throw 'A new Windows consent process appeared during the SDK refusal.' }
            if ($timer.Elapsed.TotalSeconds -gt 45) { throw 'The unwritable native SDK apply did not exit.' }
        } until ($process.WaitForExit(25))
        $observed = Assert-SdkFailure $process $log 'Atd per-user update requires a writable installation root.'
        if ($observed -match '(?i)re-launching as administrator|waiting.+elevated process|runas' -or
            (Get-Digest (Join-Path $blockedCurrent 'Atd.exe')) -cne $oldExe) {
            throw 'The unwritable SDK apply requested elevation or changed the old program.'
        }
    } finally {
        if ($process) {
            if (!$process.HasExited) { $process.Kill($true); $process.WaitForExit() }
            $process.Dispose()
        }
        Set-Acl -LiteralPath $blockedRoot -AclObject $originalAcl
    }
}

function Hold-SdkExtraction([Diagnostics.Process] $Process, [string] $Staging) {
    $timer = [Diagnostics.Stopwatch]::StartNew()
    while (!$Process.HasExited -and $timer.Elapsed.TotalSeconds -lt 45) {
        $paths = @(Get-ChildItem -LiteralPath $Staging -Force -Directory -Filter 'tmp_*')
        if ($paths.Count -gt 1) { throw 'The SDK switched current before the fixture held its extraction directory.' }
        if ($paths.Count -eq 1) {
            if ($paths[0].Name -cnotmatch '^tmp_[0-9A-Za-z]{16}$') { throw 'Unexpected native SDK temporary name.' }
            $path = $paths[0].FullName
            $held = [AtdSdkFailureNative]::HoldExtraction($path)
            Write-Host "Held the first SDK extraction directory without FILE_SHARE_DELETE: $path"
            return @{ Path = $path; Handle = $held }
        }
        Start-Sleep -Milliseconds 5
    }
    throw 'The fixture did not hold a native extraction directory before rename.'
}
function Test-SecondRename([string] $Image, [string] $Package, [string] $Packages) {
    $staging = Join-Path $Packages 'VelopackTemp'
    New-Item -ItemType Directory -Path $staging | Out-Null
    $log = Join-Path $scratch 'switch.log'
    $oldDigest = (Get-InstallDigest) -join ';'
    $backup = Join-Path $scratch 'original-current'
    Copy-Item -LiteralPath $current -Destination $backup -Recurse
    $arguments = New-ApplyArguments $root $Packages $Package $log
    $process = Start-IsolatedSdk $Image $arguments
    $held = $null
    $extract = $null
    try {
        $extraction = Hold-SdkExtraction $process $staging
        $extract = $extraction.Path
        $held = $extraction.Handle
        if (!$process.WaitForExit(90000)) { throw 'The SDK did not finish its rollback within 90 seconds.' }
        $observed = Assert-SdkFailure $process $log 'Atd restored the previous current directory.'
        $backedUp = $observed.IndexOf('Backing up current dir')
        $replaceLine = "Replacing current dir with [^\r\n]*" + [regex]::Escape([IO.Path]::GetFileName($extract))
        $replacing = [regex]::Match($observed, $replaceLine)
        if ($backedUp -lt 0 -or !$replacing.Success -or $replacing.Index -le $backedUp -or
            ((Get-InstallDigest) -join ';') -cne $oldDigest) {
            throw 'The SDK did not block the second rename and restore the original current, root executables and ARP.'
        }
    } finally {
        if (!$process.HasExited) { $process.Kill($true); $process.WaitForExit() }
        $process.Dispose()
        if ($held) { $held.Dispose() }
        if (!(Test-Path -LiteralPath $current) -and (Test-Path -LiteralPath $backup)) {
            # A failing SDK gate does not count as a repair. Restore the fixture-owned backup
            # only to leave the disposable installation usable for cleanup.
            Move-Item -LiteralPath $backup -Destination $current
        }
    }
    if (Test-Path -LiteralPath $extract) {
        if (@(Get-ChildItem -LiteralPath $extract -Force).Count -ne 0) {
            throw 'SDK rollback left unexpected files in its formerly pinned extraction tree.'
        }
        [IO.Directory]::Delete($extract, $false)
    }
    if (@(Get-ChildItem -LiteralPath $staging -Force).Count -ne 0) {
        throw 'SDK rollback left other objects in VelopackTemp.'
    }
}

function Test-LostCurrent {
    $moved = Join-Path $scratch 'retired-current'
    $badEvidence = Join-Path $scratch 'bad-inner-setup.exe'
    $candidateWorker = Join-Path $CandidateLayout 'atd-install-integration.exe'
    & $signer -File $Setup -Leaf $Leaf
    & $signer -File $candidateWorker -Leaf $Leaf
    [AtdSdkFailureNative]::ExportInnerSetup($Setup, $badEvidence)
    & $signer -File $badEvidence -Leaf $Leaf
    $file = [IO.File]::Open($badEvidence, 'Open', 'ReadWrite', 'None')
    try {
        # Change one hashed DOS-stub byte and pass the new, correct digest to the neutral
        # verifier. A digest-only check on the bundle would accept it.
        $file.Position = 64
        $value = $file.ReadByte()
        if ($value -lt 0) { throw 'Missing inner Setup DOS stub.' }
        $file.Position = 64
        $file.WriteByte([byte]($value -bxor 1))
    } finally { $file.Dispose() }
    $rootHash = Get-Digest $rootUpdater
    $stubHash = Get-Digest $rootStub
    $arpHash = Get-ArpDigest
    $packages = Join-Path $root 'packages'
    $before = @(Get-ChildItem -LiteralPath $packages -Force -File |
        ForEach-Object { "$($_.Name):$(Get-Digest $_.FullName)" } | Sort-Object) -join ';'
    Move-Item -LiteralPath $current -Destination $moved
    try {
        function Assert-MissingCurrentPreserved([string] $RegistrationDigest) {
            $after = @(Get-ChildItem -LiteralPath $packages -Force -File |
                ForEach-Object { "$($_.Name):$(Get-Digest $_.FullName)" } | Sort-Object) -join ';'
            if ((Test-Path -LiteralPath $current) -or (Get-Digest $rootUpdater) -cne $rootHash -or
                (Get-Digest $rootStub) -cne $stubHash -or (Get-ArpDigest) -cne $RegistrationDigest -or
                $after -cne $before) {
                throw 'Rejected repair changed the signed root, packages or ARP.'
            }
        }
        $location = (Get-ItemProperty -LiteralPath $arp -Name InstallLocation).InstallLocation
        try {
            Set-ItemProperty -LiteralPath $arp -Name InstallLocation -Value $scratch
            $foreignArp = Get-ArpDigest
            $errors = Invoke-Repair $Setup @('--silent') 1 'Repair with foreign InstallLocation'
            if ($errors -notlike '*Verify ownership of the existing Atd*') { throw 'Signed Setup refused at the wrong stage.' }
            Assert-MissingCurrentPreserved $foreignArp
        } finally { Set-ItemProperty -LiteralPath $arp -Name InstallLocation -Value $location }

        Invoke-Repair $candidateWorker @('--check-install-owner', $badEvidence, (Get-Digest $badEvidence)) 1 'Repair proof from a tampered signed Setup image' | Out-Null
        Assert-MissingCurrentPreserved $arpHash
        Invoke-Repair $Setup @('--silent') 0 'Repair lost current with the real same-version Setup' | Out-Null
        if (!(Test-Path -LiteralPath $currentExe -PathType Leaf) -or
            (Get-Digest $currentExe) -cne (Get-Digest (Join-Path $moved 'Atd.exe'))) {
            throw 'Signed Setup did not restore the original release current image.'
        }
    } finally {
        if (!(Test-Path -LiteralPath $current) -and (Test-Path -LiteralPath $moved)) {
            Move-Item -LiteralPath $moved -Destination $current
        }
    }
}

function Export-SignedSdk([string] $Archive, [string] $Destination) {
    $zip = [IO.Compression.ZipFile]::OpenRead($Archive)
    try {
        $entries = @($zip.Entries | Where-Object { $_.FullName -cmatch '^lib/[^/]+/Squirrel\.exe$' })
        if ($entries.Count -ne 1) { throw 'Expected one signed native updater in the full package.' }
        [IO.Compression.ZipFileExtensions]::ExtractToFile($entries[0], $Destination)
    } finally { $zip.Dispose() }
    & $signer -File $Destination -Leaf $Leaf
}

function Test-CrashedCutover {
    if (!$PreviousSetup -or !$PreviousVersion -or !$TargetVersion -or !$UpgradePackage -or
        !$UpgradeEvidenceDirectory -or !$RehearsalRun) {
        throw 'Crash recovery requires both rebuilt, signed rehearsal releases.'
    }
    $arch = (node -p 'process.arch').Trim()
    $stem = "Atd-$TargetVersion-win-$arch"
    $receipt = Join-Path $scratch 'asset.json'
    $assets = Get-Content -Raw -LiteralPath (Join-Path $UpgradeEvidenceDirectory "releases.win-$arch.json") | ConvertFrom-Json
    $target = @($assets.Assets | Where-Object {
        $_.PackageId -ceq 'Atd' -and $_.Version -ceq $TargetVersion -and
        $_.Type -ceq 'Full' -and $_.FileName -ceq "$stem-full.nupkg"
    })
    $trust = Get-Content -Raw -LiteralPath (Join-Path $UpgradeEvidenceDirectory "$stem.trust.json") | ConvertFrom-Json
    if ($target.Count -ne 1 -or $trust.rehearsalId -cne $RehearsalRun -or
        $trust.deltaBaseVersion -cne $PreviousVersion) {
        throw 'The crash fixture requires the exact signed rehearsal full and its original base.'
    }
    $target[0] | Select-Object PackageId,Version,Type,FileName,Size,SHA256 |
        ConvertTo-Json -Compress | Set-Content -LiteralPath $receipt -Encoding utf8NoBOM

    $packages = Join-Path $root 'packages'
    $workerFolder = Join-Path $packages "atd-updater-$TargetVersion"
    $staging = Join-Path $packages 'VelopackTemp'
    $pending = Join-Path $packages 'atd-pending.json'
    $package = Join-Path $packages $target[0].FileName
    foreach ($path in @($workerFolder, $staging, $pending, $package,
        (Join-Path $packages "$stem.cat"), (Join-Path $packages "$stem.trust.json"))) {
        if (Test-Path -LiteralPath $path) { throw "Crash fixture requires a freshly installed signed base: $path" }
    }
    foreach ($file in @("$stem.cat", "$stem.trust.json")) {
        Copy-Item -LiteralPath (Join-Path $UpgradeEvidenceDirectory $file) -Destination $packages
    }
    Copy-Item -LiteralPath $UpgradePackage -Destination $package
    Invoke-Repair $currentExe @('--verify-update-package', $receipt, $package, '--reconstructed') 0 'Previous Atd authenticates crash-test target full' | Out-Null
    Copy-Item -LiteralPath $receipt -Destination $pending
    New-Item -ItemType Directory -Path $workerFolder, $staging | Out-Null
    $worker = Join-Path $workerFolder 'Update.exe'
    Export-SignedSdk $package $worker

    $oldExeDigest = Get-Digest $currentExe
    $newExeDigest = Get-Digest (Join-Path $CandidateLayout 'Atd.exe')
    $oldArpDigest = Get-ArpDigest
    $pendingDigest = Get-Digest $pending
    $rootUpdaterDigest = Get-Digest $rootUpdater
    $log = Join-Path $scratch 'crash.log'
    $arguments = New-ApplyArguments $root $packages $package $log
    $process = Start-IsolatedSdk $worker $arguments
    $extraction = $null
    $old = $null
    try {
        $extraction = Hold-SdkExtraction $process $staging
        $timer = [Diagnostics.Stopwatch]::StartNew()
        while (!$process.HasExited -and $timer.Elapsed.TotalSeconds -lt 45) {
            if (!(Test-Path -LiteralPath $current)) {
                $others = @(Get-ChildItem -LiteralPath $staging -Force -Directory -Filter 'tmp_*' |
                    Where-Object FullName -cne $extraction.Path)
                if ($others.Count -eq 1 -and $others[0].Name -cmatch '^tmp_[0-9A-Za-z]{16}$') {
                    $old = $others[0].FullName
                    # Both real SDK trees now exist and current has already been renamed.
                    # Terminate only the SDK directly created and held by this fixture.
                    $process.Kill()
                    if (!$process.WaitForExit(15000) -or $process.ExitCode -eq 0) {
                        throw 'The interrupted SDK did not exit nonzero.'
                    }
                    Write-Host "Interrupted SDK PID $($process.Id) exited $($process.ExitCode) between renames."
                    break
                }
            }
            Start-Sleep -Milliseconds 5
        }
        if (!$old -or (Test-Path -LiteralPath $current)) {
            throw 'Did not capture the actual crash interval with no current directory.'
        }
    } finally {
        if (!$process.HasExited) { $process.Kill(); $process.WaitForExit() }
        $process.Dispose()
        if ($extraction) { $extraction.Handle.Dispose() }
    }
    $oldImage = Join-Path $old 'Atd.exe'
    $newImage = Join-Path $extraction.Path 'Atd.exe'
    foreach ($pair in @(@($old, $PreviousVersion, $oldImage, $oldExeDigest),
                        @($extraction.Path, $TargetVersion, $newImage, $newExeDigest))) {
        $tree, $version, $image, $digest = $pair
        $spec = [xml](Get-Content -Raw -LiteralPath (Join-Path $tree 'sq.version'))
        $service = Join-Path $tree 'resources\agent-service'
        if ($spec.package.metadata.version -cne $version -or (Get-Digest $image) -cne $digest -or
            @(Get-ChildItem -LiteralPath $service -Recurse -Force -File).Count -le 32) {
            throw 'The interrupted SDK did not leave the two real release trees.'
        }
    }
    $service = Join-Path $old 'resources\agent-service'
    $deep = Get-ChildItem -LiteralPath $service -Recurse -Force -Directory |
        Sort-Object { $_.FullName.Length } -Descending | Select-Object -First 1
    if (!$deep) { throw 'The old service tree has no deep directory for the foreign-file fixture.' }
    $unknown = Join-Path $deep.FullName ('a-' + [guid]::NewGuid() + '.tmp')
    [IO.File]::WriteAllBytes($unknown, [byte[]](1, 7, 19, 255))
    $foreignHash = Get-Digest $unknown
    try {
        $errors = Invoke-Repair $PreviousSetup @('--check-install-owner') 1 'Reject a foreign file in an interrupted old service tree'
        if ($errors -notlike '*Verify ownership of the existing Atd*' -or (Test-Path -LiteralPath $current) -or
            (Get-Digest $unknown) -cne $foreignHash -or (Get-Digest $oldImage) -cne $oldExeDigest -or
            (Get-Digest $newImage) -cne $newExeDigest -or (Get-Digest $pending) -cne $pendingDigest -or
            (Get-Digest $rootUpdater) -cne $rootUpdaterDigest -or (Get-ArpDigest) -cne $oldArpDigest) {
            throw 'The rejected preflight changed the transaction or failed outside ownership verification.'
        }
    } finally { Remove-Item -LiteralPath $unknown }
    Invoke-Repair $PreviousSetup @('--silent') 0 'Repair real interrupted apply with the signed previous Setup' | Out-Null
    if ((Get-Digest $currentExe) -cne $oldExeDigest -or (Test-Path -LiteralPath $pending) -or
        (Test-Path -LiteralPath $old) -or (Test-Path -LiteralPath $extraction.Path)) {
        throw 'Signed previous Setup did not restore the old program and discard the interrupted transaction.'
    }
}

$scratch = Join-Path $local ('Atd-sdk-fixture-' + [guid]::NewGuid())
New-Item -ItemType Directory -Path $scratch | Out-Null
$sdkEnvironment = [string[]]@(
    "AI_AGENT_DATA_DIR=$env:AI_AGENT_DATA_DIR",
    "AI_ATD_HOME=$env:AI_ATD_HOME",
    "Path=$([Environment]::SystemDirectory)",
    "SystemRoot=$([Environment]::GetFolderPath('Windows'))",
    "TEMP=$scratch",
    "TMP=$scratch"
)
try {
    if ($Case -ceq 'CrashRecovery') {
        Test-CrashedCutover
        return
    }
    if ($Case -ceq 'LostCurrent') {
        Test-LostCurrent
        return
    }
    $packages = Join-Path $scratch 'packages'
    New-Item -ItemType Directory -Path $packages | Out-Null
    $sdk = Join-Path $scratch 'Update.exe'
    $package = Join-Path $packages ([IO.Path]::GetFileName($FullPackage))
    Copy-Item -LiteralPath $FullPackage -Destination $package
    if ((Get-Digest $package) -cne (Get-Digest $FullPackage)) { throw 'The SDK input copy differs from the approved full.' }
    Export-SignedSdk $package $sdk
    $oldDigest = (Get-InstallDigest) -join ';'
    Test-UnwritableRoot $sdk $package $packages
    if (((Get-InstallDigest) -join ';') -cne $oldDigest) {
        throw 'Unwritable SDK test mutated the confirmed installation.'
    }
    Test-SecondRename $sdk $package $packages
} finally {
    # An unexpected rollback error must retain the last known-good copy outside the live root.
    $saved = @('original-current', 'retired-current' | ForEach-Object {
        Join-Path $scratch "$_\Atd.exe"
    } | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf })
    if ($saved.Count -eq 0 -or ((Test-Path -LiteralPath $currentExe -PathType Leaf) -and
        (Get-Digest $currentExe) -ceq (Get-Digest $saved[0]))) {
        Remove-Item -LiteralPath $scratch -Recurse -Force
    } else {
        Write-Host "Preserved the fixture's original current directory at $([IO.Path]::GetDirectoryName($saved[0]))."
    }
}
