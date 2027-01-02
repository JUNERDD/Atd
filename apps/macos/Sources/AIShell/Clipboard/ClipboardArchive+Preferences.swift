import AICore
import Foundation

extension ClipboardArchive {
  nonisolated struct Preferences: Codable, Sendable {
    static let retentionDays: Set<Int> = [0, 1, 3, 7, 14, 30, 90, 180, 365]
    static let itemLimits: Set<Int> = [0, 100, 300, 500, 1000, 2000, 5000, 10000]
    static let spaceLimits: Set<Int> = [0, 64, 128, 256, 512, 1024, 2048, 5120, 10240]
    var enabled = false
    var siteIcons = false
    var prefetchIcons = false
    var fileSnapshots = true
    var recordingCovers = true
    var days = 0
    var maxItems = 0
    var maxMiB = 0
    var excluded: [ClipsStateResult.Excluded] = []

    var isValid: Bool {
      Self.retentionDays.contains(days) && Self.itemLimits.contains(maxItems)
        && Self.spaceLimits.contains(maxMiB)
        && (!prefetchIcons || siteIcons) && (!recordingCovers || fileSnapshots)
        && excluded.count <= 100
        && excluded.allSatisfy { !$0.bundleId.isEmpty && !$0.name.isEmpty }
    }

    var maxBytes: Int { maxMiB * 1024 * 1024 }

    func permitsBytes(_ bytes: Int) -> Bool {
      maxMiB == 0 || bytes <= maxBytes
    }

    func permitsCount(_ count: Int) -> Bool {
      maxItems == 0 || count <= maxItems
    }

    var cutoff: Double {
      days == 0 ? 0 : (Date.now.timeIntervalSince1970 - Double(days * 86400)) * 1000
    }
  }
}
