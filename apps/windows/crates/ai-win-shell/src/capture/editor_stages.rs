use super::*;

impl Capture {
    pub(super) fn edit_stage(
        &self,
        token: DocumentToken,
        pixels: texture::Pixels,
        scrollable: bool,
    ) -> Result<Stage, String> {
        if self.windows.document(Panel) != Some(token) || !interactive() {
            return Err("The editing document is unavailable.".into());
        }
        editor::Editor::open(
            self.windows.owner(Panel)?.hwnd,
            pixels,
            self.windows.locale(),
            scrollable,
        )
        .map(Stage::Editing)
    }

    pub(super) fn frozen_picker(
        &self,
        pixels: texture::Pixels,
        bounds: Option<Vec<picker::elements::Bounds>>,
    ) -> Result<Stage, String> {
        let owner = self.windows.owner(Panel)?.hwnd;
        let locale = self.windows.locale();
        let Some(bounds) = bounds else {
            return picker::RegionPick::open(owner, pixels, locale).map(Stage::Region);
        };
        let source = (pixels.width, pixels.height);
        let targets = bounds
            .into_iter()
            .map(|bounds| picker::Area {
                source,
                left: bounds.left,
                top: bounds.top,
                right: bounds.right,
                bottom: bounds.bottom,
            })
            .collect();
        picker::RegionPick::with_targets(owner, pixels, locale, targets).map(Stage::Region)
    }
}
