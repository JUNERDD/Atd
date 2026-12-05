import AICore
import Testing

@Suite("Computer action receipts")
struct ActionResultFoldTests {
  private let condition = ComputerConditionWire.textAppears(text: "Receipt 1")
  private let receipt = ComputerEvidenceWire(kind: .text, summary: "Receipt 1")

  @Test("A fresh attempt verifies its declared receipt after an earlier refusal sent nothing")
  func verifiesReceiptAfterNoDispatch() {
    let steps: [ComputerStepWire] = [
      .press(locator: .ref("1.1"), effect: .submit), .wait(condition: condition, timeoutMs: 3000),
    ]
    let first = ActionResultFold.refused(
      actionId: "first", steps: steps, .targetInUse, "Nothing was sent.")
    #expect(first.dispatch == .notDispatched)
    #expect(first.effect == .none)
    #expect(first.completedSteps == 0)
    #expect(first.retry == .safe)

    var retry = ActionResultFold(actionId: "second", steps: steps)
    retry.complete(.dispatched)
    retry.complete(.notDispatched, evidence: [receipt])
    retry.postcondition = .held

    let result = retry.result()
    #expect(result.dispatch == .settled)
    #expect(result.effect == .verified)
    #expect(result.evidence == [receipt])
    #expect(result.retry == .never)
  }

  @Test("A click and a completed wait alone leave the effect unconfirmed")
  func preservesUnconfirmedEffect() {
    var fold = ActionResultFold(
      actionId: "click",
      steps: [
        .press(locator: .ref("1.1"), effect: .click), .wait(condition: condition, timeoutMs: 3000),
      ])
    fold.complete(.dispatched)
    fold.complete(.notDispatched, evidence: [receipt])

    let result = fold.result()
    #expect(result.dispatch == .settled)
    #expect(result.effect == .unknown)
    #expect(result.completedSteps == 2)
    #expect(result.evidence == [receipt])
    #expect(result.retry == .afterReview)
  }
}
