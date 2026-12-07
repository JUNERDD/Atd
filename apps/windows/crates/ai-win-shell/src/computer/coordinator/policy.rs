mod admission;
use super::super::utils::{error, remaining};
use serde_json::Value;
use std::time::{Duration, Instant};

pub(crate) struct Request {
    pub env: Value,
    pub op: Value,
    pub epoch: String,
    pub end: Instant,
}
pub(crate) fn parse(raw: &str, host: &str, generation: u64) -> Result<Request, Value> {
    let v = admission::admit(raw, host, generation)?;
    let ttl =
        remaining(&v.deadline).ok_or_else(|| error("timeout", "The operation deadline passed."))?;
    Ok(Request {
        env: v.env,
        op: v.op,
        epoch: v.epoch,
        end: Instant::now() + ttl.min(Duration::from_secs(120)),
    })
}
