use super::{
    Failure, clipboard_copy,
    uia_reader::{focused, same_element, selection, text_kind, verify_focused, verify_range_for},
    worker::Request,
};
use ai_win_core::capabilities::arbiter::DeviceArbiter;
use windows::Win32::UI::Accessibility::{
    IUIAutomation2, IUIAutomationElement, IUIAutomationTextRange, IUIAutomationTextRangeArray,
    TextPatternRangeEndpoint_End as End, TextPatternRangeEndpoint_Start as Start,
};

const MAX_RANGES: i32 = 8;

pub(super) fn read_ranges(
    automation: &IUIAutomation2,
    element: &IUIAutomationElement,
    ranges: &IUIAutomationTextRangeArray,
    request: &Request,
    limit: usize,
) -> Result<String, Failure> {
    // SAFETY: The range array is held only on its owning UIA thread.
    let count = unsafe { ranges.Length() }.map_err(|_| Failure::Unavailable)?;
    if count == 0 {
        return Err(Failure::NoSelection);
    }
    if !(1..=MAX_RANGES).contains(&count) {
        return Err(Failure::TooLong);
    }
    let mut text = String::new();
    let mut units = 0;
    for index in 0..count {
        request.live()?;
        // SAFETY: Length bounded the range index on this UIA apartment.
        let range = unsafe { ranges.GetElement(index) }.map_err(|_| Failure::Unavailable)?;
        verify_range_for(automation, &range, request, Some(element))?;
        let left = limit.saturating_sub(units);
        request.live()?;
        // SAFETY: Only a selected range is read, with an extra unit for overflow detection.
        // Enclosing and embedded elements have passed the protection check.
        let value =
            unsafe { range.GetText((left + 1) as i32) }.map_err(|_| Failure::Unavailable)?;
        verify_range_for(automation, &range, request, Some(element))?;
        let wide: &[u16] = &value;
        if wide.is_empty() {
            continue;
        }
        if !text.is_empty() {
            text.push('\n');
            units += 1;
        }
        units += wide.len();
        if units > limit {
            return Err(Failure::TooLong);
        }
        text.push_str(&String::from_utf16(wide).map_err(|_| Failure::Unavailable)?);
    }
    if text.trim().is_empty() {
        Err(Failure::NoSelection)
    } else {
        Ok(text)
    }
}

/// Clipboard fallback requires exactly one proven nonempty range. An absent/unknown pattern or
/// a caret is insufficient, since applications may respond by copying an entire grid or view.
pub(super) fn selected_range(
    automation: &IUIAutomation2,
    element: &IUIAutomationElement,
    ranges: &IUIAutomationTextRangeArray,
    request: &Request,
) -> Result<IUIAutomationTextRange, Failure> {
    request.live()?;
    // SAFETY: The range array remains on its owning MTA.
    if unsafe { ranges.Length() }.ok() != Some(1) {
        return Err(Failure::NoSelection);
    }
    request.live()?;
    // SAFETY: The only index was checked above.
    let range = unsafe { ranges.GetElement(0) }.map_err(|_| Failure::NoSelection)?;
    verify_range_for(automation, &range, request, Some(element))?;
    request.live()?;
    // SAFETY: Endpoint comparison reads only the proven range's position.
    if !unsafe { range.CompareEndpoints(Start, &range, End) }.is_ok_and(|span| span != 0) {
        return Err(Failure::NoSelection);
    }
    Ok(range)
}

pub(super) fn read_selected(
    automation: &IUIAutomation2,
    devices: &DeviceArbiter,
    request: &Request,
    element: &IUIAutomationElement,
    ranges: &IUIAutomationTextRangeArray,
    limit: usize,
) -> Result<String, Failure> {
    match read_ranges(automation, element, ranges, request, limit) {
        Err(Failure::Unavailable) if text_kind(automation, request, element)?.permits_copy() => {
            let initial = selected_range(automation, element, ranges, request)?;
            let revalidate = || {
                let current = focused(automation, request)?;
                same_element(automation, request, element, &current)?;
                let ranges = selection(&current, request)?;
                let range = selected_range(automation, element, &ranges, request)?;
                // SAFETY: Both ranges belong to the exact rooted, non-password focused edit.
                if !unsafe { range.Compare(&initial) }.is_ok_and(|same| same.as_bool()) {
                    return Err(Failure::TargetChanged);
                }
                if !text_kind(automation, request, element)?.permits_copy() {
                    return Err(Failure::Protected);
                }
                verify_focused(automation, request, element)
            };
            let value = clipboard_copy::read(devices, request, limit, revalidate)?;
            revalidate()?;
            Ok(value)
        }
        result => result,
    }
}
