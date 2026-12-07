use super::*;

impl Worker {
    pub(super) fn dispatch(
        &mut self,
        op: &Value,
        env: &Envelope,
        owner: HWND,
        stop: &dyn Fn() -> bool,
        request: &ComputerRequest,
        scopes: &mut visual_delivery::Sources,
    ) -> Reply {
        let kind = op["kind"].as_str().unwrap_or("");
        if kind == "status" {
            return Ok(self.journal.status(&op["actionIds"]));
        }
        if !self.sharing.run.is_empty() && self.sharing.run != env.run_id
            || self.targets.values().any(|t| t.run != env.run_id)
            || self
                .browsers
                .values()
                .any(|t| t.preview["runId"] != env.run_id)
        {
            return Err(error("busy", "Another attended run owns the computer."));
        }
        if kind == "screenContext" {
            return self.context(op, env, stop, scopes);
        }
        if kind == "screenShare" {
            let reply = self.sharing.handle(op, env, stop);
            if let Ok(ref v) = reply
                && let Some(frames) = v["sources"].as_array()
                && let Ok(mut b) = self.board.lock()
            {
                if frames.iter().any(|s| s["reason"] == "locked") {
                    b.suspend(super::super::monitor::PreviewStatus::Locked);
                } else if frames.iter().any(|s| s["reason"] == "permission") {
                    b.suspend(super::super::monitor::PreviewStatus::Permission);
                }
            }
            return reply;
        }
        if kind != "release" && !desktop::interactive() {
            return Err(error("locked", "Unlock Windows before continuing."));
        }
        if kind == "targets" {
            let mut refs = Vec::new();
            let mut unavailable = Vec::new();
            let bindings = op["bindings"]
                .as_array()
                .filter(|a| a.len() <= 8)
                .ok_or_else(|| error("unsupported", "Invalid binding list."))?;
            for b in bindings {
                if stop() {
                    return Err(error("cancelled", "Target resolution stopped."));
                }
                if b["kind"] == "native" {
                    match (Admission {
                        generation: self.journal.generation,
                        owner,
                        env,
                        devices: &self.devices,
                        stop,
                    })
                    .target(&mut self.targets, b)
                    {
                        Ok(r) => refs.push(r),
                        Err(e) => unavailable.push(json!({"bindingId":b["bindingId"],"error":e})),
                    }
                } else {
                    let single = json!({"kind":"targets","bindings":[b]});
                    let result = self.external(&single, env, stop).unwrap_or_else(|| {
                        Err(error("targetUnavailable", "The browser is unavailable."))
                    });
                    match result {
                        Ok(v) => {
                            for r in v["refs"].as_array().into_iter().flatten() {
                                if let Some(id) = r["id"].as_str() {
                                    let run = env.run_id.as_str();
                                    let deadline =
                                        *self.browser_deadlines.entry(run.into()).or_insert_with(
                                            || Instant::now() + Duration::from_secs(600),
                                        );
                                    self.browsers.retain(|old_id, old| {
                                        old_id == id
                                            || !old.owns_envelope(env)
                                            || old.reference["engine"] != r["engine"]
                                            || old.reference["bindingId"] != r["bindingId"]
                                    });
                                    if self.browsers.len() >= 8 && !self.browsers.contains_key(id) {
                                        return Err(error(
                                            "busy",
                                            "This run already has eight browser targets.",
                                        ));
                                    }
                                    let source = context::BrowserSource {
                                        preview: json!({"sourceId":id,"kind":"browser","taskId":env.task_id,"runId":env.run_id,"label":b["label"]}),
                                        reference: r.clone(),
                                        observed: false,
                                        expires: deadline,
                                        last_frame: None,
                                    };
                                    self.browsers.entry(id.into()).or_insert(source);
                                    refs.push(r.clone())
                                }
                            }
                            unavailable
                                .extend(v["unavailable"].as_array().into_iter().flatten().cloned());
                        }
                        Err(e) => unavailable.push(json!({"bindingId":b["bindingId"],"error":e})),
                    }
                }
            }
            return Ok(json!({"kind":"targets","refs":refs,"unavailable":unavailable}));
        }
        if kind == "act" {
            if !self
                .board
                .lock()
                .is_ok_and(|b| b.visible && b.task == env.task_id)
            {
                return Err(error("busy", "The task monitor is not ready."));
            }
            let a = &op["action"];
            if let Some(old) = self.journal.begin(a, env)? {
                return Ok(old);
            }
            let id = a["targetRefId"].as_str().unwrap_or("");
            let result = if let Some(t) = self
                .targets
                .get_mut(id)
                .filter(|t| t.run == env.run_id && t.task == env.task_id && t.live())
            {
                t.touch();
                actions::act(
                    t,
                    a,
                    env,
                    &self.devices,
                    stop,
                    &progress::Progress {
                        request,
                        board: &self.board,
                        wake: &*self.wake,
                        env,
                        action: a,
                        generation: self.journal.generation,
                    },
                )
            } else if let Some(b) = self.browsers.get(id).filter(|b| b.owns_envelope(env)) {
                let expired = || stop() || Instant::now() >= b.expires;
                self.external(op, env, &expired)
                    .unwrap_or_else(|| Err(error("targetChanged", "Unknown target.")))
            } else {
                Err(error("targetChanged", "Select this target first."))
            };

            return self.journal.finish(a, result);
        }
        if matches!(kind, "observe" | "release") && op["targetRef"]["engine"] != "atd" {
            let reference = &op["targetRef"];
            let id = reference["id"].as_str().unwrap_or("");
            let b = self
                .browsers
                .get(id)
                .filter(|b| b.owns_envelope(env) && b.reference == *reference)
                .ok_or_else(|| error("targetChanged", "Select this browser page first."))?;
            let expires = b.expires;
            let ended = || stop() || (kind != "release" && Instant::now() >= expires);
            if ended() {
                return Err(error("cancelled", "Browser authorization ended."));
            }
            let result = self
                .external(op, env, &ended)
                .unwrap_or_else(|| Err(error("targetChanged", "The browser page is unavailable.")));
            if ended() {
                return Err(error(
                    "cancelled",
                    "The browser grant expired during the operation.",
                ));
            }
            if kind == "release" && result.is_ok() {
                self.browsers.remove(id);
            } else if let Some(b) = self.browsers.get_mut(id) {
                b.observed = result.is_ok();
                b.last_frame = None;
            }
            return result;
        }
        if let Some(result) = self.external(op, env, stop) {
            return result;
        }
        match kind {
            "prepareAccess" if op["target"]["kind"] == "application" => {
                let a = apps::resolve(op["target"]["application"].as_str().unwrap_or(""))?;
                Ok(
                    json!({"kind":"accessCandidate","content":apps::content(&a,&a.name).ok_or_else(||error("targetUnavailable","Open the application first."))?}),
                )
            }
            "openAccess" if op["binding"]["kind"] == "native" => {
                (Admission {
                    generation: self.journal.generation,
                    owner,
                    env,
                    devices: &self.devices,
                    stop,
                })
                .target(&mut self.targets, &op["binding"])?;
                Ok(json!({"kind":"accessOpened","activated":false}))
            }
            "observe" | "release" => {
                let r = &op["targetRef"];
                let id = r["id"].as_str().unwrap_or("");
                let t = self
                    .targets
                    .get_mut(id)
                    .filter(|t| {
                        t.reference == *r
                            && t.task == env.task_id
                            && t.run == env.run_id
                            && t.live()
                    })
                    .ok_or_else(|| error("targetChanged", "Select this window first."))?;
                if kind == "release" {
                    self.targets.remove(id);
                    return Ok(json!({"kind":"released"}));
                }
                t.touch();
                let expires = t.expires;
                let ended = || stop() || Instant::now() >= expires;
                let result = t.observe(op, &self.devices, &ended);
                if ended() {
                    Err(error(
                        "cancelled",
                        "Window authorization ended during observation.",
                    ))
                } else {
                    result
                }
            }
            _ => Err(error(
                "unsupported",
                "The requested computer operation is unavailable.",
            )),
        }
    }
    fn external(&self, op: &Value, env: &Envelope, stop: &dyn Fn() -> bool) -> Option<Reply> {
        self.handles
            .chrome
            .dispatch_request(
                op,
                env,
                self.journal.generation,
                stop,
                self.handles.selected_worker(),
            )
            .or_else(|| {
                browser::dispatch(
                    self.handles.browser.as_deref(),
                    op,
                    env,
                    self.journal.generation,
                    stop,
                )
            })
    }
}
