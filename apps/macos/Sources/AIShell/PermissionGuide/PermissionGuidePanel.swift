import AICore
import AppKit

/// Both guides follow System Settings without taking the keyboard. Only the drag guide
/// has a grip. The clipboard guide leaves the folder controls and Done button accessible.
final class PermissionGuidePanel: NSObject {
  enum Step {
    case drag(PermissionPane)
    case files(sourceApp: String?)
  }

  var onClose: (() -> Void)?
  var onReturn: (() -> Void)?
  var onCopyFolder: (() -> Bool)?

  private let window: ActiveGlassPanel
  private let hover = SelectionToolbarHover()
  private let buttons: [any ToolbarHoverable]
  private let grip: PermissionGuideCard?
  private let stack = NSStackView()
  private let message = NSTextField(wrappingLabelWithString: "")
  let appName = Bundle.main.bundleURL.deletingPathExtension().lastPathComponent
  private var settingsFrame: CGRect?
  private var appRow = SettingsAppRow.unknown
  private(set) var showingFolderStep = false
  private let step: Step
  private let width: NSLayoutConstraint

  /// System Settings' sidebar, which the panel leaves uncovered.
  private static let sidebarWidth: CGFloat = 230
  private static let minimumWidth: CGFloat = 320
  private static let gap: CGFloat = 8
  private static let padding: CGFloat = 12
  private static let arrowWidth: CGFloat = 14
  private static let closeSize: CGFloat = 24
  private static let arrowGap: CGFloat = 6
  private static let closeGap: CGFloat = 2

