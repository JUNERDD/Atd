import AICore
import AppKit

extension ClipboardWindow {
  static func summonFrame() -> NSRect {
    let area = NSRect(Screens.workAreaUnderCursor())
    let width = min(804, area.width)
    let height = min(520, area.height)
    return NSRect(
      x: (area.midX - width / 2).rounded(), y: (area.midY - height / 2).rounded(),
      width: width, height: height)
  }

  static func makePanel(frame: NSRect) -> ShellPanel {
    let panel = ShellPanel(
      contentRect: frame,
      styleMask: [.titled, .closable, .fullSizeContentView, .nonactivatingPanel],
      backing: .buffered, defer: false)
    UnifiedTitleBar.apply(to: panel, identifier: "clipboard.titleBar")
    for button in [NSWindow.ButtonType.closeButton, .miniaturizeButton, .zoomButton] {
      panel.standardWindowButton(button)?.isHidden = true
    }
    if panel.responds(to: NSSelectorFromString("_setCornerRadius:")) {
      panel.setValue(26.0, forKey: "cornerRadius")
    }
    panel.title = ShellStrings.shared.text(.menuClipboard)
    panel.backgroundColor = .clear
    panel.isOpaque = false
    panel.hasShadow = true
    panel.hidesOnDeactivate = false
    panel.isReleasedWhenClosed = false
    panel.becomesKeyOnlyIfNeeded = false
    panel.isRestorable = false
    panel.tabbingMode = .disallowed
    panel.level = .floating
    panel.isExcludedFromWindowsMenu = true
    panel.setPresented(false)
    panel.configureClickActivation()
    return panel
  }
}
