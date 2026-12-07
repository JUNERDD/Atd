use std::{
    cell::{Cell, RefCell},
    collections::HashMap,
    rc::Rc,
    time::{Duration, Instant},
};

use ai_win_core::relay::path::{NormalizedPath, RawUrl};
use webview2_com::{
    ContentLoadingEventHandler, FrameCreatedEventHandler, FrameNavigationStartingEventHandler,
    LaunchingExternalUriSchemeEventHandler, Microsoft::Web::WebView2::Win32::*,
    NavigationCompletedEventHandler, NavigationStartingEventHandler,
    NewWindowRequestedEventHandler, ProcessFailedEventHandler,
};
use windows::core::{Interface, Result};

use super::web_string;
use crate::view_scheme::ViewDocument;

pub(crate) type ExternalLink = Rc<dyn Fn(String)>;

#[derive(Debug)]
pub(crate) struct NavigationLock {
    origin: String,
    pending_main: RefCell<String>,
    permitted_frame: RefCell<HashMap<String, Vec<Instant>>>,
}

impl NavigationLock {
    pub fn new(origin: String) -> Self {
        Self {
            origin,
            pending_main: RefCell::new(String::new()),
            permitted_frame: RefCell::default(),
        }
    }

    pub fn entering_document(&self, uri: &str) -> bool {
        let pending = self.pending_main.borrow();
        !pending.is_empty() && without_fragment(&pending) == without_fragment(uri)
    }

    pub fn consume_frame(&self, uri: &str) -> bool {
        let mut permits = self.permitted_frame.borrow_mut();
        let Some(timestamps) = permits.get_mut(without_fragment(uri)) else {
            return false;
        };
        while let Some(time) = timestamps.pop() {
            if time.elapsed() < Duration::from_secs(3) {
                return true;
            }
        }
        false
    }

    fn permit_frame(&self, uri: &str) {
        let mut permits = self.permitted_frame.borrow_mut();
        permits.retain(|_, times| {
            times.retain(|time| time.elapsed() < Duration::from_secs(3));
            !times.is_empty()
        });
        if permits.len() < 256 {
            let times = permits.entry(without_fragment(uri).to_owned()).or_default();
            if times.len() < 16 {
                times.push(Instant::now());
            }
        }
    }

    pub fn install(
        self: &Rc<Self>,
        web: &ICoreWebView2,
        subscriptions: &mut Vec<Subscription>,
        on_navigation: Rc<dyn Fn()>,
        on_external: Option<ExternalLink>,
        on_failure: Rc<dyn Fn(COREWEBVIEW2_PROCESS_FAILED_KIND)>,
        health: Rc<RefCell<crate::navigation_health::NavigationHealth>>,
    ) -> Result<()> {
        let lock = Rc::clone(self);
        let mut token = 0;
        let starting_health = health.clone();
        let starting = NavigationStartingEventHandler::create(Box::new(move |_, args| {
            if let Some(args) = args {
                // SAFETY: WebView2 passes args on the owning STA and Uri allocates its string.
                unsafe {
                    args.SetCancel(true)?;
                    let uri = web_string(|out| args.Uri(out))?;
                    let same_origin = RawUrl::parse(&uri, &lock.origin).ok().is_some_and(|url| {
                        NormalizedPath::parse(url.path).is_ok_and(|path| !path.is_api())
                    });
                    if same_origin {
                        lock.pending_main.replace(uri);
                        let mut id = 0;
                        args.NavigationId(&mut id)?;
                        starting_health.borrow_mut().accepted(id);
                        args.SetCancel(false)?;
                    } else {
                        let mut initiated = windows::core::BOOL(0);
                        args.IsUserInitiated(&mut initiated)?;
                        if initiated.as_bool()
                            && let Some(external) = &on_external
                            && url::Url::parse(&uri).is_ok_and(|url| {
                                matches!(url.scheme(), "http" | "https") && url.host().is_some()
                            })
                        {
                            external(uri);
                        }
                    }
                }
            }
            Ok(())
        }));
        // SAFETY: Subscription and callback state belong to the calling WebView2 STA.
        unsafe { web.add_NavigationStarting(&starting, &mut token)? };
        subscriptions.push(Subscription::Navigation(token));

        let completed = NavigationCompletedEventHandler::create(Box::new(move |_, args| {
            if let Some(args) = args {
                let mut id = 0;
                let mut success = windows::core::BOOL(0);
                let mut error = COREWEBVIEW2_WEB_ERROR_STATUS_UNKNOWN;
                // SAFETY: These values describe this top-level navigation on its owning STA.
                unsafe {
                    args.NavigationId(&mut id)?;
                    args.IsSuccess(&mut success)?;
                    args.WebErrorStatus(&mut error)?;
                }
                health.borrow_mut().completed(
                    id,
                    success.as_bool(),
                    error == COREWEBVIEW2_WEB_ERROR_STATUS_OPERATION_CANCELED,
                );
            }
            Ok(())
        }));
        // SAFETY: The subscription is removed when the owning WebView is dropped.
        unsafe { web.add_NavigationCompleted(&completed, &mut token)? };
        subscriptions.push(Subscription::Completed(token));

        let lock = Rc::clone(self);
        let reset = Rc::clone(&on_navigation);
        let loading = ContentLoadingEventHandler::create(Box::new(move |_, _| {
            lock.permitted_frame.borrow_mut().clear();
            lock.pending_main.borrow_mut().clear();
            reset();
            Ok(())
        }));
        // SAFETY: The handler is retained by this webview on its STA.
        unsafe { web.add_ContentLoading(&loading, &mut token)? };
        subscriptions.push(Subscription::Content(token));

        let failed = ProcessFailedEventHandler::create(Box::new(move |_, args| {
            if let Some(args) = args {
                let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED;
                // SAFETY: Process failure diagnostics belong to this event on the WebView STA.
                unsafe { args.ProcessFailedKind(&mut kind)? };
                if matches!(
                    kind,
                    COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED
                        | COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED
                ) {
                    on_navigation();
                    on_failure(kind);
                }
            }
            Ok(())
        }));
        // SAFETY: The handler is retained by this webview on its STA.
        unsafe { web.add_ProcessFailed(&failed, &mut token)? };
        subscriptions.push(Subscription::Process(token));

        let new_window = NewWindowRequestedEventHandler::create(Box::new(|_, args| {
            if let Some(args) = args {
                // SAFETY: WebView2 passes args on the owning STA.
                unsafe { args.SetHandled(true)? };
            }
            Ok(())
        }));
        // SAFETY: The handler is retained by this webview on its STA.
        unsafe { web.add_NewWindowRequested(&new_window, &mut token)? };
        subscriptions.push(Subscription::NewWindow(token));

        let external_scheme =
            LaunchingExternalUriSchemeEventHandler::create(Box::new(|_, args| {
                if let Some(args) = args {
                    // SAFETY: External scheme disposition is set on the same STA as the callback.
                    unsafe { args.SetCancel(true)? };
                }
                Ok(())
            }));
        let with_external: ICoreWebView2_18 = web.cast()?;
        // SAFETY: The handler is retained by this webview on its STA.
        unsafe { with_external.add_LaunchingExternalUriScheme(&external_scheme, &mut token)? };
        subscriptions.push(Subscription::External(with_external, token));

        let renderer = self.origin == ai_win_core::relay::path::RENDERER_ORIGIN;
        let lock = Rc::clone(self);
        let frames = FrameCreatedEventHandler::create(Box::new(move |_, args| {
            if let Some(args) = args {
                // SAFETY: The frame and the event args belong to the WebView2 STA.
                let frame = unsafe { args.Frame()? };
                lock.watch_frame(&frame, renderer)?;
            }
            Ok(())
        }));
        let with_frames: ICoreWebView2_4 = web.cast()?;
        // SAFETY: The handler is retained by this webview on its STA.
        unsafe { with_frames.add_FrameCreated(&frames, &mut token)? };
        subscriptions.push(Subscription::Frames(with_frames, token));
        Ok(())
    }

