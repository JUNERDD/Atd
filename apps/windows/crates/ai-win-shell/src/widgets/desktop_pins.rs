mod mouse;

use super::{
    pin_input::{self, Drag},
    webview, z_order,
};
use crate::win32::windows::WindowComposition;
use ai_win_relay::environment;
use std::{
    cell::{Cell, RefCell},
    rc::Rc,
};
use webview2_com::Microsoft::Web::WebView2::Win32::{ICoreWebView2, ICoreWebView2Environment};
use windows::{
    Win32::{
        Foundation::{HINSTANCE, HWND, LPARAM, LRESULT, POINT, RECT, WPARAM},
        System::LibraryLoader::GetModuleHandleW,
        UI::{
            Input::KeyboardAndMouse::{GetCapture, ReleaseCapture, SetCapture},
            WindowsAndMessaging::*,
        },
    },
    core::{HSTRING, Result},
};

type Loaded = Rc<dyn Fn(&ICoreWebView2, bool)>;
type Failure = Rc<dyn Fn(String)>;

pub struct CardActions {
    pub open: Rc<dyn Fn(String)>,
    pub moved: Rc<dyn Fn((HWND, RECT))>,
    pub menu: Rc<dyn Fn((HWND, POINT))>,
}

pub struct Card {
    state: Rc<State>,
}

struct State {
    hwnd: Cell<HWND>,
    visible: bool,
    ghost: bool,
    document: RefCell<String>,
    composition: RefCell<Option<WindowComposition>>,
    web: RefCell<Option<ICoreWebView2>>,
    drag: Cell<Option<Drag>>,
    moved: Cell<bool>,
    on_frame: Rc<dyn Fn((HWND, RECT))>,
    menu: Option<Rc<dyn Fn((HWND, POINT))>>,
}

pub enum Mode {
    Pin(CardActions),
    Ghost,
    Preview,
}

impl Card {
    pub fn register() -> Result<()> {
        // SAFETY: The class name and callback live for the process lifetime, on the shell STA.
        unsafe {
            let instance = HINSTANCE(GetModuleHandleW(None)?.0);
            let class = WNDCLASSW {
                hInstance: instance,
                lpszClassName: z_order::CLASS,
                lpfnWndProc: Some(procedure),
                hCursor: LoadCursorW(None, IDC_ARROW)?,
                ..Default::default()
            };
            if RegisterClassW(&class) == 0 {
                return Err(windows::core::Error::from_thread());
            }
        }
        Ok(())
    }

    pub fn create(
        environment: &ICoreWebView2Environment,
        name: &str,
        rect: RECT,
        document: String,
        mode: Mode,
        loaded: Loaded,
        failed: Failure,
    ) -> Result<Self> {
        let ghost = matches!(mode, Mode::Ghost);
        let fallback: Rc<dyn Fn((HWND, RECT))> = Rc::new(|_| {});
        let (open, on_frame, menu) = match mode {
            Mode::Pin(actions) => (Some(actions.open), actions.moved, Some(actions.menu)),
            Mode::Ghost | Mode::Preview => (None, fallback, None),
        };
        let state = Rc::new(State {
            hwnd: Cell::default(),
            visible: open.is_some() || ghost,
            ghost,
            document: RefCell::new(document),
            composition: RefCell::default(),
            web: RefCell::default(),
            drag: Cell::default(),
            moved: Cell::default(),
            on_frame,
            menu,
        });
        // SAFETY: The borrowed state survives all synchronous creation callbacks. Card::drop
        // destroys its HWND before releasing its last owned reference to State.
        let hwnd = unsafe {
            CreateWindowExW(
                WS_EX_TOOLWINDOW
                    | WS_EX_NOACTIVATE
                    | WS_EX_NOREDIRECTIONBITMAP
                    | if ghost {
                        WS_EX_TRANSPARENT
                    } else {
                        WINDOW_EX_STYLE::default()
                    },
                z_order::CLASS,
                &HSTRING::from(name),
                WS_POPUP,
                rect.left,
                rect.top,
                rect.right - rect.left,
                rect.bottom - rect.top,
                None,
                None,
                Some(HINSTANCE(GetModuleHandleW(None)?.0)),
                Some(Rc::as_ptr(&state).cast()),
            )
        }?;
        state.hwnd.set(hwnd);
        let card = Self { state };
        z_order::protect(hwnd);
        if ghost {
            // SAFETY: This is the same STA that owns the renderer's physical mouse press.
            // The transient card owns capture only while that drag is live.
            unsafe {
                SetCapture(hwnd);
                if GetCapture() != hwnd || SetTimer(Some(hwnd), 1, 16, None) == 0 {
                    return Err(windows::core::Error::from_thread());
                }
            }
        }
        let weak = Rc::downgrade(&card.state);
        environment::create_renderer_controller(environment, hwnd, move |created| {
            let Some(state) = weak.upgrade() else {
                if let Ok((_, controller)) = created {
                    // SAFETY: The asynchronous controller completed on this overridden STA.
                    let _ = unsafe { controller.Close() };
                }
                return;
            };
            let setup = created.and_then(|(input, controller)| {
                let composition = WindowComposition::attach(hwnd, input, controller.clone())?;
                let weak = Rc::downgrade(&state);
                let complete = Rc::new(move |web: &ICoreWebView2, success| {
                    if let Some(state) = weak.upgrade()
                        && state.visible
                        && success
                    {
                        // SAFETY: The callback still owns the live pin HWND on its STA.
                        unsafe {
                            let _ = ShowWindow(state.hwnd.get(), SW_SHOWNOACTIVATE);
                        }
                        if state.ghost {
                            ghost_move(&state);
                        } else {
                            z_order::bottom(state.hwnd.get());
                        }
                    }
                    loaded(web, success);
                });
                let web = webview::configure(&controller, open, complete)?;
                composition.visible(true);
                state.composition.replace(Some(composition));
                resize(&state);
                state.web.replace(Some(web.clone()));
                webview::navigate(&web, &state.document.borrow())
            });
            if let Err(error) = setup {
                failed(error.to_string());
            }
        })?;
        Ok(card)
    }

