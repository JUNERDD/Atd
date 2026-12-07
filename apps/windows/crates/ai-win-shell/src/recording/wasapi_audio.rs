use super::{
    endpoint_permit::{self, Key, Permit},
    pcm::{Packet, Source},
    process_loopback,
    qpc::Reference,
};
#[path = "wasapi_stream.rs"]
mod stream;

use std::{
    sync::{
        Arc,
        atomic::{AtomicU8, Ordering},
    },
    time::{Duration, Instant},
};
use stream::Stream;
use wasapi::{
    DeviceEnumerator, DeviceEventCallbacks, DeviceEventRegistration, Direction, Role, WasapiError,
};

pub(super) use super::pcm::RATE;
pub(super) const CHANNELS: u32 = super::pcm::CHANNELS as u32;
const MIC: u8 = 1;
const SYSTEM: u8 = 2;
const RETRY: Duration = Duration::from_secs(1);

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) struct Options {
    pub microphone: bool,
    pub system: bool,
}

impl Options {
    pub fn any(self) -> bool {
        self.microphone || self.system
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) struct State {
    pub microphone: bool,
    pub system: bool,
    pub includes_atd: bool,
}

#[derive(Clone, Copy, Debug)]
pub(super) enum Failure {
    MicrophonePermission,
    SystemPermission,
    AudioUnavailable,
}

#[derive(Clone, Default)]
pub(super) struct Endpoints {
    bound: bool,
    microphone: Option<String>,
    render_fallback: Option<String>,
}

impl Endpoints {
    fn bind(&mut self, options: Options, enumerator: &DeviceEnumerator) -> Result<(), Failure> {
        if self.bound {
            return Ok(());
        }
        let find = |direction| enumerator.get_default_device(direction)?.get_id();
        if options.microphone {
            self.microphone = Some(find(Direction::Capture).map_err(|error| {
                if process_loopback::permission_denied(&error) {
                    Failure::MicrophonePermission
                } else {
                    Failure::AudioUnavailable
                }
            })?);
        }
        if options.system {
            self.render_fallback = find(Direction::Render).ok();
        }
        self.bound = true;
        Ok(())
    }
}

pub(super) struct Audio {
    options: Options,
    endpoints: Endpoints,
    enumerator: DeviceEnumerator,
    _notifications: Option<DeviceEventRegistration>,
    changed: Arc<AtomicU8>,
    microphone: Option<Stream>,
    system: Option<Stream>,
    includes_atd: bool,
    retry: Instant,
}

impl Audio {
    pub fn start(
        options: Options,
        endpoints: &mut Endpoints,
        allowed: &impl Fn() -> bool,
        strict: bool,
    ) -> Result<Option<Self>, Failure> {
        if !options.any() {
            return Ok(None);
        }
        let enumerator = DeviceEnumerator::new().map_err(|_| Failure::AudioUnavailable)?;
        endpoints.bind(options, &enumerator)?;
        let changed = Arc::new(AtomicU8::new(0));
        let mut callbacks = DeviceEventCallbacks::new();
        let event = changed.clone();
        callbacks.set_default_device_callback(move |direction, role, _| {
            if role == Role::Console {
                let bit = if direction == Direction::Capture {
                    MIC
                } else {
                    SYSTEM
                };
                event.fetch_or(bit, Ordering::AcqRel);
            }
        });
        let event = changed.clone();
        callbacks.set_device_removed_callback(move |_| {
            event.fetch_or(MIC | SYSTEM, Ordering::AcqRel);
        });
        let notifications = enumerator.register_notification_callback(callbacks).ok();
        let mut audio = Self {
            options,
            endpoints: endpoints.clone(),
            enumerator,
            _notifications: notifications,
            changed,
            microphone: None,
            system: None,
            includes_atd: false,
            retry: Instant::now() + RETRY,
        };
        let started = audio.reopen(MIC | SYSTEM, strict, allowed);
        if !allowed() {
            return Ok(None);
        }
        started?;
        Ok(Some(audio))
    }

