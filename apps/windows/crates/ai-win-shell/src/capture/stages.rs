use super::*;
impl Capture {
    pub(super) fn active(&self, r: &Request) -> bool {
        r.reply.is_active()
            && r.lifetime.load(std::sync::atomic::Ordering::Acquire)
            && self.windows.document(Panel) == Some(r.token)
            && interactive()
            && self.relay.endpoint().as_ref() == Some(&r.endpoint)
    }
    fn edit_stage(
        &self,
        token: DocumentToken,
        pixels: texture::Pixels,
        scrollable: bool,
    ) -> Result<Stage, String> {
        if self.windows.document(Panel) != Some(token) || !interactive() {
            return Err("The editing document is unavailable.".into());
        }
        editor::Editor::open(
            self.windows.owner(Panel)?.hwnd,
            pixels,
            self.windows.locale(),
            scrollable,
        )
        .map(Stage::Editing)
    }

    fn frozen_picker(
        &self,
        pixels: texture::Pixels,
        bounds: Option<Vec<picker::elements::Bounds>>,
    ) -> Result<Stage, String> {
        let owner = self.windows.owner(Panel)?.hwnd;
        let locale = self.windows.locale();
        let Some(bounds) = bounds else {
            return picker::RegionPick::open(owner, pixels, locale).map(Stage::Region);
        };
        let source = (pixels.width, pixels.height);
        let targets = bounds
            .into_iter()
            .map(|bounds| picker::Area {
                source,
                left: bounds.left,
                top: bounds.top,
                right: bounds.right,
                bottom: bounds.bottom,
            })
            .collect();
        picker::RegionPick::with_targets(owner, pixels, locale, targets).map(Stage::Region)
    }

