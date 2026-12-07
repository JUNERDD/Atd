use super::{
    COLD_READY, Notifications, PANEL, REFRESH, RETRY,
    invocation::{self, Action, Activated, Dispatch},
    model::{Change, Feed, Target, Toast, identifier, notice},
    service::{Job, ResultKind},
    store::{Correlation, now, random_token},
};
use ai_win_relay::Endpoint;
use serde_json::Value;
use std::{
    sync::atomic::Ordering,
    time::{Duration, Instant},
};

const ATTENTION_LIFETIME: u64 = 30 * 60;
const NOTICE_LIFETIME: u64 = 24 * 60 * 60;

impl Notifications {
    pub(super) fn update_service(&self) {
        let next = self.connection.get().and_then(|_| self.relay.endpoint());
        let previous = self.endpoint.replace(next.clone());
        if previous == next {
            return;
        }
        if previous.is_some() {
            self.cancel_activations();
        }
        self.feed_due.set([Instant::now(); 3]);
        self.in_flight.set([false; 3]);
    }

    pub(super) fn schedule(&self, feed: Feed, after: Duration) {
        let mut due = self.feed_due.get();
        due[feed as usize] = Instant::now() + after;
        self.feed_due.set(due);
    }

    pub(super) fn poll(&self) {
        let Some((endpoint, connection)) =
            self.endpoint.borrow().clone().zip(self.connection.get())
        else {
            return;
        };
        for done in self.worker.results.try_iter().take(8) {
            if done.endpoint != endpoint || done.connection != connection {
                continue;
            }
            match done.result {
                ResultKind::Pending(feed, rows) => {
                    self.set_in_flight(feed, false);
                    if let Some(rows) = rows {
                        self.handle_feed(&endpoint, connection, feed, &rows);
                    } else {
                        self.schedule(feed, RETRY);
                    }
                }
                ResultKind::Acknowledged(feed, false) => self.schedule(feed, RETRY),
                ResultKind::Acknowledged(_, true) => {}
                ResultKind::Activated(generation, Some(target))
                    if generation == self.generation.load(Ordering::Acquire) =>
                {
                    let mut openings = self.openings.borrow_mut();
                    if openings.len() < super::ACTIVE_QUEUE {
                        openings.push_back((target, Instant::now() + COLD_READY));
                    }
                }
                ResultKind::Activated(_, _) => {}
            }
        }
        if self.runtime.borrow().is_none() {
            return;
        }
        let now = Instant::now();
        for feed in Feed::ALL {
            if self.in_flight.get()[feed as usize] || now < self.feed_due.get()[feed as usize] {
                continue;
            }
            if self.worker.send(Job::Pull {
                endpoint: endpoint.clone(),
                connection,
                feed,
            }) {
                self.schedule(feed, REFRESH);
                self.set_in_flight(feed, true);
            } else {
                self.schedule(feed, RETRY);
            }
        }
    }

    fn set_in_flight(&self, feed: Feed, active: bool) {
        let mut inflight = self.in_flight.get();
        inflight[feed as usize] = active;
        self.in_flight.set(inflight);
    }

    fn handle_feed(&self, endpoint: &Endpoint, connection: u64, feed: Feed, rows: &[Value]) {
        let allowed = self.permission() == "allowed";
        let mut acknowledged = Vec::new();
        let prefs = self.preferences();
        let locale = self.windows.locale();
        let watching = self.watching();
        for row in rows {
            let Some(id) = identifier(&row["id"]) else {
                continue;
            };
            let display = notice(feed, row, id, prefs, locale, watching.as_deref());
            let handled = match display {
                Change::Ignore => true,
                Change::Publish(item) if allowed => self.post(endpoint, id, &item),
                Change::Publish(_) => true,
                Change::Resolve { key, request } => self.withdraw(|row| {
                    row.key == key
                        && row.service_id == endpoint.service_id()
                        && row.request.as_ref() == Some(&request)
                }),
            };
            if handled {
                acknowledged.push(id.to_owned());
            } else {
                self.schedule(feed, RETRY);
            }
        }
        if !acknowledged.is_empty()
            && !self.worker.send(Job::Ack {
                endpoint: endpoint.clone(),
                connection,
                feed,
                ids: acknowledged,
            })
        {
            self.schedule(feed, RETRY);
        }
    }

