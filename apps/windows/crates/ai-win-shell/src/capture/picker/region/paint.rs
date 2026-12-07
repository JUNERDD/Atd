use super::*;

impl State {
    pub(super) fn paint(&self, hwnd: HWND) {
        let data = self.pixels.borrow();
        let Some(frame) = data.as_ref() else { return };
        self.canvas.borrow_mut().paint_image(hwnd, frame);
        let mut client = RECT::default();
        // SAFETY: Paint only our own window after the frozen frame has been composited.
        unsafe {
            if GetClientRect(hwnd, &mut client).is_err() {
                return;
            }
            let scale = (f64::from(client.right) / f64::from(frame.width))
                .min(f64::from(client.bottom) / f64::from(frame.height));
            let w = (f64::from(frame.width) * scale).round() as i32;
            let h = (f64::from(frame.height) * scale).round() as i32;
            let (x, y) = ((client.right - w) / 2, (client.bottom - h) / 2);
            self.display.set(RECT {
                left: x,
                top: y,
                right: x + w,
                bottom: y + h,
            });
            let dc = GetDC(Some(hwnd));
            if dc.is_invalid() {
                return;
            }
            let drag = self.start.get().filter(|(a, b)| {
                let (u, v) = self.end.get();
                a.abs_diff(u).max(b.abs_diff(v)) >= 4
            });
            let outline = if let Some((x, y)) = drag {
                let (u, v) = self.end.get();
                Some(RECT {
                    left: x.min(u),
                    top: y.min(v),
                    right: x.max(u),
                    bottom: y.max(v),
                })
            } else {
                self.highlight.get().map(|a| {
                    let px = |v: u32| x + (f64::from(v) * scale).round() as i32;
                    let py = |v: u32| y + (f64::from(v) * scale).round() as i32;
                    RECT {
                        left: px(a.left),
                        top: py(a.top),
                        right: px(a.right),
                        bottom: py(a.bottom),
                    }
                })
            };
            if let Some(r) = outline {
                let brush = CreateSolidBrush(COLORREF(0xffa147));
                if !brush.is_invalid() {
                    FrameRect(dc, &r, brush);
                    let _ = DeleteObject(brush.into());
                }
            }
            let dpi = windows::Win32::UI::HiDpi::GetDpiForWindow(hwnd).max(96);
            let hint = match (self.targets.is_empty(), self.zh) {
                (true, true) => "拖动框选 · 双击使用整张图片 · Esc 取消",
                (true, false) => "Drag to select · Double-click for the full image · Esc to cancel",
                (false, true) => "点击高亮控件 · 拖动框选 · Esc 取消",
                (false, false) => "Click the highlighted control · Drag to select · Esc to cancel",
            };
            let mut text: Vec<u16> = hint.encode_utf16().collect();
            let height = 38 * dpi as i32 / 96;
            let width = (600 * dpi as i32 / 96).min(client.right);
            let top = client.bottom - height - 22;
            let mut rect = RECT {
                left: (client.right - width) / 2,
                top,
                right: (client.right + width) / 2,
                bottom: top + height,
            };
            let brush = CreateSolidBrush(COLORREF(0x1c1c1c));
            if !brush.is_invalid() {
                let old = SelectObject(dc, brush.into());
                let _ = RoundRect(
                    dc,
                    rect.left,
                    rect.top,
                    rect.right,
                    rect.bottom,
                    height,
                    height,
                );
                SelectObject(dc, old);
                let _ = DeleteObject(brush.into());
            }
            SetBkMode(dc, TRANSPARENT);
            SetTextColor(dc, COLORREF(0xffffff));
            DrawTextW(
                dc,
                &mut text,
                &mut rect,
                DT_CENTER | DT_SINGLELINE | DT_VCENTER | DT_NOPREFIX,
            );
            ReleaseDC(Some(hwnd), dc);
        }
    }
}
