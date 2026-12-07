use super::{
    super::{pins_model::Pin, sync_controller::Work},
    *,
};
use ai_win_core::bridge::generated::widgets::WidgetInstancesRequestInstances;

impl Controller {
    pub(super) fn sync(&self) {
        let endpoint = self.api.endpoint().ok();
        if let Some(outcome) = self.sync.take() {
            self.pending.set(false);
            if endpoint.as_ref() == Some(&outcome.endpoint) {
                if let Some((reported, result)) = outcome.instances {
                    if result.is_ok() {
                        self.report.replace(Some(reported));
                        self.report_retry.borrow_mut().clear();
                    } else {
                        self.report_retry
                            .borrow_mut()
                            .failed(reported, Instant::now());
                    }
                }
                if let Some(result) = outcome.pull {
                    let interval = if let Ok(data) = result {
                        let _ = self.model.borrow_mut().reconcile(&data);
                        self.data.replace(Some(data));
                        self.changed();
                        60
                    } else {
                        5
                    };
                    self.due.set(Instant::now() + Duration::from_secs(interval));
                }
            }
            if self.sync_again.replace(false) {
                self.due.set(Instant::now());
            }
        }
        if self.pending.get() || self.connected.get().is_none() {
            return;
        }
        let Some(endpoint) = endpoint else { return };
        let instances = self
            .model
            .borrow()
            .items()
            .iter()
            .filter_map(Pin::instance)
            .collect();
        #[cfg(feature = "win11-widgets-board")]
        let instances = {
            let mut instances: Vec<_> = instances;
            let remaining = 128 - instances.len();
            instances.extend(self.board.borrow().instances().take(remaining));
            instances
        };
        let complete = WidgetInstancesRequest {
            instances: WidgetInstancesRequestInstances(instances),
        };
        #[cfg(feature = "win11-widgets-board")]
        let board_ready = self.board.borrow().can_report();
        #[cfg(not(feature = "win11-widgets-board"))]
        let board_ready = true;
        let instances = (board_ready
            && self.report_retry.borrow().allows(&complete, Instant::now())
            && self.report.borrow().as_ref() != Some(&complete))
        .then_some(complete);
        let pull = Instant::now() >= self.due.get();
        let pinned_icons = self
            .model
            .borrow()
            .items()
            .iter()
            .map(|pin| pin.app_id.clone())
            .collect();
        if (instances.is_some() || pull)
            && self.sync.start(Work {
                endpoint,
                instances,
                pull,
                pinned_icons,
            })
        {
            self.pending.set(true);
        }
    }
}
