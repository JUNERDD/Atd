use super::{Uia, protection::Path, unavailable};
use crate::guard::Operation;
use ai_win_driver_kit::{
    DriverAXActionKind, DriverFailure, DriverPrimitive, DriverRefusalCode as Code,
    DriverScrollKind, DriverTextRange,
};
use windows::{Win32::UI::Accessibility::*, core::BSTR};

type Result<T> = std::result::Result<T, DriverFailure>;

impl Uia {
    pub(crate) fn perform(
        &self,
        operation: &Operation<'_>,
        primitive: &DriverPrimitive,
    ) -> Result<bool> {
        let _watch = self.watch_input(operation)?;
        let generation = operation.cancellation.input_generation();
        self.require_unprotected_focus()?;
        match primitive {
            DriverPrimitive::AxAction { element, action } => {
                let element = self.element(operation, element, generation)?;
                self.action_pattern(operation, &element, *action)
            }
            DriverPrimitive::AxSetValue { element, value } => {
                let element = self.element(operation, element, generation)?;
                self.write_text(operation, &element, value, None)
            }
            DriverPrimitive::AxInsertText {
                element,
                text,
                replace_range,
            } => {
                let range = replace_range.ok_or_else(|| {
                    DriverFailure::new(
                        Code::TextUnavailable,
                        "Text insertion requires an explicit replacement range",
                    )
                })?;
                let element = self.element(operation, element, generation)?;
                self.write_text(operation, &element, text, Some(range))
            }
            DriverPrimitive::AxScroll {
                element: Some(element),
                kind,
            } => {
                let element = self.element(operation, element, generation)?;
                self.scroll(operation, &element, *kind)
            }
            DriverPrimitive::AxFocus { .. } => Err(DriverFailure::new(
                Code::NoRoute,
                "UIA focus may foreground the target window",
            )),
            DriverPrimitive::AxMenu { .. } => Err(DriverFailure::new(
                Code::MenuUnavailable,
                "Background menu paths are unavailable",
            )),
            _ => Err(no_route()),
        }
    }

    fn element(
        &self,
        operation: &Operation<'_>,
        token: &str,
        generation: u64,
    ) -> Result<BoundElement> {
        let stale = || {
            DriverFailure::new(
                Code::StaleElement,
                "The element is outside the current target snapshot",
            )
        };
        let index = token
            .strip_prefix(&self.snapshot_id)
            .and_then(|rest| rest.strip_prefix(".e"))
            .and_then(|value| value.parse::<usize>().ok())
            .ok_or_else(stale)?;
        let element = self.snapshot.get(index).ok_or_else(stale)?;
        let original = self.unprotected_path(
            operation.target.hwnd,
            operation.target.wire.pid,
            element,
            Code::StaleElement,
        )?;
        Ok(BoundElement {
            element: element.clone(),
            original,
            generation,
        })
    }
}

fn no_route() -> DriverFailure {
    DriverFailure::new(
        Code::NoRoute,
        "The element does not expose a supported UIA pattern",
    )
}

struct BoundElement {
    element: IUIAutomationElement,
    original: Path,
    generation: u64,
}

impl Uia {
    fn recheck(&self, operation: &Operation<'_>, bound: &BoundElement) -> Result<()> {
        operation.input_preflight()?;
        let current = self.unprotected_path(
            operation.target.hwnd,
            operation.target.wire.pid,
            &bound.element,
            Code::StaleElement,
        )?;
        self.require_unchanged_path(&bound.original, &current)?;
        let focus = self.require_unprotected_focus()?;
        current.require_native_owners(operation.target.hwnd, operation.target.wire.pid)?;
        focus.require_current()?;
        operation.check_input_generation(bound.generation)
    }

    fn dispatch(
        &self,
        operation: &Operation<'_>,
        bound: &BoundElement,
        call: impl FnOnce() -> windows::core::Result<()>,
    ) -> Result<bool> {
        self.recheck(operation, bound)?;
        call().map_err(|_| {
            DriverFailure::new(
                Code::InternalError,
                "The UIA provider did not confirm the action",
            )
            .dispatched(true)
        })?;
        operation.check().map_err(|error| error.dispatched(true))?;
        Ok(true)
    }

