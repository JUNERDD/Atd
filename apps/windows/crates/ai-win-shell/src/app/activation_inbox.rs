use std::sync::mpsc::{Receiver, SyncSender, sync_channel};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum Control {
    ShowPanel,
    WidgetBoard,
}

pub(super) struct Sender<T> {
    pub control: SyncSender<Control>,
    pub imports: SyncSender<T>,
}

pub(super) struct Inbox<T> {
    control: Receiver<Control>,
    imports: Receiver<T>,
}

impl<T> Inbox<T> {
    pub(super) fn open() -> (Sender<T>, Self) {
        Self::with_limits(64, 4096)
    }

    fn with_limits(control_limit: usize, import_limit: usize) -> (Sender<T>, Self) {
        let (control_tx, control) = sync_channel(control_limit);
        let (import_tx, imports) = sync_channel(import_limit);
        (
            Sender {
                control: control_tx,
                imports: import_tx,
            },
            Self { control, imports },
        )
    }

    pub(super) fn take_control(&self) -> Option<Control> {
        self.control.try_recv().ok()
    }

    pub(super) fn take_import(&self) -> Option<T> {
        self.imports.try_recv().ok()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc::TrySendError;

    #[test]
    fn saturated_offline_imports_reject_new_paths_without_blocking_control() {
        let (sender, inbox) = Inbox::open();
        for index in 0..4096 {
            sender.imports.try_send(index).unwrap();
        }
        assert_eq!(sender.imports.try_send(4096), Err(TrySendError::Full(4096)));
        sender.control.try_send(Control::ShowPanel).unwrap();
        sender.control.try_send(Control::WidgetBoard).unwrap();
        assert_eq!(inbox.take_control(), Some(Control::ShowPanel));
        assert_eq!(inbox.take_control(), Some(Control::WidgetBoard));
        assert_eq!(inbox.take_control(), None);
        assert_eq!(
            std::iter::from_fn(|| inbox.take_import()).collect::<Vec<_>>(),
            (0..4096).collect::<Vec<_>>()
        );
    }
}
