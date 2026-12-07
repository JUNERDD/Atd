use std::{
    cell::{Cell, RefCell},
    collections::HashMap,
    rc::Rc,
    sync::Arc,
};

use ai_win_core::relay::{headers::Headers, path::RawUrl};
use tokio::{sync::oneshot, task::AbortHandle};
use webview2_com::{Microsoft::Web::WebView2::Win32::*, WebResourceRequestedEventHandler};
use windows::core::{BOOL, HSTRING, Interface, Result, w};

use super::{
    navigation_lock::{NavigationLock, Subscription},
    request_body::RequestBody,
    request_forward::{Page, fetch},
    stream_body, web_string,
};
use crate::{
    Endpoint, RelayState,
    request_gate::{
        MAX_RENDERER_BODY, MAX_USER_APP_BODY, Request, Target, read_method, trusted_source,
    },
    response::Response,
};

const MAX_PENDING_REQUESTS: usize = 256;

pub(crate) struct Resources {
    relay: Arc<RelayState>,
    environment: ICoreWebView2Environment,
    pending: RefCell<HashMap<u64, Pending>>,
    next: Cell<u64>,
    wake: Arc<dyn Fn() + Send + Sync>,
}

impl Resources {
    pub fn new(
        relay: Arc<RelayState>,
        environment: ICoreWebView2Environment,
        wake: Arc<dyn Fn() + Send + Sync>,
    ) -> Self {
        Self {
            relay,
            environment,
            pending: RefCell::default(),
            next: Cell::new(0),
            wake,
        }
    }

    pub fn install(
        self: &Rc<Self>,
        web: &ICoreWebView2,
        page: Page,
        lock: Rc<NavigationLock>,
        subscriptions: &mut Vec<Subscription>,
    ) -> Result<()> {
        let callback = Rc::downgrade(self);
        let handler = WebResourceRequestedEventHandler::create(Box::new(move |sender, args| {
            if let (Some(resources), Some(web), Some(args)) = (callback.upgrade(), sender, args)
                && resources.request(&page, &lock, &web, &args).is_err()
            {
                resources.respond(&args, Response::error(403), None)?;
            }
            Ok(())
        }));
        let mut token = 0;
        let web_latest: ICoreWebView2_22 = web.cast()?;
        // SAFETY: The filter and handler are configured before the first navigation on this STA.
        unsafe {
            web.add_WebResourceRequested(&handler, &mut token)?;
            subscriptions.push(Subscription::Resource(token));
            web_latest.AddWebResourceRequestedFilterWithRequestSourceKinds(
                w!("*"),
                COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL,
                COREWEBVIEW2_WEB_RESOURCE_REQUEST_SOURCE_KINDS_ALL,
            )?;
        }
        Ok(())
    }

    fn request(
        &self,
        page: &Page,
        lock: &NavigationLock,
        web: &ICoreWebView2,
        args: &ICoreWebView2WebResourceRequestedEventArgs,
    ) -> Result<()> {
        // SAFETY: All event arguments and read-only COM calls are on the owning STA.
        let (request, source, uri, method, headers, context) = unsafe {
            let request = args.Request()?;
            let source = web_string(|out| web.Source(out))?;
            let uri = web_string(|out| request.Uri(out))?;
            let method = web_string(|out| request.Method(out))?;
            let headers = read_headers(&request.Headers()?)?;
            let mut context = COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL;
            args.ResourceContext(&mut context)?;
            (request, source, uri, method, headers, context)
        };

        if local_unintercepted(page, &uri, &source, &headers, context) {
            return Ok(());
        }

        let document = context == COREWEBVIEW2_WEB_RESOURCE_CONTEXT_DOCUMENT;
        let checked = Request {
            uri: &uri,
            method: &method,
            headers: &headers,
            source: &source,
            entering_page: lock.entering_document(&uri),
            document,
        };
        let target = match page {
            Page::Renderer(_) => checked.renderer(),
            Page::UserApp(content) => checked.user_app(content),
        };
        let target = match target {
            Ok(Target::View(_)) if !lock.consume_frame(&uri) => {
                return self.respond(args, Response::error(403), None);
            }
            Ok(target) => target,
            Err(code) => return self.respond(args, Response::error(code), None),
        };
        if matches!(target, Target::RendererApi(..) | Target::UserAppApi { .. }) {
            // DOCUMENT includes iframes and dedicated workers. The request gate also
            // requires independent, browser-supplied same-origin initiator evidence.
            let latest: ICoreWebView2WebResourceRequestedEventArgs2 = args.cast()?;
            let mut kind = COREWEBVIEW2_WEB_RESOURCE_REQUEST_SOURCE_KINDS_ALL;
            // SAFETY: Event metadata belongs to the callback on this STA.
            unsafe { latest.RequestedSourceKind(&mut kind)? };
            if kind != COREWEBVIEW2_WEB_RESOURCE_REQUEST_SOURCE_KINDS_DOCUMENT {
                return self.respond(args, Response::error(403), None);
            }
        }

        if self.pending.borrow().len() >= MAX_PENDING_REQUESTS {
            return self.respond(args, Response::error(503), None);
        }
        let body = if !read_method(&method) {
            let limit = if matches!(page, Page::Renderer(_)) {
                MAX_RENDERER_BODY
            } else {
                MAX_USER_APP_BODY
            };
            if headers
                .get("content-length")
                .and_then(|length| length.parse::<u64>().ok())
                .is_some_and(|length| length > limit as u64)
            {
                return self.respond(args, Response::error(413), None);
            }
            match RequestBody::capture(&request) {
                Ok(body) => Some(body),
                Err(status) => return self.respond(args, Response::error(status), None),
            }
        } else {
            None
        };
        // SAFETY: The STA keeps the args and deferral until pump() or teardown.
        let pending = unsafe { args.GetDeferral()? };
        let endpoint = self.relay.endpoint();
        let task_endpoint = endpoint.clone();
        let (send, receive) = oneshot::channel();
        let page = page.clone();
        let relay = Arc::clone(&self.relay);
        let wake = Arc::clone(&self.wake);
        let task = self.relay.runtime.spawn(async move {
            let response = fetch(
                &relay,
                &page,
                target,
                &method,
                headers,
                body,
                task_endpoint.as_ref(),
            )
            .await;
            if send.send(response).is_ok() {
                wake();
            }
        });
        let key = self.next.get();
        self.next.set(key + 1);
        self.pending.borrow_mut().insert(
            key,
            Pending {
                args: args.clone(),
                deferral: pending,
                abort: task.abort_handle(),
                response: receive,
                endpoint,
            },
        );
        Ok(())
    }

