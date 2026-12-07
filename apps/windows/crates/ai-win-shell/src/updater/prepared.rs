use super::handoff;
use std::{fs::File, path::PathBuf};
pub struct Prepared {
    pub(super) version: String,
    pub(super) leaf: String,
    pub(super) root: PathBuf,
    pub(super) package: PathBuf,
    pub(super) tool: PathBuf,
    pub(super) handles: Vec<File>,
}
impl Prepared {
    pub fn start(self, restart: bool) -> Result<Option<PathBuf>, String> {
        // Match Velopack 1.2.161 UpdateManager's wait_exit_then_apply_updates. Its generic
        // process API cannot pass a Windows handle allowlist to the consumer.
        let pid = std::process::id().to_string();
        let mut args = vec![
            "apply".as_ref(),
            "--package".as_ref(),
            self.package.as_os_str(),
            "--waitPid".as_ref(),
            pid.as_ref(),
            "--root".as_ref(),
            self.root.as_os_str(),
            "--packageDir".as_ref(),
            self.package
                .parent()
                .ok_or("Missing package directory.")?
                .as_os_str(),
        ];
        if !restart {
            args.push("--norestart".as_ref());
        }
        let gate = atd_install::transition::begin()?;
        atd_install::install_owner::check(true)?;
        if restart {
            handoff::spawn(&self.tool, &args, &self.handles, &gate).map_err(|e| e.to_string())?;
            return Ok(None);
        }
        let package = self
            .handles
            .last()
            .ok_or("Missing verified package handle.")?;
        let observer = super::observing::Observer::prepare(package, &self.leaf)?;
        handoff::observed(&self.tool, &args, &self.handles, &gate, |sdk, job| {
            observer.start(&self.version, sdk, job)
        })
        .map_err(|e| e.to_string())?;
        Ok(Some(observer.finish()))
    }
}