    pub fn collect(
        &mut self,
        clock: &Reference,
        allowed: &impl Fn() -> bool,
        mut emit: impl FnMut(Source, Packet),
    ) -> Result<State, Failure> {
        let mut changed = self.changed.swap(0, Ordering::AcqRel);
        if !collect(
            &mut self.microphone,
            Failure::MicrophonePermission,
            clock,
            allowed,
            |packet| {
                emit(Source::Microphone, packet);
            },
        )? {
            changed |= MIC;
        }
        if !collect(
            &mut self.system,
            Failure::SystemPermission,
            clock,
            allowed,
            |packet| {
                emit(Source::System, packet);
            },
        )? {
            changed |= SYSTEM;
        }
        if Instant::now() >= self.retry {
            if self.options.microphone && self.microphone.is_none() {
                changed |= MIC;
            }
            if self.options.system && self.system.is_none() {
                changed |= SYSTEM;
            }
            self.retry = Instant::now() + RETRY;
        }
        self.reopen(changed, false, allowed)?;
        Ok(self.state())
    }

    pub fn state(&self) -> State {
        State {
            microphone: self.microphone.is_some(),
            system: self.system.is_some(),
            includes_atd: self.system.is_some() && self.includes_atd,
        }
    }

    fn reopen(
        &mut self,
        changed: u8,
        strict: bool,
        allowed: &impl Fn() -> bool,
    ) -> Result<(), Failure> {
        // Prefer the virtual process device first. Its asynchronous activation must settle
        // before the microphone is started. This also keeps endpoint fallback explicit.
        if self.options.system
            && changed & SYSTEM != 0
            && (self.system.is_none() || self.includes_atd)
            && allowed()
        {
            self.system.take();
            self.includes_atd = false;
            let preferred = permit(Key::ProcessLoopback).and_then(|permit| {
                process_loopback::exclude_atd(allowed)
                    .and_then(|client| Stream::open(client, permit, allowed))
            });
            let result = match preferred {
                Err(ref error) if allowed() && process_loopback::unsupported(error) => {
                    self.includes_atd = true;
                    endpoint_stream(
                        &self.enumerator,
                        self.endpoints.render_fallback.as_deref(),
                        allowed,
                    )
                }
                result => result,
            };
            self.system = stream(result, Failure::SystemPermission, strict)?;
        }
        if self.options.microphone && changed & MIC != 0 && allowed() {
            self.microphone.take();
            self.microphone = stream(
                endpoint_stream(
                    &self.enumerator,
                    self.endpoints.microphone.as_deref(),
                    allowed,
                ),
                Failure::MicrophonePermission,
                strict,
            )?;
        }
        Ok(())
    }
}

fn endpoint_stream(
    enumerator: &DeviceEnumerator,
    endpoint: Option<&str>,
    allowed: &impl Fn() -> bool,
) -> Result<Stream, WasapiError> {
    if !allowed() {
        return Err(abort());
    }
    let endpoint = endpoint.ok_or_else(|| {
        windows::core::Error::from(windows::core::HRESULT::from_win32(
            windows::Win32::Foundation::ERROR_NOT_FOUND.0,
        ))
    })?;
    let permit = permit(Key::Device(endpoint.to_owned()))?;
    let endpoint = enumerator.get_device(endpoint)?;
    if !allowed() {
        return Err(abort());
    }
    Stream::open(endpoint.get_iaudioclient()?, permit, allowed)
}

fn permit(key: Key) -> Result<Permit<'static>, WasapiError> {
    endpoint_permit::acquire(key).ok_or_else(|| {
        windows::core::Error::from(windows::core::HRESULT::from_win32(
            windows::Win32::Foundation::ERROR_BUSY.0,
        ))
        .into()
    })
}

fn abort() -> WasapiError {
    windows::core::Error::from(windows::Win32::Foundation::E_ABORT).into()
}

fn stream(
    result: Result<Stream, WasapiError>,
    access: Failure,
    strict: bool,
) -> Result<Option<Stream>, Failure> {
    match result {
        Ok(stream) => Ok(Some(stream)),
        Err(error) if process_loopback::permission_denied(&error) => Err(access),
        Err(_) if strict => Err(Failure::AudioUnavailable),
        Err(_) => Ok(None),
    }
}

fn collect(
    source: &mut Option<Stream>,
    access: Failure,
    clock: &Reference,
    allowed: &impl Fn() -> bool,
    mut emit: impl FnMut(Packet),
) -> Result<bool, Failure> {
    match source
        .as_mut()
        .map(|stream| stream.collect(clock, allowed, &mut emit))
    {
        Some(Err(error)) if process_loopback::permission_denied(&error) => Err(access),
        Some(Err(_)) => {
            source.take();
            Ok(false)
        }
        _ => Ok(true),
    }
}
