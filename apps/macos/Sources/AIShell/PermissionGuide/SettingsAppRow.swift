import AppKit
import ApplicationServices

/// A presentation hint for the file guide. An app in this list does not imply access,
/// and an off-screen or lazily loaded row may not be exposed to Accessibility yet.
nonisolated enum SettingsAppRow: Sendable, Equatable {
  case unknown
  case notSeen
  case listed(String)

  @concurrent
  static func inspect(pid: pid_t, appName: String, bundleID: String) async -> SettingsAppRow {
    guard !Task.isCancelled, !appName.isEmpty, !bundleID.isEmpty,
      let settings = NSRunningApplication(processIdentifier: pid),
      settings.bundleIdentifier == SettingsWindowTracker.bundleIdentifier, settings.isActive,
      AXIsProcessTrusted(), let app = AccessibilityProbe.application(pid: pid),
      let window: AXUIElement = try? AXField.copy(app, kAXFocusedWindowAttribute)
    else { return .unknown }
    var probe = Probe(name: appName, bundleID: bundleID)
    do {
      let result = try probe.inspect(window)
      return !Task.isCancelled && settings.isActive ? result : .unknown
    } catch {
      return .unknown
    }
  }

  private nonisolated struct Probe {
    let name: String
    let bundleID: String
    var budget = AccessibilityBudget(milliseconds: 160, calls: 240)
    var filesPage = false
    var contents: [AXUIElement] = []
    var sawList = false

    mutating func inspect(_ window: AXUIElement) throws -> SettingsAppRow {
      // Check the page heading before looking at any row labels. In particular,
      // the parent Privacy page also contains a link named Files & Folders.
      try locate(window, toolbar: false)
      guard filesPage else { return .unknown }
      for content in contents {
        if let label = try match(content) { return .listed(label) }
      }
      // Some SwiftUI views only expose a scroll area and groups. A positive
      // match is still useful there, but a missing group tells us nothing.
      return sawList ? .notSeen : .unknown
    }

    mutating func locate(_ element: AXUIElement, toolbar: Bool) throws {
      let values = try read(
        element, [kAXRoleAttribute, kAXSubroleAttribute, kAXIdentifierAttribute])
      guard let role = values[0] as? String else { throw CancellationError() }
      let subrole = values[1] as? String
      if subrole == "AXSourceList" || subrole == "AXSidebar" { return }
      if role == kAXSheetRole || role == "AXPopover" { throw CancellationError() }
      if role == kAXWindowRole, subrole != kAXStandardWindowSubrole { throw CancellationError() }
      if role == kAXWindowRole || role == kAXHeadingRole || (toolbar && role == kAXStaticTextRole) {
        let labels = try read(
          element, [kAXTitleAttribute, kAXDescriptionAttribute, kAXValueAttribute])
        if labels.contains(where: { value in
          guard let text = value as? String else { return false }
          return ["Files & Folders", "Files and Folders", "文件与文件夹", "文件和文件夹"].contains(text)
        }) {
          filesPage = true
        }
      }
      if values[2] as? String == "Privacy_FilesAndFolders", role == kAXGroupRole {
        filesPage = true
      }
      switch role {
      case kAXListRole, kAXTableRole, kAXOutlineRole, kAXScrollAreaRole:
        if !toolbar { contents.append(element) }
      case kAXSplitGroupRole:
        // System Settings' source list is in the leading pane.
        if let detail = try children(element).last { try locate(detail, toolbar: toolbar) }
      case kAXWindowRole, kAXToolbarRole, kAXGroupRole:
        for child in try children(element) {
          try locate(child, toolbar: toolbar || role == kAXToolbarRole)
        }
      default: break
      }
    }

    mutating func match(_ element: AXUIElement) throws -> String? {
      let metadata = try read(
        element,
        [
          kAXRoleAttribute, kAXIdentifierAttribute, kAXSubroleAttribute, kAXChildrenAttribute,
        ])
      guard let role = metadata[0] as? String else { throw CancellationError() }
      let subrole = metadata[2] as? String
      if subrole == "AXSourceList" || subrole == "AXSidebar" { return nil }
      let children = metadata[3] as? [AXUIElement]
      switch role {
      case kAXTableRole, kAXOutlineRole, kAXListRole:
        if children != nil { sawList = true }
      case kAXScrollAreaRole: break
      case kAXRowRole, kAXCellRole, kAXGroupRole, kAXButtonRole, kAXStaticTextRole:
        let id = metadata[1] as? String
        var identified = id == bundleID
        if !identified, id == "com.junerdd.ai" || id == "com.junerdd.ai.dev" { return nil }
        var attributes = [kAXTitleAttribute, kAXDescriptionAttribute, kAXURLAttribute]
        if role == kAXStaticTextRole { attributes.append(kAXValueAttribute) }
        let labels = try read(element, attributes)
        // Prefer identity over the label, which can differ for the development bundle.
        if let url = labels[2] as? URL, url.isFileURL, url.pathExtension == "app" {
          guard url.standardizedFileURL.path == Bundle.main.bundleURL.standardizedFileURL.path
          else {
            return nil
          }
          identified = true
        }
        for label in labels {
          guard let text = label as? String else { continue }
          // SwiftUI can expose the name and protected folder count together.
          let title = text.prefix { !$0.isNewline && $0 != "," && $0 != "，" }
            .trimmingCharacters(in: .whitespaces)
          if title == name || title == name + ".app" { return name }
          // Settings can use the product display name for a renamed development bundle.
          // Never treat a production label alone as evidence for the development build.
          if identified,
            let display = Bundle.main.object(forInfoDictionaryKey: "CFBundleDisplayName")
              as? String,
            title == display
          {
            return display
          }
        }
        if identified { return name }
      default: return nil
      }
      for child in children ?? [] {
        if let label = try match(child) { return label }
      }
      return nil
    }

    mutating func children(_ element: AXUIElement) throws -> [AXUIElement] {
      let values = try read(element, [kAXChildrenAttribute])
      return values[0] as? [AXUIElement] ?? []
    }

    mutating func read(_ element: AXUIElement, _ attributes: [String]) throws -> [Any] {
      guard !Task.isCancelled, budget.spend() else { throw CancellationError() }
      AXUIElementSetMessagingTimeout(element, AccessibilityProbe.messagingTimeout)
      var result: CFArray?
      guard
        AXUIElementCopyMultipleAttributeValues(
          element, attributes as CFArray, AXCopyMultipleAttributeOptions(), &result) == .success,
        let values = result as? [Any], values.count == attributes.count
      else { throw CancellationError() }
      return values
    }
  }
}
