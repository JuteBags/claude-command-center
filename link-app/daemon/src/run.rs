//! The background program's one loop: it owns the state; the connection, the running Claudes, the window and the clock
//! only send it events.
use crate::{claude::{self, Agent, Outcome}, log, random_hex, sys, uuid, ws::{self, Ev}};
use link_core::{VERSION, clip, conf::{Conf, MODES, Shared, read_json, write_json}, dir, ipc::{Address, Msg, Request, SharedView, Snapshot}, now_ms, projects::{self, Project, Session}};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{collections::{BTreeMap, HashMap, HashSet, VecDeque}, path::Path, time::{Duration, Instant, SystemTime}};
use tokio::{io::{AsyncBufReadExt, AsyncWriteExt, BufReader}, net::TcpListener, sync::{mpsc, oneshot, watch}};

const AT_ONCE: usize = 3;
const HISTORY: usize = 200;

#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
struct State {
    agents: BTreeMap<String, Agent>,
    seen: VecDeque<String>,
    outbox: BTreeMap<String, Value>,
    requests: Vec<Request>,
}
struct Job {
    id: String,
    agent: String,
    session: String,
    from: String,
    text: String,
}
pub enum Event {
    Ask(Value, oneshot::Sender<Result<Value, String>>),
    Done { id: String, key: String, out: Outcome },
    Pid(String, u32),
    Claude(claude::Info),
    Scanned(Vec<Project>, HashMap<String, Vec<String>>),
}

struct Daemon {
    c: Conf,
    st: State,
    claude: claude::Info,
    busy: HashMap<String, (String, u32)>,
    queue: VecDeque<Job>,
    held: HashSet<String>,
    history: VecDeque<Msg>,
    saved: Vec<Project>,
    warnings: HashMap<String, Vec<String>>,
    scanned: Option<Instant>,
    state: String,
    detail: String,
    update: Option<(String, String)>,
    retry_at: u64,
    pausing: bool,
    was: String,
    conf_at: Option<SystemTime>,
    out: mpsc::UnboundedSender<Value>,
    ev: mpsc::UnboundedSender<Event>,
    target: watch::Sender<Option<String>>,
    kick: watch::Sender<u64>,
    rev: watch::Sender<u64>,
}

fn conf_time() -> Option<SystemTime> {
    std::fs::metadata(dir().join("config.json")).ok()?.modified().ok()
}
fn cut<'a>(v: &'a Value, k: &str) -> &'a str {
    v[k].as_str().unwrap_or("")
}

