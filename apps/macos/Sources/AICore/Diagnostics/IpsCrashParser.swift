import CryptoKit
import Darwin
import Foundation

/// `.ips` v2 parsing, allowlisted field extraction, and telemetry metadata sanitization.
///
/// Privacy & OS rules:
/// - Extracts ONLY allowlisted fields (`procName`, `captureTime`, `cpuType`, `app_version`,
///   `build_version`, `os_version`/`osVersion.train`, `bug_type`, `incident_id`, `exception`,
///   `termination`, `faultingThread`, `usedImages[].name`, `usedImages[].uuid`, and faulting
///   thread frames). NEVER reads `usedImages[].path`, `asi`, `threadState`, args, or env.
/// - Reads `kern.osproductversion` via `sysctlbyname` for passive OS version metadata; never
///   reads `ProcessInfo.operatingSystemVersion` or branches behavior on OS version.
nonisolated extension IpsCrashSummarizer {
  /// Compile-time host architecture normalized to the closed telemetry enum (`"arm64"` or `"x64"`).
  public static var hostArch: String {
    #if arch(arm64)
      "arm64"
    #else
      "x64"
    #endif
  }

  /// Normalizes a `.ips` `cpuType` string (such as `"ARM-64"` or `"X86-64"`) into `"arm64"` or
  /// `"x64"`, falling back to ``hostArch``.
  public static func normalizeArch(_ rawCpuType: String?) -> String {
    guard let raw = rawCpuType?.trimmingCharacters(in: .whitespacesAndNewlines).uppercased(),
      !raw.isEmpty
    else { return hostArch }
    if raw.contains("ARM") || raw == "AARCH64" { return "arm64" }
    if raw.contains("X86") || raw == "X64" || raw == "AMD64" || raw.contains("INTEL") {
      return "x64"
    }
    return hostArch
  }

  /// Sanitized marketing version from `bundle` (`CFBundleShortVersionString`), defaulting to
  /// `"0.0.0"`.
  public static func currentAppVersion(bundle: Bundle = .main) -> String {
    sanitizeVersionString(bundle.infoDictionary?["CFBundleShortVersionString"] as? String)
      ?? "0.0.0"
  }

  /// Sanitized build version from `bundle` (`CFBundleVersion`), falling back to `fallbackAppVersion`
  /// or ``currentAppVersion(bundle:)``.
  public static func currentBuildVersion(
    bundle: Bundle = .main,
    fallbackAppVersion: String? = nil
  ) -> String {
    sanitizeVersionString(bundle.infoDictionary?["CFBundleVersion"] as? String)
      ?? sanitizeVersionString(fallbackAppVersion)
      ?? currentAppVersion(bundle: bundle)
  }

  /// Passive macOS version string formatted for telemetry metadata (e.g. `"macOS-15.4.1"`),
  /// strictly matching `^[0-9A-Za-z._+-]{1,32}$`.
  public static func currentOSVersion() -> String {
    if let product = sysctlString("kern.osproductversion"),
      let sanitized = sanitizeVersionString("macOS-\(product)")
    {
      return sanitized
    }
    return extractOSVersion(from: ProcessInfo.processInfo.operatingSystemVersionString)
      ?? "macOS-unknown"
  }

  /// Sanitizes a version string to match `^[0-9A-Za-z._+-]{1,32}$`, returning `nil` if empty.
  public static func sanitizeVersionString(_ raw: String?) -> String? {
    guard let raw else { return nil }
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return nil }
    var out = ""
    out.reserveCapacity(min(32, trimmed.count))
    var pendingDash = false
    for scalar in trimmed.unicodeScalars {
      if isVersionChar(scalar) {
        if pendingDash && !out.isEmpty && out.last != "-" && out.count < 32 {
          out.append("-")
        }
        pendingDash = false
        if out.count < 32 {
          out.unicodeScalars.append(scalar)
        }
      } else if scalar == " " || scalar == "\t" || scalar == "/" {
        pendingDash = true
      }
      if out.count >= 32 { break }
    }
    while out.last == "-" { out.removeLast() }
    while out.first == "-" { out.removeFirst() }
    guard (1...32).contains(out.count),
      out.unicodeScalars.allSatisfy(isVersionChar)
    else { return nil }
    return out
  }

  /// Validates an exception/signal/termination namespace token against `^[0-9A-Za-z._:-]{1,48}$`.
  public static func validateCodeToken(_ raw: String?) -> String? {
    guard let raw else { return nil }
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard (1...48).contains(trimmed.count),
      trimmed.unicodeScalars.allSatisfy(isCodeTokenChar)
    else { return nil }
    return trimmed
  }

  /// Validates a Mach-O image UUID against `^[0-9A-Fa-f-]{32,36}$`.
  public static func validateImageUuid(_ raw: String?) -> String? {
    guard let raw else { return nil }
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard (32...36).contains(trimmed.count),
      trimmed.unicodeScalars.allSatisfy(isUuidChar)
    else { return nil }
    return trimmed
  }

  /// Deterministic, non-PII 64-char lowercase hex SHA-256 identifier for one `.ips` crash report.
  public static func computeReportId(
    processName: String,
    captureTime: String,
    incidentId: String?
  ) -> String {
    let material = "\(processName)|\(captureTime)|\(incidentId ?? "")"
    return SHA256.hash(data: Data(material.utf8))
      .map { String(format: "%02x", $0) }
      .joined()
  }

  /// Parses one raw `.ips` v2 payload (first line JSON header + second JSON body) in memory.
  public static func parseIpsV2(
    _ rawData: Data,
    fallbackAppVersion: String? = nil,
    fallbackOSVersion: String? = nil
  ) -> IpsReportSummary? {
    guard !rawData.isEmpty && rawData.count <= maxInputReportBytes else { return nil }
    return autoreleasepool {
      guard let newlineIndex = rawData.firstIndex(of: 0x0A) else { return nil }
      let headerSlice = rawData[..<newlineIndex]
      let bodyStart = rawData.index(after: newlineIndex)
      guard bodyStart < rawData.endIndex else { return nil }
      let bodySlice = rawData[bodyStart...]

      guard
        let header = (try? JSONSerialization.jsonObject(with: Data(headerSlice))) as? [String: Any],
        let body = (try? JSONSerialization.jsonObject(with: Data(bodySlice))) as? [String: Any]
      else { return nil }

      let rawProc =
        (body["procName"] as? String) ?? (header["app_name"] as? String)
        ?? (header["name"] as? String) ?? "unknown"
      guard rawProc == "Atd" || rawProc == "atd-computer-driver" else { return nil }

      let captureTime =
        (body["captureTime"] as? String) ?? (header["timestamp"] as? String) ?? ""
      let incidentId = header["incident_id"] as? String
      let reportId = computeReportId(
        processName: rawProc, captureTime: captureTime, incidentId: incidentId)
      let arch = normalizeArch((body["cpuType"] as? String) ?? (header["cpuType"] as? String))
      let appVersion =
        sanitizeVersionString(header["app_version"] as? String)
        ?? sanitizeVersionString(fallbackAppVersion)
        ?? currentAppVersion()
      let buildVersion =
        sanitizeVersionString(header["build_version"] as? String)
        ?? appVersion
      let bodyOsTrain = (body["osVersion"] as? [String: Any])?["train"] as? String
      let osVersion =
        extractOSVersion(from: header["os_version"] as? String)
        ?? extractOSVersion(from: bodyOsTrain)
        ?? sanitizeVersionString(fallbackOSVersion)
        ?? currentOSVersion()

      let bugType = header["bug_type"] as? String
      let exception = body["exception"] as? [String: Any]
      let exceptionType = exception?["type"] as? String
      let signal = exception?["signal"] as? String
      let termination = body["termination"] as? [String: Any]
      let termNamespace = termination?["namespace"] as? String
      let termCode = (termination?["code"] as? NSNumber)?.int64Value
      let faultingThread = body["faultingThread"] as? Int

      // Extract ONLY `name` and validated `uuid` from `usedImages` (NEVER touch `path`, `asi`,
      // `threadState`, args, or env).
      let usedImages = (body["usedImages"] as? [[String: Any]]) ?? []
      let imageEntries: [(name: String?, uuid: String?)] = usedImages.map {
        ($0["name"] as? String, validateImageUuid($0["uuid"] as? String))
      }

      var appFrames: [CrashFrameSummary] = []
      if let threads = body["threads"] as? [[String: Any]],
        let threadIdx = faultingThread,
        threadIdx >= 0 && threadIdx < threads.count,
        let frames = threads[threadIdx]["frames"] as? [[String: Any]]
      {
        for (frameIdx, frame) in frames.prefix(64).enumerated() {
          guard let imageIndex = frame["imageIndex"] as? Int,
            imageIndex >= 0 && imageIndex < imageEntries.count,
            let imageName = imageEntries[imageIndex].name,
            allowedImageNames.contains(imageName),
            let imageOffset = (frame["imageOffset"] as? NSNumber)?.intValue
          else { continue }
          let symbolLoc = (frame["symbolLocation"] as? NSNumber)?.intValue
          appFrames.append(
            CrashFrameSummary(
              frameIndex: frameIdx,
              imageName: imageName,
              imageOffset: imageOffset,
              symbolLocation: symbolLoc,
              imageUuid: imageEntries[imageIndex].uuid))
        }
      }

      return IpsReportSummary(
        processName: rawProc,
        captureTime: captureTime,
        bugType: bugType,
        exceptionType: exceptionType,
        signal: signal,
        terminationNamespace: termNamespace,
        terminationCode: termCode,
        faultingThread: faultingThread,
        appFrames: appFrames,
        reportId: reportId,
        arch: arch,
        appVersion: appVersion,
        buildVersion: buildVersion,
        osVersion: osVersion)
    }
  }

  /// Extracts a `"macOS-<major>.<minor>[.<patch>]"` token from a passive OS string.
  static func extractOSVersion(from raw: String?) -> String? {
    guard let raw, !raw.isEmpty else { return nil }
    let scalars = Array(raw.unicodeScalars)
    var index = 0
    while index < scalars.count {
      if isAsciiDigit(scalars[index]) {
        let start = index
        var dotCount = 0
        var lastWasDot = false
        while index < scalars.count {
          let ch = scalars[index]
          if isAsciiDigit(ch) {
            lastWasDot = false
            index += 1
          } else if ch == "." && !lastWasDot && dotCount < 2 {
            dotCount += 1
            lastWasDot = true
            index += 1
          } else {
            break
          }
        }
        var end = index
        if lastWasDot && end > start { end -= 1 }
        if dotCount >= 1 && end > start {
          let token = String(String.UnicodeScalarView(scalars[start..<end]))
          if let sanitized = sanitizeVersionString("macOS-\(token)") {
            return sanitized
          }
        }
      } else {
        index += 1
      }
    }
    return nil
  }

  private static func sysctlString(_ name: String) -> String? {
    var size = 0
    guard sysctlbyname(name, nil, &size, nil, 0) == 0, size > 1, size <= 256 else { return nil }
    var buffer = [CChar](repeating: 0, count: size)
    guard sysctlbyname(name, &buffer, &size, nil, 0) == 0 else { return nil }
    let bytes = buffer.prefix { $0 != 0 }.map { UInt8(bitPattern: $0) }
    let value = String(decoding: bytes, as: UTF8.self)
    return value.isEmpty ? nil : value
  }

  private static func isAsciiDigit(_ s: UnicodeScalar) -> Bool {
    s.value >= 0x30 && s.value <= 0x39
  }

  private static func isAsciiAlphaNum(_ s: UnicodeScalar) -> Bool {
    isAsciiDigit(s)
      || (s.value >= 0x41 && s.value <= 0x5A)
      || (s.value >= 0x61 && s.value <= 0x7A)
  }

  private static func isVersionChar(_ s: UnicodeScalar) -> Bool {
    isAsciiAlphaNum(s) || s == "." || s == "_" || s == "+" || s == "-"
  }

  private static func isCodeTokenChar(_ s: UnicodeScalar) -> Bool {
    isAsciiAlphaNum(s) || s == "." || s == "_" || s == ":" || s == "-"
  }

  private static func isUuidChar(_ s: UnicodeScalar) -> Bool {
    isAsciiDigit(s)
      || (s.value >= 0x41 && s.value <= 0x46)
      || (s.value >= 0x61 && s.value <= 0x66)
      || s == "-"
  }
}
