use super::{
    app_loop::{App, WAKE},
    single_instance::Instance,
};
use ai_win_core::capabilities::surfaces::WakeGate;
use std::rc::Rc;
use windows::Win32::UI::WindowsAndMessaging::*;

pub(super) fn run(app: &Rc<App>, instance: &Instance, wake: &WakeGate) -> Result<(), String> {
    // SAFETY: A thread timer uses the calling STA's message queue and passes no function pointer.
    let timer = unsafe { SetTimer(None, 0, 100, None) };
    if timer == 0 {
        return Err("The Windows shell could not start its message timer.".into());
    }
    let result = loop {
        let mut msg = MSG::default();
        // SAFETY: GetMessageW initializes the stack MSG and filters no window messages out.
        match unsafe { GetMessageW(&mut msg, None, 0, 0) }.0 {
            -1 => break Err(windows::core::Error::from_thread().to_string()),
            0 => break Ok(()),
            _ => {}
        }
        let own_timer = msg.message == WM_TIMER && msg.wParam.0 == timer && msg.lParam.0 == 0;
        if msg.hwnd.is_invalid() && (msg.message == WAKE || own_timer) {
            wake.begin_turn();
            if app.quitting.get() {
                continue;
            }
            app.deferred.run_signals(app);
            if app.quitting.get() {
                continue;
            }
            app.tick(instance);
            app.deferred.run(app);
            let surfaces: Vec<_> = app.sessions.borrow().keys().cloned().collect();
            for surface in surfaces {
                let session = app.sessions.borrow().get(&surface).cloned();
                if let Some(session) = session
                    && let Err(error) = session.pump()
                {
                    app.window_failed(&surface, error);
                    if app.quitting.get() {
                        break;
                    }
                }
            }
        } else {
            // SAFETY: TranslateMessage and DispatchMessageW consume the message just returned.
            unsafe {
                let _ = TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
        }
    };
    // SAFETY: The timer is released from the same thread on which it was created.
    let _ = unsafe { KillTimer(None, timer) };
    result
}
