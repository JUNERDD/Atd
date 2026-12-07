//! Stitch frames from one user-selected capture source. Capture owns source identity, access,
//! and cancellation. This module compares only frames from that admitted source.

#[cfg(windows)]
pub(super) mod auto_scroll;
mod rows;

use super::texture::Pixels;
use rows::{Edges, Match, Rows};
use std::collections::VecDeque;

const MAX_PIXELS: usize = 32_000_000;
const MAX_FRAME_EDGE: usize = 16_384;
const NO_MEMORY: &str = "Windows could not allocate the long screenshot.";
const CANCELLED: &str = "The long screenshot was cancelled.";

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum Progress {
    /// The verified frame adds no pixels, including scrolling inside the recorded extent.
    Still,
    Grew,
    /// No single matching position was verified. The existing image is unchanged.
    Unmatched,
    /// The output has reached its pixel budget.
    Limit,
}

pub(super) struct Stitch {
    first: Pixels,
    reference: Rows,
    position: i64,
    body: Option<Body>,
    limited: bool,
}

struct Body {
    edges: Edges,
    data: VecDeque<u8>,
    first_row: i64,
    last_row: i64,
}

impl Stitch {
    #[cfg(test)]
    pub(super) fn new(first: Pixels) -> Result<Self, String> {
        Self::new_cancellable(first, || false)
    }

    pub(super) fn new_cancellable(
        first: Pixels,
        cancelled: impl Fn() -> bool,
    ) -> Result<Self, String> {
        ensure_active(&cancelled)?;
        validate(&first)?;
        let reference = Rows::read(&first, &cancelled)?;
        Ok(Self {
            first,
            reference,
            position: 0,
            body: None,
            limited: false,
        })
    }

    #[cfg(test)]
    pub(super) fn push(&mut self, next: Pixels) -> Result<Progress, String> {
        self.push_cancellable(next, || false)
    }

    pub(super) fn push_cancellable(
        &mut self,
        next: Pixels,
        cancelled: impl Fn() -> bool,
    ) -> Result<Progress, String> {
        self.push_budgeted(next, cancelled, MAX_PIXELS)
    }

    fn push_budgeted(
        &mut self,
        next: Pixels,
        cancelled: impl Fn() -> bool,
        pixel_budget: usize,
    ) -> Result<Progress, String> {
        ensure_active(&cancelled)?;
        if self.limited {
            return Ok(Progress::Limit);
        }
        validate(&next)?;
        if next.width != self.first.width || next.height != self.first.height {
            return Err("The selected long-screenshot source changed size.".into());
        }
        let proposed = Rows::read(&next, &cancelled)?;
        let known = self.body.as_ref().map(|body| body.edges);
        let (step, edges) = match proposed.compare(&self.reference, known, &cancelled)? {
            Match::Still => return Ok(Progress::Still),
            Match::Unmatched => return Ok(Progress::Unmatched),
            Match::Moved { offset, edges } => (offset, edges),
        };
        ensure_active(&cancelled)?;
        let stride = self.first.width as usize * 4;
        let height = self.first.height as usize;
        let mut new_body = if self.body.is_none() {
            Some(Body::new(&self.first, edges, stride)?)
        } else {
            None
        };
        let body = self.body.as_mut().or(new_body.as_mut()).ok_or(NO_MEMORY)?;
        let position = self.position + step;
        let start = position + edges.top as i64;
        let end = position + (height - edges.bottom) as i64;
        if start >= body.last_row || end <= body.first_row {
            return Ok(Progress::Unmatched);
        }
        let max_rows =
            (pixel_budget / next.width as usize).saturating_sub(edges.top + edges.bottom);
        let room = max_rows
            .checked_sub(body.rows())
            .ok_or("The frame exceeds the screenshot limit.")?;
        let mut outcome = Progress::Still;
        if end > body.last_row {
            let wanted = (end - body.last_row) as usize;
            let fit = wanted.min(room);
            let from = (body.last_row - position) as usize * stride;
            body.reserve(fit * stride, max_rows * stride)?;
            ensure_active(&cancelled)?;
            body.data
                .extend(next.bgra[from..from + fit * stride].iter().copied());
            body.last_row += fit as i64;
            outcome = if fit == room {
                Progress::Limit
            } else {
                Progress::Grew
            };
        } else if start < body.first_row {
            let wanted = (body.first_row - start) as usize;
            let fit = wanted.min(room);
            let until = (body.first_row - position) as usize * stride;
            body.reserve(fit * stride, max_rows * stride)?;
            ensure_active(&cancelled)?;
            for byte in next.bgra[until - fit * stride..until].iter().rev() {
                body.data.push_front(*byte);
            }
            body.first_row -= fit as i64;
            outcome = if fit == room {
                Progress::Limit
            } else {
                Progress::Grew
            };
        }
        if self.body.is_none() {
            self.body = new_body;
        }
        self.reference = proposed;
        self.position = position;
        self.limited = outcome == Progress::Limit;
        Ok(outcome)
    }

    pub(super) fn finish(self) -> Pixels {
        let Some(mut body) = self.body else {
            return self.first;
        };
        let stride = self.first.width as usize * 4;
        let footer = (self.first.height as usize - body.edges.bottom) * stride;
        let header = body.edges.top * stride;
        let height = body.rows() + body.edges.top + body.edges.bottom;
        for &byte in self.first.bgra[..header].iter().rev() {
            body.data.push_front(byte);
        }
        body.data.extend(self.first.bgra[footer..].iter().copied());
        Pixels {
            width: self.first.width,
            height: height as u32,
            bgra: Vec::from(body.data),
        }
    }
}

impl Body {
    fn new(frame: &Pixels, edges: Edges, stride: usize) -> Result<Self, String> {
        let first_row = edges.top;
        let last_row = frame.height as usize - edges.bottom;
        let mut data = VecDeque::new();
        data.try_reserve_exact(frame.bgra.len())
            .map_err(|_| NO_MEMORY)?;
        data.extend(
            frame.bgra[first_row * stride..last_row * stride]
                .iter()
                .copied(),
        );
        Ok(Self {
            edges,
            data,
            first_row: first_row as i64,
            last_row: last_row as i64,
        })
    }

    fn rows(&self) -> usize {
        (self.last_row - self.first_row) as usize
    }

    fn reserve(&mut self, bytes: usize, budget: usize) -> Result<(), String> {
        let output_overhead =
            (self.edges.top + self.edges.bottom) * (self.data.len() / self.rows());
        let extra = bytes + output_overhead;
        let wanted = self.data.len() + extra;
        let allocation = wanted.next_power_of_two().min(budget + output_overhead);
        if wanted > self.data.capacity() {
            self.data
                .try_reserve_exact(allocation - self.data.len())
                .map_err(|_| NO_MEMORY)?;
        }
        Ok(())
    }
}

fn ensure_active(cancelled: &impl Fn() -> bool) -> Result<(), String> {
    if cancelled() {
        Err(CANCELLED.into())
    } else {
        Ok(())
    }
}

fn validate(frame: &Pixels) -> Result<(), String> {
    let width = frame.width as usize;
    let height = frame.height as usize;
    if !(1..=MAX_FRAME_EDGE).contains(&width)
        || !(1..=MAX_FRAME_EDGE).contains(&height)
        || width * height > MAX_PIXELS
        || frame.bgra.len() != width * height * 4
    {
        return Err("The long screenshot frame is invalid or exceeds the pixel limit.".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests;
