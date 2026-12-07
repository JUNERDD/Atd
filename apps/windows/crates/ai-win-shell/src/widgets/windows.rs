use super::{
    desktop_pins::{Card, CardActions, Mode},
    pin_input,
    pins_model::{Face, Pin, size},
    presentation, preview_capture,
    sync_controller::Data,
};
use crate::{
    app::module_windows::ModuleWindows,
    capabilities::shell_modules::RendererCall,
    win32::windows::{monitor_at_cursor, monitor_of},
};
use ai_win_core::localization::Locale;
use std::{
    cell::{Cell, RefCell},
    collections::{BTreeMap, VecDeque},
    rc::Rc,
    time::{Duration, Instant},
};
use windows::Win32::{
    Foundation::{HWND, POINT, RECT},
    Graphics::Gdi::{MONITOR_DEFAULTTONULL, MonitorFromRect},
};

#[derive(Debug)]
pub enum Action {
    Open(String, String),
    Move(String, (HWND, RECT)),
    Menu(String, (HWND, POINT)),
}

#[derive(Default)]
pub struct Windows {
    cards: BTreeMap<String, Card>,
    preview: Vec<(Instant, Rc<Cell<bool>>, Card)>,
    actions: Rc<RefCell<VecDeque<Action>>>,
}

impl Windows {
    pub fn reconcile(&mut self, windows: &ModuleWindows, pins: &[Pin], data: &Data) {
        let Ok((env, locale)) = windows.widget_environment() else {
            return;
        };
        self.cards
            .retain(|id, _| pins.iter().any(|pin| pin.app_id.0 == *id));
        for pin in pins {
            let app = &pin.app_id.0;
            let title = data
                .app(app)
                .and_then(|info| info["name"].as_str())
                .unwrap_or("Atd");
            let html = presentation::html(
                data,
                app,
                pin.widget.as_ref(),
                locale == Locale::SimplifiedChinese,
            );
            let Some(frame) = onscreen(pin.bounds()) else {
                continue;
            };
            if let Some(card) = self.cards.get(app) {
                let _ = card.update(html, frame);
                continue;
            }
            let open = queue(&self.actions, app, Action::Open);
            let moved = queue(&self.actions, app, Action::Move);
            let menu = queue(&self.actions, app, Action::Menu);
            let card = Card::create(
                &env,
                title,
                frame,
                html,
                Mode::Pin(CardActions { open, moved, menu }),
                Rc::new(|_, _| {}),
                Rc::new(|error| eprintln!("Could not render desktop pin: {error}")),
            );
            if let Ok(card) = card {
                self.cards.insert(app.clone(), card);
            }
        }
    }

    pub fn tick(&mut self) -> Vec<Action> {
        self.preview.retain(|(started, done, _)| {
            !done.get() && started.elapsed() < Duration::from_secs(10)
        });
        for card in self.cards.values() {
            card.check_cancel();
        }
        self.actions.borrow_mut().drain(..).collect()
    }

    pub fn preview(
        &mut self,
        windows: &ModuleWindows,
        data: &Data,
        app: &str,
        face: &Face,
        reply: RendererCall,
    ) {
        if self.preview.len() >= 4 {
            reply.complete(Err("Widget preview is busy. Try again shortly.".into()));
            return;
        }
        let (env, locale) = match windows.widget_environment() {
            Ok(value) => value,
            Err(error) => {
                reply.complete(Err(error));
                return;
            }
        };
        let (width, height) = size(Some(face));
        let frame = RECT {
            left: 0,
            top: 0,
            right: width,
            bottom: height,
        };
        let page = presentation::html(data, app, Some(face), locale == Locale::SimplifiedChinese);
        let done = Rc::new(Cell::new(false));
        let caller = Rc::new(RefCell::new(Some(reply)));
        let completed = caller.clone();
        let loaded_done = done.clone();
        let loaded = Rc::new(
            move |web: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2, success| {
                if let Some(reply) = completed.borrow_mut().take() {
                    if success {
                        preview_capture::snapshot(web, reply, loaded_done.clone());
                    } else {
                        reply.complete(Err("WebView2 could not load the widget preview.".into()));
                        loaded_done.set(true);
                    }
                }
            },
        );
        let finished = caller.clone();
        let failed_done = done.clone();
        let failed = Rc::new(move |error| {
            if let Some(reply) = finished.borrow_mut().take() {
                reply.complete(Err(error));
            }
            failed_done.set(true);
        });
        match Card::create(
            &env,
            "Atd",
            frame,
            page,
            Mode::Preview,
            loaded,
            failed.clone(),
        ) {
            Ok(card) => self.preview.push((Instant::now(), done, card)),
            Err(error) => failed(error.to_string()),
        }
    }
}

fn queue<T: 'static>(
    queue: &Rc<RefCell<VecDeque<Action>>>,
    id: &str,
    wrap: fn(String, T) -> Action,
) -> Rc<dyn Fn(T)> {
    let queue = queue.clone();
    let id = id.to_owned();
    Rc::new(move |data| {
        if queue.borrow().len() < 48 {
            queue.borrow_mut().push_back(wrap(id.clone(), data));
        }
    })
}

pub fn frame_for(
    owner: HWND,
    position: Option<POINT>,
    face: Option<&Face>,
    existing: &[Pin],
) -> Result<[i32; 4], String> {
    let monitor = position
        .and_then(|_| monitor_at_cursor())
        .or_else(|| monitor_of(owner))
        .or_else(monitor_at_cursor)
        .ok_or("No desktop display is available.")?;
    let (width, height) = size(face);
    let px =
        |logical| ((f64::from(logical) * f64::from(monitor.dpi.max(96))) / 96.0).round() as i32;
    let width = px(width).min(monitor.work.width);
    let height = px(height).min(monitor.work.height);
    let work = monitor.work;
    let gap = px(16);
    let origin = if let Some(point) = position {
        (
            point.x.saturating_sub(width / 2),
            point.y.saturating_sub(height / 2),
        )
    } else {
        let columns = (work.width / (width + gap)).max(1);
        (0..24)
            .find_map(|index| {
                let x = work.x + gap + (index % columns) * (width + gap);
                let y = work.y + gap + (index / columns) * (height + gap);
                let free = existing.iter().map(Pin::bounds).all(|placed| {
                    x >= placed.right
                        || x + width <= placed.left
                        || y >= placed.bottom
                        || y + height <= placed.top
                });
                (free && y + height <= work.y + work.height).then_some((x, y))
            })
            .unwrap_or((work.x + gap, work.y + gap))
    };
    Ok([
        origin.0.clamp(work.x, work.x + work.width - width),
        origin.1.clamp(work.y, work.y + work.height - height),
        width,
        height,
    ])
}

fn onscreen(bounds: RECT) -> Option<RECT> {
    // SAFETY: The pointer is an initialized rectangle and the monitor handle is borrowed.
    if unsafe { MonitorFromRect(&bounds, MONITOR_DEFAULTTONULL) }.is_invalid() {
        let monitor = monitor_at_cursor()?;
        let work = monitor.work;
        let width = (bounds.right - bounds.left).min(work.width);
        let height = (bounds.bottom - bounds.top).min(work.height);
        Some(RECT {
            left: work.x,
            top: work.y,
            right: work.x + width,
            bottom: work.y + height,
        })
    } else {
        Some(bounds)
    }
}

pub fn desktop_drop() -> Option<POINT> {
    let point = pin_input::cursor()?;
    pin_input::desktop_at(point).then_some(point)
}
