# Open only the disposable fixture's own editor. Windows PowerShell supplies inbox WinForms.
param(
    [Parameter(Mandatory)] [ValidateSet('ordinary','layered','protected')] [string] $Mode,
    [Parameter(Mandatory)] [string] $Record
)
$ErrorActionPreference = 'Stop'
if ($env:ATD_WINDOWS_ISOLATED_TESTS -cne '1' -or (Test-Path -LiteralPath $Record)) {
    throw 'Expected a fresh selection record in an isolated Windows account.'
}
Add-Type -AssemblyName System.Windows.Forms
Add-Type -ReferencedAssemblies System.Windows.Forms,System.Drawing -TypeDefinition @'
using System;
using System.Windows.Forms;
using System.Runtime.InteropServices;
public class SelectionSample : Form {
    public bool Layered;
    protected override CreateParams CreateParams {
        get {
            CreateParams p = base.CreateParams;
            if (Layered) p.ExStyle |= 0x80000;
            return p;
        }
    }
    [DllImport("user32.dll", SetLastError=true)]
    public static extern bool SetLayeredWindowAttributes(IntPtr h, uint color, byte alpha, uint flags);
    [DllImport("user32.dll", SetLastError=true)]
    public static extern bool SetWindowDisplayAffinity(IntPtr h, uint value);
    [DllImport("user32.dll", SetLastError=true)]
    private static extern bool GetWindowDisplayAffinity(IntPtr h, out uint value);
    public static int ReadAffinity(IntPtr h, out uint value) {
        return GetWindowDisplayAffinity(h, out value) ? 0 : Marshal.GetLastWin32Error();
    }
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    public static extern bool MoveFileEx(string source, string target, uint flags);
    [DllImport("user32.dll", EntryPoint="GetWindowLongW")]
    public static extern int GetWindowLong(IntPtr h, int index);
}
'@
$form = New-Object SelectionSample
$form.Layered = $Mode -ne 'ordinary'
$form.Text = "Atd $Mode selection fixture"
$form.Width = 420
$form.Height = 120
$edit = New-Object System.Windows.Forms.TextBox
$edit.Dock = 'Top'
$edit.Text = 'before sample after'
$form.Controls.Add($edit)
function Record-Selection {
    [uint32] $affinity = [uint32]::MaxValue
    $errorCode = [SelectionSample]::ReadAffinity($form.Handle, [ref] $affinity)
    $snapshot = [ordered]@{
        mode = $Mode
        layered = ([SelectionSample]::GetWindowLong($form.Handle, -20) -band 0x80000) -ne 0
        query = $errorCode -eq 0
        affinity = $affinity
        error = $errorCode
        text = $edit.Text
    } | ConvertTo-Json -Compress
    [IO.File]::WriteAllText("$Record.new", $snapshot)
    if (![SelectionSample]::MoveFileEx("$Record.new", $Record, 1)) { throw "Could not store the fixture observation." }
}
$form.add_Shown({
    if ($form.Layered) {
        if (![SelectionSample]::SetLayeredWindowAttributes($form.Handle, 0, 255, 2)) {
            throw 'Could not initialize the synthetic layered window.'
        }
        $affinity = if ($Mode -eq 'protected') { 0x11 } else { 0 }
        if (![SelectionSample]::SetWindowDisplayAffinity($form.Handle, $affinity)) {
            throw 'Could not configure display protection on the fixture.'
        }
    }
    [void]$edit.Focus()
    $edit.Select(7,6)
    Record-Selection
})
$edit.add_TextChanged({ Record-Selection })
$timeout = New-Object System.Windows.Forms.Timer
$timeout.Interval = 300000
$timeout.add_Tick({ $form.Close() })
try {
    $timeout.Start()
    [void]$form.ShowDialog()
} finally {
    $timeout.Dispose()
    $form.Dispose()
}
