use super::{
    controls::Controls,
    history::{History, Point, Region},
    recognition::Recognition,
    sensitive,
};
use crate::capture::{ocr::Readback, texture::Pixels};
use ai_win_core::localization::Locale;

const OCR_LANGUAGE_MISSING: &str = "OCR_LANGUAGE_MISSING";

#[derive(Default)]
pub(super) struct Selection {
    pending: Option<(u64, Readback)>,
    snapshot: Option<Pixels>,
    scan: Recognition,
    findings: Vec<Region>,
    selected: String,
    preview: bool,
    pub active: bool,
    pub language: bool,
    pub range: Option<Region>,
}

impl Selection {
    #[cfg(test)]
    pub(super) fn fixture_selection(&mut self, pixels: Pixels, range: Region, text: &str) {
        self.active = true;
        self.snapshot = Some(pixels);
        self.range = Some(range);
        self.selected = text.to_owned();
    }

    pub fn start(
        &mut self,
        history: &mut History,
        controls: &Controls,
        locale: Locale,
        preview: bool,
    ) {
        self.clear(controls);
        self.active = true;
        self.preview = preview;
        let version = history.review.start_scan();
        self.findings = history.review.known().to_vec();
        let result = history.render(i32::MAX, None).and_then(|pixels| {
            let readback = Readback::start(&pixels)?;
            Ok((pixels, readback))
        });
        match result {
            Ok((pixels, readback)) => {
                self.pending = Some((version, readback));
                self.snapshot = Some(pixels);
                controls.status(
                    locale
                        .text("windows.capture.editor.status.readingText")
                        .unwrap_or_default(),
                );
            }
            Err(error) => self.failed(&error, controls, locale),
        }
    }

    pub fn poll(&mut self, history: &mut History, controls: &Controls, locale: Locale) -> bool {
        let Some((version, pending)) = self.pending.as_ref() else {
            return false;
        };
        let version = *version;
        match pending.poll() {
            Ok(Some(result)) => {
                self.pending = None;
                let crop = history.crop();
                self.scan = Recognition::new(result.words, crop);
                self.scan.truncated |= !result.complete;
                let findings = sensitive::candidates(&self.scan.words, crop);
                history
                    .review
                    .finish_scan(version, !self.scan.truncated, findings);
                self.findings = history.review.known().to_vec();
                self.show_status(controls, locale);
                if self.preview && self.findings.is_empty() && !self.scan.truncated {
                    self.preview = false;
                }
                true
            }
            Err(error) => {
                self.pending = None;
                self.failed(&error, controls, locale);
                true
            }
            Ok(None) => false,
        }
    }

    fn failed(&mut self, error: &str, controls: &Controls, locale: Locale) {
        self.snapshot = None;
        self.language = error == OCR_LANGUAGE_MISSING;
        let key = if self.language {
            "windows.capture.editor.status.installLanguageHint"
        } else {
            "windows.capture.editor.status.ocrFailed"
        };
        controls.status(locale.text(key).unwrap_or_default());
    }

    fn show_status(&self, controls: &Controls, locale: Locale) {
        let key = if self.preview && !self.findings.is_empty() {
            "windows.capture.editor.status.previewOnly"
        } else if self.scan.truncated {
            "windows.capture.editor.status.scanIncomplete"
        } else if self.preview {
            "windows.capture.editor.status.noSensitiveFound"
        } else if !self.findings.is_empty() {
            "windows.capture.editor.status.sensitiveFound"
        } else if self.scan.words.is_empty() {
            "windows.capture.editor.status.noTextFound"
        } else {
            "windows.capture.editor.status.dragToSelect"
        };
        controls.status(locale.text(key).unwrap_or_default());
    }

    pub fn show_sensitive(&mut self, known: &[Region], controls: &Controls, locale: Locale) {
        self.preview = true;
        self.findings = known.to_vec();
        self.update_range(None, String::new(), controls);
        self.show_status(controls, locale);
    }

    pub fn preview(&self) -> Option<&[Region]> {
        (self.preview && !self.findings.is_empty()).then_some(&self.findings)
    }

    pub fn scanned(&self) -> bool {
        self.snapshot.is_some() && self.pending.is_none()
    }

    pub fn busy(&self) -> bool {
        self.pending.is_some()
    }

    pub fn export_idle(&self) -> bool {
        !self.preview && !self.busy()
    }

    pub fn ready(&self) -> bool {
        self.scanned()
            && !self.preview
            && !self.scan.truncated
            && self.findings.is_empty()
            && !self.selected.trim().is_empty()
    }

    pub fn selection(&self, crop: Region) -> Option<(&Pixels, &str, [u32; 4])> {
        if !self.ready() {
            return None;
        }
        let range = self.range?.within(crop);
        let scaled = |p, low, len, end: bool| {
            let basis = (i64::from(p) - i64::from(low)) * 1_000;
            ((basis + if end { i64::from(len) - 1 } else { 0 }) / i64::from(len)) as u32
        };
        Some((
            self.snapshot.as_ref()?,
            &self.selected,
            [
                scaled(range.low.x, crop.low.x, crop.width(), false),
                scaled(range.low.y, crop.low.y, crop.height(), false),
                scaled(range.high.x, crop.low.x, crop.width(), true),
                scaled(range.high.y, crop.low.y, crop.height(), true),
            ],
        ))
    }

    pub fn select(&mut self, region: Region, crop: Region, controls: &Controls) {
        if self.preview {
            return;
        }
        let mut region = region.within(crop);
        region.high.x = region.high.x.max(region.low.x + 1).min(crop.high.x);
        region.high.y = region.high.y.max(region.low.y + 1).min(crop.high.y);
        self.update_range(Some(region), self.scan.select(region, crop), controls);
    }

    pub fn pick(&mut self, point: Point, crop: Region, controls: &Controls) {
        if self.preview {
            return;
        }
        let (range, text) = self
            .scan
            .pick(point, crop)
            .map_or((None, String::new()), |(r, s)| (Some(r), s));
        self.update_range(range, text, controls);
    }

    fn update_range(&mut self, range: Option<Region>, text: String, controls: &Controls) {
        self.range = range;
        self.selected = text;
        controls.result_text(&self.selected);
    }

    pub fn clear(&mut self, controls: &Controls) {
        *self = Self::default();
        controls.result_text("");
        controls.status("");
    }
}
