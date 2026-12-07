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

pub(super) struct PasteProof {
    before: Position,
    expected: Position,
    anchor: IUIAutomationTextRange,
    text: String,
}

impl PasteProof {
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
        let count = i32::try_from(self.text.chars().count()).map_err(|_| Failure::TooLong)?;
        let units =
            i32::try_from(self.text.encode_utf16().count()).map_err(|_| Failure::TooLong)?;
        // SAFETY: The editable position is already shown to be a caret at the expected native
        // offset. Build a temporary range back only as far as the known insertion start.
        let written = unsafe {
            let written = caret.Clone().map_err(|_| Failure::Unavailable)?;
            request.live()?;
            let moved = written
                .MoveEndpointByUnit(Start, TextUnit_Character, -count)
                .map_err(|_| Failure::Unavailable)?;
            request.live()?;
            if moved != -count
                || written
                    .CompareEndpoints(Start, &self.anchor, Start)
                    .map_err(|_| Failure::Unavailable)?
                    != 0
            {
                return Err(Failure::TargetChanged);
            }
            written
        };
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
}
