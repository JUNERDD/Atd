use super::Pixels;
use std::{
    collections::HashMap,
    hash::{DefaultHasher, Hasher},
    ops::Range,
};

const SEGMENTS: usize = 8;
const MIN_OVERLAP: usize = 24;
const MIN_EVIDENCE: usize = 8;
const MAX_OCCURRENCES: usize = 8;
const MAX_CANDIDATES: usize = 32;

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub(super) struct Edges {
    pub top: usize,
    pub bottom: usize,
}

pub(super) enum Match {
    Still,
    Moved { offset: i64, edges: Edges },
    Unmatched,
}

#[derive(PartialEq, Eq)]
struct Cell {
    hash: u64,
    informative: bool,
}

pub(super) struct Rows {
    segments: usize,
    height: usize,
    cells: Vec<Cell>,
}

impl Rows {
    pub(super) fn read(frame: &Pixels, cancelled: &impl Fn() -> bool) -> Result<Self, String> {
        let width = frame.width as usize;
        let height = frame.height as usize;
        let segments = width.min(SEGMENTS);
        let mut cells = Vec::new();
        cells
            .try_reserve_exact(height * segments)
            .map_err(|_| super::NO_MEMORY)?;
        for bytes in frame.bgra.chunks_exact(width * 4) {
            super::ensure_active(cancelled)?;
            for segment in 0..segments {
                let left = segment * width / segments * 4;
                let right = (segment + 1) * width / segments * 4;
                let mut hash = DefaultHasher::new();
                let slice = &bytes[left..right];
                let color = &slice[..3];
                let mut informative = false;
                // Hash every RGB pixel. WGC's alpha bytes do not describe document movement.
                for pixel in slice.as_chunks::<4>().0 {
                    hash.write(&pixel[..3]);
                    informative |= color != &pixel[..3];
                }
                cells.push(Cell {
                    hash: hash.finish(),
                    informative,
                });
            }
        }
        for row in 0..height {
            for seg in 0..segments {
                let index = row * segments + seg;
                let hash = cells[index].hash;
                // Uniform horizontal strokes can still provide vertical evidence.
                cells[index].informative |= (row > 0 && cells[index - segments].hash != hash)
                    || (row + 1 < height && cells[index + segments].hash != hash);
            }
        }
        Ok(Self {
            segments,
            height,
            cells,
        })
    }

    fn cell(&self, row: usize, segment: usize) -> &Cell {
        &self.cells[row * self.segments + segment]
    }

    fn same_row(&self, other: &Self, row: usize) -> bool {
        (0..self.segments)
            .all(|segment| self.cell(row, segment).hash == other.cell(row, segment).hash)
    }

    fn edges(&self, old: &Self) -> Edges {
        let cap = (self.height / 3).min(self.height.saturating_sub(MIN_OVERLAP) / 2);
        let identical = |row| self.same_row(old, row);
        let top = (0..cap).take_while(|&row| identical(row)).count();
        let bottom = (self.height - cap..self.height)
            .rev()
            .take_while(|&row| identical(row))
            .count();
        Edges { top, bottom }
    }

    pub(super) fn compare(
        &self,
        old: &Self,
        known: Option<Edges>,
        cancelled: &impl Fn() -> bool,
    ) -> Result<Match, String> {
        if self
            .cells
            .iter()
            .zip(&old.cells)
            .all(|(recent, earlier)| recent.hash == earlier.hash)
        {
            return Ok(Match::Still);
        }
        let edges = known.unwrap_or_else(|| self.edges(old));
        let moving = edges.top..self.height - edges.bottom;
        if moving.len() <= MIN_OVERLAP {
            return Ok(Match::Unmatched);
        }
        let mut qualified = None;
        for offset in self.candidates(old, moving.clone(), cancelled)? {
            if self.verifies(old, moving.clone(), offset, cancelled)? {
                if qualified.is_some() {
                    return Ok(Match::Unmatched);
                }
                qualified = Some(offset);
            }
        }
        Ok(qualified.map_or(Match::Unmatched, |offset| Match::Moved { offset, edges }))
    }

