use super::guard_policy;
use crate::capabilities::client::{Service, decode};
use ai_win_relay::Endpoint;
use reqwest::Method;
use serde_json::json;
use std::cell::RefCell;
use windows::Win32::System::Com::CoCreateGuid;

#[derive(Default)]
pub struct Guard {
    // A network error may obscure the last committed state. Remember the transaction to
    // release/roll it back before a fresh user-confirmed retry; never reuse its authority.
    aborted: RefCell<Option<Transaction>>,
}

struct Transaction {
    ep: Endpoint,
    epoch: u64,
    id: String,
    rollback_token: RefCell<Option<String>>,
}

impl Guard {
    pub fn with_lease(
        &self,
        service: &Service,
        start: impl FnOnce() -> Result<(), String>,
    ) -> Result<(), String> {
        let ep = service.endpoint()?;
        if let Some(aborted) = self.aborted.borrow().as_ref()
            && aborted.ep == ep
        {
            aborted.reconcile(service)?;
        }
        self.aborted.take();
        let status = decode(service.request(&ep, Method::GET, "/v1/status", None)?)?;
        guard_policy::idle(&status)?;
        let epoch = status["service"]["epoch"]
            .as_u64()
            .ok_or("Missing service epoch.")?;
        if status["service"]["serviceId"].as_str() != Some(ep.service_id()) {
            return Err("Service identity changed before update.".into());
        }
        // SAFETY: CoCreateGuid takes no inputs and provides the random transaction identity.
        let id = unsafe { CoCreateGuid() }.map_err(|e| e.to_string())?;
        let lease_id = format!("{id:?}").to_ascii_lowercase();
        let transaction = Transaction {
            ep,
            epoch,
            id: lease_id,
            rollback_token: RefCell::default(),
        };
        self.aborted.replace(Some(transaction));
        {
            let slot = self.aborted.borrow();
            let transaction = slot.as_ref().expect("update transaction is retained");
            guard_policy::sealed_handoff(
                |op, token| transaction.accepted(service, op, token),
                start,
            )?;
        }
        self.aborted.take();
        Ok(())
    }
}

impl Transaction {
    fn accepted(
        &self,
        service: &Service,
        op: &str,
        token: Option<&str>,
    ) -> Result<Option<String>, String> {
        self.request(service, op, token)?
            .ok_or_else(|| format!("Service refused the update lease ({op}, HTTP 409)."))
    }
    // Only a confirmed release/rollback clears an aborted transaction. A conflict may
    // mean its owner is reconnecting; retain the ID and epoch-scoped rollback authority.
    fn request(
        &self,
        service: &Service,
        op: &str,
        token: Option<&str>,
    ) -> Result<Option<Option<String>>, String> {
        let mut body = json!({"operation":op,"leaseId":self.id,"serviceId":self.ep.service_id()});
        if let Some(token) = token {
            body["rollbackToken"] = json!(token);
        }
        let res = service.request_at_epoch(
            &self.ep,
            Method::POST,
            "/v1/admin/update-quiesce",
            Some(&body),
            Some(self.epoch),
        )?;
        if res.status().as_u16() == 409 {
            return Ok(None);
        }
        if res.status().as_u16() != 200 {
            return Err(format!("Update lease HTTP {}", res.status().as_u16()));
        }
        let receipt = decode(res)?;
        for key in ["operation", "leaseId", "serviceId"] {
            if receipt[key] != body[key] {
                return Err("Service returned an unexpected update lease.".into());
            }
        }
        let token = if op == "commit" {
            Some(
                receipt["rollbackToken"]
                    .as_str()
                    .filter(|s| super::policy::digest(s))
                    .ok_or("Invalid commit receipt.")?
                    .to_owned(),
            )
        } else {
            None
        };
        if let Some(value) = &token {
            self.rollback_token.replace(Some(value.clone()));
        }
        Ok(Some(token))
    }
    fn reconcile(&self, service: &Service) -> Result<(), String> {
        if self.request(service, "release", None)?.is_some() {
            return Ok(());
        }
        let saved = self.rollback_token.borrow().clone();
        let token = match saved {
            Some(token) => token,
            None => self
                .accepted(service, "commit", None)?
                .ok_or("Missing recovery commit receipt.")?,
        };
        self.accepted(service, "rollback", Some(&token))?;
        Ok(())
    }
}
