import AICore
import Foundation
import Testing
import WebKit

@testable import AIRelay

/// Virtual sockets and the control stream end to end against ``StubService``.
@Suite("Relay stream integration")
@MainActor
struct RelayStreamTests {
  @Test("Pipes virtual sockets transparently and closes them by the rules")
  func pipesSockets() async throws {
    let h = try await RelayHarness.started()
    defer { h.tearDown() }
    let open = { (id: String) in h.pipe.open(.init(socketId: id)) }
    let send = { (id: String, data: String) in h.pipe.send(.init(socketId: id, data: data)) }

    open("s1")
    #expect(await Task.until { h.frames(of: "s1") == ["open"] })
    send("s1", #"{"type":"subscribe","epoch":0,"seq":0}"#)
    send("s1", #"{"type":"ping"}"#)
    #expect(await Task.until { h.frames(of: "s1").count >= 3 })
    #expect(
      h.frames(of: "s1") == [
        "open", #"message:{"type":"echo","frame":{"type":"subscribe","epoch":0,"seq":0}}"#,
        #"message:{"type":"pong"}"#,
      ])

    send("s1", #"{"type":"capability.reply","id":"call-1","ok":true,"value":{}}"#)
    #expect(h.frames(of: "s1").last == "close:1008:This frame type is not accepted.")
    #expect(!h.stub.frames.contains { $0.contains("capability.reply") })

    open("s2")
    #expect(await Task.until { h.frames(of: "s2") == ["open"] })
    send("s2", #"{"type":"subscribe","epoch":0,"seq":0,"taskIds":["close-me"]}"#)
    #expect(await Task.until { h.frames(of: "s2").last == "close:4001:bye" })

    // A restart (a new epoch in endpoint.json) closes sockets of the old instance with 1012.
    open("s3")
    #expect(await Task.until { h.frames(of: "s3") == ["open"] })
    let port = try #require(h.link.latest.flatMap { try? $0.get() }?.baseURL.port)
    try h.writeEndpoint(port: port, epoch: 9)
    _ = await h.link.endpoint()
    #expect(h.frames(of: "s3").last?.hasPrefix("close:1012:") == true)

    // A page close sends nothing back; a new document closes the rest without delivering.
    open("s4")
    open("s5")
    #expect(await Task.until { h.frames(of: "s5") == ["open"] })
    h.pipe.close(.init(socketId: "s4", code: 1000, reason: ""))
    #expect(h.pipe.socketCount == 1)
    let delivered = h.frames.count
    h.pipe.resetForNewDocument()
    #expect(h.pipe.socketCount == 0)
    #expect(h.frames.count == delivered)
  }

  @Test("Runs the control stream: subscribe, declare, status, shell module round trip")
  func controlStream() async throws {
    let h = try await RelayHarness.started()
    defer { h.tearDown() }
    let modules = RecordingModules()
    let control = ControlStreamClient(link: h.link, modules: modules)
    var states: [ControlStreamClient.ConnectionState] = []
    control.onConnectionState = { states.append($0) }
    control.start()
    defer { control.stop() }

    #expect(await Task.until { control.status == .init(running: 2, attention: 1) })
    #expect(states.first == .connecting)
    #expect(control.state == .connected)
    let subscribe =
      #"{"epoch":0,"seq":0,"status":true,"taskActivity":true,"taskIds":[],"type":"subscribe"}"#
    #expect(h.stub.frames.first == subscribe)
    #expect(
      h.stub.frames.dropFirst().first
        == #"{"modules":[{"module":"clipboard","ops":["clipboard.read"]}],"type":"capability.declare"}"#
    )

    h.stub.broadcast(
      """
      {"type":"capability.call","call":{"id":"call-1","op":"clipboard.read",
      "consumer":{"kind":"task","taskId":"t","runId":"r"},"input":{}}}
      """)
    #expect(await Task.until { h.stub.frames.contains { $0.contains("capability.reply") } })
    #expect(modules.calls.map(\.id) == ["call-1"])
    let reply = h.stub.frames.first { $0.contains("capability.reply") } ?? ""
    #expect(
      reply
        == #"{"id":"call-1","ok":true,"type":"capability.reply","value":{"text":"clipboard text"}}"#
    )

    // A call this build cannot read is refused by its id at once.
    h.stub.broadcast(#"{"type":"capability.call","call":{"id":"call-2","op":"screen.read"}}"#)
    #expect(await Task.until { h.stub.frames.contains { $0.contains(#""id":"call-2""#) } })
    let refused = h.stub.frames.first { $0.contains(#""id":"call-2""#) } ?? ""
    #expect(refused.contains(#""ok":false"#) && refused.contains(#""code":"bad_request""#))
    #expect(modules.calls.count == 1)

    // The service goes away: the stream reports it and keeps retrying.
    try FileManager.default.removeItem(at: h.dataDirectory.appending(path: "endpoint.json"))
    h.stub.stop()
    #expect(await Task.until { control.state == .disconnected })
    #expect(control.unavailable == .developmentServiceNotRunning)
  }
}
