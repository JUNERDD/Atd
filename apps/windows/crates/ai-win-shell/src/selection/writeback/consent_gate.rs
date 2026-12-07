use super::super::{Failure, write_target::PressField};

pub(in crate::capabilities::surfaces::selection) fn finish(
    approved: bool,
    current: bool,
    field: Option<&PressField>,
) -> Result<(), Failure> {
    if !current {
        return Err(Failure::Interrupted);
    }
    if let Some(field) = field {
        field.live()?;
    }
    approved.then_some(()).ok_or(Failure::Declined)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cancellation_and_declining_never_permit_the_first_write() {
        assert_eq!(finish(true, false, None), Err(Failure::Interrupted));
        assert_eq!(finish(false, true, None), Err(Failure::Declined));
        assert_eq!(finish(true, true, None), Ok(()));
    }
}