    fn action_pattern(
        &self,
        operation: &Operation<'_>,
        bound: &BoundElement,
        action: DriverAXActionKind,
    ) -> Result<bool> {
        use DriverAXActionKind::*;
        let element = &bound.element;
        // SAFETY: Each cast names the concrete pattern matching its ID. Every provider write goes
        // through dispatch, which rechecks protection and revocation immediately before the write.
        unsafe {
            match action {
                Press | Confirm => {
                    if let Ok(pattern) = element
                        .GetCurrentPatternAs::<IUIAutomationInvokePattern>(UIA_InvokePatternId)
                    {
                        return self.dispatch(operation, bound, || pattern.Invoke());
                    }
                    if action == Press
                        && let Ok(pattern) = element
                            .GetCurrentPatternAs::<IUIAutomationTogglePattern>(UIA_TogglePatternId)
                    {
                        return self.dispatch(operation, bound, || pattern.Toggle());
                    }
                    Err(no_route())
                }
                Pick => {
                    let pattern = element
                        .GetCurrentPatternAs::<IUIAutomationSelectionItemPattern>(
                            UIA_SelectionItemPatternId,
                        )
                        .map_err(|_| no_route())?;
                    if pattern
                        .CurrentIsSelected()
                        .map_err(|_| unavailable())?
                        .as_bool()
                    {
                        return Ok(false);
                    }
                    self.dispatch(operation, bound, || pattern.Select())
                }
                Increment | Decrement => {
                    let pattern = element
                        .GetCurrentPatternAs::<IUIAutomationRangeValuePattern>(
                            UIA_RangeValuePatternId,
                        )
                        .map_err(|_| no_route())?;
                    if pattern
                        .CurrentIsReadOnly()
                        .map_err(|_| unavailable())?
                        .as_bool()
                    {
                        return Err(no_route());
                    }
                    self.recheck(operation, bound)?;
                    let current = pattern.CurrentValue().map_err(|_| unavailable())?;
                    let low = pattern.CurrentMinimum().map_err(|_| unavailable())?;
                    let high = pattern.CurrentMaximum().map_err(|_| unavailable())?;
                    let step = pattern.CurrentSmallChange().map_err(|_| unavailable())?;
                    if !low.is_finite()
                        || !high.is_finite()
                        || !current.is_finite()
                        || !step.is_finite()
                        || low > high
                        || step <= 0.0
                    {
                        return Err(no_route());
                    }
                    let delta = if action == Increment { step } else { -step };
                    let value = (current + delta).clamp(low, high);
                    if value == current {
                        return Ok(false);
                    }
                    self.dispatch(operation, bound, || pattern.SetValue(value))
                }
                ShowAlternateUI => {
                    let pattern = element
                        .GetCurrentPatternAs::<IUIAutomationExpandCollapsePattern>(
                            UIA_ExpandCollapsePatternId,
                        )
                        .map_err(|_| no_route())?;
                    match pattern
                        .CurrentExpandCollapseState()
                        .map_err(|_| unavailable())?
                    {
                        state if state == ExpandCollapseState_Collapsed => {
                            self.dispatch(operation, bound, || pattern.Expand())
                        }
                        state if state == ExpandCollapseState_Expanded => Ok(false),
                        _ => Err(no_route()),
                    }
                }
            }
        }
    }

    fn write_text(
        &self,
        operation: &Operation<'_>,
        bound: &BoundElement,
        text: &str,
        range: Option<DriverTextRange>,
    ) -> Result<bool> {
        let element = &bound.element;
        let text_unavailable = || {
            DriverFailure::new(
                Code::TextUnavailable,
                "The element does not expose an editable UIA value",
            )
        };
        if text.len() > 65_536 || text.contains('\0') {
            return Err(DriverFailure::new(
                Code::BadRequest,
                "Text exceeds the supported input bounds",
            ));
        }
        // SAFETY: Read CurrentValue only after rechecking IsPassword. All writes are bounded and
        // use ValuePattern so the worker does not change global focus or clipboard.
        unsafe {
            let pattern = element
                .GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId)
                .map_err(|_| text_unavailable())?;
            if pattern
                .CurrentIsReadOnly()
                .map_err(|_| text_unavailable())?
                .as_bool()
            {
                return Err(text_unavailable());
            }
            let new_value = if let Some(range) = range {
                self.recheck(operation, bound)?;
                let current = pattern.CurrentValue().map_err(|_| text_unavailable())?;
                let mut units: Vec<u16> = current.to_vec();
                let start = usize::try_from(range.location).map_err(|_| text_unavailable())?;
                let length = usize::try_from(range.length).map_err(|_| text_unavailable())?;
                if units.len() > 65_536 || start > units.len() || length > units.len() - start {
                    return Err(text_unavailable());
                }
                units.splice(start..start + length, text.encode_utf16());
                if units.len() > 65_536 {
                    return Err(text_unavailable());
                }
                BSTR::from(String::from_utf16(&units).map_err(|_| text_unavailable())?)
            } else {
                BSTR::from(text)
            };
            self.dispatch(operation, bound, || pattern.SetValue(&new_value))
        }
    }

    fn scroll(
        &self,
        operation: &Operation<'_>,
        bound: &BoundElement,
        kind: DriverScrollKind,
    ) -> Result<bool> {
        let element = &bound.element;
        // SAFETY: Typed UIA pattern calls stay on the granted element. No foreground input.
        unsafe {
            if kind == DriverScrollKind::ToVisible {
                if let Ok(pattern) = element
                    .GetCurrentPatternAs::<IUIAutomationScrollItemPattern>(UIA_ScrollItemPatternId)
                {
                    return self.dispatch(operation, bound, || pattern.ScrollIntoView());
                }
                let pattern = element
                    .GetCurrentPatternAs::<IUIAutomationTextPattern>(UIA_TextPatternId)
                    .map_err(|_| no_route())?;
                let range = pattern.DocumentRange().map_err(|_| no_route())?;
                return self.dispatch(operation, bound, || range.ScrollIntoView(true));
            }

            let none = ScrollAmount_NoAmount;
            let more = ScrollAmount_LargeIncrement;
            let less = ScrollAmount_LargeDecrement;
            let (horizontal, vertical) = match kind {
                DriverScrollKind::PageDown => (none, more),
                DriverScrollKind::PageUp => (none, less),
                DriverScrollKind::PageRight => (more, none),
                DriverScrollKind::PageLeft => (less, none),
                DriverScrollKind::ToVisible => unreachable!(),
            };
            let pattern = element
                .GetCurrentPatternAs::<IUIAutomationScrollPattern>(UIA_ScrollPatternId)
                .map_err(|_| no_route())?;
            self.dispatch(operation, bound, || pattern.Scroll(horizontal, vertical))
        }
    }
}
