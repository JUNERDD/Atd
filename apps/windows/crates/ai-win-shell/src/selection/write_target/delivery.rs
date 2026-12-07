use super::{
    EditProof, Failure, Mode, PreparedText, Recorded, Request, same_range, verify_focused,
};
use windows::Win32::UI::Accessibility::{
    IUIAutomation2, TextPatternRangeEndpoint_End as End, TextPatternRangeEndpoint_Start as Start,
};

impl Recorded {
    pub(super) fn preflight(
        &mut self,
        automation: &IUIAutomation2,
        request: &Request,
        text: &str,
    ) -> Result<PreparedText, Failure> {
        if self.begun {
            return Err(Failure::Interrupted);
        }
        let (range, position) = self.current(automation, request)?;
        let approved = self.approved.as_mut().ok_or(Failure::TargetChanged)?;
        same_range(&range, &approved.range, request)?;
        if position != approved.position || approved.profile.is_some() {
            return Err(Failure::TargetChanged);
        }
        let profile = self.edit.profile(request)?;
        let origin = if approved.mode == Mode::After {
            position.collapsed_after()
        } else {
            position
        };
        let plan = PreparedText::new(text, profile, origin)?;
        verify_focused(automation, request, &self.element)?;
        approved.profile = Some(profile);
        Ok(plan)
    }

    pub(super) fn deliver(
        &mut self,
        automation: &IUIAutomation2,
        request: &Request,
        text: String,
    ) -> Result<(), Failure> {
        if self.flight.is_some() {
            return Err(Failure::Interrupted);
        }
        let approved = self.approved.as_ref().ok_or(Failure::TargetChanged)?;
        let profile = approved.profile.ok_or(Failure::Protected)?;
        let (mut range, mut position) = self.current(automation, request)?;
        same_range(&range, &approved.range, request)?;
        if position != approved.position || self.edit.profile(request)? != profile {
            return Err(Failure::TargetChanged);
        }
        if let Some(press) = self.press.as_ref().filter(|_| !self.begun) {
            press.begin(self.edit.bind_position(request.target.identity, position)?)?;
        }
        if !self.begun && approved.mode == Mode::After {
            let collapsed = position.collapsed_after();
            request.live()?;
            // SAFETY: Moving this verified range start to its end does not read any text.
            unsafe { range.MoveEndpointByRange(Start, &range, End) }
                .map_err(|_| Failure::Unavailable)?;
            verify_focused(automation, request, &self.element)?;
            // SAFETY: Select only this degenerate range in the revalidated focused Edit.
            unsafe { range.Select() }.map_err(|_| Failure::Unavailable)?;
            let (selected, after) = self.current(automation, request)?;
            same_range(&selected, &range, request)?;
            if after != collapsed {
                return Err(Failure::TargetChanged);
            }
            (range, position) = (selected, after);
        }
        let proof = EditProof::new(&range, position, text, request)?;
        let (last_range, last_position) = self.current(automation, request)?;
        same_range(&last_range, &range, request)?;
        if last_position != position {
            return Err(Failure::TargetChanged);
        }
        self.begun = true;
        self.edit.replace(
            request,
            profile,
            position,
            proof.text(),
            self.press.as_deref(),
        )?;
        self.flight = Some(proof);
        Ok(())
    }
}
