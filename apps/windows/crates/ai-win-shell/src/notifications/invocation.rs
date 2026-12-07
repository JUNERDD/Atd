use std::sync::mpsc::{Receiver, SyncSender, sync_channel};

pub(super) fn admit(submit: impl FnOnce(Receiver<()>) -> bool) -> Option<SyncSender<()>> {
    let (permit, waiting) = sync_channel(1);
    submit(waiting).then_some(permit)
}

#[derive(Debug, PartialEq, Eq)]
pub(super) enum Action {
    Open,
    Reply(String),
    Decline,
    Option(usize),
}

pub(super) struct Activated {
    pub token: String,
    pub action: Action,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum Dispatch {
    Current,
    ColdOpen,
    Reject,
}

pub(super) fn dispatch(current: &str, notice: &str, cold_start: bool) -> Dispatch {
    if current == notice {
        Dispatch::Current
    } else if cold_start {
        Dispatch::ColdOpen
    } else {
        Dispatch::Reject
    }
}

pub(super) fn parse(args: &str, reply: Option<String>) -> Option<Activated> {
    let (token, action) = args.split_once(':')?;
    if token.len() != 32
        || !token
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())
    {
        return None;
    }
    let action = match action {
        "open" => Action::Open,
        "decline" => Action::Decline,
        "reply" => {
            let text = reply.unwrap_or_default();
            let text = text.trim();
            if text.is_empty() {
                Action::Open
            } else {
                Action::Reply(text.to_owned())
            }
        }
        "option0" => Action::Option(0),
        "option1" => Action::Option(1),
        "option2" => Action::Option(2),
        "option3" => Action::Option(3),
        "option4" => Action::Option(4),
        _ => return None,
    };
    Some(Activated {
        token: token.to_owned(),
        action,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn invocation_accepts_only_an_opaque_token_and_declared_action() {
        let token = "01a901a901a901a901a901a901a901a9";
        let opened = parse(&format!("{token}:open"), None).unwrap();
        assert_eq!(opened.token, token);
        assert_eq!(opened.action, Action::Open);
        assert_eq!(
            parse(&format!("{token}:reply"), Some("  yes\r\n".into()))
                .unwrap()
                .action,
            Action::Reply("yes".into()),
        );
        assert_eq!(
            parse(&format!("{token}:reply"), None).unwrap().action,
            Action::Open
        );
        for args in [
            "task_id:open".into(),
            format!("{token}:https://example.test"),
            format!("{token}:approve"),
            format!("{}:open", token.to_uppercase()),
            format!("{token}:option5"),
            format!("{token}:open:again"),
        ] {
            assert!(parse(&args, None).is_none());
        }
    }
}

#[cfg(test)]
mod epoch_tests {
    use super::*;

    #[test]
    fn only_a_verified_current_epoch_can_offer_a_reply() {
        assert_eq!(dispatch("service-a", "service-a", false), Dispatch::Current);
        assert_eq!(dispatch("service-a", "service-a", true), Dispatch::Current);
        assert_eq!(dispatch("service-b", "service-a", true), Dispatch::ColdOpen);
        assert_eq!(dispatch("service-b", "service-a", false), Dispatch::Reject);
    }

    #[test]
    fn failed_admission_cannot_authorize_and_success_waits_for_commit() {
        use std::sync::mpsc::TryRecvError;

        let (jobs, queued) = sync_channel(1);
        let permit = admit(|wait| jobs.try_send(wait).is_ok()).unwrap();
        assert!(admit(|wait| jobs.try_send(wait).is_ok()).is_none());
        let waiting = queued.recv().unwrap();
        assert_eq!(waiting.try_recv(), Err(TryRecvError::Empty));
        permit.send(()).unwrap();
        assert_eq!(waiting.recv(), Ok(()));

        let dropped = admit(|wait| jobs.try_send(wait).is_ok()).unwrap();
        drop(dropped);
        assert!(queued.recv().unwrap().recv().is_err());
        drop(queued);
        assert!(admit(|wait| jobs.try_send(wait).is_ok()).is_none());
    }
}
