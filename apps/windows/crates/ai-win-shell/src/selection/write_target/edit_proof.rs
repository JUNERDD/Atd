use super::{
    Failure, Request,
    position::{Observation, Position, matches_inserted},
    same_element, verify_range,
};
use windows::Win32::UI::Accessibility::{
    IUIAutomation2, IUIAutomationElement, IUIAutomationTextRange,
    TextPatternRangeEndpoint_End as End, TextPatternRangeEndpoint_Start as Start,
    TextUnit_Character,
};

pub(super) struct EditProof {
    before: Position,
    expected: Position,
    anchor: IUIAutomationTextRange,
    text: String,
}

impl EditProof {
    pub fn new(
        selection: &IUIAutomationTextRange,
        position: Position,
        text: String,
        request: &Request,
    ) -> Result<Self, Failure> {
        let units = u32::try_from(text.encode_utf16().count()).map_err(|_| Failure::TooLong)?;
        let expected = position.replaced(units).ok_or(Failure::TooLong)?;
        request.live()?;
        // SAFETY: Clone the already-verified range and collapse only the clone to the insertion
        // start. This reads no text, changes no selection and retains no document-wide range.
        let anchor = unsafe {
            let anchor = selection.Clone().map_err(|_| Failure::Unavailable)?;
            request.live()?;
            anchor
                .MoveEndpointByRange(End, selection, Start)
                .map_err(|_| Failure::Unavailable)?;
            anchor
        };
        request.live()?;
        Ok(Self {
            before: position,
            expected,
            anchor,
            text,
        })
    }

    pub fn text(&self) -> &str {
        &self.text
    }

    pub fn observe(&self, position: Position) -> Observation {
        self.before.observe(self.expected, position)
    }

    pub fn verify(
        &self,
        automation: &IUIAutomation2,
        request: &Request,
        element: &IUIAutomationElement,
        caret: &IUIAutomationTextRange,
    ) -> Result<(), Failure> {
        request.live()?;
        let units =
            i32::try_from(self.text.encode_utf16().count()).map_err(|_| Failure::TooLong)?;
        let written = self.inserted_range(request, caret, units)?;
        verify_range(automation, &written, request)?;
        // SAFETY: Resolve only the safely verified range's owning element, without reading text.
        let enclosing = unsafe { written.GetEnclosingElement() }.map_err(|_| Failure::Protected)?;
        same_element(automation, request, element, &enclosing)?;
        request.live()?;
        // SAFETY: Both native positions and the exact span were proved. Fetch at most the known
        // inserted UTF-16 unit count, and never read the rest of the field or document.
        let actual = unsafe { written.GetText(units) }.map_err(|_| Failure::Unavailable)?;
        request.live()?;
        if !matches_inserted(&self.text, &actual) {
            return Err(Failure::TargetChanged);
        }
        Ok(())
    }

    fn inserted_range(
        &self,
        request: &Request,
        caret: &IUIAutomationTextRange,
        units: i32,
    ) -> Result<IUIAutomationTextRange, Failure> {
        let (mut low, mut high) = (1, units);
        while low <= high {
            let steps = low + (high - low) / 2;
            request.live()?;
            // SAFETY: Work only on a clone of the verified caret to locate the saved insertion
            // anchor. Providers can count CRLF and supplementary characters as one UIA unit.
            // No text is read while probing the endpoints.
            let (candidate, moved, order) = unsafe {
                let candidate = caret.Clone().map_err(|_| Failure::Unavailable)?;
                request.live()?;
                let moved = candidate
                    .MoveEndpointByUnit(Start, TextUnit_Character, -steps)
                    .map_err(|_| Failure::Unavailable)?;
                request.live()?;
                let order = candidate
                    .CompareEndpoints(Start, &self.anchor, Start)
                    .map_err(|_| Failure::Unavailable)?;
                (candidate, moved, order)
            };
            if order == 0 && moved < 0 {
                return Ok(candidate);
            }
            if order > 0 {
                low = steps + 1;
            } else {
                high = steps - 1;
            }
        }
        Err(Failure::TargetChanged)
    }
}
