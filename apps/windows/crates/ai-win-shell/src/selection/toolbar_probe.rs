use super::{
    Failure,
    monitor::Gesture,
    target::Identity,
    uia_reader::{
        focused, reject_non_edit_et, same_element, selection, verify_focused, verify_range_for,
    },
    worker::Request,
};
use std::{
    ffi::c_void,
    time::{Duration, Instant},
};
use windows::Win32::{
    System::{
        Com::SAFEARRAY,
        Ole::{
            SafeArrayAccessData, SafeArrayDestroy, SafeArrayGetDim, SafeArrayGetLBound,
            SafeArrayGetUBound, SafeArrayGetVartype, SafeArrayUnaccessData,
        },
        Variant::VT_R8,
    },
    UI::Accessibility::{IUIAutomation2, IUIAutomationElement, IUIAutomationTextRange},
};

const EXPIRES: Duration = Duration::from_secs(8);

pub(super) struct Proof {
    key: u64,
    identity: Identity,
    element: IUIAutomationElement,
    range: IUIAutomationTextRange,
    expires: Instant,
}

impl Proof {
    pub(super) fn probe(
        ui: &IUIAutomation2,
        request: &Request,
        gesture: Gesture,
        key: u64,
    ) -> Result<Self, Failure> {
        let (element, range) = proof_range(ui, request)?;
        request.live()?;
        // SAFETY: The bounded selected range stays on this UIA apartment. Read only its screen
        // rects to verify the actual pointer gesture and never request text before a click.
        let array =
            Rectangles(unsafe { range.GetBoundingRectangles() }.map_err(|_| Failure::Protected)?);
        if !array.matches(gesture) {
            return Err(Failure::NoSelection);
        }
        verify_focused(ui, request, &element)?;
        Ok(Self {
            key,
            identity: request.target.identity,
            element,
            range,
            expires: Instant::now() + EXPIRES,
        })
    }

    pub(super) fn confirm(
        self,
        ui: &IUIAutomation2,
        request: &Request,
        key: u64,
    ) -> Result<(IUIAutomationElement, IUIAutomationTextRange), Failure> {
        if self.key != key
            || self.expires <= Instant::now()
            || self.identity != request.target.identity
        {
            return Err(Failure::TargetChanged);
        }
        let (actual, selected) = proof_range(ui, request)?;
        same_element(ui, request, &self.element, &actual)?;
        request.live()?;
        // SAFETY: Both ranges belong to the exact revalidated external element.
        if !unsafe { selected.Compare(&self.range) }.is_ok_and(|same| same.as_bool()) {
            return Err(Failure::TargetChanged);
        }
        verify_focused(ui, request, &actual)?;
        verify_range_for(ui, &selected, request, Some(&actual))?;
        Ok((actual, selected))
    }
}

fn proof_range(
    ui: &IUIAutomation2,
    request: &Request,
) -> Result<(IUIAutomationElement, IUIAutomationTextRange), Failure> {
    let element = focused(ui, request)?;
    reject_non_edit_et(ui, request, &element)?;
    let ranges = selection(&element, request)?;
    request.live()?;
    // SAFETY: No range or text content leaves this apartment. Ambiguous disjoint ranges fail.
    let range = unsafe {
        if ranges.Length().map_err(|_| Failure::Protected)? != 1 {
            return Err(Failure::NoSelection);
        }
        request.live()?;
        ranges.GetElement(0).map_err(|_| Failure::Protected)?
    };
    verify_range_for(ui, &range, request, Some(&element))?;
    Ok((element, range))
}

struct Rectangles(*mut SAFEARRAY);

impl Rectangles {
    fn matches(&self, gesture: Gesture) -> bool {
        // SAFETY: This UIA SAFEARRAY belongs only to the guard, with explicit array shape and
        // `VT_R8` checks before creating our limited views of its coordinates.
        unsafe {
            if self.0.is_null()
                || SafeArrayGetDim(self.0) != 1
                || SafeArrayGetVartype(self.0).ok() != Some(VT_R8)
            {
                return false;
            }
            let (Ok(low), Ok(high)) =
                (SafeArrayGetLBound(self.0, 1), SafeArrayGetUBound(self.0, 1))
            else {
                return false;
            };
            let count = i64::from(high) - i64::from(low) + 1;
            if !(4..=256).contains(&count) || count % 4 != 0 {
                return false;
            }
            let mut raw: *mut c_void = std::ptr::null_mut();
            if SafeArrayAccessData(self.0, &mut raw).is_err() {
                return false;
            }
            let hit = !raw.is_null()
                && std::slice::from_raw_parts(raw.cast::<f64>(), count as usize)
                    .as_chunks::<4>()
                    .0
                    .iter()
                    .any(|bounds| intersects(*bounds, gesture.from, gesture.to));
            let _ = SafeArrayUnaccessData(self.0);
            hit
        }
    }
}

impl Drop for Rectangles {
    fn drop(&mut self) {
        if !self.0.is_null() {
            // SAFETY: The array was returned by UIA and its access lock has already ended.
            let _ = unsafe { SafeArrayDestroy(self.0) };
        }
    }
}

fn intersects(bounds: [f64; 4], from: (i32, i32), to: (i32, i32)) -> bool {
    let [x, y, width, height] = bounds;
    (width > 0.0 && height > 0.0 && bounds.iter().all(|value| value.is_finite()))
        && f64::from(from.0.min(to.0)) <= x + width + 8.0
        && f64::from(from.0.max(to.0)) >= x - 8.0
        && f64::from(from.1.min(to.1)) <= y + height + 8.0
        && f64::from(from.1.max(to.1)) >= y - 8.0
}

#[cfg(test)]
mod tests {
    use super::intersects;

    #[test]
    fn toolbar_geometry_requires_a_nonempty_selection_near_the_drag() {
        let screen = [-900.0, 300.0, 200.0, 20.0];
        assert!(intersects(screen, (-890, 307), (-715, 308)));
        assert!(!intersects(screen, (-885, 700), (-707, 700)));
        assert!(!intersects(
            [-900.0, 300.0, 0.0, 20.0],
            (-930, 307),
            (-891, 307)
        ));
        assert!(!intersects(
            [f64::NAN, 300.0, 200.0, 20.0],
            (-890, 307),
            (-715, 308)
        ));
    }
}
