use super::*;

impl UserApps {
    pub(in crate::app) fn open_from_pin(&self, panel: &Rc<Window>, app: &str, route: &str) {
        self.enqueue_open(
            panel,
            Surface::UserApp(app.into()),
            None,
            Some(route.into()),
        );
    }

    pub(super) fn enqueue_open(
        &self,
        window: &Rc<Window>,
        surface: Surface,
        reply: Option<Responder>,
        pin_route: Option<String>,
    ) {
        let problem = if self.pending.borrow().contains_key(&surface) {
            "This window is already opening. Try again shortly."
        } else {
            let serial = self.serial.get().wrapping_add(1);
            self.serial.set(serial);
            if self
                .jobs
                .try_send(Job::Open {
                    surface: surface.clone(),
                    serial,
                })
                .is_ok()
            {
                self.pending.borrow_mut().insert(
                    surface,
                    PendingOpen {
                        attempt: OpenAttempt {
                            serial,
                            requester: Requester::new(window),
                            deadline: Instant::now() + OPEN_TIMEOUT,
                            destination: None,
                            failure: None,
                            pin_route,
                        },
                        reply,
                    },
                );
                return;
            }
            "The Windows shell is busy. Try again shortly."
        };
        if let Some(reply) = reply {
            reply.error(problem);
        }
    }
}
