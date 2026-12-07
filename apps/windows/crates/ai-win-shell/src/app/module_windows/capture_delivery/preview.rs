use super::*;

pub(super) struct Source {
    batch: Value,
    file: Value,
    frames: Arc<Vec<TempPath>>,
}

impl Source {
    pub(super) fn new(batch: Value, file: Value, frames: Vec<TempPath>) -> Self {
        Self {
            batch,
            file,
            frames: Arc::new(frames),
        }
    }
}

impl Delivery {
    pub(super) fn present_imported(&mut self, app: &App, windows: &ModuleWindows) -> Next {
        if !self.authorized(app) {
            return Next::expired();
        }
        let Some(source) = &self.preview else {
            return self.prompt(windows, Issue::Preview);
        };
        let card = Media::link(&self.file, self.kind).and_then(|media| {
            let attachment = ResultAttachment::new(self.binding.clone(), source.batch.clone())?;
            if !self.authorized(app) {
                return Err("Capture delivery expired.".into());
            }
            media.show_imported(
                windows,
                self.binding.token,
                &self.binding.endpoint,
                source.file.clone(),
                attachment,
                source.frames.clone(),
            )
        });
        match card {
            Ok(first) => Next::Continue(Phase::Presenting(first, source.file.clone())),
            Err(_) => self.prompt(windows, Issue::Preview),
        }
    }
}
