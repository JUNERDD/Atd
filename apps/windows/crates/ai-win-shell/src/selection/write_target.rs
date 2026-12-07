#[cfg(windows)]
mod delivery;
#[cfg(windows)]
mod edit;
#[cfg(windows)]
mod edit_proof;
#[cfg_attr(not(windows), allow(dead_code))]
mod position;
#[cfg_attr(not(windows), allow(dead_code))]
mod press;
#[cfg_attr(not(windows), allow(dead_code))]
mod progress;
#[cfg_attr(not(windows), allow(dead_code))]
mod text;

use super::Failure;
#[cfg_attr(not(windows), allow(unused_imports))]
use position::Position;
#[cfg(windows)]
pub(super) use press::EditSnapshot;
#[cfg_attr(not(windows), allow(unused_imports))]
pub(super) use press::PressField;
#[cfg_attr(not(windows), allow(unused_imports))]
pub(super) use progress::{Check, Progress};
#[cfg(windows)]
use {
    super::{
        target::{Identity, Target},
        uia_reader::{
            explicit_false, focused, same_element, selection, verify_focused, verify_range,
        },
        worker::Request,
    },
    edit::Edit,
    edit_proof::EditProof,
    position::Observation,
    serde_json::{Value, json},
    std::{sync::Arc, time::Instant},
    text::{EditProfile, PreparedText},
    windows::Win32::UI::Accessibility::{
        IUIAutomation2, IUIAutomationElement, IUIAutomationTextRange, IUIAutomationTextRangeArray,
        TextPatternRangeEndpoint_End as End, TextPatternRangeEndpoint_Start as Start,
        UIA_IsReadOnlyAttributeId,
    },
};

#[cfg(windows)]
#[derive(Clone, Debug)]
pub(super) struct Offer {
    pub id: String,
    pub app: String,
    pub replaces: bool,
    pub identity: Identity,
    expires: Instant,
}

#[cfg(windows)]
impl Offer {
    pub fn active(&self) -> bool {
        self.expires > Instant::now()
    }

    pub fn bridge(&self) -> Value {
        json!({ "id": self.id, "app": self.app, "writable": true, "selectionKind": "text" })
    }
}

#[cfg(windows)]
pub(super) struct Recorded {
    pub offer: Offer,
    element: IUIAutomationElement,
    range: IUIAutomationTextRange,
    edit: Edit,
    captured: Position,
    press: Option<Arc<PressField>>,
    approved: Option<Approved>,
    flight: Option<EditProof>,
    begun: bool,
}

#[cfg(windows)]
struct Approved {
    range: IUIAutomationTextRange,
    position: Position,
    mode: Mode,
    profile: Option<EditProfile>,
}

#[cfg(windows)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Mode {
    Selection,
    After,
    Cursor,
}

#[cfg(windows)]
impl Mode {
    pub fn parse(mode: &str) -> Option<Self> {
        match mode {
            "selection" => Some(Self::Selection),
            "afterSelection" => Some(Self::After),
            "cursor" => Some(Self::Cursor),
            _ => None,
        }
    }
}

#[cfg(windows)]
impl Recorded {
    pub(super) fn capture(
        automation: &IUIAutomation2,
        request: &Request,
        element: &IUIAutomationElement,
        ranges: &IUIAutomationTextRangeArray,
    ) -> Result<Self, Failure> {
        let range = exact_range(automation, ranges, request)?;
        let edit = Edit::capture(element, request)?;
        let captured = edit.position(request)?;
        verify_focused(automation, request, element)?;
        let replaces = has_selection(&range, request)?;
        let id = random_id()?;
        let identity = request.target.identity;
        let app = identity.app_name().ok_or(Failure::Unavailable)?;
        request.live()?;
        Ok(Self {
            offer: Offer {
                id,
                app,
                replaces,
                identity,
                expires: Instant::now() + super::CONSENT_AGE,
            },
            element: element.clone(),
            range,
            edit,
            captured,
            press: None,
            approved: None,
            flight: None,
            begun: false,
        })
    }

    pub(super) fn bind_press(
        &mut self,
        request: &Request,
        press: Arc<PressField>,
    ) -> Result<(), Failure> {
        press.verify(
            self.edit
                .bind_position(request.target.identity, self.captured)?,
        )?;
        request.live()?;
        self.press = Some(press);
        Ok(())
    }

    pub(super) fn prepare(
        &mut self,
        automation: &IUIAutomation2,
        request: &Request,
        token: &str,
        mode: Mode,
        focused_write: bool,
    ) -> Result<(), Failure> {
        if !self.offer.active()
            || self.offer.id != token
            || self.offer.identity != request.target.identity
        {
            return Err(Failure::TargetChanged);
        }
        let (range, position) = self.current(automation, request)?;
        if let Some(press) = &self.press {
            press.verify(self.edit.bind_position(request.target.identity, position)?)?;
        }
        if !focused_write && mode != Mode::Cursor {
            same_range(&range, &self.range, request)?;
            if position != self.captured {
                return Err(Failure::TargetChanged);
            }
        }
        if mode != Mode::Cursor && !has_selection(&range, request)? {
            return Err(Failure::NoSelection);
        }
        self.approved = Some(Approved {
            range,
            position,
            mode,
            profile: None,
        });
        verify_focused(automation, request, &self.element)
    }