impl Daemon {
    fn save(&self) {
        if let Err(e) = write_json(&dir().join("state.json"), &self.st) {
            log(&format!("could not save: {e}"));
        }
    }
    fn changed(&self) {
        self.rev.send_modify(|r| *r += 1);
    }
    fn working(&self, name: &str) -> bool {
        self.busy.keys().any(|k| k.split('@').next() == Some(name))
    }
    /// The shared projects with their sessions, open ones first.
    fn projects(&self) -> Vec<(Shared, Vec<Session>)> {
        let shared = self.c.sharing();
        let live = projects::running();
        let home = |cwd: &str| shared.iter().enumerate().filter(|(_, p)| projects::inside(Path::new(&p.folder), Path::new(cwd))).max_by_key(|(_, p)| p.folder.len()).map(|x| x.0);
        shared
            .iter()
            .enumerate()
            .map(|(i, p)| {
                let mut s: Vec<Session> = live.iter().filter(|r| home(&r.cwd) == Some(i)).map(|r| Session { id: r.id.clone(), title: if r.name.is_empty() { "(no name)".into() } else { r.name.clone() }, at: r.at, live: Some(r.live.clone()) }).collect();
                let old = self.saved.iter().find(|x| projects::same(&x.folder, &p.folder)).map(|x| x.sessions.as_slice()).unwrap_or_default();
                let fresh: Vec<_> = old.iter().filter(|o| !s.iter().any(|n| n.id == o.id)).cloned().collect();
                s.extend(fresh);
                s.truncate(20);
                (p.clone(), s)
            })
            .collect()
    }
    fn info(&self) -> Value {
        let ps: Vec<_> = self.projects().into_iter().map(|(p, s)| json!({ "name": p.name, "folder": p.folder, "brief": projects::brief(Path::new(&p.folder)), "busy": self.working(&p.name), "sessions": s })).collect();
        json!({ "host": sys::host(), "os": sys::os(), "node": "", "claude": self.claude.version, "version": VERSION, "mode": self.c.mode, "relay": self.c.relay, "projects": ps })
    }
    fn tell_box(&self) {
        if self.state == "connected" {
            let _ = self.out.send(json!({ "t": "info", "info": self.info() }));
        }
        self.changed();
    }
    fn rescan(&mut self) {
        self.scanned = Some(Instant::now());
        let (ev, folders) = (self.ev.clone(), self.c.projects.iter().map(|p| p.folder.clone()).collect::<Vec<_>>());
        tokio::task::spawn_blocking(move || {
            let w = folders.into_iter().map(|f| (f.clone(), projects::warnings(Path::new(&f)))).collect();
            let _ = ev.send(Event::Scanned(projects::scan(10), w));
        });
    }
    /// The settings may have changed: connect, disconnect, tell the box.
    fn apply(&mut self) {
        self.conf_at = conf_time();
        claude::write_relay(&self.c);
        let on = self.c.paired() && !self.c.paused;
        let to = on.then(|| self.c.url.clone());
        if !self.c.paired() {
            self.state = "unpaired".into();
        } else if self.c.paused {
            self.state = "paused".into();
        } else if ["unpaired", "paused", ""].contains(&self.state.as_str()) {
            self.state = "connecting".into();
        }
        self.target.send_if_modified(|t| *t != to && { *t = to; true });
        self.rescan();
        self.tell_box();
    }
    fn change(&mut self, f: impl FnOnce(&mut Conf)) -> Result<(), String> {
        let before = self.c.clone();
        f(&mut self.c);
        if self.c == before {
            return Ok(());
        }
        if let Err(e) = self.c.save() {
            self.c = before;
            return Err(format!("could not save the settings: {e}"));
        }
        self.apply();
        Ok(())
    }

