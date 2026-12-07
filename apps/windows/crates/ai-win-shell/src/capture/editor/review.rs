use super::{history::Region, sensitive};
use std::mem;

const MAX_KNOWN_AREAS: usize = 64;

#[derive(Clone, Default)]
pub(super) struct Review {
    version: u64,
    required: bool,
    verified: Option<u64>,
    known: Vec<Region>,
}

impl Review {
    pub fn known(&self) -> &[Region] {
        &self.known
    }

    pub fn can_export(&self) -> bool {
        self.known.is_empty() && (!self.required || self.verified == Some(self.version))
    }

    pub fn change(&mut self) {
        self.version = self.version.checked_add(1).expect("Image version");
    }

    pub fn start_scan(&mut self) -> u64 {
        self.required = true;
        self.verified = None;
        self.version
    }

    pub fn finish_scan(&mut self, version: u64, complete: bool, regions: Vec<Region>) {
        if version != self.version {
            return;
        }
        for region in regions {
            if !self.known.contains(&region) {
                self.known.push(region);
            }
        }
        if self.known.len() > MAX_KNOWN_AREAS {
            self.known = mem::take(&mut self.known)
                .into_iter()
                .reduce(sensitive::union)
                .into_iter()
                .collect();
        }
        self.verified = complete.then_some(version);
    }

    pub fn burned(&mut self) {
        self.change();
        self.required = true;
        self.verified = None;
        self.known.clear();
    }
}
