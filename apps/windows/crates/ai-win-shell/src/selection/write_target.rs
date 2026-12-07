use super::{
    Failure,
    target::Identity,
    uia_reader::{explicit_false, focused, same_element, selection, verify_range},
    worker::Request,
};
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
    approved_range: Option<IUIAutomationTextRange>,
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
        request: &Request,
        element: &IUIAutomationElement,
        ranges: &IUIAutomationTextRangeArray,
    ) -> Result<Self, Failure> {
        let range = exact_range(ranges, request)?;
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
            approved_range: None,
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
        let element = focused(automation, request)?;
        same_element(automation, request, &self.element, &element)?;
        let ranges = selection(&element, request)?;
        let range = exact_range(&ranges, request)?;
        if !focused_write && mode != Mode::Cursor {
            // SAFETY: Both ranges belong to the same just-revalidated editable UIA element. Do
            // not replace or collapse a different selection than the one captured for this ID.
            let unchanged = unsafe { range.Compare(&self.range) }.is_ok_and(|same| same.as_bool());
            if !unchanged {
                return Err(Failure::TargetChanged);
            }
        }
        if mode != Mode::Cursor && !has_selection(&range, request)? {
            return Err(Failure::NoSelection);
        }
        request.live()?;
        // SAFETY: Clone the range positions on the MTA, without reading text or moving the caret.
        self.approved_range = Some(unsafe { range.Clone() }.map_err(|_| Failure::Protected)?);
        request.live()
    }

    pub(super) fn revalidate(
        &self,
        automation: &IUIAutomation2,
        request: &Request,
        token: &str,
        first: bool,
        collapse: bool,
    ) -> Result<(), Failure> {
        if !self.offer.active()
            || self.offer.id != token
            || self.offer.identity != request.target.identity
        {
            return Err(Failure::TargetChanged);
        }
        let focused = focused(automation, request)?;
        same_element(automation, request, &self.element, &focused)?;
        let ranges = selection(&focused, request)?;
        let range = exact_range(&ranges, request)?;
        request.live()?;
        if first {
            let before = self.approved_range.as_ref().ok_or(Failure::TargetChanged)?;
            // SAFETY: Both ranges refer to the same previously confirmed UIA element.
            if !unsafe { range.Compare(before) }.is_ok_and(|same| same.as_bool()) {
                return Err(Failure::TargetChanged);
            }
        }
        if collapse {
            request.live()?;
            // SAFETY: Staging succeeded and the exact confirmed UIA element is still focused.
            // This operation moves only its selected range to its end, before the first paste.
            unsafe {
                range
                    .MoveEndpointByRange(Start, &range, End)
                    .map_err(|_| Failure::Unavailable)?;
                request.live()?;
                range.Select().map_err(|_| Failure::Unavailable)?;
            }
        }
        request.live()
    }
}

pub(super) fn random_id() -> Result<String, Failure> {
    let mut bytes = [0u8; 16];
    // SAFETY: Uses Windows' preferred RNG and an initialized, writable 16-byte token buffer.
    unsafe { BCryptGenRandom(None, &mut bytes, BCRYPT_USE_SYSTEM_PREFERRED_RNG).ok() }
        .map_err(|_| Failure::Unavailable)?;
    Ok(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

fn exact_range(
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
    verify_range(&range, request)?;
    request.live()?;
    // SAFETY: ReadOnly is metadata, not selected or document text. Unknown values are refused.
    let read_only = unsafe { range.GetAttributeValue(UIA_IsReadOnlyAttributeId) }
        .map_err(|_| Failure::Protected)?;
    if !explicit_false(read_only) {
        return Err(Failure::Protected);
    }
    Ok(range)
}

fn has_selection(range: &IUIAutomationTextRange, request: &Request) -> Result<bool, Failure> {
    request.live()?;
    // SAFETY: Compare endpoints of this range without requesting its text.
    unsafe { range.CompareEndpoints(Start, range, End) }
        .map(|span| span != 0)
        .map_err(|_| Failure::Unavailable)
}
