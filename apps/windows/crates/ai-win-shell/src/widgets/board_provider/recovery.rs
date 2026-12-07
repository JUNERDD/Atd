use std::{
    collections::BTreeMap,
    time::{Duration, Instant},
};

pub(super) const RETRY: Duration = Duration::from_secs(5);
pub(super) const OPEN_TIMEOUT: Duration = Duration::from_secs(25);

#[derive(Debug)]
pub(super) enum Sighting<T> {
    Created,
    Existing,
    Surveyed(Option<T>),
}

#[derive(Default)]
pub(super) enum Publication<T> {
    #[default]
    Unknown,
    New,
    Verified(Option<T>),
}

impl<T> Publication<T> {
    pub(super) fn observe(&mut self, sighting: Sighting<T>) {
        match sighting {
            Sighting::Created if matches!(self, Self::Unknown) => *self = Self::New,
            Sighting::Surveyed(published) => *self = Self::Verified(published),
            Sighting::Created | Sighting::Existing => {}
        }
    }

    pub(super) fn current(&self) -> Option<&T> {
        match self {
            Self::Verified(published) => published.as_ref(),
            Self::Unknown | Self::New => None,
        }
    }

    pub(super) fn needs_survey(&self) -> bool {
        matches!(self, Self::Unknown)
    }

    pub(super) fn may_update(&self, active: bool, survey_complete: bool) -> bool {
        active && (matches!(self, Self::New) || survey_complete && !self.needs_survey())
    }
}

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
    fn activation_before_a_cold_click_cannot_replace_the_persisted_card() {
        let start = Instant::now();
        let previous = ("app-id", "widget-id", "/previous");
        let fallback = ("", "", "/");
        let mut broker = previous;
        let mut publication = Publication::default();
        let mut pending = Some(previous);
        let mut opened = Vec::new();

        let mut failures = 2;
        for now in [start, start + RETRY, start + RETRY * 2] {
            let surveyed = {
                let mut get_widget_infos = || {
                    if failures > 0 {
                        failures -= 1;
                        return Err("GetWidgetInfos E_FAIL");
                    }
                    Ok(broker)
                };
                get_widget_infos().or_else(|_| get_widget_infos())
            };
            if let Ok(saved) = surveyed {
                publication.observe(Sighting::Surveyed(Some(saved)));
            } else {
                // Activate and ContextChanged arrive before Open, while the initial query
                // and the replacement manager's query both fail.
                publication.observe(Sighting::Existing);
                publication.observe(Sighting::Existing);
                assert!(publication.needs_survey());
                assert!(!publication.may_update(true, true));
            }
            let confirmed = surveyed.is_ok() && !publication.needs_survey();
            if let Some(requested) = pending {
                match action(
                    confirmed,
                    false,
                    publication.current(),
                    &requested,
                    now,
                    start + OPEN_TIMEOUT,
                ) {
                    Action::Wait => {}
                    Action::Open => {
                        opened.push(requested);
                        pending = None;
                    }
                    Action::Reject => pending = None,
                }
            }
            // The broker still accepts UpdateWidget during a read outage. The offline
            // renderer would only write an entry card if it had no recovered state.
            if publication.may_update(true, confirmed) && publication.current().is_none() {
                broker = fallback;
                publication = Publication::Verified(Some(fallback));
            }
            if !confirmed {
                assert_eq!(pending, Some(previous));
                assert_eq!(broker, previous);
                assert!(opened.is_empty());
            }
        }
        assert_eq!(opened, [previous]);
        assert_eq!(pending, None);
    }

    #[test]
    fn only_a_created_card_can_publish_initial_content_before_a_survey() {
        let mut publication = Publication::default();
        publication.observe(Sighting::Created);
        publication.observe(Sighting::Existing);
        assert!(!publication.may_update(false, false));
        assert!(publication.may_update(true, false));

        publication = Publication::Verified(Some("/"));
        publication.observe(Sighting::Created);
        assert_eq!(publication.current(), Some(&"/"));
        assert!(!publication.may_update(true, false));
        assert!(publication.may_update(true, true));

        publication.observe(Sighting::Surveyed(None));
        assert_eq!(publication.current(), None);
        assert!(publication.may_update(true, true));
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
