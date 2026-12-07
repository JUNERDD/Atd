use super::{Frame, layout};
use crate::win32::{
    SystemAppearance,
    dpi_geometry::{Rect, pixels},
};
use ai_win_core::localization::Locale;
use windows::{
    Win32::{
        Foundation::HWND,
        Graphics::{
            Direct2D::{Common::*, *},
            DirectWrite::*,
            Gdi::{
                COLOR_HIGHLIGHT, COLOR_HIGHLIGHTTEXT, COLOR_WINDOW, COLOR_WINDOWTEXT, GetSysColor,
            },
        },
    },
    core::{Result, w},
};

#[derive(Default)]
pub(super) struct Renderer {
    drawings: Option<ID2D1HwndRenderTarget>,
}

impl Renderer {
    pub(super) fn paint(
        &mut self,
        hwnd: HWND,
        scene: &Scene<'_>,
        appearance: &SystemAppearance,
    ) -> bool {
        let colors = Palette::read(appearance);
        if self.draw(hwnd, scene, colors).is_ok() {
            return true;
        }
        self.drawings.take();
        self.draw(hwnd, scene, colors).is_ok()
    }

    fn draw(&mut self, hwnd: HWND, scene: &Scene<'_>, colors: Palette) -> Result<()> {
        let client = scene.client;
        let size = D2D_SIZE_U {
            width: client.width.max(1) as u32,
            height: client.height.max(1) as u32,
        };
        // SAFETY: The target and formats only refer to this painting HWND on its own STA.
        unsafe {
            if self.drawings.is_none() {
                let factory: ID2D1Factory =
                    D2D1CreateFactory(D2D1_FACTORY_TYPE_SINGLE_THREADED, None)?;
                let props = D2D1_RENDER_TARGET_PROPERTIES {
                    dpiX: 96.0,
                    dpiY: 96.0,
                    ..Default::default()
                };
                let hwnd_props = D2D1_HWND_RENDER_TARGET_PROPERTIES {
                    hwnd,
                    pixelSize: size,
                    presentOptions: D2D1_PRESENT_OPTIONS_NONE,
                };
                self.drawings = Some(factory.CreateHwndRenderTarget(&props, &hwnd_props)?);
            }
            let target = self
                .drawings
                .as_ref()
                .expect("Created Direct2D recording target");
            if target.GetPixelSize() != size {
                target.Resize(&size)?;
            }
            let write: IDWriteFactory = DWriteCreateFactory(DWRITE_FACTORY_TYPE_SHARED)?;
            let labels = text_format(&write, pixels(13.0, scene.dpi) as f32)?;
            let digits = text_format(&write, pixels(40.0, scene.dpi) as f32)?;
            let normal = target.CreateSolidColorBrush(&color(colors.text), None)?;
            let accent = target.CreateSolidColorBrush(&color(colors.button), None)?;
            let on_accent = target.CreateSolidColorBrush(&color(colors.on_button), None)?;
            target.BeginDraw();
            target.Clear(Some(&color(colors.panel)));
            match scene.frame {
                Frame::Countdown(seconds) => {
                    let heading = translate(scene.locale, "Recording starts in", "录屏即将开始");
                    write_text(
                        target,
                        &labels,
                        &normal,
                        heading,
                        line(client, scene.dpi, 8.0, 24.0),
                    );
                    write_text(
                        target,
                        &digits,
                        &normal,
                        &seconds.to_string(),
                        line(client, scene.dpi, 28.0, 60.0),
                    );
                    let [back, stop] = layout::buttons(client, scene.dpi);
                    for (index, (rect, labels_text)) in [
                        (back, translate(scene.locale, "Back", "返回")),
                        (stop, translate(scene.locale, "Cancel", "取消")),
                    ]
                    .into_iter()
                    .enumerate()
                    {
                        let is_fill = index == 1 || scene.pressed == Some(index);
                        let radius = pixels(6.0, scene.dpi) as f32;
                        let button = D2D1_ROUNDED_RECT {
                            rect: physical(rect),
                            radiusX: radius,
                            radiusY: radius,
                        };
                        if is_fill {
                            target.FillRoundedRectangle(&button, &accent);
                        } else {
                            target.DrawRoundedRectangle(&button, &normal, 1.0, None);
                        }
                        write_text(
                            target,
                            &labels,
                            if is_fill { &on_accent } else { &normal },
                            labels_text,
                            rect,
                        );
                    }
                }
                Frame::Key(key) => {
                    let cap = D2D1_ROUNDED_RECT {
                        rect: physical(inset(client, pixels(5.0, scene.dpi))),
                        radiusX: pixels(6.0, scene.dpi) as f32,
                        radiusY: pixels(6.0, scene.dpi) as f32,
                    };
                    target.DrawRoundedRectangle(&cap, &normal, 1.0, None);
                    write_text(target, &labels, &normal, key, client);
                }
            }
            target.EndDraw(None, None)
        }
    }
}

