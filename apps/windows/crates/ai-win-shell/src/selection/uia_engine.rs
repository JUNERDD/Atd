use super::{
    Failure, NATIVE_TEXT_LIMIT, clipboard_copy,
    monitor::Gesture,
    toolbar_probe::Proof,
    uia_read_text::{read_ranges, selected_range},
    uia_reader::{focused, same_element, selection},
    worker::{Answer, Request},
    wps_adapter::{Wps, unix_millis},
    wps_sample::{RECENT_MS, Sample},
    write_target::{Mode, Recorded, random_id},
};
use ai_win_core::capabilities::arbiter::DeviceArbiter;
use std::time::{Duration, Instant};
use windows::Win32::{
    System::Com::{CLSCTX_INPROC_SERVER, CoCreateInstance},
    UI::Accessibility::{CUIAutomation8, IUIAutomation2, IUIAutomationElement},
};

const PROVIDER_TIMEOUT_MS: u32 = 250;

pub(super) struct Engine {
    automation: IUIAutomation2,
    reserve: Option<Reservation>,
    gesture: Option<Proof>,
    write: Option<Recorded>,
    wps: Option<Wps>,
    cells: Option<CellProof>,
    devices: DeviceArbiter,
    serial: u64,
}

struct Reservation {
    id: u64,
    target: super::target::Identity,
    element: IUIAutomationElement,
    expires: Instant,
    gate: super::worker::Gate,
}

struct CellProof {
    id: u64,
    identity: super::target::Identity,
    element: IUIAutomationElement,
    since: u64,
    sample: Sample,
    expires: Instant,
}

impl Engine {
    pub(super) fn open(
        relay: std::sync::Arc<ai_win_relay::RelayState>,
        devices: DeviceArbiter,
    ) -> Result<Self, Failure> {
        // SAFETY: This worker has initialized its MTA. The class and requested interface are
        // Windows' signed in-process UI Automation implementation.
        let automation: IUIAutomation2 =
            unsafe { CoCreateInstance(&CUIAutomation8, None, CLSCTX_INPROC_SERVER) }
                .map_err(|_| Failure::Unavailable)?;
        // SAFETY: Provider timeouts are configured before this MTA uses the engine.
        unsafe {
            automation
                .SetConnectionTimeout(PROVIDER_TIMEOUT_MS)
                .map_err(|_| Failure::Unavailable)?;
            automation
                .SetTransactionTimeout(PROVIDER_TIMEOUT_MS)
                .map_err(|_| Failure::Unavailable)?;
        }
        Ok(Self {
            automation,
            reserve: None,
            gesture: None,
            write: None,
            wps: Wps::open(relay),
            cells: None,
            devices,
            serial: 0,
        })
    }

    pub(super) fn probe(&mut self, request: &Request) -> Result<u64, Failure> {
        self.reserve = None;
        let element = focused(&self.automation, request)?;
        self.serial = self.serial.wrapping_add(1);
        self.reserve = Some(Reservation {
            id: self.serial,
            target: request.target.identity,
            element,
            expires: Instant::now() + super::CONSENT_AGE,
            gate: request.gate.clone(),
        });
        Ok(self.serial)
    }

    pub(super) fn reap(&mut self) {
        if self
            .write
            .as_ref()
            .is_some_and(|record| !record.offer.active())
        {
            self.write = None;
        }
        if self
            .cells
            .as_ref()
            .is_some_and(|proof| proof.expires <= Instant::now())
        {
            self.cells = None;
        }
        if self
            .reserve
            .as_ref()
            .is_some_and(|reserve| reserve.expires <= Instant::now() || !(reserve.gate)())
        {
            self.reserve = None;
        }
    }

    pub(super) fn probe_toolbar(
        &mut self,
        request: &Request,
        gesture: Gesture,
    ) -> Result<Answer, Failure> {
        self.gesture = None;
        self.cells = None;
        self.serial = self.serial.wrapping_add(1);
        if let Some(wps) = self.wps.as_ref().filter(|_| Wps::is_spreadsheet(request))
            && let Some(since) = gesture.since
        {
            let element = focused(&self.automation, request)?;
            if let Some(sample) = wps.observe(request, since) {
                if !sample.has_content() {
                    return Err(Failure::NoSelection);
                }
                let after = focused(&self.automation, request)?;
                same_element(&self.automation, request, &element, &after)?;
                let now = unix_millis().ok_or(Failure::Unavailable)?;
                let remaining = sample.remaining_ms(now);
                if remaining == 0 {
                    return Err(Failure::NoSelection);
                }
                let expires = Instant::now() + Duration::from_millis(remaining);
                self.cells = Some(CellProof {
                    id: self.serial,
                    identity: request.target.identity,
                    element,
                    since,
                    sample,
                    expires,
                });
                return Ok(Answer::Toolbar {
                    proof: self.serial,
                    cell_deadline: Some(expires),
                });
            }
        }
        self.gesture = Some(Proof::probe(
            &self.automation,
            request,
            gesture,
            self.serial,
        )?);
        Ok(Answer::Toolbar {
            proof: self.serial,
            cell_deadline: None,
        })
    }

