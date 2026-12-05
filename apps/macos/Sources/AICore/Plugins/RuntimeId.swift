/// The identity of one runtime (plan T3.1, `RUNTIME_ID_PATTERN` in
/// packages/agent-contracts/src/app-identity.ts): an installed plugin's id, or a legacy app id
/// (`app-` and ten lowercase letters or digits), which the same rule accepts. 1–64 lowercase
/// ASCII letters, digits, dots and hyphens that start and end with a letter or digit, never with
/// `--` or `..`. Such an id is a canonical lowercase URL host and a path segment that needs no
/// escaping, and it never names `.` or `..`.
public enum RuntimeId {
  public static func isValid(_ value: String) -> Bool {
    let bytes = Array(value.utf8)
    guard (1...64).contains(bytes.count), let first = bytes.first, let last = bytes.last,
      isAlphanumeric(first), isAlphanumeric(last)
    else { return false }
    let dot = UInt8(ascii: ".")
    let hyphen = UInt8(ascii: "-")
    for (previous, byte) in zip(bytes, bytes.dropFirst()) {
      guard isAlphanumeric(byte) || byte == dot || byte == hyphen else { return false }
      if byte == previous, byte == dot || byte == hyphen { return false }
    }
    return true
  }

  private static func isAlphanumeric(_ byte: UInt8) -> Bool {
    (UInt8(ascii: "a")...UInt8(ascii: "z")).contains(byte)
      || (UInt8(ascii: "0")...UInt8(ascii: "9")).contains(byte)
  }
}
