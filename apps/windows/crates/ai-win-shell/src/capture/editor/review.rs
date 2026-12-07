use super::{history::Region, sensitive};
use std::mem;

const MAX_KNOWN_AREAS: usize = 64;

#[derive(Clone, Default)]
pub(super) struct Review {
    version: u64,
    required: bool,
    sensitive_review: bool,
    verified: Option<u64>,
    known: Vec<Region>,
}

impl Review {
    pub fn known(&self) -> &[Region] {
        &self.known
    }

    pub fn can_export(&self) -> bool {
        self.known.is_empty()
            && !self.sensitive_review
            && (!self.required || self.verified == Some(self.version))
    }

    pub fn begin_sensitive(&mut self) {
        self.sensitive_review = true;
    }

    pub fn cancel_sensitive(&mut self) {
        self.sensitive_review = false;
    }

    pub fn blocks_manual_export(&self) -> bool {
        self.sensitive_review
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
        if complete && self.known.is_empty() {
            self.sensitive_review = false;
        }
    }

    pub fn burned(&mut self) {
        self.change();
        self.required = true;
        self.verified = None;
        self.known.clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sensitive_preview_blocks_manual_output_until_explicit_cancel_or_a_complete_review() {
        let mut review = Review::default();
        assert!(!review.blocks_manual_export());
        review.begin_sensitive();
        let scan = review.start_scan();
        assert!(review.blocks_manual_export());
        assert!(!review.can_export());
        review.change();
        review.finish_scan(scan, true, vec![]);
        assert!(
            review.blocks_manual_export(),
            "stale result cannot clear the new image"
        );
        let scan = review.start_scan();
        review.finish_scan(scan, false, vec![]);
        assert!(
            review.blocks_manual_export(),
            "truncated result cannot replace a review"
        );
        review.cancel_sensitive();
        assert!(!review.blocks_manual_export());
        assert!(
            !review.can_export(),
            "manual cancellation never grants a cloud export"
        );
        review.begin_sensitive();
        let scan = review.start_scan();
        review.finish_scan(scan, true, vec![]);
        assert!(review.can_export());
    }
}
