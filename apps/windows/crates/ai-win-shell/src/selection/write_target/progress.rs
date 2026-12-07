use super::{Failure, text::PreparedText};

pub(in crate::selection) enum Check {
    Preflight(String),
    Deliver(String),
    After,
}

pub(in crate::selection) enum Progress {
    Prepared(PreparedText),
    Refused(Failure),
    Sent,
    Pending,
    Applied,
}
