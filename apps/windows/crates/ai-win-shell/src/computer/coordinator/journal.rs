use super::super::utils::{Reply, error, id, now};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    fs::{self, File, OpenOptions},
    io::{self, BufRead, BufReader, Write},
    path::Path,
};

pub(crate) struct Journal {
    pub host: String,
    pub generation: u64,
    _lock: File,
    log: File,
    records: BTreeMap<String, Value>,
    healthy: bool,
}

impl Journal {
    pub fn open(dir: &Path) -> io::Result<Self> {
        fs::create_dir_all(dir)?;
        let lock = OpenOptions::new()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(dir.join("host.lock"))?;
        lock.try_lock().map_err(io::Error::from)?;
        let history = dir.join("windows-hostjournal.jsonl");
        let log = OpenOptions::new()
            .read(true)
            .create(true)
            .append(true)
            .open(&history)?;
        let mut records = BTreeMap::new();
        if log.metadata()?.len() > 64 * 1024 * 1024 {
            return Err(io::Error::other("The computer journal needs review"));
        }
        for line in BufReader::new(&log).lines() {
            let record: Value = serde_json::from_str(&line?)?;
            let key = record["actionId"]
                .as_str()
                .ok_or(io::Error::other("Invalid journal record"))?;
            records.insert(key.to_owned(), record);
        }
        let identity = dir.join("windows-host.json");
        let prev: Value = match fs::read(&identity) {
            Ok(b) => serde_json::from_slice(&b)?,
            Err(e) if e.kind() == io::ErrorKind::NotFound => json!({"id":id(),"generation":0}),
            Err(e) => return Err(e),
        };
        let host = prev["id"]
            .as_str()
            .ok_or(io::Error::other("Invalid computer host identity"))?
            .to_owned();
        let generation = prev["generation"]
            .as_u64()
            .ok_or(io::Error::other("Invalid host generation"))?
            .checked_add(1)
            .ok_or(io::Error::other("Generation exhausted"))?;
        let mut temp = tempfile::NamedTempFile::new_in(dir)?;
        serde_json::to_writer(&mut temp, &json!({"id":host,"generation":generation}))?;
        temp.as_file().sync_all()?;
        temp.persist(identity)?;
        Ok(Self {
            host,
            generation,
            _lock: lock,
            log,
            records,
            healthy: true,
        })
    }
    pub fn unsettled(&self) -> Vec<&str> {
        self.records
            .iter()
            .filter(|(_, v)| v["phase"] != "settled")
            .map(|(id, _)| id.as_str())
            .collect()
    }
    pub fn status(&self, ids: &Value) -> Value {
        let rows: Vec<_> = ids
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|i| self.records.get(i.as_str()?))
            .collect();
        json!({"kind":"status","records":rows})
    }
    fn write(&mut self, key: &str, record: Value) -> Result<(), Value> {
        if !self.healthy {
            return Err(error(
                "hostUnavailable",
                "The action journal is unavailable.",
            ));
        }
        let mut line = serde_json::to_vec(&record).expect("JSON value");
        line.push(b'\n');
        if self
            .log
            .write_all(&line)
            .and_then(|()| self.log.sync_data())
            .is_err()
        {
            self.healthy = false;
            return Err(error(
                "hostUnavailable",
                "The action journal could not be saved.",
            ));
        }
        self.records.insert(key.into(), record);
        Ok(())
    }
    pub fn begin(&mut self, action: &Value, env: &Value) -> Result<Option<Value>, Value> {
        let key = action["actionId"]
            .as_str()
            .filter(|s| valid_action(s))
            .ok_or_else(|| error("unsupported", "Invalid action ID."))?;
        if let Some(v) = self.records.get(key) {
            if v["runId"] == env["runId"]
                && v["operationId"] == env["operationId"]
                && v["phase"] == "settled"
            {
                return Ok(Some(json!({"kind":"actionResult","result":v["result"]})));
            }
            return Err(error(
                "busy",
                "This action already has a journal entry. Check its status.",
            ));
        }
        if !self.unsettled().is_empty() {
            return Err(error(
                "busy",
                "Review the previous unsettled action before continuing.",
            ));
        }
        self.write(key,json!({"actionId":key,"runId":env["runId"],"operationId":env["operationId"],"hostGeneration":self.generation,"phase":"intent","at":now()}))?;
        Ok(None)
    }
    pub fn finish(&mut self, action: &Value, reply: Reply) -> Reply {
        let key = action["actionId"].as_str().expect("admitted action");
        let mut record = self.records[key].clone();
        let result = match &reply {
            Ok(v) => v["result"].clone(),
            Err(f) => {
                json!({"actionId":key,"completedSteps":0,"dispatch":"not_dispatched","effect":"none","retry":"safe","evidence":[],"error":f})
            }
        };
        record["phase"] = if result["dispatch"] == "dispatched" {
            json!("dispatched")
        } else {
            json!("settled")
        };
        record["at"] = json!(now());
        record["result"] = result.clone();
        self.write(key, record)?;
        Ok(json!({"kind":"actionResult","result":result}))
    }
    pub fn acknowledge(&mut self, ids: &Value) -> Result<(), Value> {
        for key in ids
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
        {
            if let Some(record) = self.records.get(key)
                && record["phase"] != "settled"
            {
                let mut v = record.clone();
                v["phase"] = json!("settled");
                v["at"] = json!(now());
                if v["result"].is_null() {
                    v["result"] = json!({"actionId":key,"completedSteps":0,"dispatch":"dispatched","effect":"unknown","retry":"never","evidence":[]});
                }
                self.write(key, v)?;
            }
        }
        Ok(())
    }
}
fn valid_action(s: &str) -> bool {
    s.len() == 36
        && s.bytes().enumerate().all(|(i, c)| {
            if [8, 13, 18, 23].contains(&i) {
                c == b'-'
            } else {
                c.is_ascii_hexdigit()
            }
        })
}