    // ---------- messages ----------
    fn note(&mut self, m: Msg) {
        self.history.retain(|x| x.id != m.id);
        self.history.push_front(m);
        self.history.truncate(HISTORY);
        self.save_history();
    }
    fn save_history(&self) {
        let _ = write_json(&dir().join("messages.json"), &self.history);
        self.changed();
    }
    fn mark(&mut self, id: &str, f: impl FnOnce(&mut Msg)) {
        if let Some(m) = self.history.iter_mut().find(|m| m.id == id) {
            f(m);
            self.save_history();
        }
    }
    fn finish(&mut self, id: &str, o: Outcome) {
        let r = json!({ "t": "reply", "id": id, "text": o.text, "error": o.error, "denied": o.denied });
        self.st.outbox.insert(id.into(), r.clone());
        self.held.remove(id);
        self.save();
        let _ = self.out.send(r);
        self.mark(id, |m| {
            m.state = if o.error.is_empty() { "answered" } else { "failed" }.into();
            m.reply = if o.error.is_empty() { o.text } else { o.error };
            m.denied = o.denied;
        });
    }
    fn take(&mut self, m: &Value) {
        let (id, agent, text) = (cut(m, "id").to_string(), cut(m, "agent").to_string(), cut(m, "text").to_string());
        if id.is_empty() || id.len() > 64 || agent.is_empty() || agent.len() > 40 {
            return;
        }
        let got = json!({ "t": "got", "id": id });
        if let Some(r) = self.st.outbox.get(&id) {
            let _ = self.out.send(r.clone());
            return;
        }
        if self.held.contains(&id) || self.st.requests.iter().any(|r| r.id == id) {
            let _ = self.out.send(got);
            return;
        }
        if self.st.seen.contains(&id) {
            return self.finish(&id, Outcome::fail("this computer restarted while working on it; it was not run again"));
        }
        self.st.seen.push_back(id.clone());
        while self.st.seen.len() > 500 {
            self.st.seen.pop_front();
        }
        let from = clip(cut(m, "from"), 60);
        if m["req"].is_object() {
            return self.request(id, from, &m["req"], &text, got);
        }
        self.held.insert(id.clone());
        self.save();
        let _ = self.out.send(got);
        self.note(Msg { id: id.clone(), dir: "in".into(), at: now_ms(), from: from.clone(), to: agent.clone(), text: text.clone(), state: "waiting".into(), reply: String::new(), denied: String::new() });
        self.queue.push_back(Job { id, agent, session: Some(cut(m, "session")).filter(|s| projects::is_uuid(s)).unwrap_or("").into(), from, text });
        self.next();
    }
    /// Something only the owner may allow: it waits in the window.
    fn request(&mut self, id: String, from: String, q: &Value, text: &str, got: Value) {
        let s = |k: &str, n: usize| clip(cut(q, k), n);
        let p = self.c.sharing().into_iter().find(|p| p.name.eq_ignore_ascii_case(cut(q, "project"))).unwrap_or_default();
        let r = Request { id: id.clone(), at: now_ms(), from: from.clone(), kind: s("kind", 10), name: s("name", 60), project: p.name, folder: p.folder, text: s("text", 60_000), first: s("first", 4000), replaces: false };
        self.note(Msg { id: id.clone(), dir: "in".into(), at: r.at, from, to: if r.project.is_empty() { "this computer".into() } else { r.project.clone() }, text: text.into(), state: "waiting".into(), reply: String::new(), denied: String::new() });
        let bad = if !claude::plain(&r.name) || r.text.trim().is_empty() || !["open", "skill"].contains(&r.kind.as_str()) {
            Some("that request can't be read here")
        } else if r.kind == "open" && r.folder.is_empty() {
            Some("that project is not shared on this computer")
        } else if self.st.requests.len() >= 20 {
            Some("too many requests are waiting for the owner already")
        } else {
            None
        };
        if let Some(e) = bad {
            return self.finish(&id, Outcome::fail(e));
        }
        let now = r.kind == "open" && self.c.open;
        self.st.requests.push(r);
        self.save();
        let _ = self.out.send(got);
        log(&format!("asked for the owner's yes: {text}"));
        if now {
            let _ = self.decide(&id, true, "The owner lets agents open sessions here. ");
        }
        self.changed();
    }
    fn decide(&mut self, id: &str, yes: bool, how: &str) -> Result<(), String> {
        let i = self.st.requests.iter().position(|r| r.id == id).ok_or("That request is gone.")?;
        let r = self.st.requests[i].clone();
        let o = if !yes {
            Outcome::fail("the owner said no")
        } else {
            let done = if r.kind == "open" { claude::open(&self.c, &r) } else { claude::add_skill(&r) };
            match done {
                Ok(t) => Outcome { text: format!("{how}{t}"), ..Outcome::default() },
                Err(e) => Outcome::fail(e),
            }
        };
        self.st.requests.remove(i);
        log(&format!("{} \"{}\": {}", r.kind, r.name, if !yes { "declined" } else if o.error.is_empty() { "allowed" } else { "allowed, but it failed" }));
        let e = o.error.clone();
        self.finish(id, o);
        self.scanned = None;
        if yes && !e.is_empty() { Err(e) } else { Ok(()) }
    }
    fn next(&mut self) {
        let mut i = 0;
        while i < self.queue.len() {
            let j = &self.queue[i];
            let relay = j.agent.eq_ignore_ascii_case("ccc-link");
            let p = if relay { Some(Shared { name: "ccc-link".into(), folder: claude::relay_dir().to_string_lossy().into() }) } else { self.c.sharing().into_iter().find(|p| p.name.eq_ignore_ascii_case(&j.agent)) };
            let session = if relay { "" } else { &j.session };
            let key = p.as_ref().map(|p| if session.is_empty() { p.name.clone() } else { format!("{}@{session}", p.name) });
            if key.as_ref().is_some_and(|k| self.busy.contains_key(k) || self.busy.len() >= AT_ONCE) {
                i += 1;
                continue;
            }
            let j = self.queue.remove(i).unwrap();
            let session = if relay { String::new() } else { j.session.clone() };
            let (Some(p), Some(key)) = (p, key) else {
                self.finish(&j.id, Outcome::fail(format!("\"{}\" is not shared on this computer", j.agent)));
                continue;
            };
            let no = if relay && !self.c.relay {
                Some("the owner did not allow messages to open sessions on this computer")
            } else if !Path::new(&p.folder).is_dir() {
                Some("that folder is gone")
            } else if !session.is_empty() && !projects::scan(1000).iter().any(|x| projects::same(&x.folder, &p.folder) && x.sessions.iter().any(|s| s.id == session)) {
                Some("no such session in that project")
            } else {
                None
            };
            if let Some(e) = no {
                self.finish(&j.id, Outcome::fail(e));
                continue;
            }
            let fresh = || Agent { name: p.name.clone(), folder: p.folder.clone(), session: uuid(), started: false, from: Some(session.clone()).filter(|s| !s.is_empty()), relay };
            let a = self.st.agents.entry(key.clone()).or_insert_with(fresh);
            if relay || !projects::same(&a.folder, &p.folder) {
                *a = fresh(); // each errand of the relay starts clean
            }
            let a = a.clone();
            self.busy.insert(key.clone(), (j.id.clone(), 0));
            self.save();
            log(&format!("{} -> {key}: working", j.from));
            self.mark(&j.id, |m| m.state = "working".into());
            self.tell_box();
            let (ev, c, i2) = (self.ev.clone(), self.c.clone(), self.claude.clone());
            tokio::spawn(async move {
                let (e2, k2) = (ev.clone(), key.clone());
                let out = claude::run(c, i2, a, j.from, j.text, move |pid| { let _ = e2.send(Event::Pid(k2, pid)); }).await;
                let _ = ev.send(Event::Done { id: j.id, key, out });
            });
        }
    }
    fn stop_work(&mut self) {
        for (id, pid) in self.busy.values() {
            if *pid != 0 {
                log(&format!("stopped by the owner: message {id}"));
                sys::stop_tree(*pid);
            }
        }
        for j in std::mem::take(&mut self.queue) {
            self.finish(&j.id, Outcome::fail("stopped by the owner of the computer"));
        }
    }

