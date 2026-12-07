use super::history::{Point, Region, Style};
use crate::capture::texture::Pixels;
#[cfg(windows)]
use {
    super::canvas::bitmap_info,
    windows::{
        Win32::{
            Foundation::{COLORREF, RECT},
            Graphics::Gdi::*,
        },
        core::{PCWSTR, w},
    },
};

#[derive(Clone, Copy)]
pub(super) enum Font {
    Ui,
    Serif,
    Mono,
}

impl Font {
    pub fn name(self) -> &'static str {
        match self {
            Self::Ui => "Segoe UI",
            Self::Serif => "Georgia",
            Self::Mono => "Consolas",
        }
    }
    #[cfg(windows)]
    fn face(self) -> PCWSTR {
        match self {
            Self::Ui => w!("Segoe UI"),
            Self::Serif => w!("Georgia"),
            Self::Mono => w!("Consolas"),
        }
    }
}

#[cfg(all(test, not(windows)))]
pub(super) fn draw(_: &mut Pixels, _: Point, _: &str, _: Style) -> Result<(), String> {
    panic!("native point text is outside the portable fixtures")
}

#[cfg(all(test, not(windows)))]
pub(super) fn draw_in(_: &mut Pixels, _: Region, _: &str, _: Style) -> Result<(), String> {
    panic!("native region text is outside the portable fixtures")
}

#[cfg(windows)]
pub(super) fn draw(
    pixels: &mut Pixels,
    point: Point,
    text: &str,
    style: Style,
) -> Result<(), String> {
    let left = point.x.max(0);
    let top = point.y.max(0);
    let units = text.encode_utf16().take(512).collect::<Vec<_>>();
    let width = (units.len() as i32 * style.text_size * 2).min(pixels.width as i32 - left);
    let height = (style.text_size * 2).min(pixels.height as i32 - top);
    draw_units(
        pixels,
        Region {
            low: Point { x: left, y: top },
            high: Point {
                x: left + width,
                y: top + height,
            },
        },
        units,
        style,
        DT_SINGLELINE,
    )
}

#[cfg(windows)]
pub(super) fn draw_in(
    pixels: &mut Pixels,
    region: Region,
    text: &str,
    style: Style,
) -> Result<(), String> {
    let bounds = Region {
        low: Point::default(),
        high: Point {
            x: pixels.width as i32,
            y: pixels.height as i32,
        },
    };
    draw_units(
        pixels,
        region.within(bounds),
        text.encode_utf16().take(2000).collect(),
        style,
        DT_WORDBREAK,
    )
}

#[cfg(windows)]
fn draw_units(
    pixels: &mut Pixels,
    region: Region,
    mut units: Vec<u16>,
    style: Style,
    flags: DRAW_TEXT_FORMAT,
) -> Result<(), String> {
    let Point { x: left, y: top } = region.low;
    let width = region.width();
    let height = region.height();
    if units.is_empty() || width <= 0 || height <= 0 {
        return Ok(());
    }
    // SAFETY: The compatible DC, locally allocated bitmap and selected font remain valid while
    // rasterizing the text. All read/write offsets are limited to the corresponding image rows.
    unsafe {
        let surface = Surface::open(width, height, style)?;
        let row_bytes = width as usize * 4;
        let target = std::slice::from_raw_parts_mut(surface.bits, row_bytes * height as usize);
        for row in 0..height as usize {
            let offset = ((top as usize + row) * pixels.width as usize + left as usize) * 4;
            target[row * row_bytes..(row + 1) * row_bytes]
                .copy_from_slice(&pixels.bgra[offset..offset + row_bytes]);
        }
        let [blue, green, red] = style.color;
        SetBkMode(surface.dc, TRANSPARENT);
        SetTextColor(
            surface.dc,
            COLORREF(u32::from(red) | (u32::from(green) << 8) | (u32::from(blue) << 16)),
        );
        let mut rect = RECT {
            left: 0,
            top: 0,
            right: width,
            bottom: height,
        };
        DrawTextW(surface.dc, &mut units, &mut rect, flags | DT_NOPREFIX);
        if !GdiFlush().as_bool() {
            return Err("Windows could not draw the annotation text.".into());
        }
        for row in 0..height as usize {
            let offset = ((top as usize + row) * pixels.width as usize + left as usize) * 4;
            let old = &mut pixels.bgra[offset..offset + row_bytes];
            for (destination, source) in old.as_chunks_mut::<4>().0.iter_mut().zip(
                target[row * row_bytes..(row + 1) * row_bytes]
                    .as_chunks::<4>()
                    .0,
            ) {
                if destination[..3] != source[..3] {
                    destination[..3].copy_from_slice(&source[..3]);
                    destination[3] = 255;
                }
            }
        }
    }
    Ok(())
}

#[cfg(windows)]
struct Surface {
    dc: HDC,
    bitmap: HBITMAP,
    font: HFONT,
    previous_bitmap: HGDIOBJ,
    previous_font: HGDIOBJ,
    bits: *mut u8,
}
#[cfg(windows)]
impl Surface {
    unsafe fn open(width: i32, height: i32, style: Style) -> Result<Self, String> {
        // SAFETY: GDI accepts a top-down DIB with a bounded positive width and a negative height.
        unsafe {
            let dc = CreateCompatibleDC(None);
            if dc.is_invalid() {
                return Err("Windows could not allocate a text surface.".into());
            }
            let mut value = Self {
                dc,
                bitmap: HBITMAP::default(),
                font: HFONT::default(),
                previous_bitmap: HGDIOBJ::default(),
                previous_font: HGDIOBJ::default(),
                bits: std::ptr::null_mut(),
            };
            let mut bits = std::ptr::null_mut();
            value.bitmap = CreateDIBSection(
                Some(dc),
                &bitmap_info(width, height),
                DIB_RGB_COLORS,
                &mut bits,
                None,
                0,
            )
            .map_err(|err| err.to_string())?;
            if bits.is_null() {
                return Err("Windows could not map the text surface.".into());
            }
            value.bits = bits.cast();
            value.font = CreateFontW(
                -style.text_size,
                0,
                0,
                0,
                400,
                0,
                0,
                0,
                DEFAULT_CHARSET,
                OUT_DEFAULT_PRECIS,
                CLIP_DEFAULT_PRECIS,
                ANTIALIASED_QUALITY,
                0,
                style.font.face(),
            );
            if value.font.is_invalid() {
                return Err("The annotation font is unavailable.".into());
            }
            value.previous_bitmap = SelectObject(dc, HGDIOBJ(value.bitmap.0));
            value.previous_font = SelectObject(dc, HGDIOBJ(value.font.0));
            Ok(value)
        }
    }
}
#[cfg(windows)]
impl Drop for Surface {
    fn drop(&mut self) {
        // SAFETY: Restore the DC's aged objects before releasing only the objects we own.
        unsafe {
            if !self.previous_bitmap.is_invalid() {
                let _ = SelectObject(self.dc, self.previous_bitmap);
            }
            if !self.previous_font.is_invalid() {
                let _ = SelectObject(self.dc, self.previous_font);
            }
            if !self.bitmap.is_invalid() {
                let _ = DeleteObject(HGDIOBJ(self.bitmap.0));
            }
            if !self.font.is_invalid() {
                let _ = DeleteObject(HGDIOBJ(self.font.0));
            }
            let _ = DeleteDC(self.dc);
        }
    }
}
