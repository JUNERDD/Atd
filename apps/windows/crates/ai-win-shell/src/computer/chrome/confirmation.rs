use ai_win_core::capabilities::{
    arbiter::DeviceResource,
    surfaces::{DocumentToken, RendererSurface},
};
use std::{
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    thread,
};
use windows::Win32::Foundation::HWND;

use super::super::{browser, choice};
use super::{
    Chrome,
    session::{Channel, Prompt},
};

#[derive(Default)]
pub struct Confirmations(Option<Job>);

struct Job {
    consent: Arc<Consent>,
    cancelled: Arc<AtomicBool>,
    owner: Option<DocumentToken>,
    result: mpsc::Receiver<Option<usize>>,
}

enum Consent {
    Pair {
        install: String,
        id: String,
        browser: &'static str,
        code: String,
    },
    Renew(super::session::renewal::Renewal),
}

impl Consent {
    fn alive(&self, channel: &Channel) -> bool {
        match self {
            Self::Pair {
                install, id, code, ..
            } => channel.pair_alive(install, id, code),
            Self::Renew(renewal) => channel.renewal_alive(renewal),
        }
    }

    fn message(&self) -> String {
        match self {
            Self::Pair { browser, code, .. } => format!(
                "{browser} wants to connect to Atd. The extension should show the same code: {code}."
            ),
            Self::Renew(renewal) => format!(
                "The verified certificate for {} changed. Forget its existing pairings and allow pairing with this new certificate?\n\nPreviously trusted: {}\nNew certificate: {}",
                renewal.browser.label, renewal.prior, renewal.browser.fingerprint
            ),
        }
    }

    fn finish(&self, channel: &Channel, accepted: Option<bool>) {
        match self {
            Self::Pair {
                install, id, code, ..
            } => channel.confirm(install, id, code, accepted),
            Self::Renew(renewal) if accepted == Some(true) => {
                let _ = channel.confirm_renewal(renewal);
            }
            Self::Renew(_) => (),
        }
    }
}

impl Confirmations {
    pub fn start(&mut self, prompt: Prompt, chrome: &Chrome) {
        let (consent, owner) = match prompt {
            Prompt::Pair {
                install,
                id,
                browser,
                code,
            } => (
                Consent::Pair {
                    install,
                    id,
                    browser,
                    code,
                },
                None,
            ),
            Prompt::Renew(renewal) => {
                let Some(document) = *chrome.renewal_owner.borrow() else {
                    return;
                };
                (Consent::Renew(renewal), Some(document))
            }
            _ => return,
        };
        if self.0.is_some() || !consent.alive(&chrome.channel) || !current(chrome, owner) {
            consent.finish(&chrome.channel, None);
            return;
        }
        let surface = owner.map_or(RendererSurface::Panel, DocumentToken::surface);
        if surface == RendererSurface::Panel
            && chrome
                .windows
                .owner(surface)
                .is_ok_and(|owner| !owner.visible)
        {
            let _ = chrome.windows.show(surface, false);
        }
        let (Ok(lease), Ok(window)) = (
            chrome.devices.claim(&[DeviceResource::Dialog]),
            chrome.windows.owner(surface),
        ) else {
            consent.finish(&chrome.channel, None);
            return;
        };
        let hwnd = window.hwnd.0 as usize;
        let (tx, result) = mpsc::sync_channel(1);
        let channel = chrome.channel.clone();
        let wake = chrome.wake.clone();
        let consent = Arc::new(consent);
        let cancelled = Arc::new(AtomicBool::new(false));
        let worker_consent = consent.clone();
        let worker_cancelled = cancelled.clone();
        thread::spawn(move || {
            let _lease = lease;
            let stop = || {
                worker_cancelled.load(Ordering::Acquire)
                    || !browser::screen_unlocked()
                    || !worker_consent.alive(&channel)
            };
            let buttons = ["Cancel".into(), "Connect".into()];
            let response = if stop() {
                None
            } else {
                choice::choose(
                    HWND(hwnd as *mut _),
                    "Atd for Chrome",
                    &worker_consent.message(),
                    &buttons,
                    &stop,
                )
            };
            let _ = tx.send(response);
            wake();
        });
        self.0 = Some(Job {
            consent,
            cancelled,
            owner,
            result,
        });
    }

    pub fn drain(&mut self, chrome: &Chrome) {
        let Some(job) = &self.0 else {
            return;
        };
        if !current(chrome, job.owner) {
            job.cancelled.store(true, Ordering::Release);
        }
        let result = match job.result.try_recv() {
            Ok(value) => value,
            Err(mpsc::TryRecvError::Empty) => return,
            Err(mpsc::TryRecvError::Disconnected) => None,
        };
        let job = self.0.take().expect("job was checked");
        if !job.cancelled.load(Ordering::Acquire) && browser::screen_unlocked() {
            job.consent.finish(&chrome.channel, Some(result == Some(1)));
        }
    }

    pub fn cancel(&self) {
        if let Some(job) = &self.0 {
            job.cancelled.store(true, Ordering::Release);
        }
    }
}

fn current(chrome: &Chrome, owner: Option<DocumentToken>) -> bool {
    owner.is_none_or(|document| chrome.windows.document(document.surface()) == Some(document))
}
