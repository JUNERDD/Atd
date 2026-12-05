import AICore
import Foundation
import MCP
import Testing

@testable import AIShell

@MainActor
@Suite("Browser receipt conditions")
struct BrowserReceiptConditionTests {
  private let condition = ComputerConditionWire.textAppears(text: "Receipt 1")
  private let record = BrowserPageDriver.ObservationRecord(
    refId: "target", pageId: "page", workerGeneration: 1, navigationGeneration: 1,
    version: 1, url: "https://example.com/receipt", baselineId: "observed", elements: [])

  private func driver() -> BrowserPageDriver {
    let unused = URL(filePath: "/fixture")
    let workers = BrowserWorkerPool(
      binaries: EngineBinaries(node: unused, addons: .none), logDirectory: unused,
      uploadRoot: unused)
    return BrowserPageDriver(workers: workers, uploadRoot: unused, downloadsRoot: nil)
  }

  @Test(
    "Both press effects require a fresh receipt",
    arguments: [ComputerStepWire.PressEffect.click, .submit])
  func pressRequiresNewReceipt(effect: ComputerStepWire.PressEffect) throws {
    let driver = driver()
    let action = ComputerActionWire(
      actionId: "press", targetRefId: "target", observationRefId: "observation",
      steps: [
        .press(locator: .ref("1.1"), effect: effect), .wait(condition: condition, timeoutMs: 1000),
      ],
      postcondition: condition)
    let baselineKey = BrowserPageDriver.baselineKey("target", "page")
    driver.pressBaselines[baselineKey] = ("old-input", "older-action")
    #expect(BrowserPageDriver.requiresFreshText(action))
    #expect(
      try driver.postcondition(
        condition, action: action, refId: "target", pageId: "page", record: record,
        unattended: false)
        == .object([
          "kind": .string("exactTextLine"), "text": .string("Receipt 1"),
          "baselineId": .string("observed"),
        ]))
    driver.pressBaselines[baselineKey] = ("before-click", action.actionId)
    #expect(
      try driver.postcondition(
        condition, action: action, refId: "target", pageId: "page", record: record,
        unattended: false)
        == .object([
          "kind": .string("exactTextLine"), "text": .string("Receipt 1"),
          "baselineId": .string("before-click"),
        ]))
  }

  @Test("Navigation checks and ordinary waits retain substring matching")
  func navigationAndOrdinaryWaits() throws {
    let driver = driver()
    let navigation = ComputerActionWire(
      actionId: "navigation", targetRefId: "target", observationRefId: "observation",
      steps: [.navigate(url: "https://example.com/receipt")], postcondition: condition)
    let substring = try driver.condition(
      condition, refId: "target", pageId: "page", record: record, unattended: false)
    #expect(substring == .object(["kind": .string("textAppears"), "text": .string("Receipt 1")]))
    #expect(!BrowserPageDriver.requiresFreshText(navigation))
    #expect(
      try driver.postcondition(
        condition, action: navigation, refId: "target", pageId: "page", record: record,
        unattended: false) == substring)
  }
}
