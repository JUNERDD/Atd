use super::*;

fn running() -> Questions {
    let mut questions = Questions::new(
        Kind::Png,
        json!({"id":"fixture-resource"}),
        Arc::default(),
        Arc::new(AtomicBool::new(true)),
    )
    .unwrap();
    questions.mode = Mode::Running;
    questions.ask_id = "current".into();
    questions.active = true;
    questions
}

fn frame(id: &str, source: &str, state: &str) -> Value {
    json!({ "askId": id, "source": source, "state": state, "text": "Synthetic answer" })
}

#[test]
fn delayed_stop_is_not_finished_until_the_terminal_answer_arrives() {
    let mut questions = running();
    questions.mode = Mode::Closed;
    questions.stop_sent = true;
    questions.reopen();
    assert!(questions.mode == Mode::Stopping);
    questions.mode = Mode::Closed;
    assert!(
        questions
            .answer(&frame("current", "screenshot", "stopped"))
            .unwrap()
    );
    assert!(questions.mode == Mode::Closed);
    questions.reopen();
    assert!(questions.mode == Mode::Finished);
    assert_eq!(questions.status, "stopped");
    assert!(
        !questions
            .answer(&frame("current", "screenshot", "streaming"))
            .unwrap()
    );
}

#[test]
fn a_failed_stop_can_be_retried_without_restarting_the_question() {
    let mut questions = running();
    questions.mode = Mode::Closed;
    questions.reopen();
    assert!(questions.mode == Mode::Running);
    assert_eq!(questions.ask_id, "current");
}

#[test]
fn an_unrelated_answer_never_replaces_the_current_result() {
    let mut questions = running();
    assert!(
        questions
            .answer(&frame("old", "screenshot", "done"))
            .is_err()
    );
    assert!(
        questions
            .answer(&frame("current", "recording", "done"))
            .is_err()
    );
    assert!(questions.answer.is_empty());
    assert!(questions.active);
}
