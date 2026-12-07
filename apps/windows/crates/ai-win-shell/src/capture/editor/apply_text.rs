use super::{Editor, Mark, Point, Region, Style};
use crate::{
    capture::capture_text::{Mark as TextMark, MarkKind},
    hotkeys::keyboard_handoff::on_input_desktop,
};
use windows::Win32::UI::WindowsAndMessaging::IsWindow;

impl Editor {
    pub fn apply_text_result(&self, id: u64, result: Vec<TextMark>) -> bool {
        let state = &self.state;
        // SAFETY: IsWindow only inspects the supplied opaque owner HWND.
        let owner_live = unsafe { IsWindow(Some(state.owner)) }.as_bool();
        if !state.live.get()
            || !on_input_desktop()
            || !owner_live
            || !state.text_session.borrow().current(id)
            || result.is_empty()
            || result.len() > 32
        {
            return false;
        }
        let mut data = state.data.borrow_mut();
        if !data.history.can_export() {
            return false;
        }
        let crop = data.history.crop();
        let Some((_, _, selected)) = data.selection.selection(crop) else {
            return false;
        };
        let mut step = data.history.next_number();
        let marks = result
            .into_iter()
            .map(|mark| {
                let next = project(mark, crop, selected, step)?;
                step += usize::from(matches!(next, Mark::Number(..)));
                Some(next)
            })
            .collect::<Option<Vec<_>>>();
        let Some(marks) = marks else {
            return false;
        };
        if !data.history.push(Mark::Batch(marks)) {
            return false;
        }
        state.text_session.borrow_mut().applied(id);
        data.repaint = true;
        if let Some(controls) = state.controls.borrow().as_ref() {
            data.selection.clear(controls);
            controls.status(
                state
                    .locale
                    .text("windows.capture.editor.status.applied")
                    .unwrap_or_default(),
            );
        }
        drop(data);
        state.layout(self.window.hwnd);
        true
    }
}

fn project(mark: TextMark, crop: Region, selected: [u32; 4], step: usize) -> Option<Mark> {
    let [left, top, right, bottom] = mark.coords;
    if mark.coords.iter().any(|&n| n > 1_000)
        || mark.text.encode_utf16().count() > 2_000
        || matches!(mark.kind, MarkKind::Replace | MarkKind::Highlight) && mark.coords != selected
    {
        return None;
    }
    let axis = |origin, length, coordinate, end: bool| {
        let basis = i64::from(length) * i64::from(coordinate);
        origin + ((basis + if end { 999 } else { 0 }) / 1_000) as i32
    };
    let point = |x, y, end| Point {
        x: axis(crop.low.x, crop.width(), x, end),
        y: axis(crop.low.y, crop.height(), y, end),
    };
    let a = point(left, top, false);
    let b = point(right, bottom, mark.kind != MarkKind::Step);
    let r = Region::new(a, b).within(crop);
    let style = Style::default();
    if !matches!(mark.kind, MarkKind::Arrow | MarkKind::Step) && (r.width() == 0 || r.height() == 0)
    {
        return None;
    }
    Some(match mark.kind {
        MarkKind::Replace if !mark.text.trim().is_empty() => Mark::Replace(
            r,
            mark.text,
            Style {
                text_size: (r.height() / 2).clamp(8, 28),
                color: [25; 3],
                ..style
            },
        ),
        MarkKind::Replace => return None,
        MarkKind::Step => Mark::Number(a, step, style),
        MarkKind::Highlight => Mark::Tint(r),
        MarkKind::Box => Mark::Rectangle(r, style),
        MarkKind::Ellipse => Mark::Ellipse(r, style),
        MarkKind::Arrow if a != b => Mark::Arrow(a, b, style),
        MarkKind::Arrow => return None,
        MarkKind::Spotlight => Mark::Spotlight(r),
        MarkKind::Mosaic => Mark::Mosaic(r, 12),
    })
}