    fn from_box(&mut self, m: &Value) {
        match cut(m, "t") {
            "welcome" => {
                self.state = "connected".into();
                self.detail.clear();
                let n = |v: &str| v.split('.').map(|x| x.parse().unwrap_or(0)).collect::<Vec<u32>>();
                let sha = cut(&m["app"], "sha256").to_lowercase();
                self.update = Some(cut(&m["app"], "version")).filter(|v| n(v) > n(VERSION) && sha.len() == 64).map(|v| (clip(v, 20), sha));
                log(&format!("connected as {}", cut(m, "name")));
                for r in self.st.outbox.values() {
                    let _ = self.out.send(r.clone());
                }
                self.tell_box(); // what changed since the hello
            }
            "refused" => {
                self.state = "refused".into();
                self.detail = clip(cut(m, "error"), 300);
                log(&format!("refused: {}", self.detail));
                self.changed();
            }
            "send" => self.take(m),
            "saved" => {
                if self.st.outbox.remove(cut(m, "id")).is_some() {
                    self.save();
                }
            }
            _ => {}
        }
    }
    fn snapshot(&self) -> Snapshot {
        let ps = self.projects();
        let all = projects::running();
        let shared = self.c.sharing();
        Snapshot {
            rev: *self.rev.borrow(),
            version: VERSION.into(),
            state: self.state.clone(),
            detail: self.detail.clone(),
            retry_at: self.retry_at,
            url: self.c.url.clone(),
            name: self.c.name.clone(),
            claude: self.claude.version.clone(),
            mode: self.c.mode.clone(),
            relay: self.c.relay,
            autostart: sys::autostart(),
            update: self.update.as_ref().map(|u| u.0.clone()),
            open: self.c.open,
            requests: self.st.requests.iter().map(|r| Request { replaces: r.kind == "skill" && claude::skill_file(&r.name).exists(), ..r.clone() }).collect(),
            outside: all.iter().filter(|r| !shared.iter().any(|p| projects::inside(Path::new(&p.folder), Path::new(&r.cwd)))).count(),
            working: self.busy.len() + self.queue.len(),
            messages: self.history.iter().cloned().collect(),
            projects: self.c.projects.iter().map(|p| SharedView {
                name: p.name.clone(),
                folder: p.folder.clone(),
                busy: self.working(&p.name),
                warnings: self.warnings.get(&p.folder).cloned().unwrap_or_default(),
                blocked: projects::blocked(Path::new(&p.folder)).map(String::from),
                sessions: ps.iter().find(|x| x.0 == *p).map(|x| x.1.clone()).unwrap_or_default(),
            }).collect(),
        }
    }

