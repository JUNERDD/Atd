use super::{Board, Data, Locale, ModuleWindows, factory::CLASS, recovery};
use crate::lifecycle::explorer_sparse::board_provider_declared;
use ai_win_core::bridge::generated::widgets::WidgetInstance;
use std::{path::PathBuf, sync::Arc, time::Instant};
use windows::{
    ApplicationModel::Package,
    Win32::{
        Foundation::{APPMODEL_ERROR_NO_PACKAGE, ERROR_INSUFFICIENT_BUFFER},
        Storage::Packaging::Appx::GetCurrentPackageFullName,
    },
};

pub struct BoardHost {
    expected: Option<bool>,
    manifest_due: Instant,
    board: Option<Board>,
    due: Instant,
    wake: Arc<dyn Fn() + Send + Sync>,
}

impl BoardHost {
    pub fn new(wake: Arc<dyn Fn() + Send + Sync>) -> Self {
        Self {
            expected: None,
            manifest_due: Instant::now(),
            board: None,
            due: Instant::now(),
            wake,
        }
    }

    pub fn tick(&mut self, data: Option<&Data>, windows: &ModuleWindows, locale: Locale) {
        let now = Instant::now();
        if self.expected.is_none() && now >= self.manifest_due {
            self.expected = packaged_provider()
                .inspect_err(|error| {
                    eprintln!("Atd Widgets Board package discovery: {error}");
                })
                .ok();
            self.manifest_due = now + recovery::RETRY;
            if self.expected == Some(false) {
                self.board.take();
            }
        }
        if self.expected == Some(true) && self.board.is_none() && now >= self.due {
            self.board = Board::probe(self.wake.clone()).ok();
            self.due = now + recovery::RETRY;
        }
        if let Some(board) = &mut self.board {
            board.tick(data, windows, locale);
        }
    }

    pub fn recheck(&mut self) {
        self.expected = None;
        self.manifest_due = Instant::now();
        self.due = Instant::now();
        if let Some(board) = &mut self.board {
            board.recheck();
        }
    }

    pub fn close(&mut self) {
        self.board.take();
    }

    pub fn can_report(&self) -> bool {
        recovery::can_report(self.expected, self.board.as_ref().is_some_and(Board::known))
    }

    pub fn instances(&self) -> impl Iterator<Item = WidgetInstance> + '_ {
        self.board.iter().flat_map(Board::instances)
    }
}

fn packaged_provider() -> Result<bool, String> {
    let mut length = 0;
    // SAFETY: A null buffer requests the exact length or an authoritative no-package error.
    match unsafe { GetCurrentPackageFullName(&mut length, None) } {
        APPMODEL_ERROR_NO_PACKAGE => return Ok(false),
        ERROR_INSUFFICIENT_BUFFER => {}
        other => {
            return Err(format!(
                "Cannot determine the shell package identity: {other:?}"
            ));
        }
    }
    let package = Package::Current().map_err(|e| e.to_string())?;
    let id = package.Id().map_err(|e| e.to_string())?;
    let name = id.Name().map_err(|e| e.to_string())?.to_string_lossy();
    let publisher = id.Publisher().map_err(|e| e.to_string())?.to_string_lossy();
    if Some(name.as_str()) != option_env!("ATD_WINDOWS_PACKAGE_NAME")
        || Some(publisher.as_str()) != option_env!("ATD_WINDOWS_PACKAGE_PUBLISHER")
    {
        return Ok(false);
    }
    let root = PathBuf::from(
        package
            .InstalledPath()
            .map_err(|e| e.to_string())?
            .to_os_string(),
    );
    board_provider_declared(&root, CLASS)
}