    fn watch_frame(self: &Rc<Self>, frame: &ICoreWebView2Frame, renderer: bool) -> Result<()> {
        let lock = Rc::clone(self);
        let previous = Cell::new(false);
        let handler = FrameNavigationStartingEventHandler::create(Box::new(move |_, args| {
            if let Some(args) = args {
                // SAFETY: WebView2 passes args on the frame's owning STA.
                unsafe {
                    args.SetCancel(true)?;
                    let target = web_string(|out| args.Uri(out))?;
                    if target == "about:blank" {
                        // Blink's first empty frame has no independent script. A later
                        // about:blank navigation must not reset permission for this frame.
                        return Ok(());
                    }
                    let fresh = !previous.replace(true);
                    let document = ViewDocument::parse(&target);
                    let allowed = renderer
                        && match document {
                            Some(ViewDocument::View(_)) => true,
                            // The first content navigation on a fresh direct child is the
                            // renderer's initial src. An existing child never acquires that grant.
                            Some(ViewDocument::Plugin(_)) => fresh,
                            None => false,
                        };
                    if allowed {
                        lock.permit_frame(&target);
                        args.SetCancel(false)?;
                    }
                }
            }
            Ok(())
        }));
        let frame: ICoreWebView2Frame2 = frame.cast()?;
        let mut token = 0;
        // SAFETY: The lifetime of the handler is the frame. It owns no reference to the frame.
        unsafe { frame.add_NavigationStarting(&handler, &mut token) }
    }
}

fn without_fragment(url: &str) -> &str {
    url.split_once('#').map_or(url, |(url, _)| url)
}

#[derive(Debug)]
pub(crate) enum Subscription {
    Navigation(i64),
    Completed(i64),
    Content(i64),
    Process(i64),
    NewWindow(i64),
    External(ICoreWebView2_18, i64),
    Frames(ICoreWebView2_4, i64),
    Resource(i64),
    Message(i64),
}

impl Subscription {
    pub(crate) fn remove(self, web: &ICoreWebView2) {
        // SAFETY: Tokens were registered on this same WebView2 STA and are removed once.
        let _ = unsafe {
            match self {
                Self::Completed(token) => web.remove_NavigationCompleted(token),
                Self::Navigation(token) => web.remove_NavigationStarting(token),
                Self::Content(token) => web.remove_ContentLoading(token),
                Self::Process(token) => web.remove_ProcessFailed(token),
                Self::NewWindow(token) => web.remove_NewWindowRequested(token),
                Self::External(web, token) => web.remove_LaunchingExternalUriScheme(token),
                Self::Frames(web, token) => web.remove_FrameCreated(token),
                Self::Resource(token) => web.remove_WebResourceRequested(token),
                Self::Message(token) => web.remove_WebMessageReceived(token),
            }
        };
    }
}
