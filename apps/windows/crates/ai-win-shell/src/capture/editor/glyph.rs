use super::{
    canvas::{bitmap_info, rounded},
    controls::Action,
    history::Tool,
};
use windows::Win32::{
    Foundation::{COLORREF, RECT},
    Graphics::Gdi::*,
};

const EDGE: i32 = 48;

// These masks rasterize the corresponding Lucide Capture assets already shipped by Atd.
pub(super) fn action(action: Action) -> Option<&'static [u8; 2304]> {
    Some(match action {
        Action::Tool(tool) => tool_mask(tool),
        Action::Undo => include_bytes!("glyphs/undo-2.alpha"),
        Action::Redo => include_bytes!("glyphs/redo-2.alpha"),
        Action::Ocr => include_bytes!("glyphs/scan-text.alpha"),
        Action::Long => include_bytes!("glyphs/list-ordered.alpha"),
        Action::Cancel => include_bytes!("glyphs/x.alpha"),
        Action::Pin => include_bytes!("glyphs/pin.alpha"),
        Action::Save => include_bytes!("glyphs/check.alpha"),
        _ => return None,
    })
}

fn tool_mask(tool: Tool) -> &'static [u8; 2304] {
    match tool {
        Tool::Crop => include_bytes!("glyphs/mouse-pointer-2.alpha"),
        Tool::Rectangle => include_bytes!("glyphs/square.alpha"),
        Tool::Ellipse => include_bytes!("glyphs/circle.alpha"),
        Tool::Arrow => include_bytes!("glyphs/arrow-up-right.alpha"),
        Tool::Line => include_bytes!("glyphs/slash.alpha"),
        Tool::Pen => include_bytes!("glyphs/pencil.alpha"),
        Tool::Highlight => include_bytes!("glyphs/highlighter.alpha"),
        Tool::Text => include_bytes!("glyphs/type.alpha"),
        Tool::Mosaic => include_bytes!("glyphs/grid-3x3.alpha"),
        Tool::Spotlight => include_bytes!("glyphs/focus.alpha"),
        Tool::Number => include_bytes!("glyphs/list-ordered.alpha"),
    }
}

pub(super) struct Icon {
    pub mask: &'static [u8; 2304],
    pub foreground: u8,
    pub background: [u8; 3],
}

impl Icon {
    pub unsafe fn draw(&self, dc: HDC, bounds: RECT) {
        let size = (bounds.right - bounds.left).min(bounds.bottom - bounds.top);
        let edge = (size - 10).max(8);
        let center_x = (bounds.left + bounds.right - edge) / 2;
        let center_y = (bounds.top + bounds.bottom - edge) / 2;
        let mut bgra = [0u8; 2304 * 4];
        for (&coverage, out) in self.mask.iter().zip(bgra.as_chunks_mut::<4>().0.iter_mut()) {
            let a = u16::from(coverage);
            for (&background, channel) in self.background.iter().zip(&mut out[..3]) {
                *channel = ((u16::from(background) * (255 - a) + u16::from(self.foreground) * a)
                    / 255) as u8;
            }
        }
        let [b, g, r] = self.background;
        // SAFETY: The DC belongs to WM_DRAWITEM and this complete bitmap lives through the copy.
        unsafe {
            rounded(
                dc,
                bounds,
                COLORREF(u32::from(r) | (u32::from(g) << 8) | (u32::from(b) << 16)),
                size,
            );
            SetStretchBltMode(dc, HALFTONE);
            StretchDIBits(
                dc,
                center_x,
                center_y,
                edge,
                edge,
                0,
                0,
                EDGE,
                EDGE,
                Some(bgra.as_ptr().cast()),
                &bitmap_info(EDGE, EDGE),
                DIB_RGB_COLORS,
                SRCCOPY,
            );
        }
    }
}
