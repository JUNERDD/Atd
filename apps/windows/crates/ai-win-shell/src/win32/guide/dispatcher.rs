use std::{
    cell::RefCell,
    mem::size_of,
    time::{Duration, Instant},
};
use windows::{
    System::{DispatcherQueue, DispatcherQueueController},
    Win32::{
        System::WinRT::{
            CreateDispatcherQueueController, DQTAT_COM_NONE, DQTYPE_THREAD_CURRENT,
            DispatcherQueueOptions,
        },
        UI::WindowsAndMessaging::*,
    },
    core::Result,
};
use windows_future::AsyncStatus;

thread_local! {
    static QUEUE: RefCell<Option<DispatcherQueueController>> = const { RefCell::new(None) };
}

/// WinRT composition needs a dispatcher on the existing Win32 STA. Do not own a queue that
/// another component has already created on this thread.
pub fn ensure() -> Result<()> {
    if DispatcherQueue::GetForCurrentThread().is_ok() {
        return Ok(());
    }
    let options = DispatcherQueueOptions {
        dwSize: size_of::<DispatcherQueueOptions>() as u32,
        threadType: DQTYPE_THREAD_CURRENT,
        apartmentType: DQTAT_COM_NONE,
    };
    // SAFETY: The caller already initialized this GUI thread as an STA and keeps pumping Win32.
    let controller = unsafe { CreateDispatcherQueueController(options)? };
    QUEUE.with_borrow_mut(|queue| *queue = Some(controller));
    Ok(())
}

/// Called after the guide's visual tree and controller close, before returning from the app STA.
pub fn shutdown() {
    let Some(queue) = QUEUE.with_borrow_mut(Option::take) else {
        return;
    };
    let Ok(shutdown) = queue.ShutdownQueueAsync() else {
        return;
    };
    let deadline = Instant::now() + Duration::from_secs(3);
    while shutdown.Status() == Ok(AsyncStatus::Started) && Instant::now() < deadline {
        let mut msg = MSG::default();
        // SAFETY: The app has already destroyed its windows; process the queue's shutdown
        // messages on its owning thread instead of blocking its asynchronous completion.
        unsafe {
            while Instant::now() < deadline
                && PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE).as_bool()
            {
                if msg.message != WM_QUIT {
                    let _ = TranslateMessage(&msg);
                    DispatchMessageW(&msg);
                }
            }
            MsgWaitForMultipleObjectsEx(None, 20, QS_ALLINPUT, MWMO_INPUTAVAILABLE);
        }
    }
}
