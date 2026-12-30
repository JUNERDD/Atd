import Foundation
import Testing

@testable import AICore

@Suite("Control stream frames")
struct ControlFrameTests {
  private static let callJSON = """
    {"type":"capability.call","call":{"id":"call_1","op":"files.save",
    "consumer":{"kind":"plugin-runtime","pluginId":"acme.notes"},
    "input":{"suggestedName":"a.txt","bytesBase64":"aGk="}}}
    """

  @Test("Decodes the frame types the shell acts on")
  func decodesKnownFrames() throws {
    #expect(
      decode(#"{"type":"status","running":2,"attention":1}"#)
        == .frame(.status(running: 2, attention: 1)))
    #expect(
      decode(#"{"type":"capability.declared","connectionId":"c-1","ops":["clipboard.read"]}"#)
        == .frame(.capabilityDeclared(.init(connectionId: "c-1", ops: [.clipboardRead]))))
    #expect(
      decode(#"{"type":"capability.cancel","id":"call_1"}"#)
        == .frame(.capabilityCancel(id: "call_1")))
    #expect(decode(#"{"type":"pong"}"#) == .frame(.pong))
    #expect(
      decode(#"{"type":"error","error":"Unknown stream message."}"#)
        == .frame(.error("Unknown stream message.")))
  }

  @Test(
    "Decodes the invalidations the shell pulls for, with or without a task",
    arguments: [
      (#"{"type":"invalidate","scope":"widgets"}"#, ControlFrame.widgetsInvalidated),
      (#"{"type":"invalidate","scope":"automations"}"#, .automationsInvalidated),
      (#"{"type":"invalidate","scope":"automations","taskId":"t1"}"#, .automationsInvalidated),
      (#"{"type":"invalidate","scope":"settings"}"#, .settingsInvalidated),
    ])
  func decodesInvalidations(text: String, frame: ControlFrame) {
    #expect(decode(text) == .frame(frame))
  }

  @Test("Decodes a shell module call with its op's typed input and its consumer")
  func decodesCall() throws {
    let expected = ShellCall.filesSave(
      .init(
        id: "call_1", consumer: .pluginRuntime(.init(pluginId: "acme.notes")),
        input: .init(suggestedName: "a.txt", bytesBase64: "aGk=")))
    #expect(decode(Self.callJSON) == .frame(.capabilityCall(expected)))
  }

  @Test(
    "A call this build cannot read is refused by its id, not guessed",
    arguments: ["screen.read", "files.pick"])
  func unreadableCall(op: String) {
    // `files.pick` with a save's input fails the op's own input shape.
    let json = Self.callJSON.replacingOccurrences(of: "files.save", with: op)
    #expect(decode(json) == .frame(.capabilityUnreadable(id: "call_1")))
  }

  @Test(
    "Drops every other frame type",
    arguments: [
      (#"{"type":"summaries","epoch":1,"seq":2,"tasks":[]}"#, "summaries"),
      (#"{"type":"event","event":{"taskId":"t"}}"#, "event"),
      (#"{"type":"resumed","seq":3}"#, "resumed"),
      (#"{"type":"invalidate","domains":["settings"]}"#, "invalidate"),
      (#"{"type":"invalidate","scope":"apps"}"#, "invalidate"),
      (#"{"type":"invalidate","scope":"task","taskId":"t1"}"#, "invalidate"),
      (#"{"type":"invalidate","scope":"automation"}"#, "invalidate"),
      (#"{"type":"snapshot","snapshot":{}}"#, "snapshot"),
      (#"{"type":"capability.requested"}"#, "capability.requested"),
      (#"{"type":"capability.registered","clientId":"c-1"}"#, "capability.registered"),
    ])
  func dropsOthers(text: String, type: String) {
    #expect(decode(text) == .ignored(type: type))
  }

  @Test(
    "Drops text that is not a typed JSON object",
    arguments: ["", "nope", "[]", "{}", #"{"type":1}"#])
  func dropsUntyped(text: String) {
    #expect(decode(text) == .ignored(type: nil))
  }

  @Test(
    "Reports known types in a shape the contract does not allow",
    arguments: [
      (#"{"type":"status","running":-1,"attention":0}"#, "status"),
      (#"{"type":"status","running":1}"#, "status"),
      (#"{"type":"status","running":1.5,"attention":0}"#, "status"),
      (#"{"type":"error"}"#, "error"),
      (#"{"type":"capability.call","call":{"op":"clipboard.read"}}"#, "capability.call"),
      (#"{"type":"capability.cancel"}"#, "capability.cancel"),
      (#"{"type":"capability.declared","connectionId":"c-1","ops":["x"]}"#, "capability.declared"),
    ])
  func reportsMalformed(text: String, type: String) {
    #expect(decode(text) == .malformed(type: type))
  }

  @Test("Encodes the shell's outbound frames")
  func encodesOutbound() throws {
    #expect(
      ControlStream.subscribe()
        == #"{"epoch":0,"seq":0,"status":true,"taskActivity":true,"taskIds":[],"type":"subscribe"}"#
    )
    #expect(ControlStream.ping() == #"{"type":"ping"}"#)
    #expect(
      ControlStream.declare([.links: [.linksOpen], .clipboard: [.clipboardRead]])
        == #"{"modules":[{"module":"clipboard","ops":["clipboard.read"]},{"module":"links","ops":["links.open"]}],"type":"capability.declare"}"#
    )
    #expect(
      ControlStream.reply(id: "call_1", .success(.object(["saved": .bool(true)])))
        == #"{"id":"call_1","ok":true,"type":"capability.reply","value":{"saved":true}}"#
    )
    let failure = ShellFailure(.busy, String(repeating: "x", count: 2500))
    let refused = ControlStream.reply(id: "call_1", .failure(failure))
    #expect(refused.contains(#""ok":false"#) && refused.contains(#""code":"busy""#))
    #expect(!refused.contains(String(repeating: "x", count: 2001)))
    // An answer JSON cannot carry fails the call instead of breaking the frame.
    #expect(
      ControlStream.reply(id: "call_1", .success(.number(.nan))).contains(#""code":"failed""#))
  }

  @Test(
    "Reconnects on the page stream client's curve",
    arguments: [(-1, 250), (0, 250), (1, 500), (2, 1000), (4, 4000), (5, 5000), (60, 5000)])
  func reconnectDelay(failures: Int, milliseconds: Int) {
    #expect(ControlStream.reconnectDelay(failures: failures) == .milliseconds(milliseconds))
  }

  private func decode(_ text: String) -> ControlFrameDecoding { ControlFrameDecoder.decode(text) }
}
