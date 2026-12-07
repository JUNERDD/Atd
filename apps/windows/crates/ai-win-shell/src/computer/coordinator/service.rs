use super::*;

impl Worker {
    pub(super) fn event(&mut self, event: ComputerEvent, owner: HWND, serial: u64) {
        match event {
            ComputerEvent::Request(r) => self.execute(r, owner, serial),
            ComputerEvent::Disconnected { .. } | ComputerEvent::Connected { .. } => {
                self.clear();
                self.epoch.clear();
            }
            ComputerEvent::Cancelled { cancel, .. } => {
                self.handles
                    .chrome
                    .cancel(&cancel.run_id, cancel.operation_id.as_deref());
                if cancel.operation_id.is_none() {
                    self.revoked.insert(cancel.run_id.clone());
                    self.browser_deadlines.remove(&cancel.run_id);
                    if let Some(browser) = &self.handles.browser {
                        browser.cancel(&cancel.run_id);
                    }
                    self.targets.retain(|_, t| t.run != cancel.run_id);
                    self.browsers
                        .retain(|_, v| v.preview["runId"] != cancel.run_id);
                    if self.sharing.run == cancel.run_id {
                        self.sharing.clear()
                    }
                }
            }
        }
        self.publish()
    }
    fn execute(&mut self, request: ComputerRequest, owner: HWND, serial: u64) {
        let Some(request) = request.reject_if_cancelled() else {
            return;
        };
        let parsed = match policy::parse(
            request.frame().raw_request(),
            &self.journal.host,
            self.journal.generation,
        ) {
            Ok(r) => r,
            Err(e) => {
                request.complete(Err(e));
                return;
            }
        };
        if !self.epoch.is_empty() && self.epoch != parsed.epoch {
            self.clear();
        }
        self.epoch = parsed.epoch;
        let cancelled = request.cancellation().clone();
        let closed = self.closed.clone();
        let version = self.serial.clone();
        let run_deadline = if matches!(parsed.op["kind"].as_str(), Some("release" | "status")) {
            None
        } else {
            self.browser_deadlines
                .get(request.frame().run_id())
                .copied()
        };
        let end = parsed.end;
        let stop = move || {
            run_deadline.is_some_and(|at| Instant::now() >= at)
                || cancelled.reason().is_some()
                || version.load(Ordering::Acquire) != serial
                || closed.load(Ordering::Acquire)
                || Instant::now() >= end
        };
        let mut scopes = visual_delivery::Sources::new();
        let result = if stop() {
            Err(error("cancelled", "The request is no longer active."))
        } else if self.revoked.contains(request.frame().run_id())
            && !matches!(parsed.op["kind"].as_str(), Some("status" | "release"))
        {
            Err(error(
                "cancelled",
                "The person stopped this computer session.",
            ))
        } else {
            scopes = self.request_sources(&parsed.op, &parsed.env);
            self.dispatch(&parsed.op, &parsed.env, owner, &stop, &request, &mut scopes)
        };
        let kind = parsed.op["kind"].as_str();
        let target = &parsed.op["targetRef"];
        let scoped_observe =
            kind == Some("observe") && matches!(target["engine"].as_str(), Some("atd" | "chrome"));
        let observation = scoped_observe
            || kind == Some("screenContext")
            || (kind == Some("screenShare") && parsed.op["mode"] == "read");
        if observation && let Ok(mut reply) = result {
            let guards = if scoped_observe {
                let id = target["id"].as_str().unwrap_or_default();
                let scope = scopes.remove(id);
                let proof = if target["engine"] == "chrome" {
                    let chrome = &self.handles.chrome;
                    self.browsers.get_mut(id).and_then(|b| {
                        let proof = b.frame_guard(&reply, scope.as_ref(), |env, reference| {
                            chrome.preview_guard(env, reference)
                        })?;
                        b.cache_frame(
                            b.image(
                                &reply,
                                |data| super::super::imaging::preview_jpeg(data).ok(),
                                now_rfc3339,
                            ),
                            Some(proof.clone()),
                            stop.clone(),
                        );
                        Some(proof)
                    })
                } else {
                    scope
                };
                vec![proof.unwrap_or_else(|| Arc::new(|| false))]
            } else if let Some(frames) = reply.get_mut("sources").and_then(Value::as_array_mut) {
                self.sharing.validate_delivery(frames);
                let proofs = self.frame_proofs(frames, &scopes);
                if kind == Some("screenContext") {
                    for frame in frames.iter() {
                        let Some(id) = frame["sourceId"].as_str() else {
                            continue;
                        };
                        if let Some(browser) = self
                            .browsers
                            .get_mut(id)
                            .filter(|b| b.owns_envelope(&parsed.env))
                        {
                            let image = (frame["state"] == "frame").then(|| frame.clone());
                            browser.cache_frame(image, proofs.get(id).cloned(), stop.clone());
                        }
                    }
                }
                proofs.into_values().collect()
            } else {
                Vec::new()
            };
            let current = Arc::new(move || !stop() && guards.iter().all(|valid| valid()));
            request.complete_observation(reply, current);
            return;
        }
        if stop() && parsed.op["kind"] != "act" {
            request.complete(Err(error("cancelled", "The computer request ended.")));
        } else {
            request.complete(result);
        }
    }
}
