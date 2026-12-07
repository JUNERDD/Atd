use serde_json::Value;

/// Until CreateProcess returns success all exits can be reconciled. Ordinary release is
/// valid only while pending. Only the token from this exact commit may roll a seal back.
pub(super) fn sealed_handoff(
    mut request: impl FnMut(&str, Option<&str>) -> Result<Option<String>, String>,
    start: impl FnOnce() -> Result<(), String>,
) -> Result<(), String> {
    if let Err(e) = request("acquire", None) {
        let _ = request("release", None);
        return Err(e);
    }
    let mut commit =
        || request("commit", None)?.ok_or_else(|| "Missing commit receipt".to_string());
    let token = match commit().or_else(|_| commit()) {
        Ok(token) => token,
        Err(e) => {
            let _ = request("release", None);
            return Err(e);
        }
    };
    match start() {
        Ok(()) => Ok(()),
        Err(e) => match request("rollback", Some(&token)) {
            Ok(_) => Err(e),
            Err(abort) => Err(format!("{e} (Could not confirm update rollback: {abort})")),
        },
    }
}

pub(super) fn idle(v: &Value) -> Result<(), String> {
    if v["draining"].as_bool() != Some(false) {
        return Err("Atd cannot establish that the service is ready to restart.".into());
    }
    for key in ["activeRuns", "pendingConfirms", "pendingCapabilities"] {
        match v[key].as_u64() {
            Some(0) => (),
            Some(_) => return Err(
                "Atd has running tasks or pending requests. Finish them and try the update again."
                    .into(),
            ),
            None => return Err("The service did not report its current run state.".into()),
        }
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn unknown_active_or_pending_never_grants_restart() {
        let clean =
            json!({"draining":false,"activeRuns":0,"pendingConfirms":0,"pendingCapabilities":0});
        assert!(idle(&clean).is_ok());
        for k in ["activeRuns", "pendingConfirms", "pendingCapabilities"] {
            for val in [Value::Null, json!(1), json!(-1), json!("0")] {
                let mut changed = clean.clone();
                changed[k] = val;
                assert!(idle(&changed).is_err());
            }
        }
        assert!(idle(&json!({})).is_err());
    }
}

#[cfg(test)]
mod lease_tests {
    use super::*;
    use std::cell::RefCell;

    #[test]
    fn native_creation_needs_a_commit_receipt_and_keeps_its_seal() {
        for lost_first in [false, true] {
            let events = RefCell::new(vec![]);
            let mut lost = lost_first;
            sealed_handoff(
                |op, token| {
                    events.borrow_mut().push(op.to_string());
                    assert!(token.is_none());
                    if op == "commit" && std::mem::take(&mut lost) {
                        return Err("lost".into());
                    }
                    if op == "commit" {
                        Ok(Some("opaque".into()))
                    } else {
                        Ok(None)
                    }
                },
                || {
                    events.borrow_mut().push("start".into());
                    Ok(())
                },
            )
            .unwrap();
            let expected = if lost_first {
                vec!["acquire", "commit", "commit", "start"]
            } else {
                vec!["acquire", "commit", "start"]
            };
            assert_eq!(*events.borrow(), expected);
        }
    }

    #[test]
    fn failed_creation_rolls_back_with_token_and_unconfirmed_commit_cannot_start() {
        for (failure, expected) in [
            ("acquire", vec!["acquire", "release"]),
            ("commit", vec!["acquire", "commit", "commit", "release"]),
            ("start", vec!["acquire", "commit", "start", "rollback"]),
        ] {
            let events = RefCell::new(vec![]);
            let result = sealed_handoff(
                |op, token| {
                    events.borrow_mut().push(op.to_string());
                    assert_eq!(token, (op == "rollback").then_some("opaque"));
                    if op == failure {
                        Err(op.into())
                    } else {
                        Ok((op == "commit").then(|| "opaque".into()))
                    }
                },
                || {
                    events.borrow_mut().push("start".into());
                    Err("start".into())
                },
            );
            assert_eq!(result, Err(failure.to_string()));
            assert_eq!(*events.borrow(), expected);
        }
    }
}
