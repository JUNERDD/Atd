use super::{Board, Data, Locale, ModuleWindows, factory::CLASS};
use crate::widgets::widget_files::read_bytes;
use ai_win_core::bridge::generated::widgets::WidgetInstance;
use std::{
    path::PathBuf,
    sync::Arc,
    time::{Duration, Instant},
};
use windows::ApplicationModel::Package;

pub struct BoardHost {
    expected: bool,
    board: Option<Board>,
    due: Instant,
    wake: Arc<dyn Fn() + Send + Sync>,
}

impl BoardHost {
    pub fn new(wake: Arc<dyn Fn() + Send + Sync>) -> Self {
        Self {
            expected: packaged_provider(),
            board: None,
            due: Instant::now(),
            wake,
        }
    }

    pub fn tick(&mut self, data: Option<&Data>, windows: &ModuleWindows, locale: Locale) {
        if self.expected && self.board.is_none() && Instant::now() >= self.due {
            self.board = Board::probe(self.wake.clone()).ok();
            self.due = Instant::now() + Duration::from_secs(5);
        }
        if let Some(board) = &mut self.board {
            board.tick(data, windows, locale);
        }
    }

    pub fn recheck(&mut self) {
        self.expected = packaged_provider();
        self.due = Instant::now();
        if let Some(board) = &mut self.board {
            board.recheck();
        }
    }

    pub fn close(&mut self) {
        self.board.take();
    }

    pub fn can_report(&self) -> bool {
        !self.expected || self.board.as_ref().is_some_and(Board::known)
    }

    pub fn instances(&self) -> impl Iterator<Item = WidgetInstance> + '_ {
        self.board.iter().flat_map(Board::instances)
    }
}

fn packaged_provider() -> bool {
    (|| {
        let package = Package::Current().ok()?;
        let name = option_env!("ATD_WINDOWS_PACKAGE_NAME")?;
        let publisher = option_env!("ATD_WINDOWS_PACKAGE_PUBLISHER")?;
        let id = package.Id().ok()?;
        if id.Name().ok()? != name || id.Publisher().ok()? != publisher {
            return None;
        }
        let root = PathBuf::from(package.InstalledPath().ok()?.to_os_string());
        let bytes = read_bytes(&root.join("AppxManifest.xml"), 256 * 1024).ok()?;
        let manifest = String::from_utf8_lossy(&bytes).to_ascii_lowercase();
        let class = format!("{CLASS:?}").to_ascii_lowercase();
        Some(manifest.contains("com.microsoft.windows.widgets") && manifest.contains(&class))
    })()
    .unwrap_or(false)
}
