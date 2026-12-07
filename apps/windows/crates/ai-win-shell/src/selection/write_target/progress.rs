use super::{Failure, text::PreparedText};

pub(in crate::capabilities::surfaces::selection) enum Check {
    Preflight(String),
    Deliver(String),
    After,
}

pub(in crate::capabilities::surfaces::selection) enum Progress {
    Prepared(PreparedText),
    Refused(Failure),
    Sent,
    Pending,
    Applied,
}
