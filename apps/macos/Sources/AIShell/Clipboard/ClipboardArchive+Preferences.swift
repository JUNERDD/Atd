import AICore
import Foundation

extension ClipboardArchive {
  nonisolated struct Preferences: Codable, Sendable {
    static let retentionDays: Set<Int> = [0, 1, 3, 7, 14, 30, 90, 180, 365]
    static let itemLimits: Set<Int> = [0, 100, 300, 500, 1000, 2000, 5000, 10000]
    var enabled = false
    var siteIcons = false
    var prefetchIcons = false
    var fileSnapshots = true
    var recordingCovers = true
    var days = 7
    var maxItems = 1000
    var excluded: [ClipsStateResult.Excluded] = []

    init() {}

    init(from decoder: Decoder) throws {
      let fields = try decoder.container(keyedBy: CodingKeys.self)
      enabled = try fields.decode(Bool.self, forKey: .enabled)
      siteIcons = try fields.decodeIfPresent(Bool.self, forKey: .siteIcons) ?? false
      // Keep the consent scope of older installations. Neither a visible-only
      // icon request nor a supplied thumbnail implies the broader mode.
      prefetchIcons = try fields.decodeIfPresent(Bool.self, forKey: .prefetchIcons) ?? false
      recordingCovers = try fields.decodeIfPresent(Bool.self, forKey: .recordingCovers) ?? false
      // Previously, recording a file only stored its path.
      fileSnapshots = try fields.decodeIfPresent(Bool.self, forKey: .fileSnapshots) ?? false
      days = try fields.decode(Int.self, forKey: .days)
      // Existing installations consented to at most 300 items before this was configurable.
      maxItems = try fields.decodeIfPresent(Int.self, forKey: .maxItems) ?? 300
      excluded = try fields.decode([ClipsStateResult.Excluded].self, forKey: .excluded)
    }

    var isValid: Bool {
      Self.retentionDays.contains(days) && Self.itemLimits.contains(maxItems)
        && (!prefetchIcons || siteIcons) && (!recordingCovers || fileSnapshots)
        && excluded.count <= 100
        && excluded.allSatisfy { !$0.bundleId.isEmpty && !$0.name.isEmpty }
    }

    // Each zero turns off just one rule. The independent byte limits always apply.
    func permitsCount(_ count: Int) -> Bool {
      maxItems == 0 || count <= maxItems
    }

    var cutoff: Double {
      days == 0 ? 0 : (Date.now.timeIntervalSince1970 - Double(days * 86400)) * 1000
    }
  }
}