    fn post(&self, endpoint: &Endpoint, id: &str, toast: &Toast) -> bool {
        let mut store = self.store.borrow_mut();
        let runtime = self.runtime.borrow();
        let (Some(store), Some(runtime)) = (store.as_mut(), runtime.as_ref()) else {
            return false;
        };
        if store.delivered(&toast.key, id, endpoint.service_id()) {
            return true;
        }
        let Ok(token) = random_token() else {
            return false;
        };
        let expires = now()
            + if toast.request.is_some() {
                ATTENTION_LIFETIME
            } else {
                NOTICE_LIFETIME
            };
        // Keep the lookup durable before Windows can deliver an activation from Notification Center.
        let entry = Correlation {
            token: token.clone(),
            service_id: endpoint.service_id().to_owned(),
            notice_id: id.to_owned(),
            target: toast.target.clone(),
            answer: toast.answer.clone(),
            key: toast.key.clone(),
            request: toast.request.clone(),
            expires,
        };
        if store.put(entry).is_err() {
            return false;
        }
        if runtime
            .center
            .send(
                toast,
                &token,
                self.windows.locale(),
                store.state.prefs.sound,
                expires,
            )
            .is_err()
        {
            let _ = store.forget(|entry| entry.token == token);
            let _ = runtime.center.remove(&toast.key);
            return false;
        }
        true
    }

    fn withdraw(&self, matches: impl FnMut(&Correlation) -> bool) -> bool {
        let mut store = self.store.borrow_mut();
        let runtime = self.runtime.borrow();
        if let (Some(store), Some(runtime)) = (store.as_mut(), runtime.as_ref())
            && let Ok(keys) = store.forget(matches)
        {
            for key in keys {
                let _ = runtime.center.remove(&key);
            }
            return true;
        }
        false
    }

    pub(super) fn dispatch_activations(&self) {
        let now = Instant::now();
        {
            let mut queued = self.queued.borrow_mut();
            queued.retain(|(_, expires)| *expires > now);
            let generation = self.generation.load(Ordering::Acquire);
            for incoming in self.activated.try_iter() {
                if incoming.generation == generation && queued.len() < super::ACTIVE_QUEUE {
                    queued.push_back((incoming.event, now + COLD_READY));
                }
            }
        }
        if self.queued.borrow().is_empty() && self.openings.borrow().is_empty() {
            return;
        }
        if self.windows.document(PANEL).is_none() {
            return;
        }
        let Some(endpoint) = self.endpoint.borrow().clone() else {
            return;
        };
        if self.permission() != "allowed" {
            self.cancel_activations();
            return;
        }
        if let Some(connection) = self.connection.get() {
            let queued = self.queued.take();
            for (request, expires) in queued {
                if let Some(retry) = self.activate(&endpoint, connection, request) {
                    self.queued.borrow_mut().push_back((retry, expires));
                }
            }
        }
        let mut waiting = self.openings.borrow_mut();
        waiting.retain(|(_, deadline)| *deadline > now);
        let Some((target, _)) = waiting.front() else {
            return;
        };
        let result = match target {
            Target::Task(task) => self.windows.open_task(task),
            Target::Plugin(plugin) => self.windows.open_plugin_settings(plugin),
            Target::Automations => self.windows.open_settings(Some("automations")),
        };
        if result.is_ok() {
            waiting.pop_front();
        }
    }

    fn activate(
        &self,
        endpoint: &Endpoint,
        connection: u64,
        event: Activated,
    ) -> Option<Activated> {
        let entry = self
            .store
            .borrow()
            .as_ref()
            .and_then(|store| store.find(&event.token, now()).cloned())?;
        let cold = self
            .cold_until
            .get()
            .is_some_and(|deadline| Instant::now() < deadline);
        let body = match invocation::dispatch(endpoint.service_id(), &entry.service_id, cold) {
            Dispatch::Reject => return None,
            Dispatch::ColdOpen => None,
            Dispatch::Current => {
                let body = entry.answer.body(&event.action);
                if event.action != Action::Open && body.is_none() {
                    return None;
                }
                body
            }
        };
        // The worker cannot act before the STA persists consumption. A saturated/disconnected
        // queue leaves the correlation, system notification, and bounded retry intact.
        let Some(permit) = invocation::admit(|waiting| {
            self.worker.send(Job::Activate {
                endpoint: endpoint.clone(),
                target: entry.target.clone(),
                body,
                connection,
                generation: self.generation.load(Ordering::Acquire),
                permit: waiting,
            })
        }) else {
            return Some(event);
        };

        let mut state = self.store.borrow_mut();
        let store = state.as_mut()?;
        let key = match store.consume(&event.token) {
            Ok(Some(key)) => key,
            Ok(None) => return None,
            Err(_) => return Some(event),
        };
        if permit.send(()).is_err() {
            return store.put(entry).ok().map(|()| event);
        }
        drop(state);
        if let Some(runtime) = self.runtime.borrow().as_ref() {
            let _ = runtime.center.remove(&key);
        }
        None
    }
}
