mod secure_desktop;
mod session_lock;

pub(crate) use secure_desktop::interactive as interactive_desktop;
pub(crate) use session_lock::Notifications;

use ai_win_driver_kit::{
    DriverFailure, DriverRefusalCode as Code, SECURE_DESKTOP_MESSAGE, SESSION_LOCKED_MESSAGE,
};

pub(crate) fn check() -> Result<(), DriverFailure> {
    if !session_lock::unlocked() {
        return Err(DriverFailure::new(
            Code::SecureInput,
            SESSION_LOCKED_MESSAGE,
        ));
    }
    if !interactive_desktop() {
        return Err(DriverFailure::new(
            Code::SecureInput,
            SECURE_DESKTOP_MESSAGE,
        ));
    }
    Ok(())
}