    /// A request from the window, the tray or the command line.
    fn ask(&mut self, r: &Value) -> Result<Value, String> {
        let on = r["on"] == true;
        match cut(r, "op") {
            "snapshot" => return serde_json::to_value(self.snapshot()).map_err(|e| e.to_string()),
            "paired" => {
                let s = |k: &str| cut(r, k).to_string();
                self.state = "connecting".into();
                self.change(|c| (c.url, c.id, c.token, c.name) = (s("url"), s("id"), s("token"), s("name")))?;
                self.kick.send_modify(|k| *k += 1);
            }
            "set" => {
                let mode = r["mode"].as_str();
                if mode.is_some_and(|m| !MODES.contains(&m)) {
                    return Err(format!("one of: {}", MODES.join(", ")));
                }
                self.change(|c| {
                    if let Some(m) = mode {
                        c.mode = m.into();
                    }
                    if let Some(x) = r["relay"].as_bool() {
                        c.relay = x;
                    }
                    if let Some(x) = r["open"].as_bool() {
                        c.open = x;
                    }
                    if let Some(f) = r["folders"].as_array() {
                        c.share(&f.iter().filter_map(|x| x.as_str().map(String::from)).collect::<Vec<_>>());
                    }
                })?;
                log(&format!("settings: mode {}, open sessions {}, sharing {}", self.c.mode, self.c.relay, self.c.projects.iter().map(|p| p.name.as_str()).collect::<Vec<_>>().join(", ")));
                self.next();
            }
            "claude" => {
                let f = cut(r, "path").to_string();
                if !f.is_empty() && !Path::new(&f).is_file() {
                    return Err("There is no such file.".into());
                }
                if !f.is_empty() {
                    self.change(|c| c.claude = Some(f))?;
                }
                self.look_for_claude();
            }
            "pause" => {
                if on && r["stop"] == true {
                    self.stop_work();
                }
                // Work that may finish does so first, so its answer still goes out.
                self.pausing = on && !self.busy.is_empty() && r["stop"] != true;
                if !self.pausing {
                    self.change(|c| c.paused = on)?;
                }
                self.changed();
            }
            "retry" => self.kick.send_modify(|k| *k += 1),
            "autostart" => {
                sys::set_autostart(on).map_err(|e| e.to_string())?;
                self.changed();
            }
            "skill" => claude::write_skill().map_err(|e| e.to_string())?,
            "offer" => return self.update.as_ref().map(|u| json!({ "url": self.c.url, "sha": u.1 })).ok_or("There is no newer version.".into()),
            "decide" => self.decide(cut(r, "id"), r["yes"] == true, "The owner allowed it. ")?,
            "clear" => {
                self.history.retain(|m| ["waiting", "working"].contains(&m.state.as_str()));
                self.save_history();
            }
            "note" => {
                let m: Msg = serde_json::from_value(r["msg"].clone()).map_err(|e| e.to_string())?;
                self.note(m);
            }
            "forget" => {
                self.stop_work();
                let _ = self.out.send(json!({ "t": "leave" }));
                self.change(|c| (c.id, c.token) = (String::new(), String::new()))?;
                log("disconnected from the box by the owner");
            }
            op => return Err(format!("unknown request: {op}")),
        }
        Ok(json!(true))
    }
    fn look_for_claude(&self) {
        let (ev, c) = (self.ev.clone(), self.c.clone());
        tokio::spawn(async move {
            let _ = ev.send(Event::Claude(claude::info(&c).await));
        });
    }
    fn tick(&mut self) {
        // Changed by hand, by the command line or by the older version: take it over, and say so.
        let t = conf_time();
        if t != self.conf_at {
            let c = Conf::load();
            if c != self.c {
                self.c = c;
                log(&format!("the settings file changed: mode {}, open sessions {}, sharing {}", self.c.mode, self.c.relay, self.c.projects.iter().map(|p| p.name.as_str()).collect::<Vec<_>>().join(", ")));
            }
            self.apply();
        }
        // The box gives up on a request after a day.
        let old: Vec<_> = self.st.requests.iter().filter(|r| r.at + 23 * 3_600_000 < now_ms()).map(|r| r.id.clone()).collect();
        for id in old {
            self.st.requests.retain(|r| r.id != id);
            self.finish(&id, Outcome::fail("the owner didn't answer within a day"));
        }
        if self.scanned.is_none_or(|s| s.elapsed() > Duration::from_secs(300)) {
            self.rescan();
        }
        let is = projects::running().iter().map(|r| format!("{}{}{}", r.id, r.live, r.name)).collect::<String>();
        if is != self.was {
            self.was = is;
            self.tell_box();
        }
    }
}

