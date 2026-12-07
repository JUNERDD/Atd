#[path = "snapshot_element.rs"]
mod snapshot_element;
#[path = "snapshot_runtime.rs"]
mod snapshot_runtime;
#[path = "snapshot_scan.rs"]
mod snapshot_scan;
#[path = "snapshot_scope.rs"]
mod snapshot_scope;

use self::{
    snapshot_element::{Descriptors, describe},
    snapshot_scan::{Scan, tree},
};
use super::{Uia, protection::visible_password, unavailable};
use crate::guard::Operation;
use ai_win_driver_kit::{DriverFailure, DriverRefusalCode as Code, DriverSnapshotResult};
use windows::Win32::{Foundation::HWND, System::Variant::VARIANT, UI::Accessibility::*};

impl Uia {
    pub(crate) fn snapshot(
        &mut self,
        operation: &Operation<'_>,
        generation: u64,
        element_limit: i64,
        depth_limit: i64,
    ) -> Result<DriverSnapshotResult, DriverFailure> {
        self.snapshot.clear();
        self.snapshot_focus = None;
        self.snapshot_number = self
            .snapshot_number
            .checked_add(1)
            .ok_or_else(unavailable)?;
        self.snapshot_id = format!("w{generation}s{}", self.snapshot_number);
        let hwnd = operation.target.hwnd;
        let limit = element_limit.clamp(1, 1200) as usize;
        let depth = depth_limit.clamp(0, 32) as usize;
        let descriptors =
            Descriptors::new(self, hwnd, operation.target.wire.pid).map_err(|_| unavailable())?;

        operation.check()?;
        let root = tree(self, hwnd, true).map_err(|_| unavailable())?;
        let mut before = Scan::new(&descriptors, limit, depth, true);
        before.read(operation, root)?;
        if before.candidates.is_empty() {
            return Err(unavailable());
        }

        let admitted = before.scope.confirmed_by(&before.scope);
        let mut staged = Vec::with_capacity(before.candidates.len());
        for (index, candidate) in before.candidates.iter().enumerate() {
            if index.is_multiple_of(32) {
                operation.check()?;
            } else {
                operation.check_lifetime()?;
            }
            staged.push(admitted[candidate.raw].then(|| descriptors.sample(candidate)));
        }

        // Publish no strings, tokens, or parent indices until a fresh raw metadata tree
        // corroborates every edge of their original path. Neither tree collects content.
        operation.check()?;
        let root = tree(self, hwnd, false).map_err(|_| unavailable())?;
        let mut after = Scan::new(&descriptors, limit, depth, false);
        after.read(operation, root)?;
        let confirmed = before.scope.confirmed_by(&after.scope);

        let mut degraded = before.degraded || after.degraded;
        let mut elements = Vec::new();
        let mut observed = Vec::new();
        let mut published = vec![None; staged.len()];
        for (index, (candidate, sample)) in before.candidates.into_iter().zip(staged).enumerate() {
            operation.check_lifetime()?;
            let parent = candidate.parent.and_then(|parent| published[parent]);
            if !confirmed[candidate.raw] || candidate.parent.is_some() && parent.is_none() {
                degraded = true;
                continue;
            }
            let Some(sample) = sample else {
                degraded = true;
                continue;
            };
            match sample.and_then(|sample| describe(&candidate, sample, elements.len(), parent)) {
                Ok(element) => {
                    published[index] = Some(element.index);
                    elements.push(element);
                    observed.push(candidate.element);
                }
                Err(_) => degraded = true,
            }
        }
        operation.check()?;
        if elements.is_empty() {
            return Err(unavailable());
        }
        let mut focused = elements
            .iter()
            .filter(|element| element.focused == Some(true));
        if let Some(element) = focused.next()
            && focused.next().is_none()
        {
            self.snapshot_focus = Some(element.index);
        }
        self.snapshot = observed;
        Ok(DriverSnapshotResult {
            snapshot_id: self.snapshot_id.clone(),
            target: operation.target.wire,
            window_title: elements.first().and_then(|element| element.label.clone()),
            elements,
            truncated: before.truncated || after.truncated,
            degraded_reason: degraded.then(|| "uiaIncomplete".into()),
        })
    }

    pub(crate) fn require_clear_capture(&self, hwnd: HWND) -> Result<(), DriverFailure> {
        self.require_unprotected_focus()?;
        // SAFETY: Query the selected root for presence of the password flag only. No protected
        // content or tree values are inspected. Failure of the provider blocks capture.
        let count = unsafe {
            let root = self
                .automation
                .ElementFromHandle(hwnd)
                .map_err(|_| unavailable())?;
            let condition = self
                .automation
                .CreatePropertyCondition(UIA_IsPasswordPropertyId, &VARIANT::from(true))
                .map_err(|_| unavailable())?;
            root.FindAll(TreeScope_Subtree, &condition)
                .and_then(|elements| elements.Length())
                .map_err(|_| unavailable())?
        };
        if count != 0 || visible_password(hwnd) {
            return Err(DriverFailure::new(
                Code::SecureInput,
                "The selected window contains protected UI",
            ));
        }
        Ok(())
    }
}
