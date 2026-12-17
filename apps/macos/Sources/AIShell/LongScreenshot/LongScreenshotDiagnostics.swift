import AICore
import Foundation

/// Only aggregate counts, timing, enum codes and row coordinates enter the existing
/// diagnostics log. No display/window identifiers, content, signatures or raw errors.
nonisolated struct LongScreenshotDiagnostics: Sendable {
  let writer: ShellLogWriter?
  let probe: (@MainActor @Sendable (String) -> Void)?
  private let start = ProcessInfo.processInfo.systemUptime

  func event(_ code: String, _ detail: @autoclosure () -> String = "", live: Bool = true) {
    let elapsed = Int((ProcessInfo.processInfo.systemUptime - start) * 1000)
    writer?.enqueue(
      level: .info, category: "long_screenshot",
      message: "event=\(code) ms=\(elapsed) \(detail())")
    if live, let probe {
      Task { @MainActor in probe("long_screenshot_" + code) }
    }
  }

  /// Measure the user-visible wait. System cleanup reports its own duration.
  func completion(
    began: Double, drained: Double,
    rendering: Double, rendered: Double, detached: Bool
  ) {
    func ms(_ interval: Double) -> Int { Int(interval * 1_000) }
    event(
      "completion",
      "drainMs=\(ms(drained - began)) detachMs=\(ms(rendering - drained))"
        + " clickUs=\(Int((began - start) * 1_000_000))"
        + " detached=\(detached) renderMs=\(ms(rendered - rendering))"
        + " totalMs=\(ms(ProcessInfo.processInfo.systemUptime - began))",
      live: false)
  }

  /// One summary of the handoff to AppKit. Queue time starts with the first
  /// pending update, even when newer progress replaces it before delivery.
  /// Work covers applying the UI update, not the display's presentation time.
  struct PreviewTiming {
    private var delivered = 0
    private var content = 0
    private var skipped = 0
    private var maxQueueUs = 0
    private var maxRasterUs = 0
    private var totalUpdateUs = 0
    private var maxUpdateUs = 0

    mutating func record(
      queued: Double, raster: Double, coalesced: Int, work: Double, changed: Bool
    ) {
      delivered += 1
      if changed { content += 1 }
      skipped += coalesced
      maxQueueUs = max(maxQueueUs, Int(queued * 1_000_000))
      maxRasterUs = max(maxRasterUs, Int(raster * 1_000_000))
      let us = Int(work * 1_000_000)
      totalUpdateUs += us
      maxUpdateUs = max(maxUpdateUs, us)
    }

    func summary(_ log: LongScreenshotDiagnostics) {
      guard delivered > 0 else { return }
      log.event(
        "preview",
        "delivered=\(delivered) content=\(content) coalesced=\(skipped)"
          + " maxQueueUs=\(maxQueueUs) meanUpdateUs=\(totalUpdateUs / delivered)"
          + " maxRasterUs=\(maxRasterUs) maxUpdateUs=\(maxUpdateUs)", live: false)
    }
  }

  /// Owned by the engine lock. Never enqueue a per-frame history. Preserve transitions
  /// around a failure plus a final summary, even if the user cancels a failed capture.
  struct Counters: Sendable {
    var manual = 0
    var automatic = 0
    var beforeFirst = 0
    private var firstManual: Double?
    var idle = 0
    var invalid = 0
    var frames = 0
    var maxDelayMs = 0
    var maxIntervalMs = 0
    var maxDispatchMs = 0
    var peakFPS = 0
    var intervalStart: Double?
    var intervalFrames = 0
    var totalWorkUs = 0
    private var maxWorkUs = 0
    private var totalMeasureUs = 0
    private var intervalUs = 0
    private var deliveryUs = 0
    private var backlogUs = 0
    private var previousWorkUs = 0
    private var maxLockUs = 0
    private var maxMeasureUs = 0
    private var totalStitchUs = 0
    private var maxStitchUs = 0
    var noFrames = 0
    var pendingSince: Double?
    var reportedSilence = false
    var lastTime: Double?
    var lastRequest: LongScreenshotDirection?
    var automaticRequest = false
    var points = 0
    var previousState: String?
    var lastReport = -Double.infinity
    var events = 0
    var failures = 0
    var conflicts = 0
    var recovered = 0
    var approximated = 0
    private var sequences = 0
    private var windowMatches = 0
    private var carriedRows = 0
    private var minOverlap: Int?
    private var blockedGrowth = 0
    private var sharedCuts = 0
    private var linked = 0
    var appended = 0
    private var rejections: [LongScreenshotStitch.Rejection: Int] = [:]
    private var consecutiveMisses = 0
    private var longestMisses = 0

    mutating func request(
      _ direction: LongScreenshotDirection, points: CGFloat, auto: Bool, at time: Double
    ) {
      if !auto, firstManual == nil { firstManual = time }
      if auto { automatic += 1 } else { manual += 1 }
      if frames == 0 { beforeFirst += 1 }
      lastRequest = direction
      automaticRequest = auto
      self.points = Int(points.rounded())
      if pendingSince == nil { pendingSince = time }
    }

    private var input: String {
      let direction = lastRequest.map { $0 == .down ? "down" : "up" } ?? "none"
      let kind = lastRequest == nil ? "none" : automaticRequest ? "auto" : "manual"
      return "input=\(kind) dir=\(direction) pt=\(points)"
    }

    mutating func observed(at time: Double) {
      guard let pendingSince, time >= pendingSince else { return }
      self.pendingSince = nil
      reportedSilence = false
    }

    /// A missing callback is different from the stream explicitly reporting idle.
    /// Report one event per uninterrupted gap, even before the initial frame.
    mutating func checkSilence(_ log: LongScreenshotDiagnostics, at time: Double) {
      guard let pendingSince, !reportedSilence, time - pendingSince >= 0.5 else { return }
      reportedSilence = true
      noFrames += 1
      guard events < 64 else { return }
      events += 1
      log.event(
        "no_frames",
        "\(input) waitMs=\(Int((time - pendingSince) * 1000)) frames=\(frames) invalid=\(invalid)")
    }

    mutating func frame(at time: Double, delay: Double, started: Double) {
      intervalUs = Int((time - (lastTime ?? time)) * 1_000_000)
      deliveryUs = Int(delay * 1_000_000)
      backlogUs = max(0, Int((started - time - delay) * 1_000_000))
      observed(at: time)
      // Measure sustained delivery of distinct frames on their presentation
      // clock. A burst of callbacks draining a backlog cannot inflate the rate.
      if let intervalStart {
        intervalFrames += 1
        let elapsed = time - intervalStart
        if elapsed >= 0.25 {
          peakFPS = max(peakFPS, Int((Double(intervalFrames) / elapsed).rounded()))
          self.intervalStart = time
          intervalFrames = 0
        }
      } else {
        intervalStart = time
      }
      if let lastTime { maxIntervalMs = max(maxIntervalMs, Int((time - lastTime) * 1000)) }
      lastTime = time
      maxDelayMs = max(maxDelayMs, Int(delay * 1000))
      frames += 1
    }

    /// Split buffer access and feature extraction from registration, pixel storage
    /// and preview publication. AppKit queue and draw times are reported separately.
    mutating func processed(lock: Double, measure: Double, stitch: Double) {
      maxLockUs = max(maxLockUs, Int(lock * 1_000_000))
      let input = Int(measure * 1_000_000)
      let output = Int(stitch * 1_000_000)
      totalMeasureUs += input
      maxMeasureUs = max(maxMeasureUs, input)
      totalStitchUs += output
      maxStitchUs = max(maxStitchUs, output)
      let work = Int(lock * 1_000_000) + input + output
      previousWorkUs = work
      totalWorkUs += work
      maxWorkUs = max(maxWorkUs, work)
    }

    mutating func record(
      _ log: LongScreenshotDiagnostics, stitch: LongScreenshotStitch,
      update: LongScreenshotStitch.Update, at time: Double, complete: Bool,
      previousBounds: Range<Int>
    ) {
      let decision = stitch.lastDecision
      let reason = decision?.rejection
      let fresh = (update.above?.count ?? 0) + (update.below?.count ?? 0)
      let carried = (update.previousAbove?.count ?? 0) + (update.previousBelow?.count ?? 0)
      let added = fresh + carried
      let resumed = complete && consecutiveMisses > 0 && reason == nil
      if complete {
        if let reason {
          failures += 1
          rejections[reason, default: 0] += 1
          consecutiveMisses += 1
          longestMisses = max(longestMisses, consecutiveMisses)
        } else {
          consecutiveMisses = 0
        }
        if reason == .inconsistent || reason == .seam || reason == .ambiguous { conflicts += 1 }
        if reason == nil, let decision {
          if decision.source == .sequence { sequences += 1 }
          if decision.source == .correlation { approximated += 1 }
          if decision.source == .area && stitch.geometry.usesWindowColumn { windowMatches += 1 }
          if let overlap = decision.overlapRows, added > 0 {
            minOverlap = min(minOverlap ?? overlap, overlap)
          }
          carriedRows += carried
        } else if decision?.missingCoverage == true && reason == .gap {
          blockedGrowth += 1
        }
        if decision?.seam == .shared && added > 0 { sharedCuts += 1 }
        if decision?.tracked == true && reason == nil { linked += 1 }
        if resumed { recovered += 1 }
        appended += added
      }
      let state: String
      if let edge = update.reached {
        state = edge == .end ? "end" : "start"
      } else if stitch.lost != nil {
        state = "lost"
      } else if resumed {
        state = "recovered"
      } else if let reason {
        state = reason.rawValue
      } else if added > 0 {
        state = "growing"
      } else {
        state = "tracking"
      }
      let changed = previousState != state
      previousState = state
      let critical =
        resumed || update.reached != nil || (changed && (reason != nil || state == "lost"))
      let firstGrowth = added > 0 && appended == added
      let large = added > stitch.movingRows.count / 3
      guard events < 64,
        critical || firstGrowth || (large && time - lastReport > 0.25)
          || (complete && time - lastReport > 2)
      else { return }
      events += 1
      lastReport = time
      // Retain the timing of the actual break. Session-wide maxima may
      // come from a different gesture, or from the wait before Done.
      if complete, consecutiveMisses == 1 {
        log.event(
          "discontinuity",
          "frame=\(stitch.frameID) intervalUs=\(intervalUs) deliveryUs=\(deliveryUs)"
            + " backlogUs=\(backlogUs) priorWorkUs=\(previousWorkUs) idle=\(idle)"
            + " invalid=\(invalid)", live: false)
      }
      var detail =
        "frame=\(stitch.frameID) \(input) prev=\(range(previousBounds)) pos=\(stitch.position)"
        + " view=\(stitch.layout.view.lowerBound)"
      if let lost = stitch.lost { detail += " lostDir=\(lost == .up ? "up" : "down")" }
      if update.reached != nil, let evidence = stitch.lastEdgeEvidence {
        detail += " evidence=\(evidence.rawValue)"
      }
      if let d = decision {
        detail +=
          " ref=\(d.referenceID) base=\(d.referencePosition) source=\(d.source.rawValue)"
          + " history=\(d.historical) seam=\(d.seam.rawValue) reject=\(d.rejection?.rawValue ?? "none")"
        detail += " pendingPt=\(Int(d.pendingPoints.rounded())) windowRows=\(d.windowRows)"
        if d.missingCoverage { detail += " missingCoverage=true" }
        if let overlap = d.overlapRows { detail += " overlap=\(overlap)" }
        if let target = d.target {
          detail += " target=\(target) offset=\(target - d.referencePosition)"
        }
        if let alternate = d.competingTarget { detail += " competing=\(alternate)" }
        if d.tracked { detail += " tracked=true" }
        if let direct = d.direct {
          detail +=
            " direct=\(direct.source.rawValue) directReject=\(direct.rejection?.rawValue ?? "none")"
          if let target = direct.target { detail += " directTarget=\(target)" }
        }
      }
      detail += " added=\(added)"
      if added > 0 {
        detail +=
          " below=\(range(update.below)) prevBelow=\(range(update.previousBelow))"
          + " above=\(range(update.above)) prevAbove=\(range(update.previousAbove))"
      }
      log.event(state, detail, live: critical || firstGrowth)
    }

    private func range(_ rows: Range<Int>?) -> String {
      rows.map { "\($0.lowerBound)..<\($0.upperBound)" } ?? "-"
    }

    func summary(_ log: LongScreenshotDiagnostics, result: String, rows: Int) {
      if failures > 0 {
        let counts = LongScreenshotStitch.Rejection.allCases.map {
          "\($0.rawValue)=\(rejections[$0, default: 0])"
        }
        log.event(
          "rejections", "longestRun=\(longestMisses) " + counts.joined(separator: " "), live: false)
      }
      if frames > 0 {
        log.event(
          "registration",
          "sequence=\(sequences) windowMatches=\(windowMatches) carriedRows=\(carriedRows)"
            + " minOverlap=\(minOverlap.map(String.init) ?? "none") blockedGrowth=\(blockedGrowth)",
          live: false)
        let peak = peakFPS > 0 ? String(peakFPS) : "unavailable"
        // Relative to the same epoch as completion.clickUs, independent of queue drain.
        let last = lastTime.map { String(Int(($0 - log.start) * 1_000_000)) } ?? "none"
        log.event(
          "timing",
          "peakFPS=\(peak) meanWorkUs=\(totalWorkUs / frames) maxWorkUs=\(maxWorkUs)"
            + " maxLockUs=\(maxLockUs) meanMeasureUs=\(totalMeasureUs / frames)"
            + " maxMeasureUs=\(maxMeasureUs)"
            + " lastFrameUs=\(last) lastDeliveryUs=\(deliveryUs) lastBacklogUs=\(backlogUs)"
            + " meanStitchUs=\(totalStitchUs / frames) maxStitchUs=\(maxStitchUs)",
          live: false)
      }
      // Compare firstManualMs with first_frame and ready on the session clock.
      let first = firstManual.map { String(Int(max(0, $0 - log.start) * 1000)) } ?? "none"
      log.event(
        result,
        "manual=\(manual) auto=\(automatic) early=\(beforeFirst) frames=\(frames) idle=\(idle)"
          + " firstManualMs=\(first) invalid=\(invalid) noFrames=\(noFrames) maxDispatchMs=\(maxDispatchMs)"
          + " maxIntervalMs=\(maxIntervalMs) maxDelayMs=\(maxDelayMs)"
          + " rejected=\(failures) conflicts=\(conflicts) recovered=\(recovered)"
          + " correlation=\(approximated) sharedCuts=\(sharedCuts) linked=\(linked)"
          + " added=\(appended) rows=\(rows) events=\(events)")
    }
  }
}
