import AIComputerDriverKit
import Foundation

@main
enum WireProbe {
  static func main() throws {
    let output = FileHandle.standardOutput
    try output.write(contentsOf: DriverFrameCodec.encode(.init(id: 21, request: .hello(.init()))))
    try output.write(
      contentsOf: DriverFrameCodec.encode(.init(id: 22, request: .cancel(.init(cancelId: 21)))))
    let bytes = try FileHandle.standardInput.readToEnd() ?? Data()
    var decoder = DriverFrameCodec.Decoder()
    var frames: [DriverOutgoing] = []
    for byte in bytes {
      frames.append(contentsOf: try decoder.append(Data([byte])))
    }
    guard frames.count == 3,
      case .event(.ready(let hello)) = frames[0],
      hello.protocolVersion == driverProtocolVersion, hello.generation == 8,
      case .response(let answer) = frames[1], answer.id == 21, answer.result == .hello(hello),
      case .response(let refused) = frames[2], refused.id == 23,
      refused.failure
        == DriverFailure(code: .staleElement, message: "fixture", mayHaveDispatched: false)
    else { throw CocoaError(.coderInvalidValue) }
  }
}
