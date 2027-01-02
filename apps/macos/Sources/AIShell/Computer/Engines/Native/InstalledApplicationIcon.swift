import AppKit

/// Small system application artwork for mentions, resolved through the same preferred install
/// as computer access. Reading an icon never opens the application or registers a target.
nonisolated enum InstalledApplicationIcon {
  @concurrent
  static func png(bundleId: String) async -> Data? {
    guard let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundleId),
      Bundle(url: url)?.bundleIdentifier == bundleId
    else { return nil }
    let icon = NSWorkspace.shared.icon(forFile: url.path)
    // Base64 expands each three bytes to four. The bridge accepts 65,536 characters.
    return WorkspaceIcon.png(icon, pixels: 64, maxBytes: 49_152)
  }
}

/// Rasterize on the caller's thread, keeping all AppKit state local to this draw.
nonisolated enum WorkspaceIcon {
  static func png(_ icon: NSImage, pixels: Int, maxBytes: Int) -> Data? {
    guard
      let bitmap = NSBitmapImageRep(
        bitmapDataPlanes: nil, pixelsWide: pixels, pixelsHigh: pixels,
        bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
        colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0),
      let context = NSGraphicsContext(bitmapImageRep: bitmap)
    else { return nil }
    let bounds = NSRect(x: 0, y: 0, width: pixels, height: pixels)
    bitmap.size = bounds.size
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = context
    context.imageInterpolation = .high
    context.cgContext.clear(bounds)
    icon.draw(in: bounds, from: .zero, operation: .sourceOver, fraction: 1)
    NSGraphicsContext.restoreGraphicsState()
    guard let png = bitmap.representation(using: .png, properties: [:]),
      png.count <= maxBytes
    else { return nil }
    return png
  }
}
