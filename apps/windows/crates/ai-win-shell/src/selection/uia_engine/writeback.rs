use super::{Engine, Failure, Recorded, Request, focused, reject_non_edit_et, selection};
use crate::capabilities::surfaces::selection::write_target::{Check, Mode, PressField, Progress};
use std::sync::Arc;

impl Engine {
    pub(in crate::capabilities::surfaces::selection) fn prepare_write(
        &mut self,
        request: &Request,
        token: &str,
        mode: Mode,
        focused: bool,
    ) -> Result<(), Failure> {
        let record = self.write.as_mut().ok_or(Failure::TargetChanged)?;
        record.prepare(&self.automation, request, token, mode, focused)
    }

    pub(in crate::capabilities::surfaces::selection) fn prepare_focused_write(
        &mut self,
        request: &Request,
        mode: Mode,
        press: Arc<PressField>,
    ) -> Result<String, Failure> {
        self.write = None;
        press.live()?;
        let element = focused(&self.automation, request)?;
        reject_non_edit_et(&self.automation, request, &element)?;
        let ranges = selection(&element, request)?;
        let mut record = Recorded::capture(&self.automation, request, &element, &ranges)?;
        record.bind_press(request, press)?;
        let token = record.offer.id.clone();
        record.prepare(&self.automation, request, &token, mode, true)?;
        self.write = Some(record);
        Ok(token)
    }

    pub(in crate::capabilities::surfaces::selection) fn revalidate_write(
        &mut self,
        request: &Request,
        token: &str,
        check: Check,
    ) -> Result<Progress, Failure> {
        let record = self.write.as_mut().ok_or(Failure::TargetChanged)?;
        record.revalidate(&self.automation, request, token, check)
    }
}