/// `Err` when another one already runs here.
pub async fn run() -> Result<(), String> {
    // One at a time: the window may start one just as the setup program or Windows does. A newer start takes over.
    std::fs::create_dir_all(dir()).map_err(|e| e.to_string())?;
    let lock = std::fs::File::create(dir().join("running.lock")).map_err(|e| e.to_string())?;
    let mut tries = 0;
    while lock.try_lock().is_err() {
        tries += 1;
        if tries == 1 {
            let _ = tokio::task::spawn_blocking(|| link_core::ipc::call(json!({ "op": "quit" }), Duration::from_secs(2))).await;
        }
        if tries > 40 {
            return Err("another CCC Link is running here".into());
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    let lis = TcpListener::bind(("127.0.0.1", 0)).await.map_err(|e| e.to_string())?;
    let key = random_hex(32);
    write_json(&dir().join("ipc.json"), &Address { port: lis.local_addr().map_err(|e| e.to_string())?.port(), key: key.clone(), pid: std::process::id() }).map_err(|e| format!("can't write to {}: {e}", dir().display()))?;

    let (out, out_rx) = mpsc::unbounded_channel();
    let (ev, mut events) = mpsc::unbounded_channel();
    let (ws_ev, mut ws_events) = mpsc::unbounded_channel();
    let (target, target_rx) = watch::channel(None);
    let (kick, kick_rx) = watch::channel(0);
    let (rev, rev_rx) = watch::channel(1u64);
    tokio::spawn(ws::keep(target_rx, kick_rx, out_rx, ws_ev));
    tokio::spawn(serve(lis, key, ev.clone(), rev_rx));

    let c = Conf::load();
    let claude = claude::info(&c).await;
    let mut history: VecDeque<Msg> = read_json(&dir().join("messages.json")).unwrap_or_default();
    let st: State = read_json(&dir().join("state.json")).unwrap_or_default();
    for m in history.iter_mut().filter(|m| !st.requests.iter().any(|r| r.id == m.id)).filter(|m| ["waiting", "working"].contains(&m.state.as_str())) {
        m.state = "failed".into();
        m.reply = "CCC Link stopped while this was in progress".into();
    }
    let mut d = Daemon {
        st, history, claude, c, out, ev, target, kick, rev,
        busy: HashMap::new(), queue: VecDeque::new(), held: HashSet::new(), saved: vec![], warnings: HashMap::new(), scanned: None,
        state: String::new(), detail: String::new(), update: None, retry_at: 0, pausing: false, was: String::new(), conf_at: None,
    };
    log(&format!("CCC Link {VERSION}: Claude {}, mode {}, sharing {}", d.claude.version.as_deref().unwrap_or("NOT FOUND"), d.c.mode, d.c.sharing().iter().map(|p| p.name.as_str()).collect::<Vec<_>>().join(", ")));
    for p in &d.c.projects {
        if let Some(why) = projects::blocked(Path::new(&p.folder)) {
            log(&format!("not sharing {}: {why}", p.folder));
        }
    }
    // The first list of sessions, before the first hello.
    d.saved = tokio::task::spawn_blocking(|| projects::scan(10)).await.unwrap_or_default();
    d.apply();
    let every = std::env::var("CCC_LINK_TICK").ok().and_then(|s| s.parse().ok()).unwrap_or(15_000);
    let mut tick = tokio::time::interval(Duration::from_millis(every));
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        tokio::select! {
            Some(e) = ws_events.recv() => match e {
                Ev::Opened => { let mut h = ws::auth(&d.c, "daemon"); h["info"] = d.info(); let _ = d.out.send(h); }
                Ev::Msg(m) => d.from_box(&m),
                Ev::Closed { code: 4002, .. } => { log("another CCC Link took over on this computer: stopping"); d.stop_work(); return Ok(()); }
                Ev::Closed { code, retry_at } => {
                    d.retry_at = retry_at;
                    if code == 4003 { d.state = "refused".into(); d.detail = "this computer was removed in CCC".into(); }
                    else if ["connected", "connecting"].contains(&d.state.as_str()) { d.state = "offline".into(); }
                    if retry_at > 0 { log(&format!("disconnected ({code}); again in {} s", retry_at.saturating_sub(now_ms()).div_ceil(1000))); }
                    d.changed();
                }
            },
            Some(e) = events.recv() => match e {
                Event::Ask(r, back) => {
                    if r["op"] == "quit" { let _ = back.send(Ok(json!(true))); d.stop_work(); tokio::time::sleep(Duration::from_millis(200)).await; return Ok(()); }
                    let _ = back.send(d.ask(&r));
                }
                Event::Pid(k, pid) => if let Some(b) = d.busy.get_mut(&k) { b.1 = pid; },
                Event::Done { id, key, out } => {
                    d.busy.remove(&key);
                    if out.started && let Some(a) = d.st.agents.get_mut(&key) { a.started = true; }
                    log(&format!("{key}: {}", if out.error.is_empty() { "answered".into() } else { format!("failed: {}", clip(&out.error, 200)) }));
                    d.finish(&id, out);
                    d.scanned = None;
                    d.next();
                    if d.pausing && d.busy.is_empty() { d.pausing = false; tokio::time::sleep(Duration::from_millis(500)).await; let _ = d.change(|c| c.paused = true); }
                    d.tell_box();
                }
                Event::Claude(i) => { d.claude = i; d.tell_box(); }
                Event::Scanned(p, w) => { d.saved = p; d.warnings = w; d.tell_box(); }
            },
            _ = tick.tick() => d.tick(),
        }
    }
}

/// The window's and the command line's door: loopback only, and only with the key from ipc.json.
async fn serve(lis: TcpListener, key: String, ev: mpsc::UnboundedSender<Event>, rev: watch::Receiver<u64>) {
    loop {
        let Ok((s, _)) = lis.accept().await else { continue };
        let (key, ev, mut rev) = (key.clone(), ev.clone(), rev.clone());
        tokio::spawn(async move {
            let (r, mut w) = s.into_split();
            let mut line = String::new();
            let mut r = BufReader::new(tokio::io::AsyncReadExt::take(r, 400_000));
            if !matches!(tokio::time::timeout(Duration::from_secs(5), r.read_line(&mut line)).await, Ok(Ok(n)) if n > 0) {
                return;
            }
            let v: Value = serde_json::from_str(&line).unwrap_or_default();
            if v["key"].as_str() != Some(&key) {
                return;
            }
            let a = async {
                match cut(&v, "op") {
                    "candidates" => return tokio::task::spawn_blocking(projects::candidates).await.map(|c| json!(c)).map_err(|e| e.to_string()),
                    "pair" => {
                        let (url, id, token, name) = ws::pair(cut(&v, "url"), cut(&v, "code"), &Some(cut(&v, "name")).filter(|n| !n.is_empty()).map_or_else(sys::host, String::from)).await?;
                        return forward(&ev, json!({ "op": "paired", "url": url, "id": id, "token": token, "name": name })).await;
                    }
                    // The download runs beside the main loop; what it must match came over the signed-in connection.
                    "update" => {
                        let (tx, rx) = oneshot::channel();
                        let _ = ev.send(Event::Ask(json!({ "op": "offer" }), tx));
                        let o = rx.await.unwrap_or_else(|_| Err("stopping".into()))?;
                        return tokio::task::spawn_blocking(move || sys::update(cut(&o, "url"), cut(&o, "sha"))).await.map_err(|e| e.to_string())?.map(|()| json!(true));
                    }
                    "snapshot" => {
                        if let Some(have) = v["rev"].as_u64() {
                            let _ = tokio::time::timeout(Duration::from_secs(25), rev.wait_for(|r| *r != have)).await;
                        }
                    }
                    _ => {}
                }
                forward(&ev, v.clone()).await
            }
            .await;
            let line = match a {
                Ok(v) => json!({ "ok": v }),
                Err(e) => json!({ "error": e }),
            };
            let _ = w.write_all(format!("{line}\n").as_bytes()).await;
        });
    }
}
async fn forward(ev: &mpsc::UnboundedSender<Event>, v: Value) -> Result<Value, String> {
    let (tx, rx) = oneshot::channel();
    let _ = ev.send(Event::Ask(v, tx));
    rx.await.unwrap_or_else(|_| Err("stopping".into()))
}
