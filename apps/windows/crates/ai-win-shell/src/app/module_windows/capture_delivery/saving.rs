use super::{
    Delivery, DeliveryOutcome, Destination, Issue, ModuleWindows, Next, Phase,
    file::{self, Failure, Staged},
    model::Action,
    native,
    view::{self, Input},
};
use crate::app::app_loop::App;
use std::{
    cell::RefCell,
    path::PathBuf,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
        mpsc::{self, Receiver, TryRecvError},
    },
};

pub(super) struct Copy {
    task: Arc<AtomicBool>,
    previous: Issue,
    reply: Receiver<Result<Staged, Failure>>,
}

impl Copy {
    fn result(&self) -> Option<Result<Staged, Failure>> {
        match self.reply.try_recv() {
            Ok(result) => Some(result),
            Err(TryRecvError::Disconnected) => Some(Err(Failure::Io)),
            Err(TryRecvError::Empty) => None,
        }
    }
}

impl Drop for Copy {
    fn drop(&mut self) {
        self.task.store(false, Ordering::Release);
    }
}

impl Delivery {
    pub(super) fn configured_name(&self) -> String {
        let stem = if self.kind.image() {
            "Screenshot"
        } else {
            "Recording"
        };
        dated_name(stem, self.extension(), time::OffsetDateTime::now_utc())
    }

    pub(super) fn choose_path(
        &mut self,
        app: &App,
        windows: &ModuleWindows,
        previous: Issue,
    ) -> Next {
        if !self.authorized(app) {
            return Next::expired();
        }
        let Ok(owner) = windows.owner(self.binding.token.surface()) else {
            return Next::expired();
        };
        let selected =
            native::save::choose(owner.hwnd, self.default_name(), self.extension(), &|| {
                !self.authorized(app)
            });
        if !self.authorized(app) {
            return Next::expired();
        }
        match selected {
            Ok(Some(path)) => self.prepare_save(app, windows, path, previous),
            Ok(None) if self.explicit_result_save() => Next::Finish(Ok(DeliveryOutcome::Discarded)),
            Ok(None) => self.prompt(windows, previous),
            Err(_) => self.save_failed(windows, Failure::Destination, previous),
        }
    }

    pub(super) fn prepare_save(
        &mut self,
        app: &App,
        windows: &ModuleWindows,
        path: PathBuf,
        previous: Issue,
    ) -> Next {
        let lease = match file::CopySlot::take() {
            Ok(lease) => lease,
            Err(failure) => return self.save_failed(windows, failure, previous),
        };
        let (answer, reply) = mpsc::sync_channel(1);
        let path_source = self.file.clone();
        let source = match &self.destination {
            Destination::SaveFromResult { source, .. } => match source.try_clone() {
                Ok(source) => Some(source),
                Err(_) => return self.save_failed(windows, Failure::Io, previous),
            },
            _ => None,
        };
        let binding = self.binding.clone();
        let live = self.live.clone();
        let task = Arc::new(AtomicBool::new(true));
        let worker = task.clone();
        let ext = self.extension();
        let wake = app.wake.clone();
        self.binding.relay.spawn_blocking(move || {
            let active = || {
                worker.load(Ordering::Acquire)
                    && live.load(Ordering::Acquire)
                    && binding.active()
                    && ModuleWindows::capture_desktop_active()
            };
            let staged = if active() {
                source
                    .map_or_else(|| file::open_source(&path_source), Ok)
                    .and_then(|source| file::prepare_copy(source, &path, ext, active))
            } else {
                Err(Failure::Cancelled)
            };
            drop(lease);
            if answer.send(staged).is_ok() {
                wake();
            }
        });
        if !self.explicit_result_save() {
            self.view.show(windows, self.binding.token, Issue::Saving);
            self.view.cancel_copy(Arc::downgrade(&task));
        }
        Next::Continue(Phase::Saving(Copy {
            task,
            reply,
            previous,
        }))
    }

    pub(super) fn advance_save(&mut self, app: &App, windows: &ModuleWindows, copy: Copy) -> Next {
        let visible = !self.explicit_result_save();
        let input = if visible {
            self.view.input(Issue::Saving)
        } else {
            Input::Waiting
        };
        let previous = copy.previous;
        if matches!(input, Input::Action(Action::Cancel)) || !copy.task.load(Ordering::Acquire) {
            drop(copy);
            return self.prompt(windows, Issue::Cancelled(previous.retry_import()));
        }
        if let Some(result) = copy.result() {
            return self.finish_save(app, windows, result, previous);
        }
        if matches!(input, Input::Native) {
            let result = RefCell::new(None);
            let stop = || {
                if result.borrow().is_none() {
                    result.replace(copy.result());
                }
                result.borrow().is_some()
            };
            match self.native_choice(app, windows, Issue::Saving, &stop) {
                Ok(Some(Action::Cancel)) => {
                    drop(copy);
                    self.prompt(windows, Issue::Cancelled(previous.retry_import()))
                }
                Ok(_) => match result.into_inner() {
                    Some(result) => self.finish_save(app, windows, result, previous),
                    None => Next::expired(),
                },
                Err(error) => Next::Finish(Err(error)),
            }
        } else {
            Next::Continue(Phase::Saving(copy))
        }
    }

    fn finish_save(
        &mut self,
        app: &App,
        windows: &ModuleWindows,
        result: Result<Staged, Failure>,
        previous: Issue,
    ) -> Next {
        if !self.authorized(app) {
            return Next::expired();
        }
        match result.and_then(|file| file.commit(|| self.authorized(app))) {
            Ok(_) => Next::Finish(Ok(DeliveryOutcome::Saved)),
            Err(failure) => self.save_failed(windows, failure, previous),
        }
    }

    fn save_failed(&mut self, windows: &ModuleWindows, failure: Failure, previous: Issue) -> Next {
        if self.explicit_result_save() {
            Next::Finish(Err(view::save_error(windows.locale(), failure).into()))
        } else {
            self.prompt(windows, Issue::Save(failure, previous.retry_import()))
        }
    }
}

fn dated_name(stem: &str, extension: &str, utc: time::OffsetDateTime) -> String {
    format!(
        "{stem}-{:04}{:02}{:02}-{:02}{:02}{:02}.{:03}Z.{extension}",
        utc.year(),
        u8::from(utc.month()),
        utc.day(),
        utc.hour(),
        utc.minute(),
        utc.second(),
        utc.millisecond(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn configured_capture_names_sort_by_utc_time() {
        let base = time::Date::from_calendar_date(2026, time::Month::December, 7)
            .unwrap()
            .with_hms(9, 0, 0)
            .unwrap()
            .assume_utc();
        let earlier = dated_name("Screenshot", "png", base);
        let later = dated_name("Screenshot", "png", base + time::Duration::milliseconds(2));
        assert_eq!(earlier, "Screenshot-20261207-090000.000Z.png");
        assert_eq!(later, "Screenshot-20261207-090000.002Z.png");
        assert!(earlier < later);
        assert_eq!(
            dated_name("Recording", "mp4", base),
            "Recording-20261207-090000.000Z.mp4"
        );
    }
}
