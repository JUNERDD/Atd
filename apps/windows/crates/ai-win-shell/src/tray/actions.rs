use super::{
    PANEL, Tray,
    menu::{self, MenuAction},
    plugin_status_items::Item,
};
use ai_win_relay::Endpoint;

impl Tray {
    pub(super) fn menu(&self) -> Option<(MenuAction, Option<(Endpoint, u64)>)> {
        let panel = self.windows.owner(PANEL).ok()?;
        let owner = self.session.borrow();
        let session = owner.as_ref()?;
        let connection = self.relay.endpoint().zip(self.connection.get());
        if let (Some(worker), Some((endpoint, generation))) = (&self.worker, &connection) {
            worker.refresh(endpoint.clone(), *generation);
        }
        let action = menu::choose(
            session.receiver.hwnd(),
            &session.main,
            menu::Options {
                locale: self.windows.locale(),
                visible: panel.visible,
                tips: self.tips.get(),
                activity: super::super::task_activity::available(&self.windows),
                mini_shown: self
                    .windows
                    .document(PANEL)
                    .and_then(|_| super::super::mini_panel::tray_shown()),
                dev_hint: cfg!(debug_assertions) && self.relay.endpoint().is_none(),
                runtimes: &self.runtimes.borrow(),
            },
        )?;
        Some((action, connection))
    }

    pub(super) fn dispatch(&self, action: MenuAction, connection: Option<(Endpoint, u64)>) {
        let result = match action {
            MenuAction::Show => self.windows.show(PANEL, true),
            MenuAction::Hide => self.windows.hide(PANEL),
            MenuAction::Settings => self.windows.open_settings(None),
            MenuAction::Welcome => self.windows.open_onboarding(),
            MenuAction::Activity => self
                .windows
                .document(PANEL)
                .ok_or("Task activity is unavailable.".to_owned())
                .and_then(|owner| super::super::task_activity::open(&self.windows, owner)),
            MenuAction::MiniPanel => super::super::mini_panel::tray_toggle(),
            MenuAction::Tips if self.tips.get() => self.windows.open_panel_modals(),
            MenuAction::Tips => Ok(()),
            MenuAction::RestartService => self.windows.restart_managed_service(),
            MenuAction::Diagnostics => self.windows.open_settings(Some("diagnostics")),
            MenuAction::Quit => self.windows.request_quit(),
            MenuAction::PluginSettings(id) => self.windows.open_plugin_settings(&id),
            MenuAction::Runtime(id, action) => self
                .worker
                .as_ref()
                .zip(connection)
                .filter(|(worker, (endpoint, generation))| {
                    self.connection.get() == Some(*generation)
                        && self.relay.endpoint().as_ref() == Some(endpoint)
                        && worker.change(endpoint.clone(), *generation, id, action)
                })
                .map(|_| ())
                .ok_or("The plugin runtime is unavailable.".into()),
        };
        if result.is_err() {
            self.report_error();
        }
    }

    pub(super) fn click_plugin(&self, item: Item) {
        let Some(token) = self
            .who
            .get()
            .filter(|token| self.windows.document(PANEL) == Some(*token))
        else {
            return;
        };
        if self.connection.get().is_none() || self.relay.endpoint().is_none() {
            return;
        }
        if let Some(command) = item.command {
            self.inspect_command(
                token,
                super::command::Candidate {
                    plugin: item.id,
                    command,
                },
            );
        } else {
            let _ = self.windows.open_plugin_settings(&item.id);
        }
    }

    pub(super) fn apply_worker_update(
        &self,
        active: Option<&Endpoint>,
        update: super::runtimes::Update,
    ) {
        if active != Some(&update.endpoint) || self.connection.get() != Some(update.generation) {
            if let super::runtimes::ResultKind::Command(ticket, _) = update.result {
                self.discard_command(ticket);
            }
            return;
        }
        match update.result {
            super::runtimes::ResultKind::Runtimes(rows, failed) => {
                self.runtimes.replace(rows);
                if failed {
                    self.report_error();
                }
            }
            super::runtimes::ResultKind::Command(ticket, binding) => {
                self.command_ready(&update.endpoint, update.generation, ticket, binding);
            }
        }
    }

    pub(super) fn report_error(&self) {
        let owner = self.windows.owner(PANEL).ok().map(|panel| panel.hwnd);
        let message = match self.windows.locale() {
            ai_win_core::localization::Locale::English => {
                "The selected action could not be completed."
            }
            ai_win_core::localization::Locale::SimplifiedChinese => "无法完成所选操作。",
        };
        let _ = self
            .windows
            .tray_dialog(|| crate::app::platform::show_error(owner, message));
    }
}