  init(_ step: Step) {
    self.step = step
    let strings = ShellStrings.shared.catalog
    // Match the bundle name shown in System Settings, including development builds.
    let appURL = Bundle.main.bundleURL
    window = ActiveGlassPanel(
      contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered,
      defer: true)
    window.isOpaque = false
    window.backgroundColor = .clear
    window.hasShadow = true
    window.level = .floating
    window.hidesOnDeactivate = false
    window.isReleasedWhenClosed = false
    window.becomesKeyOnlyIfNeeded = true
    window.animationBehavior = .none
    window.collectionBehavior = [
      .moveToActiveSpace, .fullScreenAuxiliary, .transient, .ignoresCycle,
    ]

    let card: NSView
    let back: PermissionGuideReturnButton?
    var copyFolder: AnnotationToolbarButton?
    switch step {
    case .drag(let pane):
      let permission = strings(pane.nameKey)
      message.attributedStringValue = Self.message(
        strings(.permissionGuideTitle, appName, permission), bold: [appName, permission])
      let drag = PermissionGuideCard(
        appURL: appURL, name: appName, dragHint: strings(.permissionGuideDrag))
      card = drag
      grip = drag
      back = nil
    case .files(let source):
      message.attributedStringValue = Self.fileMessage(.unknown, appName: appName, source: source)
      if let source, Self.safeName(source) {
        copyFolder = AnnotationToolbarButton(
          label: strings(ClipboardStringKey.guideCopyFolder),
          image: NSImage(systemSymbolName: "doc.on.doc", accessibilityDescription: nil),
          action: #selector(copyFolderClicked))
      }
      let button = PermissionGuideReturnButton(
        appURL: appURL, name: appName, hint: strings(ClipboardStringKey.guideReturn))
      card = button
      grip = nil
      back = button
    }
    // The sentence takes the header's free width and wraps within it.
    message.setContentHuggingPriority(.defaultLow, for: .horizontal)

    let arrow = NSImageView(
      image: NSImage(systemSymbolName: "arrow.up", accessibilityDescription: nil) ?? NSImage())
    arrow.symbolConfiguration = .init(pointSize: 13, weight: .semibold)
    arrow.contentTintColor = .controlAccentColor
    let close = PermissionGuideCloseButton(
      image: NSImage(
        systemSymbolName: "xmark.circle.fill",
        accessibilityDescription: strings(.permissionGuideClose)) ?? NSImage(),
      target: nil, action: nil)
    close.isBordered = false
    close.symbolConfiguration = .init(pointSize: 15, weight: .regular)
    close.contentTintColor = PermissionGuideCloseButton.idleTint
    close.toolTip = strings(.permissionGuideClose)
    var controls: [any ToolbarHoverable] = [close]
    if let copyFolder { controls.append(copyFolder) }
    if let back { controls.append(back) }
    buttons = controls

    let header = NSStackView(views: [arrow, message, close])
    header.orientation = .horizontal
    header.alignment = .firstBaseline
    header.spacing = Self.arrowGap
    header.setCustomSpacing(Self.closeGap, after: message)
    header.distribution = .fill
    NSLayoutConstraint.activate([
      arrow.widthAnchor.constraint(equalToConstant: Self.arrowWidth),
      close.widthAnchor.constraint(equalToConstant: Self.closeSize),
      close.heightAnchor.constraint(equalToConstant: Self.closeSize),
    ])

    stack.orientation = .vertical
    stack.spacing = 10
    let inset = Self.padding
    stack.edgeInsets = NSEdgeInsets(top: inset, left: inset, bottom: inset, right: inset)
    stack.alignment = .leading
    if let copyFolder {
      let actions = NSStackView(views: [copyFolder])
      actions.edgeInsets.left =
        Self.arrowWidth + Self.arrowGap - AnnotationToolbarButton.Label.padding
      stack.setViews([header, actions, card], in: .top)
      stack.setCustomSpacing(6, after: header)
    } else {
      stack.setViews([header, card], in: .top)
    }
    for row in [header, card] {
      row.widthAnchor.constraint(equalTo: stack.widthAnchor, constant: -inset * 2).isActive = true
    }

    let material = NativeMaterialView(.permissionGuide)
    material.cornerRadius = 18
    material.contentView = stack
    window.contentView = material.view
    width = stack.widthAnchor.constraint(equalToConstant: Self.minimumWidth)
    width.isActive = true
    super.init()

    close.target = self
    close.action = #selector(closeClicked)
    copyFolder?.target = self
    back?.target = self
    back?.action = #selector(returnClicked)
  }

  /// A lazy list can omit off-screen apps. A missing row is only a hint.
  func updateFileGuide(_ row: SettingsAppRow) {
    guard case .files(let source) = step, !showingFolderStep, row != appRow,
      let settingsFrame
    else { return }
    appRow = row
    message.attributedStringValue = Self.fileMessage(row, appName: appName, source: source)
    place(under: settingsFrame)
  }

  private static func safeName(_ name: String) -> Bool {
    !name.isEmpty && name.count <= 48 && !name.contains("/")
  }

  @objc private func copyFolderClicked() {
    guard case .files(let source?) = step, let onCopyFolder, let settingsFrame else { return }
    // While a system sheet is open the underlying list can disappear from AX.
    // The user's explicit folder step takes precedence over any list hints.
    showingFolderStep = true
    let strings = ShellStrings.shared.catalog
    let prompt =
      onCopyFolder()
      ? strings(ClipboardStringKey.guideFolderCopied, source)
      : strings(ClipboardStringKey.guideCopyFailed)
    message.attributedStringValue = Self.message(prompt, bold: [source, "Data", "⇧⌘G", "⌘V"])
    place(under: settingsFrame)
  }

  private static func fileMessage(_ row: SettingsAppRow, appName: String, source: String?)
    -> NSAttributedString
  {
    let strings = ShellStrings.shared.catalog
    // The Add sheet starts in /Applications. The development launcher installs its
    // copy in the user's Applications folder, where the picker won't initially look.
    let bundle = Bundle.main.bundleURL
    let personalApps = FileManager.default.homeDirectoryForCurrentUser
      .appendingPathComponent("Applications", isDirectory: true)
    let inPersonalApps =
      bundle.deletingLastPathComponent().standardizedFileURL.path
      == personalApps.standardizedFileURL.path
    // Keep ~/ with Applications and the two words of Atd Dev together when the
    // label wraps. These nonbreaking characters are for display only.
    let folder = "~/\u{2060}" + personalApps.lastPathComponent
    let filename = bundle.lastPathComponent.replacingOccurrences(of: " ", with: "\u{00A0}")
    let pickerHint =
      inPersonalApps
      ? strings(ClipboardStringKey.guidePersonalApp, folder, filename) : nil
    let app = source.flatMap { safeName($0) ? $0 : nil }
    let folderStep = app.map { "\n" + strings(ClipboardStringKey.guideFolderStep, $0) } ?? ""
    var names = app.map { [$0, "Data"] } ?? []
    let label: String
    switch row {
    case .notSeen:
      let hint = pickerHint ?? strings(ClipboardStringKey.guideNotSeen, appName)
      return message(hint + folderStep, bold: names + [folder, filename, appName])
    case .listed(let name): label = name
    case .unknown: label = appName
    }

    // Never include the clipboard file's path in a guide shown over another app.
    var prompt: String
    names.append(label)
    if app != nil {
      prompt = strings(ClipboardStringKey.guideAppHint, label)
    } else {
      prompt = strings(ClipboardStringKey.guideHint, label)
    }
    if row == .unknown {
      // The list may be inaccessible while the Add sheet is open.
      if let pickerHint {
        prompt += "\n" + pickerHint
        names += [folder, filename]
      } else {
        prompt = strings(ClipboardStringKey.guideConditional, prompt)
      }
    }
    return message(prompt + folderStep, bold: names)
  }

  /// Docks the panel to System Settings' window frame, or hides it for nil.
  func place(under settings: CGRect?) {
    settingsFrame = settings
    guard let settings, let screen = Self.screen(for: settings) else {
      hover.stop()
      window.orderOut(nil)
      return
    }
    let visible = screen.visibleFrame
    let contentMinX = settings.minX + Self.sidebarWidth
    let width = min(max(settings.maxX - contentMinX, Self.minimumWidth), visible.width)
    let height = fittingHeight(width: width)
    var origin = CGPoint(x: settings.maxX - width, y: settings.minY - Self.gap - height)
    if origin.y < visible.minY {
      // Keep the Files & Folders sheet's Done button reachable when docking inside.
      let bottomInset: CGFloat = grip == nil ? 64 : Self.padding
      origin.y = max(visible.minY, settings.minY) + bottomInset
    }
    origin.x = min(max(origin.x, visible.minX), visible.maxX - width)
    origin.y = max(visible.minY, min(origin.y, visible.maxY - height))
    window.setFrame(
      CGRect(origin: origin, size: CGSize(width: width, height: height)), display: true)
    if !window.isVisible || !window.isOnActiveSpace {
      window.orderFrontRegardless()
      if let content = window.contentView { hover.start(buttons, grip: grip, in: content) }
    }
  }

  func close() {
    hover.stop()
    window.orderOut(nil)
    onClose = nil
    onReturn = nil
    onCopyFolder = nil
  }

  @objc private func closeClicked() { onClose?() }
  @objc private func returnClicked() { onReturn?() }

  private func fittingHeight(width: CGFloat) -> CGFloat {
    let icons = Self.arrowWidth + Self.arrowGap + Self.closeSize + Self.closeGap
    message.preferredMaxLayoutWidth = width - Self.padding * 2 - icons
    self.width.constant = width
    return ceil(stack.fittingSize.height)
  }

  private static func screen(for frame: CGRect) -> NSScreen? {
    NSScreen.screens.max {
      $0.frame.intersection(frame).width * $0.frame.intersection(frame).height
        < $1.frame.intersection(frame).width * $1.frame.intersection(frame).height
    }
  }

  /// The localized sentence with the app's and the permission's names in bold.
  private static func message(_ text: String, bold names: [String]) -> NSAttributedString {
    let size: CGFloat = 13
    let result = NSMutableAttributedString(
      string: text,
      attributes: [.font: NSFont.systemFont(ofSize: size), .foregroundColor: NSColor.labelColor])
    for name in names {
      let range = (text as NSString).range(of: name)
      if range.location != NSNotFound {
        result.addAttribute(
          .font, value: NSFont.systemFont(ofSize: size, weight: .semibold), range: range)
      }
    }
    return result
  }
}

/// The guide stays inactive beside System Settings, so its close button shares the same
/// pointer clock as the card instead of waiting for AppKit's inactive-window hover.
private final class PermissionGuideCloseButton: NSButton, ToolbarHoverable {
  static let idleTint = NSColor.labelColor.withAlphaComponent(0.65)
  var isHovered = false {
    didSet { contentTintColor = isHovered ? .labelColor : Self.idleTint }
  }

  override var alignmentRectInsets: NSEdgeInsets { NSEdgeInsets() }
  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
}
