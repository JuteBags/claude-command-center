//! Between the window (or the command line) and the background program: one JSON line each way over a loopback socket.
//! The port and a random key are in ipc.json, readable by this user only.
use crate::{conf, dir, projects::{Project, Session}};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{io::{BufRead, BufReader, Write}, net::TcpStream, time::Duration};

#[derive(Serialize, Deserialize)]
pub struct Address {
    pub port: u16,
    pub key: String,
    pub pid: u32,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Msg {
    pub id: String,
    /// "in": an agent on the box wrote to Claude here. "out": Claude here wrote to an agent on the box.
    pub dir: String,
    pub at: u64,
    pub from: String,
    pub to: String,
    pub text: String,
    /// waiting, working, answered, failed, sent
    pub state: String,
    pub reply: String,
    pub denied: String,
}
/// Something an agent on the box would like done here, waiting for the owner's click in the window.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Request {
    pub id: String,
    pub at: u64,
    pub from: String,
    /// "open": a Claude session in a shared project. "skill": a skill for Claude here.
    pub kind: String,
    pub name: String,
    pub project: String,
    pub folder: String,
    /// The briefing, or the skill.
    pub text: String,
    /// What the new session starts with.
    pub first: String,
    /// A skill of this name is already here and would be replaced.
    pub replaces: bool,
}
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct SharedView {
    pub name: String,
    pub folder: String,
    pub busy: bool,
    pub warnings: Vec<String>,
    /// Why it is not really shared, if so.
    pub blocked: Option<String>,
    pub sessions: Vec<Session>,
}
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Snapshot {
    pub rev: u64,
    pub version: String,
    /// unpaired, connecting, connected, offline, paused, refused
    pub state: String,
    pub detail: String,
    pub retry_at: u64,
    pub url: String,
    pub name: String,
    pub claude: Option<String>,
    pub mode: String,
    pub relay: bool,
    pub open: bool,
    pub requests: Vec<Request>,
    pub autostart: bool,
    /// A newer version the box offers.
    pub update: Option<String>,
    pub projects: Vec<SharedView>,
    /// Open Claude sessions outside the shared projects.
    pub outside: usize,
    pub working: usize,
    pub messages: Vec<Msg>,
}

/// One request to the background program. Blocking.
pub fn call(mut req: Value, wait: Duration) -> Result<Value, String> {
    let a: Address = conf::read_json(&dir().join("ipc.json")).ok_or("CCC Link isn't running")?;
    let s = TcpStream::connect_timeout(&([127, 0, 0, 1], a.port).into(), Duration::from_secs(2)).map_err(|_| "CCC Link isn't running")?;
    s.set_read_timeout(Some(wait)).ok();
    req["key"] = json!(a.key);
    (&s).write_all(format!("{req}\n").as_bytes()).map_err(|e| e.to_string())?;
    let mut line = String::new();
    BufReader::new(s).read_line(&mut line).map_err(|e| e.to_string())?;
    let mut v: Value = serde_json::from_str(&line).map_err(|_| "CCC Link stopped answering")?;
    match v["error"].as_str() {
        Some(e) => Err(e.into()),
        None => Ok(v["ok"].take()),
    }
}
/// The state now, or as soon as it differs from `rev`.
pub fn snapshot(rev: Option<u64>) -> Result<Snapshot, String> {
    let v = call(json!({ "op": "snapshot", "rev": rev }), Duration::from_secs(40))?;
    serde_json::from_value(v).map_err(|e| e.to_string())
}
pub fn candidates() -> Result<Vec<Project>, String> {
    serde_json::from_value(call(json!({ "op": "candidates" }), Duration::from_secs(60))?).map_err(|e| e.to_string())
}
