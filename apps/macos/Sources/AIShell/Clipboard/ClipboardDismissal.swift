import AppKit

/// A nonactivating panel may keep key status when the user clicks the desktop of the
/// frontmost app. Observe both sides of AppKit's dispatch without consuming the click.
final class ClipboardDismissal {
  private var localMouse: Any?
  private var globalMouse: Any?
  private var activation: NSObjectProtocol?
  private var keyChange: NSObjectProtocol?

  init(panel: NSPanel, dismiss: @escaping @MainActor (NSRunningApplication?) -> Void) {
    let mask: NSEvent.EventTypeMask = [.leftMouseDown, .rightMouseDown, .otherMouseDown]
    localMouse = NSEvent.addLocalMonitorForEvents(matching: mask) { [weak panel] event in
      MainActor.assumeIsolated {
        guard let panel, !Self.contains(event.window, in: panel) else { return }
        if event.window == nil, panel.frame.contains(NSEvent.mouseLocation) { return }
        dismiss(nil)
      }
      return event
    }
    globalMouse = NSEvent.addGlobalMonitorForEvents(matching: mask) { _ in
      MainActor.assumeIsolated { dismiss(nil) }
    }
    activation = NSWorkspace.shared.notificationCenter.addObserver(
      forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main
    ) { note in
      let app = note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication
      guard let app, app.processIdentifier != getpid() else { return }
      // The workspace's frontmostApplication can still refer to the previous
      // application during a switch. Use the destination carried by this event.
      MainActor.assumeIsolated { dismiss(app) }
    }
    // Another Atd window can take the keyboard through a shortcut, with no app switch.
    keyChange = NotificationCenter.default.addObserver(
      forName: NSWindow.didBecomeKeyNotification, object: nil, queue: .main
    ) { [weak panel] note in
      guard let next = note.object as? NSWindow else { return }
      MainActor.assumeIsolated {
        guard let panel, !Self.contains(next, in: panel),
          next.canBecomeMain || next is ShellPanel
        else { return }
        dismiss(nil)
      }
    }
  }

  private static func contains(_ window: NSWindow?, in panel: NSPanel) -> Bool {
    var current = window
    while let window = current {
      if window === panel { return true }
      current = window.parent ?? window.sheetParent
    }
    return false
  }

  isolated deinit {
    if let localMouse { NSEvent.removeMonitor(localMouse) }
    if let globalMouse { NSEvent.removeMonitor(globalMouse) }
    if let activation { NSWorkspace.shared.notificationCenter.removeObserver(activation) }
    if let keyChange { NotificationCenter.default.removeObserver(keyChange) }
  }
}
