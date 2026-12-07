use std::{
    collections::BTreeMap,
    time::{Duration, Instant},
};

pub(super) const RETRY: Duration = Duration::from_secs(5);
pub(super) const OPEN_TIMEOUT: Duration = Duration::from_secs(25);

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum Action {
    Wait,
    Open,
    Reject,
}

pub(super) fn action<T: Eq>(
    complete: bool,
    deleted: bool,
    published: Option<&T>,
    requested: &T,
    now: Instant,
    expires: Instant,
) -> Action {
    if deleted || now >= expires {
        Action::Reject
    } else if !complete {
        Action::Wait
    } else if published == Some(requested) {
        Action::Open
    } else {
        Action::Reject
    }
}

pub(super) fn snapshot<K: Ord, V, E>(
    rows: impl IntoIterator<Item = Result<(K, V), E>>,
    invalid: impl Fn() -> E,
) -> Result<BTreeMap<K, V>, E> {
    let mut next = BTreeMap::new();
    for row in rows {
        let (id, value) = row?;
        if next.insert(id, value).is_some() || next.len() > 128 {
            return Err(invalid());
        }
    }
    Ok(next)
}

pub(super) fn can_report(supported: Option<bool>, complete: bool) -> bool {
    match supported {
        Some(false) => true,
        Some(true) => complete,
        None => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn transient_enumeration_and_manifest_errors_preserve_the_complete_rows() {
        fn read(fail: bool, deleted: bool) -> Result<BTreeMap<char, u8>, &'static str> {
            let mut rows = vec![Ok(('A', 1))];
            if !deleted {
                rows.push(if fail {
                    Err("CustomState RPC failed")
                } else {
                    Ok(('B', 2))
                });
            }
            snapshot(rows, || "invalid enumeration")
        }
        let mut last = read(false, false).unwrap();
        if let Ok(next) = read(true, false) {
            last = next;
        }
        assert_eq!(last, BTreeMap::from([('A', 1), ('B', 2)]));
        assert!(!can_report(Some(true), false));
        assert!(!can_report(None, true));
        assert!(can_report(Some(false), false));
        assert!(can_report(Some(true), true));
        assert_eq!(read(false, false).unwrap(), last);
        assert_eq!(read(false, true).unwrap(), BTreeMap::from([('A', 1)]));
    }

    #[test]
    fn cold_click_survives_rpc_failure_then_dispatches_once_for_the_published_state() {
        let start = Instant::now();
        let expires = start + OPEN_TIMEOUT;
        let requested = ("app-id", "widget-id", "/previously-published");
        let mut pending = Some(requested);
        let mut opened = 0;
        for (known, published, time) in [
            (false, None, start),
            (false, None, start + RETRY),
            (true, Some(&requested), start + RETRY * 2),
            (true, Some(&requested), start + RETRY * 3),
        ] {
            pending = pending.filter(|state| {
                match action(known, false, published, state, time, expires) {
                    Action::Wait => true,
                    Action::Open => {
                        opened += 1;
                        false
                    }
                    Action::Reject => false,
                }
            });
        }
        assert_eq!(opened, 1);
        assert_eq!(
            action(false, true, Some(&requested), &requested, start, expires),
            Action::Reject
        );
        assert_eq!(
            action(true, false, None, &requested, start, expires),
            Action::Reject
        );
        assert_eq!(
            action(
                true,
                false,
                Some(&("app-id", "other", "/")),
                &requested,
                start,
                expires
            ),
            Action::Reject
        );
        assert_eq!(
            action(false, false, None, &requested, expires, expires),
            Action::Reject
        );
    }
}
