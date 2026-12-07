mod edit;
mod paste_proof;
mod position;

use super::{
    Failure,
    target::{Identity, Target},
    uia_reader::{explicit_false, focused, same_element, selection, verify_focused, verify_range},
    worker::Request,
};
use edit::Edit;
use paste_proof::PasteProof;
use position::{Observation, Position};
use serde_json::{Value, json};
use std::time::Instant;
use windows::Win32::{
    Security::Cryptography::{BCRYPT_USE_SYSTEM_PREFERRED_RNG, BCryptGenRandom},
    UI::Accessibility::{
        IUIAutomation2, IUIAutomationElement, IUIAutomationTextRange, IUIAutomationTextRangeArray,
        TextPatternRangeEndpoint_End as End, TextPatternRangeEndpoint_Start as Start,
        UIA_IsReadOnlyAttributeId,
    },
};

#[derive(Clone, Debug)]
pub(super) struct Offer {
    pub id: String,
    pub app: String,
    pub replaces: bool,
    pub identity: Identity,
    expires: Instant,
}

impl Offer {
    pub fn active(&self) -> bool {
        self.expires > Instant::now()
    }

    pub fn bridge(&self) -> Value {
        json!({ "id": self.id, "app": self.app, "writable": true, "selectionKind": "text" })
    }
}

pub(super) struct Recorded {
    pub offer: Offer,
    element: IUIAutomationElement,
    range: IUIAutomationTextRange,
    edit: Edit,
    captured: Position,
    approved: Option<(IUIAutomationTextRange, Position)>,
    flight: Option<PasteProof>,
    begun: bool,
}

pub(super) enum Check {
    Before { collapse: bool, text: String },
    After,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum Progress {
    Ready,
    Pending,
    Applied,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Mode {
    Selection,
    After,
    Cursor,
}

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
            approved: None,
            flight: None,
            begun: false,
        })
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
        if !focused_write && mode != Mode::Cursor {
            same_range(&range, &self.range, request)?;
            if position != self.captured {
                return Err(Failure::TargetChanged);
            }
        }
        if mode != Mode::Cursor && !has_selection(&range, request)? {
            return Err(Failure::NoSelection);
        }
        self.approved = Some((range, position));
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
            Check::Before { collapse, text } => self.before(automation, request, collapse, text),
            Check::After => self.after(automation, request),
        }
    }

    fn before(
        &mut self,
        automation: &IUIAutomation2,
        request: &Request,
        collapse: bool,
        text: String,
    ) -> Result<Progress, Failure> {
        if self.flight.is_some() || collapse && self.begun {
            return Err(Failure::Interrupted);
        }
        self.edit.representable(request, &text)?;
        let (approved, expected) = self.approved.as_ref().ok_or(Failure::TargetChanged)?;
        let (mut range, mut position) = self.current(automation, request)?;
        same_range(&range, approved, request)?;
        if position != *expected {
            return Err(Failure::TargetChanged);
        }
        if collapse {
            let collapsed = position.collapsed_after();
            request.live()?;
            // SAFETY: Moving this verified range start to its end does not read any text.
            unsafe { range.MoveEndpointByRange(Start, &range, End) }
                .map_err(|_| Failure::Unavailable)?;
            verify_focused(automation, request, &self.element)?;
            // SAFETY: The focused element and allowed ancestor chain were revalidated above.
            // Select only the approved degenerate range.
            unsafe { range.Select() }.map_err(|_| Failure::Unavailable)?;
            let (selected, after) = self.current(automation, request)?;
            same_range(&selected, &range, request)?;
            if after != collapsed {
                return Err(Failure::TargetChanged);
            }
            (range, position) = (selected, after);
        }
        let proof = PasteProof::new(&range, position, text, request)?;
        let (last_range, last_position) = self.current(automation, request)?;
        same_range(&last_range, &range, request)?;
        if last_position != position {
            return Err(Failure::TargetChanged);
        }
        self.flight = Some(proof);
        self.begun = true;
        Ok(Progress::Ready)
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
        self.approved = Some((range, position));
        self.flight = None;
        Ok(Progress::Applied)
    }

    fn current(
        &self,
        automation: &IUIAutomation2,
        request: &Request,
    ) -> Result<(IUIAutomationTextRange, Position), Failure> {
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

pub(super) fn focused_edit(target: Target) -> Option<bool> {
    Edit::peek(target)
}

pub(super) fn random_id() -> Result<String, Failure> {
    let mut bytes = [0u8; 16];
    // SAFETY: Uses Windows' preferred RNG and an initialized, writable 16-byte token buffer.
    unsafe { BCryptGenRandom(None, &mut bytes, BCRYPT_USE_SYSTEM_PREFERRED_RNG).ok() }
        .map_err(|_| Failure::Unavailable)?;
    Ok(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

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

fn has_selection(range: &IUIAutomationTextRange, request: &Request) -> Result<bool, Failure> {
    request.live()?;
    // SAFETY: Compare endpoints of this range without requesting its text.
    unsafe { range.CompareEndpoints(Start, range, End) }
        .map(|span| span != 0)
        .map_err(|_| Failure::Unavailable)
}
