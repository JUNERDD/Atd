import AppKit

/// A plugin's `panel` surface (decision C36): a nonactivating floating panel. It orders in over
/// the frontmost app without taking its menu bar and borrows the keyboard once the shortcut or
/// click that opened it is released (``KeyboardHandoff``); a click in it activates Atd natively
/// where AppKit allows (``PanelClickActivation``), as in the task panel, so the Edit menu reaches
/// its page. It never becomes main, stays put when Atd deactivates, and joins full-screen Spaces.
///
/// It is not an ``ActiveGlassPanel``: that one's whole content takes the floating glass tuning
/// and holds no page. A glass surface takes the user app glass (``UserAppGlass``) instead and
/// shows the inactive look while another window is key, as a glass app window does.
final class PluginSurfacePanel: NSPanel {
  private let handoff = KeyboardHandoff()

  init(contentRect: NSRect, glass: Bool) {
    var style: NSWindow.StyleMask = [.titled, .closable, .resizable, .nonactivatingPanel]
    if glass { style.insert(.fullSizeContentView) }
    super.init(contentRect: contentRect, styleMask: style, backing: .buffered, defer: false)
    isFloatingPanel = true
    hidesOnDeactivate = false
    becomesKeyOnlyIfNeeded = false
    collectionBehavior = [.fullScreenAuxiliary, .moveToActiveSpace]
    // Without the private setter a click borrows the keyboard without activating Atd.
    _ = PanelClickActivation.configure(self)
  }

  override var canBecomeKey: Bool { !PanelKeyboard.isReturningToFrontmostApp }

  override var canBecomeMain: Bool { false }

  /// Orders the panel in without activating Atd, then takes the keyboard once the invoking keys
  /// are released, unless the person moved to another app or window meanwhile.
  func present() {
    orderFrontRegardless()
    handoff.perform { [weak self] in self?.takeKeyboard() }
  }

  /// Closes without letting AppKit promote a resident Atd panel to key: while Atd is the active
  /// app, focus goes to an uncovered eligible Atd window or Atd steps aside; while another app
  /// owns the menu bar, the panel gives its borrowed keyboard back to that app.
  override func close() {
    handoff.cancel()
    guard NSApp.isActive, !PanelKeyboard.anotherAppOwnsMenuBar else {
      return performReturningOrderOut {
        orderOut(nil)
        super.close()
      }
    }
    PanelKeyboard.suppressResidentKey { super.close() }
    PanelKeyboard.handOff(excluding: self)
  }
}