    pub(super) fn advance(&self, mut r: Request) {
        if !self.active(&r)
            || Instant::now() > r.deadline
            || r.verified.as_ref().is_some_and(|source| {
                if matches!(r.stage, Stage::VerifyControls { .. }) {
                    !source.window_current()
                } else {
                    !source.current()
                }
            })
        {
            self.close_text(&mut r);
            r.stage.cancel();
            r.reply.complete(Ok(cancelled()));
            return;
        }
        let step = match &mut r.stage {
            Stage::BeginChoosing => match picker::start::Choice::open(&self.windows, r.token) {
                Ok(choice) => Ok(Some(Stage::SourceChoice(choice))),
                Err(error) => {
                    r.reply.complete(Err(error));
                    return;
                }
            },
            Stage::SourceChoice(choice) => match choice.poll() {
                Ok(picker::start::Outcome::Waiting) => Ok(None),
                Ok(picker::start::Outcome::Cancel) => Err(windows::core::Error::from(E_ABORT)),
                Ok(picker::start::Outcome::System) => Ok(Some(Stage::SystemPicker)),
                Ok(picker::start::Outcome::Controls(source)) => {
                    if !source.current() {
                        Err(windows::core::Error::from(E_ABORT))
                    } else {
                        let frame = Freeze::start(source.item.clone(), None);
                        r.verified = Some(source);
                        r.can_scroll = false;
                        frame.map(|frame| Some(Stage::Frame(frame)))
                    }
                }
                Err(error) => {
                    r.reply.complete(Err(error));
                    return;
                }
            },
            Stage::SystemPicker => {
                // The shell temporarily lowers the Panel during bridge dispatch. Acquire our
                // independent guard on the next STA tick, after that synchronous guard ends.
                let choosing = self.windows.picker_order(r.token).and_then(|order| {
                    let hwnd = self.windows.owner(Panel)?.hwnd;
                    picker::choose(hwnd)
                        .map(|op| Stage::Choosing(op, order))
                        .map_err(|e| e.to_string())
                });
                match choosing {
                    Ok(stage) => Ok(Some(stage)),
                    Err(e) => {
                        r.reply.complete(Err(e));
                        return;
                    }
                }
            }
            Stage::Choosing(op, _order) => match op.Status() {
                Ok(AsyncStatus::Started) => Ok(None),
                Ok(AsyncStatus::Canceled) => Err(windows::core::Error::from(E_ABORT)),
                Ok(_) => match op.GetResults() {
                    Ok(item) if r.record => {
                        self.recorder
                            .begin(&self.windows, r.token, item, r.lease, r.reply);
                        return;
                    }
                    Ok(item) => {
                        if r.can_scroll {
                            r.source = Some(item.clone())
                        }
                        if let Some(access) = display_freeze::border_choice() {
                            Ok(Some(Stage::Border(item, access)))
                        } else {
                            Freeze::start(item, None).map(|f| Some(Stage::Frame(f)))
                        }
                    }
                    Err(e) if e.code() == E_POINTER => Err(windows::core::Error::from(E_ABORT)),
                    Err(e) => Err(e),
                },
                Err(e) => Err(e),
            },
            Stage::Border(item, op) => match op.Status() {
                Ok(AsyncStatus::Started) => Ok(None),
                _ => {
                    Freeze::start(item.clone(), op.GetResults().ok()).map(|f| Some(Stage::Frame(f)))
                }
            },
            Stage::Frame(f) => match f.frame() {
                Ok(Some(pixels)) => {
                    if let Some(source) = r.verified.as_ref() {
                        match source.recheck(pixels.width, pixels.height) {
                            Ok(pending) => Ok(Some(Stage::VerifyControls {
                                pixels: Some(pixels),
                                pending,
                            })),
                            Err(_) => Err(windows::core::Error::from(E_ABORT)),
                        }
                    } else {
                        match self.frozen_picker(pixels, None) {
                            Ok(stage) => Ok(Some(stage)),
                            Err(error) => {
                                r.reply.complete(Err(error));
                                return;
                            }
                        }
                    }
                }
                Ok(None) => Ok(None),
                Err(e) => Err(e),
            },
            Stage::VerifyControls { pixels, pending } => match pending.poll() {
                Ok(None) => Ok(None),
                Ok(Some(bounds)) if r.verified.as_ref().is_some_and(|source| source.current()) => {
                    let Some(pixels) = pixels.take() else {
                        r.reply.complete(Ok(cancelled()));
                        return;
                    };
                    match self.frozen_picker(pixels, Some(bounds)) {
                        Ok(stage) => Ok(Some(stage)),
                        Err(error) => {
                            r.reply.complete(Err(error));
                            return;
                        }
                    }
                }
                Ok(Some(_)) | Err(_) => Err(windows::core::Error::from(E_ABORT)),
            },
            Stage::Region(region) => match region.poll() {
                Ok(Some((pixels, area))) => {
                    r.crop = Some(area);
                    r.verified = None;
                    match self.edit_stage(r.token, pixels, r.can_scroll) {
                        Ok(stage) => Ok(Some(stage)),
                        Err(e) => {
                            r.reply.complete(Err(e));
                            return;
                        }
                    }
                }
                Ok(None) => Ok(None),
                Err(e) if e == "CANCELLED" => Err(windows::core::Error::from(E_ABORT)),
                Err(e) => {
                    r.reply.complete(Err(e));
                    return;
                }
            },
            Stage::Cached(history) => {
                let editor = history
                    .take()
                    .ok_or("The editable screenshot is unavailable.")
                    .map_err(str::to_owned)
                    .and_then(|history| {
                        editor::Editor::open_with_history(
                            self.windows.owner(Panel)?.hwnd,
                            history,
                            self.windows.locale(),
                            false,
                        )
                    });
                match editor {
                    Ok(editor) => Ok(Some(Stage::Editing(editor))),
                    Err(error) => {
                        r.reply.complete(Err(error));
                        return;
                    }
                }
            }
            Stage::Saving(save) => match save.poll() {
                Ok(Some(file)) => {
                    let saved_at = save.captured_at.clone();
                    self.finish_save(r, file, saved_at);
                    return;
                }
                Ok(None) => Ok(None),
                Err(error) => {
                    r.reply.complete(Err(error));
                    return;
                }
            },
            Stage::Loading(load) => match load.poll().and_then(|p| {
                p.map(|pixels| self.edit_stage(r.token, pixels, false))
                    .transpose()
            }) {
                Ok(stage) => Ok(stage),
                Err(e) => {
                    r.reply.complete(Err(e));
                    return;
                }
            },
            Stage::Scrolling(view) => match view.poll() {
                Ok(scroll::Outcome::Waiting) => Ok(None),
                Ok(scroll::Outcome::Cancel) => Err(windows::core::Error::from(E_ABORT)),
                Ok(scroll::Outcome::Image(pixels)) => match self.edit_stage(r.token, pixels, false)
                {
                    Ok(stage) => Ok(Some(stage)),
                    Err(e) => {
                        r.reply.complete(Err(e));
                        return;
                    }
                },
                Err(e) => {
                    r.reply.complete(Err(e));
                    return;
                }
            },
            Stage::Encoding(encoding) => match encoding.try_recv() {
                Ok(Ok(file)) => {
                    match self
                        .windows
                        .import_long_screenshot(r.token, &r.endpoint, file)
                    {
                        Ok(receipt) => Ok(Some(Stage::LongImport(receipt))),
                        Err(error) => {
                            r.reply.complete(Err(error));
                            return;
                        }
                    }
                }
                Ok(Err(e)) => {
                    r.reply.complete(Err(e));
                    return;
                }
                Err(std::sync::mpsc::TryRecvError::Disconnected) => {
                    r.reply.complete(Err("Image encoder stopped.".into()));
                    return;
                }
                Err(std::sync::mpsc::TryRecvError::Empty) => Ok(None),
            },
            Stage::LongImport(receipt) => match receipt.try_recv() {
                Ok(id) => {
                    if let Some(history) = r.history.take() {
                        self.edit_cache
                            .borrow_mut()
                            .remember(r.token, &r.endpoint, &id, history);
                    }
                    r.reply
                        .complete(Ok(json!({"ok":false,"reason":"longScreenshot"})));
                    return;
                }
                Err(std::sync::mpsc::TryRecvError::Disconnected) => {
                    r.reply
                        .complete(Err("The long screenshot could not be imported.".into()));
                    return;
                }
                Err(std::sync::mpsc::TryRecvError::Empty) => Ok(None),
            },
            Stage::Editing(_) => {
                self.advance_editor(r);
                return;
            }
        };
        if !matches!(step, Ok(None)) {
            self.close_text(&mut r);
        }
        match step {
            Ok(next) => {
                if let Some(stage) = next {
                    r.deadline = Instant::now()
                        + if matches!(stage, Stage::Frame(_) | Stage::VerifyControls { .. }) {
                            Duration::from_secs(3)
                        } else if matches!(stage, Stage::Editing(_) | Stage::Scrolling(_)) {
                            Duration::from_secs(1800)
                        } else {
                            Duration::from_secs(120)
                        };
                    r.stage = stage;
                }
                self.request.replace(Some(r));
            }
            Err(e) if e.code() == E_ACCESSDENIED => r.reply.complete(Ok(refused())),
            Err(e) if e.code() == E_ABORT => r.reply.complete(Ok(cancelled())),
            Err(e) => r
                .reply
                .complete(Err(format!("Windows could not capture this source: {e}"))),
        }
    }
}