pub(super) struct Scene<'a> {
    pub(super) client: Rect,
    pub(super) dpi: u32,
    pub(super) frame: &'a Frame,
    pub(super) locale: Locale,
    pub(super) pressed: Option<usize>,
}

#[derive(Clone, Copy)]
struct Palette {
    panel: u32,
    text: u32,
    button: u32,
    on_button: u32,
}

impl Palette {
    fn read(appearance: &SystemAppearance) -> Self {
        if appearance.high_contrast {
            // SAFETY: These time-of-paint system palette entries are fixed valid indexes.
            unsafe {
                return Self {
                    panel: GetSysColor(COLOR_WINDOW),
                    text: GetSysColor(COLOR_WINDOWTEXT),
                    button: GetSysColor(COLOR_HIGHLIGHT),
                    on_button: GetSysColor(COLOR_HIGHLIGHTTEXT),
                };
            }
        }
        if appearance.dark {
            Self {
                panel: 0x00252525,
                text: 0x00fafafa,
                button: 0x00eeeeee,
                on_button: 0x00111111,
            }
        } else {
            Self {
                panel: 0x00fafafa,
                text: 0x00141414,
                button: 0x00222222,
                on_button: 0x00ffffff,
            }
        }
    }
}

fn color(native: u32) -> D2D1_COLOR_F {
    D2D1_COLOR_F {
        r: (native & 255) as f32 / 255.0,
        g: ((native >> 8) & 255) as f32 / 255.0,
        b: ((native >> 16) & 255) as f32 / 255.0,
        a: 1.0,
    }
}

fn translate(locale: Locale, en: &'static str, zh: &'static str) -> &'static str {
    if locale == Locale::SimplifiedChinese {
        zh
    } else {
        en
    }
}

fn text_format(factory: &IDWriteFactory, size: f32) -> Result<IDWriteTextFormat> {
    // SAFETY: DirectWrite copies the name and locale; the returned format is used on the STA.
    unsafe {
        let format = factory.CreateTextFormat(
            w!("Segoe UI"),
            None,
            DWRITE_FONT_WEIGHT_SEMI_BOLD,
            DWRITE_FONT_STYLE_NORMAL,
            DWRITE_FONT_STRETCH_NORMAL,
            size,
            w!(""),
        )?;
        format.SetWordWrapping(DWRITE_WORD_WRAPPING_NO_WRAP)?;
        format.SetTextAlignment(DWRITE_TEXT_ALIGNMENT_CENTER)?;
        format.SetParagraphAlignment(DWRITE_PARAGRAPH_ALIGNMENT_CENTER)?;
        Ok(format)
    }
}

fn write_text(
    target: &ID2D1HwndRenderTarget,
    format: &IDWriteTextFormat,
    brush: &ID2D1SolidColorBrush,
    text: &str,
    rect: Rect,
) {
    let utf16: Vec<u16> = text.encode_utf16().collect();
    // SAFETY: Direct2D copies no state outside this paint call. The UTF-16 text and rectangle
    // remain live through the synchronous call and are limited to the native HUD.
    unsafe {
        target.DrawText(
            &utf16,
            format,
            &physical(rect),
            brush,
            D2D1_DRAW_TEXT_OPTIONS_CLIP,
            DWRITE_MEASURING_MODE_NATURAL,
        );
    }
}

fn physical(rect: Rect) -> D2D_RECT_F {
    D2D_RECT_F {
        left: rect.x as f32,
        top: rect.y as f32,
        right: (rect.x + rect.width) as f32,
        bottom: (rect.y + rect.height) as f32,
    }
}

fn inset(rect: Rect, pad: i32) -> Rect {
    Rect {
        x: rect.x + pad,
        y: rect.y + pad,
        width: (rect.width - 2 * pad).max(0),
        height: (rect.height - 2 * pad).max(0),
    }
}

fn line(client: Rect, dpi: u32, offset: f64, height: f64) -> Rect {
    Rect {
        y: pixels(offset, dpi),
        height: pixels(height, dpi),
        ..client
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fallback_palettes_are_opaque_and_high_contrast_uses_system_colors() {
        let appearance = |dark, high_contrast| SystemAppearance {
            dark,
            high_contrast,
            reduce_transparency: true,
            accent: String::new(),
        };
        let light = Palette::read(&appearance(false, false));
        assert_ne!(light.panel, light.text);
        assert_eq!(color(light.panel).a, 1.0);
        let dark = Palette::read(&appearance(true, false));
        assert_ne!(dark.panel, light.panel);
        assert_eq!(color(dark.panel).a, 1.0);
        let contrast = Palette::read(&appearance(true, true));
        // SAFETY: COLOR_WINDOW and COLOR_WINDOWTEXT are fixed stock indices.
        assert_eq!(contrast.panel, unsafe { GetSysColor(COLOR_WINDOW) });
        // SAFETY: COLOR_WINDOWTEXT is the system palette index of the HUD text.
        assert_eq!(contrast.text, unsafe { GetSysColor(COLOR_WINDOWTEXT) });
    }
}
