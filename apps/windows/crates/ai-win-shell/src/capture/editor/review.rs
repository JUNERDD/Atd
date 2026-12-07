use super::{history::Region, sensitive};
use std::mem;

const MAX_KNOWN_AREAS: usize = 64;

#[derive(Clone, Default)]
pub(super) struct Review {
    version: u64,
    required: bool,
    unresolved_scan: bool,
    source_redacted: bool,
    verified: Option<u64>,
    known: Vec<Region>,
}

impl Review {
    pub fn known(&self) -> &[Region] {
        &self.known
    }

    pub fn can_export(&self) -> bool {
        !self.blocks_output() && (!self.required || self.verified == Some(self.version))
    }

    pub fn cancel_scan(&mut self) {
        self.unresolved_scan = false;
    }

    pub fn unresolved(&self) -> bool {
        self.unresolved_scan
    }

    pub fn blocks_output(&self) -> bool {
        self.unresolved_scan || !self.known.is_empty()
    }

    pub(super) fn scroll_review(&self) -> Option<ScrollReview> {
        if self.blocks_output() || self.source_redacted {
            return None;
        }
        Some(if !self.required {
            ScrollReview::Unreviewed
        } else if self.verified.is_none() {
            ScrollReview::LocallyCancelled
        } else {
            ScrollReview::Rescan
        })
    }

    pub fn change(&mut self) {
        self.version = self.version.checked_add(1).expect("Image version");
    }

    pub fn start_scan(&mut self) -> u64 {
        // Each retry gets a new ticket even when the image pixels are unchanged.
        self.change();
        self.required = true;
        self.unresolved_scan = true;
        self.verified = None;
        self.version
    }

    pub fn finish_scan(&mut self, version: u64, complete: bool, regions: Vec<Region>) {
        if !self.unresolved_scan || version != self.version {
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
        self.unresolved_scan = !complete;
    }

    pub fn burned(&mut self) {
        self.source_redacted = true;
        self.change();
        self.required = true;
        self.verified = None;
        self.known.clear();
        self.unresolved_scan = true;
    }
}

/// Review policy for new pixels sampled from the same source during this request.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(in crate::capabilities::surfaces::capture) enum ScrollReview {
    Unreviewed,
    LocallyCancelled,
    Rescan,
}

impl ScrollReview {
    pub(super) fn new_review(self) -> Review {
        Review {
            required: self != Self::Unreviewed,
            unresolved_scan: self == Self::Rescan,
            ..Review::default()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::history::Point;
    use super::*;

    #[test]
    fn all_scans_block_outputs_until_the_current_scan_completes_or_is_cancelled() {
        let mut review = Review::default();
        assert!(review.can_export());
        let first = review.start_scan();
        assert!(review.blocks_output());
        assert!(!review.can_export());
        review.cancel_scan();
        review.finish_scan(first, true, vec![]);
        assert!(!review.blocks_output());
        assert!(!review.can_export());
        let failed = review.start_scan();
        review.finish_scan(failed, false, vec![]);
        assert!(review.blocks_output());
        let retry = review.start_scan();
        review.finish_scan(failed, true, vec![]);
        assert!(review.blocks_output());
        review.finish_scan(retry, true, vec![]);
        assert!(review.can_export());
    }

    #[test]
    fn cancelling_or_retrying_never_clears_an_unredacted_finding() {
        let mut review = Review::default();
        let finding = Region::new(Point { x: 1, y: 1 }, Point { x: 3, y: 3 });
        let original = review.start_scan();
        review.finish_scan(original, true, vec![finding]);
        review.cancel_scan();
        assert!(review.blocks_output());
        let retry = review.start_scan();
        review.finish_scan(retry, true, vec![]);
        assert_eq!(review.known(), &[finding]);
        assert!(review.blocks_output());
        review.burned();
        assert!(review.blocks_output());
        let safe = review.start_scan();
        review.finish_scan(safe, true, vec![]);
        assert!(!review.blocks_output());
        assert!(review.can_export());
    }
}
