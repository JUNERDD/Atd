use super::Uia;
use crate::guard::Operation;
use ai_win_driver_kit::{DriverFailure, DriverPoint, DriverRefusalCode as Code};
use windows::Win32::{
    Foundation::{POINT, RECT},
    UI::Accessibility::IUIAutomationElement,
};

pub(crate) struct PointerBinding<'a> {
    element: &'a IUIAutomationElement,
    bounds: RECT,
}

impl Uia {
    pub(crate) fn bind_pointer(
        &self,
        point: DriverPoint,
    ) -> Result<PointerBinding<'_>, DriverFailure> {
        // The v2 pointer payload has no locator. Only the exact center value emitted by the
        // shell for one observed element can bind this request to a snapshot identity.
        let mut found = None;
        for element in &self.snapshot {
            // SAFETY: Reads only the geometry cached by the last successful snapshot.
            let Ok(bounds) = (unsafe { element.CachedBoundingRectangle() }) else {
                continue;
            };
            if !is_center(bounds, point) {
                continue;
            }
            if found.is_some() {
                return Err(stale(
                    "The pointer point matches more than one observed element",
                ));
            }
            found = Some(PointerBinding { element, bounds });
        }
        let binding = found
            .ok_or_else(|| stale("The pointer point does not identify an observed element"))?;
        // SAFETY: This is the enabled flag from the same cached observation.
        if !unsafe { binding.element.CachedIsEnabled() }.is_ok_and(|enabled| enabled.as_bool()) {
            return Err(stale("The observed pointer element was not enabled"));
        }
        binding.check_geometry()?;
        Ok(binding)
    }

    pub(crate) fn require_pointer_match(
        &self,
        binding: &PointerBinding<'_>,
        point: POINT,
        operation: &Operation<'_>,
    ) -> Result<(), DriverFailure> {
        // SAFETY: Inspect only the identity of the currently hit UIA element at the bound point.
        let hit = unsafe { self.automation.ElementFromPoint(point) }
            .map_err(|_| stale("The pointer hit could not be verified"))?;
        self.require_target_ancestry(operation, &hit, Code::SecureInput)?;
        binding.check_geometry()?;
        // SAFETY: Read the live hit again after the provider walk and compare its identity to
        // both the observed element and the hit whose ancestors we just verified.
        unsafe {
            let confirmed = self
                .automation
                .ElementFromPoint(point)
                .map_err(|_| stale("The pointer hit could not be confirmed"))?;
            super::require_unprotected(&confirmed)?;
            if !self
                .automation
                .CompareElements(binding.element, &hit)
                .is_ok_and(|same| same.as_bool())
                || !self
                    .automation
                    .CompareElements(&hit, &confirmed)
                    .is_ok_and(|same| same.as_bool())
            {
                return Err(stale(
                    "A different element now occupies the observed pointer point",
                ));
            }
        }
        Ok(())
    }
}

impl PointerBinding<'_> {
    fn check_geometry(&self) -> Result<(), DriverFailure> {
        // SAFETY: Read bounded, non-content metadata from the observed element's current provider.
        let (bounds, enabled) = unsafe {
            (
                self.element.CurrentBoundingRectangle(),
                self.element.CurrentIsEnabled(),
            )
        };
        if bounds.ok() != Some(self.bounds) || !enabled.is_ok_and(|value| value.as_bool()) {
            return Err(stale(
                "The observed pointer element moved, changed size or became unavailable",
            ));
        }
        Ok(())
    }
}

fn is_center(bounds: RECT, point: DriverPoint) -> bool {
    bounds.right > bounds.left
        && bounds.bottom > bounds.top
        && point.x == (f64::from(bounds.left) + f64::from(bounds.right)) / 2.0
        && point.y == (f64::from(bounds.top) + f64::from(bounds.bottom)) / 2.0
}

fn stale(message: &'static str) -> DriverFailure {
    DriverFailure::new(Code::StaleElement, message)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pointer_binding_requires_exact_unrounded_center_with_positive_extent() {
        let bounds = RECT {
            left: -23,
            top: 10,
            right: -6,
            bottom: 20,
        };
        assert!(is_center(bounds, DriverPoint { x: -14.5, y: 15.0 }));
        assert!(!is_center(bounds, DriverPoint { x: -15.0, y: 15.0 }));
        assert!(!is_center(
            RECT {
                right: -23,
                ..bounds
            },
            DriverPoint { x: -23.0, y: 15.0 }
        ));
    }
}
