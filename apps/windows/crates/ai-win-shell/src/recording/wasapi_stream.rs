use super::{CHANNELS, RATE, abort};
use crate::capabilities::surfaces::recording::endpoint_permit::Permit;
use std::collections::VecDeque;
use wasapi::{
    AudioCaptureClient, AudioClient, Direction, Handle, SampleType, StreamMode, WasapiError,
    WaveFormat,
};

const BYTES_PER_FRAME: usize = CHANNELS as usize * 2;
const MAX_BUFFER: usize = RATE as usize * BYTES_PER_FRAME / 2;

pub(super) struct Stream {
    client: AudioClient,
    capture: AudioCaptureClient,
    event: Handle,
    samples: VecDeque<u8>,
    _permit: Permit<'static>,
}

impl Stream {
    pub(super) fn open(
        mut client: AudioClient,
        permit: Permit<'static>,
        allowed: &impl Fn() -> bool,
    ) -> Result<Self, WasapiError> {
        if !allowed() {
            return Err(abort());
        }
        let format = WaveFormat::new(
            16,
            16,
            SampleType::Int,
            RATE as usize,
            CHANNELS as usize,
            Some(3),
        );
        client.initialize_client(
            &format,
            Direction::Capture,
            StreamMode::EventsShared {
                autoconvert: true,
                buffer_duration_hns: 1_000_000,
            },
            None,
        )?;
        if !allowed() {
            return Err(abort());
        }
        let event = client.set_get_eventhandle()?;
        let capture = client.get_audiocaptureclient()?;
        if !allowed() {
            return Err(abort());
        }
        let stream = Self {
            client,
            capture,
            event,
            samples: VecDeque::new(),
            _permit: permit,
        };
        stream.client.start_stream()?;
        if !allowed() {
            return Err(abort());
        }
        Ok(stream)
    }

    pub(super) fn collect(&mut self, allowed: &impl Fn() -> bool) -> Result<(), WasapiError> {
        if !allowed() {
            return Err(abort());
        }
        if self.event.wait_for_event(0).is_err() {
            return Ok(());
        }
        for _ in 0..64 {
            if !allowed() {
                return Err(abort());
            }
            if self.capture.get_next_packet_size()?.unwrap_or_default() == 0 {
                break;
            }
            if !allowed() {
                return Err(abort());
            }
            self.capture.read_from_device_to_deque(&mut self.samples)?;
        }
        let excess = self.samples.len().saturating_sub(MAX_BUFFER);
        self.samples.drain(..excess);
        Ok(())
    }

    pub(super) fn take_sample(&mut self) -> i16 {
        if self.samples.len() < 2 {
            return 0;
        }
        i16::from_le_bytes([
            self.samples.pop_front().unwrap(),
            self.samples.pop_front().unwrap(),
        ])
    }
}

impl Drop for Stream {
    fn drop(&mut self) {
        let _ = self.client.stop_stream();
    }
}
