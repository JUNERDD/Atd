use super::ModuleWindows;
use ai_win_core::capabilities::arbiter::DeviceResource;

impl ModuleWindows {
    /// A native prompt pumps STA messages. Keep the shared dialog claim through its return.
    pub(crate) fn tray_dialog<T>(&self, present: impl FnOnce() -> T) -> Result<T, String> {
        let app = self.surfaces_app()?;
        let _dialog = app.host.claim(DeviceResource::Dialog)?;
        Ok(present())
    }
}