    pub fn pump(&self) {
        self.pending.borrow_mut().retain(|_, pending| {
            let response = match pending.response.try_recv() {
                Ok(response) => response,
                Err(oneshot::error::TryRecvError::Empty) => return true,
                Err(oneshot::error::TryRecvError::Closed) => Response::error(502),
            };
            let endpoint = pending
                .endpoint
                .as_ref()
                .filter(|_| response.authenticated)
                .cloned();
            let response = if endpoint.is_some() && endpoint != self.relay.endpoint() {
                Response::error(503)
            } else {
                response
            };
            let _ = self.respond(&pending.args, response, endpoint);
            false
        });
    }

    pub fn abort_pending(&self) {
        for (_, pending) in self.pending.borrow_mut().drain() {
            let _ = self.respond(&pending.args, Response::error(503).without_body(), None);
        }
    }

    fn respond(
        &self,
        args: &ICoreWebView2WebResourceRequestedEventArgs,
        response: Response,
        endpoint: Option<Endpoint>,
    ) -> Result<()> {
        let length = response
            .headers
            .get("content-length")
            .and_then(|value| value.parse().ok());
        let stream = stream_body::create(&self.relay, response.body, length, endpoint);
        let headers = response
            .headers
            .iter()
            .fold(String::new(), |mut text, (key, value)| {
                use std::fmt::Write;
                let _ = write!(text, "{key}: {value}\r\n");
                text
            });
        let reason = reqwest::StatusCode::from_u16(response.status)
            .ok()
            .and_then(|status| status.canonical_reason())
            .unwrap_or("Relay response");
        // SAFETY: Environment and event args are on the STA. StreamBody is agile for the
        // background reader and owns its producer.
        unsafe {
            let result = self.environment.CreateWebResourceResponse(
                stream.as_ref(),
                response.status.into(),
                &HSTRING::from(reason),
                &HSTRING::from(headers),
            )?;
            args.SetResponse(&result)
        }
    }
}

struct Pending {
    args: ICoreWebView2WebResourceRequestedEventArgs,
    deferral: ICoreWebView2Deferral,
    abort: AbortHandle,
    response: oneshot::Receiver<Response>,
    endpoint: Option<Endpoint>,
}

impl Drop for Pending {
    fn drop(&mut self) {
        self.abort.abort();
        // SAFETY: The retained deferral is only ever completed on the WebView's STA.
        unsafe {
            let _ = self.deferral.Complete();
        }
    }
}

fn local_unintercepted(
    page: &Page,
    uri: &str,
    source: &str,
    headers: &Headers,
    context: COREWEBVIEW2_WEB_RESOURCE_CONTEXT,
) -> bool {
    if !trusted_source(source, page.origin())
        || headers
            .get("origin")
            .is_some_and(|origin| origin != page.origin())
    {
        return false;
    }
    if let Some(blob) = uri.strip_prefix("blob:") {
        return RawUrl::parse(blob, page.origin()).is_ok_and(|url| url.path != "/")
            || matches!(page, Page::Renderer(_))
                && blob.starts_with("null/")
                && matches!(
                    context,
                    COREWEBVIEW2_WEB_RESOURCE_CONTEXT_IMAGE
                        | COREWEBVIEW2_WEB_RESOURCE_CONTEXT_MEDIA
                );
    }
    matches!(page, Page::Renderer(_))
        && uri.starts_with("data:")
        && matches!(
            context,
            COREWEBVIEW2_WEB_RESOURCE_CONTEXT_IMAGE
                | COREWEBVIEW2_WEB_RESOURCE_CONTEXT_FONT
                | COREWEBVIEW2_WEB_RESOURCE_CONTEXT_MEDIA
        )
}

fn read_headers(headers: &ICoreWebView2HttpRequestHeaders) -> Result<Headers> {
    let mut values = Headers::new();
    for key in [
        "accept",
        "content-type",
        "content-length",
        "origin",
        "range",
        "sec-fetch-site",
        "x-ai-relay",
    ] {
        let name = HSTRING::from(key);
        let mut present = BOOL(0);
        // SAFETY: Header names and the caller-owned buffers live through the STA call.
        unsafe {
            headers.Contains(&name, &mut present)?;
            if present.as_bool() {
                values.insert(
                    key.to_owned(),
                    web_string(|out| headers.GetHeader(&name, out))?,
                );
            }
        }
    }
    Ok(values)
}