    pub(super) fn capture_toolbar(
        &mut self,
        request: &Request,
        proof: u64,
    ) -> Result<Answer, Failure> {
        if let Some(cells) = self.cells.take() {
            self.write = None;
            if cells.id != proof
                || cells.identity != request.target.identity
                || cells.expires <= Instant::now()
            {
                return Err(Failure::TargetChanged);
            }
            let before = focused(&self.automation, request)?;
            same_element(&self.automation, request, &cells.element, &before)?;
            let sample = self
                .wps
                .as_ref()
                .and_then(|wps| wps.observe(request, cells.since))
                .filter(|sample| cells.sample.unchanged(sample))
                .ok_or(Failure::TargetChanged)?;
            let after = focused(&self.automation, request)?;
            same_element(&self.automation, request, &cells.element, &after)?;
            return cells_answer(sample);
        }
        let observed = self.gesture.take().ok_or(Failure::TargetChanged)?;
        observed.confirm(&self.automation, request, proof)?;
        self.summon(request, true, false)
    }

    pub(super) fn summon(
        &mut self,
        request: &Request,
        selection_wanted: bool,
        allow_cells: bool,
    ) -> Result<Answer, Failure> {
        self.write = None;
        let element = focused(&self.automation, request)?;
        let cells = self.recent_cells(request, &element)?;
        if let Some(cells) = cells {
            return if allow_cells {
                cells_answer(cells)
            } else {
                Err(Failure::NoSelection)
            };
        }
        let ranges = selection(&element, request)?;
        self.write = Recorded::capture(request, &element, &ranges).ok();
        let capture = if selection_wanted {
            self.read_selected(request, &element, &ranges, NATIVE_TEXT_LIMIT)
        } else {
            Err(Failure::NoSelection)
        };
        let after = focused(&self.automation, request)?;
        same_element(&self.automation, request, &element, &after)?;
        Ok(Answer::Summoned {
            capture,
            write: self.write.as_ref().map(|recorded| recorded.offer.clone()),
        })
    }

    pub(super) fn prepare_write(
        &mut self,
        request: &Request,
        token: &str,
        mode: Mode,
        focused: bool,
    ) -> Result<(), Failure> {
        let record = self.write.as_mut().ok_or(Failure::TargetChanged)?;
        record.prepare(&self.automation, request, token, mode, focused)
    }

    pub(super) fn revalidate_write(
        &self,
        request: &Request,
        token: &str,
        first: bool,
        collapse: bool,
    ) -> Result<(), Failure> {
        let record = self.write.as_ref().ok_or(Failure::TargetChanged)?;
        record.revalidate(&self.automation, request, token, first, collapse)
    }

    pub(super) fn read(
        &mut self,
        request: &Request,
        reservation: Option<u64>,
        limit: usize,
    ) -> Result<String, Failure> {
        self.reap();
        let previous = self.reserve.take();
        let element = focused(&self.automation, request)?;
        if let Some(expected) = reservation {
            let consent = previous
                .filter(|consent| {
                    consent.id == expected
                        && consent.target == request.target.identity
                        && consent.expires > Instant::now()
                })
                .ok_or(Failure::TargetChanged)?;
            same_element(&self.automation, request, &consent.element, &element)?;
        }
        if self.recent_cells(request, &element)?.is_some() {
            return Err(Failure::NoSelection);
        }
        let ranges = selection(&element, request)?;
        let text = self.read_selected(request, &element, &ranges, limit)?;
        let after = focused(&self.automation, request)?;
        same_element(&self.automation, request, &element, &after)?;
        request.live()?;
        Ok(text)
    }

    fn read_selected(
        &self,
        request: &Request,
        element: &IUIAutomationElement,
        ranges: &windows::Win32::UI::Accessibility::IUIAutomationTextRangeArray,
        limit: usize,
    ) -> Result<String, Failure> {
        match read_ranges(ranges, request, limit) {
            Err(Failure::Unavailable) if !Wps::is_spreadsheet(request) => {
                let initial = selected_range(ranges, request)?;
                clipboard_copy::read(&self.devices, request, limit, || {
                    let current = focused(&self.automation, request)?;
                    same_element(&self.automation, request, element, &current)?;
                    let ranges = selection(&current, request)?;
                    let range = selected_range(&ranges, request)?;
                    // SAFETY: Both ranges still belong to the proven non-password UIA element.
                    if !unsafe { range.Compare(&initial) }.is_ok_and(|same| same.as_bool()) {
                        return Err(Failure::TargetChanged);
                    }
                    request.live()
                })
            }
            result => result,
        }
    }

    fn recent_cells(
        &self,
        request: &Request,
        original: &IUIAutomationElement,
    ) -> Result<Option<Sample>, Failure> {
        let Some(wps) = self.wps.as_ref().filter(|_| Wps::is_spreadsheet(request)) else {
            return Ok(None);
        };
        let sample =
            unix_millis().and_then(|now| wps.observe(request, now.saturating_sub(RECENT_MS)));
        request.live()?;
        if sample.is_some() {
            let after = focused(&self.automation, request)?;
            same_element(&self.automation, request, original, &after)?;
        }
        Ok(sample)
    }
}

fn cells_answer(sample: Sample) -> Result<Answer, Failure> {
    if !sample.has_content() {
        return Err(Failure::NoSelection);
    }
    random_id().map(Answer::Cells)
}
