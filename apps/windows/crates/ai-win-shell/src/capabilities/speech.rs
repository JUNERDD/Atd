use std::{cell::RefCell, ptr};
use windows::{
    Win32::{Media::Speech::*, System::Com::*},
    core::{HSTRING, PCWSTR},
};

#[derive(Default)]
pub struct Speech(RefCell<Option<ISpVoice>>);
impl Speech {
    pub fn speak(&self, text: &str) -> Result<(), String> {
        if text.trim().is_empty() || text.contains('\0') {
            return Err("Speech requires plain text".into());
        }
        // SAFETY: The voice lives on this STA. Marking input as plain text prevents SAPI XML actions.
        unsafe {
            let mut voice = self.0.borrow_mut();
            if voice.is_none() {
                *voice =
                    Some(CoCreateInstance(&SpVoice, None, CLSCTX_ALL).map_err(|e| e.to_string())?);
            }
            voice
                .as_ref()
                .unwrap()
                .Speak(
                    &HSTRING::from(text),
                    (SPF_ASYNC.0 | SPF_PURGEBEFORESPEAK.0 | SPF_IS_NOT_XML.0) as u32,
                    None,
                )
                .map_err(|e| e.to_string())
        }
    }
    pub fn stop(&self) -> Result<(), String> {
        if let Some(v) = self.0.borrow().as_ref() {
            // SAFETY: A null prompt with purge cancels the queue on its owning STA.
            unsafe { v.Speak(PCWSTR::null(), SPF_PURGEBEFORESPEAK.0 as u32, None) }
                .map_err(|e| e.to_string())?;
        }
        Ok(())
    }
    pub fn speaking(&self) -> bool {
        self.0.borrow().as_ref().is_some_and(|voice| {
            let mut status = SPVOICESTATUS::default();
            // SAFETY: Status is writable and a null bookmark pointer requests no allocation.
            unsafe {
                voice.GetStatus(&mut status, ptr::null_mut()).is_ok()
                    && status.dwRunningState == SPRS_IS_SPEAKING.0 as u32
            }
        })
    }
}
