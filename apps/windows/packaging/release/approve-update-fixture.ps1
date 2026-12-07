# The fixture owns both the release account and the launched Atd process. A real
# MessageBox confirmation remains required. Verify its PID, caption, requested
# version and the OK control before submitting the synthetic click.
if ('AtdFixtureConsent' -as [type]) { return }
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class AtdFixtureConsent {
  private delegate bool WindowCallback(IntPtr window, IntPtr ignored);
  [DllImport("user32.dll")] private static extern bool EnumWindows(WindowCallback callback, IntPtr ignored);
  [DllImport("user32.dll")] private static extern bool EnumChildWindows(IntPtr parent, WindowCallback callback, IntPtr ignored);
  [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
  [DllImport("user32.dll")] private static extern IntPtr GetDlgItem(IntPtr window, int id);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern int GetWindowText(IntPtr window, StringBuilder text, int capacity);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern int GetClassName(IntPtr window, StringBuilder text, int capacity);
  [DllImport("user32.dll")] private static extern IntPtr SendMessageTimeout(IntPtr window, uint message, UIntPtr wParam, IntPtr lParam, uint flags, uint timeout, out UIntPtr result);

  public static bool Approve(uint pid, string text) {
    return Select(pid, text, true);
  }
  public static bool Select(uint pid, string text, bool accept) {
    bool sent = false;
    EnumWindows(delegate(IntPtr window, IntPtr ignored) {
      uint owner;
      GetWindowThreadProcessId(window, out owner);
      if (owner != pid || Read(window, true) != "#32770" || Read(window, false) != "Atd")
        return true;
      bool exact = false;
      EnumChildWindows(window, delegate(IntPtr child, IntPtr childIgnored) {
        if (Read(child, true) == "Static" && Read(child, false) == text) exact = true;
        return !exact;
      }, IntPtr.Zero);
      IntPtr ok = GetDlgItem(window, 1);
      IntPtr cancel = GetDlgItem(window, 2);
      IntPtr button = accept ? ok : cancel;
      if (!exact || ok == IntPtr.Zero || cancel == IntPtr.Zero || Read(button, true) != "Button")
        return true;
      UIntPtr result;
      sent = SendMessageTimeout(button, 0x00F5, UIntPtr.Zero, IntPtr.Zero, 2, 3000, out result) != IntPtr.Zero;
      return !sent;
    }, IntPtr.Zero);
    return sent;
  }

  private static string Read(IntPtr window, bool className) {
    var text = new StringBuilder(512);
    if (className) GetClassName(window, text, text.Capacity);
    else GetWindowText(window, text, text.Capacity);
    return text.ToString();
  }
}
'@