    fn candidates(
        &self,
        old: &Self,
        moving: Range<usize>,
        cancelled: &impl Fn() -> bool,
    ) -> Result<Vec<i64>, String> {
        let mut index: HashMap<(usize, u64), Occurrences> = HashMap::new();
        index
            .try_reserve(moving.len() * self.segments)
            .map_err(|_| super::NO_MEMORY)?;
        for row in moving.clone() {
            super::ensure_active(cancelled)?;
            for segment in 0..self.segments {
                let cell = old.cell(row, segment);
                if cell.informative {
                    index.entry((segment, cell.hash)).or_default().add(row);
                }
            }
        }
        let reach = (moving.len() - MIN_OVERLAP) as i64;
        let radius = self.height as i64;
        let mut votes = vec![0u32; self.height * 2 + 1];
        for row in moving {
            super::ensure_active(cancelled)?;
            for segment in 0..self.segments {
                let cell = self.cell(row, segment);
                if !cell.informative || cell.hash == old.cell(row, segment).hash {
                    continue;
                }
                if let Some(occurrences) = index.get(&(segment, cell.hash)) {
                    for &found in occurrences.eligible() {
                        let offset = i64::from(found) - row as i64;
                        if offset != 0 && offset.abs() <= reach {
                            votes[(radius + offset) as usize] += 1;
                        }
                    }
                }
            }
        }
        let mut result = Vec::new();
        for offset in -reach..=reach {
            if votes[(radius + offset) as usize] >= MIN_EVIDENCE as u32 {
                if result.len() == MAX_CANDIDATES {
                    // Do not pick the strongest peak out of a complex repeating pattern.
                    return Ok(Vec::new());
                }
                result.push(offset);
            }
        }
        Ok(result)
    }

    fn verifies(
        &self,
        old: &Self,
        moving: Range<usize>,
        offset: i64,
        cancelled: &impl Fn() -> bool,
    ) -> Result<bool, String> {
        let low = moving
            .start
            .max((moving.start as i64 - offset).max(0) as usize);
        let high = moving.end.min((moving.end as i64 - offset).max(0) as usize);
        let mut counts = [Counts::default(); SEGMENTS];
        for row in low..high {
            super::ensure_active(cancelled)?;
            for (segment, count) in counts[..self.segments].iter_mut().enumerate() {
                let recent = self.cell(row, segment);
                let at_offset = old.cell((row as i64 + offset) as usize, segment);
                let in_place = recent.hash == old.cell(row, segment).hash;
                let aligned = recent.hash == at_offset.hash;
                let informative = recent.informative || at_offset.informative;
                if informative && in_place {
                    count.stayed += 1;
                }
                if aligned {
                    count.agree += 1;
                    if informative && !in_place {
                        count.moved += 1;
                    }
                } else if !in_place {
                    count.mismatch += 1;
                    if informative {
                        count.info_mismatch += 1;
                    }
                }
            }
        }
        let active: Vec<_> = counts[..self.segments]
            .iter()
            .enumerate()
            .filter(|(_, row)| row.stayed < MIN_EVIDENCE || row.stayed <= row.moved * 2)
            .collect();
        let agree: usize = active.iter().map(|(_, row)| row.agree).sum();
        let mismatch: usize = active.iter().map(|(_, row)| row.mismatch).sum();
        let informative: usize = active.iter().map(|(_, row)| row.moved).sum();
        let info_mismatch: usize = active.iter().map(|(_, row)| row.info_mismatch).sum();
        if agree == 0
            || agree * 100 < (agree + mismatch) * 85
            || informative * 100 < (informative + info_mismatch) * 72
        {
            return Ok(false);
        }
        let mut evidence = 0;
        let mut informative_rows = 0;
        for row in low..high {
            super::ensure_active(cancelled)?;
            let mut found_match = false;
            let mut found_change = false;
            for &(seg, _) in &active {
                let recent = self.cell(row, seg);
                let earlier = old.cell((row as i64 + offset) as usize, seg);
                if recent.hash != old.cell(row, seg).hash
                    && (recent.informative || earlier.informative)
                {
                    found_change = true;
                    found_match |= recent.hash == earlier.hash;
                }
            }
            informative_rows += usize::from(found_change);
            evidence += usize::from(found_match);
        }
        Ok(evidence >= MIN_EVIDENCE.max(informative_rows.div_ceil(5)))
    }
}

#[derive(Default)]
struct Occurrences {
    rows: [u32; MAX_OCCURRENCES],
    count: usize,
}

impl Occurrences {
    fn add(&mut self, row: usize) {
        if self.count < MAX_OCCURRENCES {
            self.rows[self.count] = row as u32;
        }
        self.count += 1;
    }

    fn eligible(&self) -> &[u32] {
        if self.count <= MAX_OCCURRENCES {
            &self.rows[..self.count]
        } else {
            &[]
        }
    }
}

#[derive(Clone, Copy, Default)]
struct Counts {
    stayed: usize,
    moved: usize,
    agree: usize,
    mismatch: usize,
    info_mismatch: usize,
}