    pub(super) fn revalidate(
        &mut self,
        automation: &IUIAutomation2,
        request: &Request,
        token: &str,
        check: Check,
    ) -> Result<Progress, Failure> {
        if !self.offer.active()
            || self.offer.id != token
            || self.offer.identity != request.target.identity
        {
            return Err(Failure::TargetChanged);
        }
        match check {
            Check::Preflight(text) => self
                .preflight(automation, request, &text)
                .map(Progress::Prepared),
            Check::Deliver(text) => Ok(self
                .deliver(automation, request, text)
                .map_or_else(Progress::Refused, |()| Progress::Sent)),
            Check::After => self.after(automation, request),
        }
    }

    fn after(
        &mut self,
        automation: &IUIAutomation2,
        request: &Request,
    ) -> Result<Progress, Failure> {
        let proof = self.flight.as_ref().ok_or(Failure::TargetChanged)?;
        let (range, position) = self.current(automation, request)?;
        match proof.observe(position) {
            Observation::Waiting => return Ok(Progress::Pending),
            Observation::Changed => return Err(Failure::TargetChanged),
            Observation::Candidate => {}
        }
        if has_selection(&range, request)? {
            return Err(Failure::TargetChanged);
        }
        proof.verify(automation, request, &self.element, &range)?;
        let (last_range, last_position) = self.current(automation, request)?;
        same_range(&last_range, &range, request)?;
        if last_position != position {
            return Err(Failure::TargetChanged);
        }
        let approved = self.approved.as_mut().ok_or(Failure::TargetChanged)?;
        approved.range = range;
        approved.position = position;
        self.flight = None;
        Ok(Progress::Applied)
    }

    fn current(
        &self,
        automation: &IUIAutomation2,
        request: &Request,
    ) -> Result<(IUIAutomationTextRange, Position), Failure> {
        if let Some(press) = &self.press {
            press.live()?;
        }
        let element = focused(automation, request)?;
        same_element(automation, request, &self.element, &element)?;
        let position = self.edit.position(request)?;
        let ranges = selection(&element, request)?;
        let range = exact_range(automation, &ranges, request)?;
        // Confirm that UIA and Win32 observed the same settled native selection.
        if has_selection(&range, request)? != (position.start != position.end)
            || self.edit.position(request)? != position
        {
            return Err(Failure::TargetChanged);
        }
        verify_focused(automation, request, &self.element)?;
        Ok((range, position))
    }
}

#[cfg(windows)]
pub(super) fn focused_edit(target: Target) -> Result<EditSnapshot, Failure> {
    Edit::inspect_snapshot(target.identity, || target.verify(false))
}

#[cfg(windows)]
pub(super) fn edit_behind_panel(
    identity: Identity,
    panel: windows::Win32::Foundation::HWND,
) -> Result<EditSnapshot, Failure> {
    Edit::inspect_snapshot(identity, || identity.verify_behind_panel(panel))
}

#[cfg(windows)]
pub(super) fn random_id() -> Result<String, Failure> {
    crate::win32::random_hex_16().map_err(|_| Failure::Unavailable)
}

#[cfg(windows)]
fn exact_range(
    automation: &IUIAutomation2,
    ranges: &IUIAutomationTextRangeArray,
    request: &Request,
) -> Result<IUIAutomationTextRange, Failure> {
    request.live()?;
    // SAFETY: This provider array remains on its creating apartment; writing only admits one
    // contiguous, explicitly editable range. A caret is a degenerate range.
    let range = unsafe {
        if ranges.Length().map_err(|_| Failure::Protected)? != 1 {
            return Err(Failure::Protected);
        }
        request.live()?;
        ranges.GetElement(0).map_err(|_| Failure::Protected)?
    };
    verify_range(automation, &range, request)?;
    request.live()?;
    // SAFETY: ReadOnly is metadata, not selected or document text. Unknown values are refused.
    let read_only = unsafe { range.GetAttributeValue(UIA_IsReadOnlyAttributeId) }
        .map_err(|_| Failure::Protected)?;
    if !explicit_false(read_only) {
        return Err(Failure::Protected);
    }
    Ok(range)
}

#[cfg(windows)]
fn same_range(
    range: &IUIAutomationTextRange,
    expected: &IUIAutomationTextRange,
    request: &Request,
) -> Result<(), Failure> {
    request.live()?;
    // SAFETY: Both ranges belong to the same freshly validated editable element.
    let same = unsafe { range.Compare(expected) }.is_ok_and(|same| same.as_bool());
    same.then_some(()).ok_or(Failure::TargetChanged)
}

#[cfg(windows)]
fn has_selection(range: &IUIAutomationTextRange, request: &Request) -> Result<bool, Failure> {
    request.live()?;
    // SAFETY: Compare endpoints of this range without requesting its text.
    unsafe { range.CompareEndpoints(Start, range, End) }
        .map(|span| span != 0)
        .map_err(|_| Failure::Unavailable)
}