    pub fn update(&self, document: String, rect: RECT) -> Result<()> {
        if self.state.drag.get().is_none() {
            place(&self.state, rect);
        }
        if *self.state.document.borrow() == document {
            return Ok(());
        }
        self.state.document.replace(document);
        if let Some(web) = self.state.web.borrow().as_ref() {
            webview::navigate(web, &self.state.document.borrow())?;
        }
        Ok(())
    }

    pub fn check_cancel(&self) {
        if pin_input::escaped()
            && let Some(drag) = self.state.drag.take()
        {
            place(&self.state, drag.original);
            // SAFETY: The preliminary drag belongs to this STA.
            let _ = unsafe { ReleaseCapture() };
        }
    }
}

impl Drop for Card {
    fn drop(&mut self) {
        self.state.web.borrow_mut().take();
        self.state.composition.borrow_mut().take();
        // SAFETY: HWND was created by this STA, and the State pointer is still live.
        unsafe {
            if self.state.ghost {
                let _ = KillTimer(Some(self.state.hwnd.get()), 1);
                if GetCapture() == self.state.hwnd.get() {
                    let _ = ReleaseCapture();
                }
            }
            let _ = DestroyWindow(self.state.hwnd.get());
        }
    }
}

fn place(state: &State, bounds: RECT) {
    // SAFETY: Positioning belongs to this window's STA and never activates or raises it.
    let _ = unsafe {
        SetWindowPos(
            state.hwnd.get(),
            Some(HWND_BOTTOM),
            bounds.left,
            bounds.top,
            bounds.right - bounds.left,
            bounds.bottom - bounds.top,
            SWP_NOACTIVATE,
        )
    };
}

fn ghost_move(state: &State) {
    let Some(point) = pin_input::cursor() else {
        return;
    };
    let mut rect = RECT::default();
    // SAFETY: The transient drag card owns this live HWND and needs no activation.
    unsafe {
        if GetWindowRect(state.hwnd.get(), &mut rect).is_ok() {
            let _ = SetWindowPos(
                state.hwnd.get(),
                Some(HWND_TOPMOST),
                point.x - (rect.right - rect.left) / 2,
                point.y - (rect.bottom - rect.top) / 2,
                0,
                0,
                SWP_NOSIZE | SWP_NOACTIVATE,
            );
        }
    }
}

fn resize(state: &State) {
    let mut rect = RECT::default();
    // SAFETY: State owns the HWND and rect is writable on the STA.
    if unsafe { GetClientRect(state.hwnd.get(), &mut rect) }.is_ok()
        && let Some(composition) = state.composition.borrow().as_ref()
    {
        composition.resize(rect);
    }
}

unsafe extern "system" fn procedure(
    hwnd: HWND,
    msg: u32,
    keys: WPARAM,
    location: LPARAM,
) -> LRESULT {
    // SAFETY: The card owns State through WM_NCDESTROY; no raw pointer survives.
    unsafe {
        if msg == WM_NCCREATE {
            let create = &*(location.0 as *const CREATESTRUCTW);
            SetWindowLongPtrW(hwnd, GWLP_USERDATA, create.lpCreateParams as isize);
        }
        let pointer = GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *const State;
        if let Some(state) = pointer.as_ref() {
            match msg {
                WM_NCDESTROY => {
                    SetWindowLongPtrW(hwnd, GWLP_USERDATA, 0);
                }
                WM_WINDOWPOSCHANGING if !state.ghost => z_order::constrain(location),
                WM_TIMER if state.ghost => {
                    ghost_move(state);
                    return LRESULT(0);
                }
                WM_NCHITTEST if state.ghost => return LRESULT(HTTRANSPARENT as isize),
                _ if state.ghost && matches!(msg, WM_MOUSEMOVE | WM_LBUTTONUP | WM_LBUTTONDOWN) => {
                    return LRESULT(0);
                }
                WM_SIZE => resize(state),
                WM_MOVE => {
                    if let Some(view) = state.composition.borrow().as_ref() {
                        view.parent_moved();
                    }
                }
                WM_DPICHANGED if state.visible => {
                    let frame = *(location.0 as *const RECT);
                    place(state, frame);
                    (state.on_frame)((hwnd, frame));
                    return LRESULT(0);
                }
                WM_MOUSEACTIVATE => return LRESULT(MA_NOACTIVATE as isize),
                WM_ERASEBKGND => return LRESULT(1),
                z_order::REVEAL if state.visible => {
                    let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
                    z_order::bottom(hwnd);
                    return LRESULT(0);
                }
                _ if state.visible && mouse::mouse(state, hwnd, msg, keys, location) => {
                    return LRESULT(0);
                }
                _ => {}
            }
        }
        DefWindowProcW(hwnd, msg, keys, location)
    }
}
