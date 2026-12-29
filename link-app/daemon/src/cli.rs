//! The command line: what Claude sessions here use (`ask`, `tell`, `agents`), and setup without the window.
use crate::{random_hex, run, sys, ws};
use link_core::{clip, conf::{Conf, MODES}, ipc, now_ms, projects};
use serde_json::{Value, json};
use std::{io::Read, time::Duration};

const HELP: &str = "CCC Link: messages between Claude on this computer and the agents on your CCC box.

  ccc-link agents                      the agents that can be reached
  ccc-link ask <agent> <text|->        ask one and print its answer (\"-\": the text comes on stdin)
  ccc-link tell <agent> <text|->       tell it something, without waiting
  ccc-link status | projects           this computer's state, or the projects it shares
  ccc-link setup --url <address> --code <code> [--name N] [--projects <folders|none>] [--mode M] [--relay yes|no]
  ccc-link mode <default|acceptEdits|auto>     what Claude may do when the box writes to it
  ccc-link open-sessions <yes|no>      may the box also write to sessions you have open
  ccc-link run                         the background program, in this window

Everything here is also in the CCC Link window.";

/// Change the settings: through the background program if it runs, else in the file.
fn set(v: &Value) -> Result<(), String> {
    let mut r = v.clone();
    r["op"] = json!("set");
    match ipc::call(r, Duration::from_secs(10)) {
        Err(e) if e == "CCC Link isn't running" => {}
        x => return x.map(|_| ()),
    }
    let mut c = Conf::load();
    if let Some(m) = v["mode"].as_str() {
        c.mode = m.into();
    }
    if let Some(x) = v["relay"].as_bool() {
        c.relay = x;
    }
    if let Some(f) = v["folders"].as_array() {
        c.share(&f.iter().filter_map(|x| x.as_str().map(String::from)).collect::<Vec<_>>());
    }
    c.save().map_err(|e| e.to_string())
}
fn mode(m: &str) -> Result<&str, String> {
    if MODES.contains(&m) { Ok(m) } else { Err(format!("the mode is one of: {}", MODES.join(", "))) }
}
fn yes(s: &str) -> Result<bool, String> {
    match s {
        "yes" => Ok(true),
        "no" => Ok(false),
        _ => Err("yes or no".into()),
    }
}

pub async fn main(a: Vec<String>) -> Result<(), String> {
    let cmd = a.first().map_or("", String::as_str);
    let c = Conf::load();
    let hello = || if c.paired() { Ok(ws::auth(&c, "cli")) } else { Err("this computer isn't paired with a CCC box yet: open CCC Link".to_string()) };
    match cmd {
        "run" => return run::run().await,
        "status" => {
            ws::once(&c.url, hello()?, None, "welcome", 20_000).await?;
            let n: Vec<_> = c.sharing().into_iter().map(|p| p.name).collect();
            println!("OK: this computer is paired as \"{}\". Sharing: {}. Mode: {}.", c.name, if n.is_empty() { "no project".into() } else { n.join(", ") }, c.mode);
        }
        "agents" => {
            let m = ws::once(&c.url, hello()?, Some(json!({ "t": "agents" })), "agents", 20_000).await?;
            for x in m["agents"].as_array().into_iter().flatten() {
                println!("{}  {}", x["name"].as_str().unwrap_or("?"), if x["awake"] == true { "awake" } else { "asleep" });
            }
        }
        "ask" | "tell" => {
            let wait = cmd == "ask";
            let to = a.get(1).cloned().unwrap_or_default();
            let mut text = a.get(2..).unwrap_or_default().join(" ");
            if text == "-" {
                text.clear();
                let mut b = vec![];
                std::io::stdin().read_to_end(&mut b).map_err(|e| e.to_string())?;
                text = String::from_utf8_lossy(&b).into_owned();
            }
            if to.is_empty() || text.trim().is_empty() {
                return Err(format!("usage: ccc-link {cmd} <agent> <text>   or: ccc-link {cmd} <agent> -   (text from stdin)"));
            }
            let here = std::env::current_dir().ok().and_then(|d| Some(d.file_name()?.to_string_lossy().into_owned())).unwrap_or_default();
            let from = std::env::var("CCC_LINK_AGENT").unwrap_or_else(|_| format!("Claude in {here}"));
            let m = ipc::Msg { id: random_hex(8), dir: "out".into(), at: now_ms(), from: from.clone(), to: to.clone(), text: text.clone(), state: if wait { "waiting" } else { "sent" }.into(), reply: String::new(), denied: String::new() };
            // The window lists it too. Nice to have: no background program, no list.
            let note = |m: &ipc::Msg| { let _ = ipc::call(json!({ "op": "note", "msg": m }), Duration::from_secs(3)); };
            note(&m);
            let r = ws::once(&c.url, hello()?, Some(json!({ "t": "ask", "to": to, "text": text, "from": from, "wait": wait })), if wait { "answer" } else { "asked" }, if wait { 30 * 60_000 } else { 20_000 }).await;
            match &r {
                Ok(v) if wait => note(&ipc::Msg { state: "answered".into(), reply: v["text"].as_str().unwrap_or("").into(), ..m }),
                Err(e) => note(&ipc::Msg { state: "failed".into(), reply: e.clone(), ..m }),
                _ => {}
            }
            println!("{}", if wait { r?["text"].as_str().unwrap_or("").to_string() } else { r.map(|_| "Delivered.".to_string())? });
        }
        "mode" => {
            set(&json!({ "mode": mode(a.get(1).map_or("", String::as_str))? }))?;
            println!("Saved.");
        }
        "open-sessions" => {
            set(&json!({ "relay": yes(a.get(1).map_or("", String::as_str))? }))?;
            println!("Saved.");
        }
        // Setup and uninstall use this: the box forgets this computer, and any other CCC Link here loses its connection.
        "leave" => {
            hello()?;
            ws::once(&c.url, ws::auth(&c, "daemon"), Some(json!({ "t": "leave" })), "never", 8000).await.or_else(|e| if e.contains("closed before") || e.contains("not paired (any more)") { // gone already: just as good
                Ok(json!(0)) } else { Err(e) })?;
            println!("The box no longer lists this computer.");
        }
        "skill" => {
            crate::claude::write_skill().map_err(|e| e.to_string())?;
            println!("Saved.");
        }
        "projects" => {
            for p in &c.projects {
                println!("{}  {}{}", p.name, p.folder, projects::blocked(std::path::Path::new(&p.folder)).map(|w| format!("  NOT SHARED: {w}")).unwrap_or_default());
            }
        }
        "setup" => {
            let f = |k: &str| a.iter().position(|x| x == k).and_then(|i| a.get(i + 1)).map(String::as_str);
            let (Some(url), Some(code)) = (f("--url"), f("--code")) else { return Err("usage: ccc-link setup --url https://<your box> --code <code>".into()) };
            let m = mode(f("--mode").unwrap_or("default"))?;
            let relay = yes(f("--relay").unwrap_or("no"))?;
            let folders: Vec<String> = f("--projects").filter(|p| *p != "none").map(|p| std::env::split_paths(p).map(|x| std::path::absolute(&x).unwrap_or(x).to_string_lossy().into_owned()).collect()).unwrap_or_default();
            for x in &folders {
                if let Some(why) = projects::blocked(std::path::Path::new(x)) {
                    return Err(format!("{x}: {why}"));
                }
            }
            let (url, id, token, name) = ws::pair(url, code, f("--name").map_or_else(sys::host, String::from).as_str()).await?;
            let mut n = Conf { url, id, token, name, mode: m.into(), relay, claude: f("--claude").map(String::from).or(c.claude), ..Conf::default() };
            n.share(&folders);
            n.save().map_err(|e| e.to_string())?;
            println!("Paired as \"{}\". Sharing: {}. Mode: {m}.", n.name, if n.projects.is_empty() { "no project".into() } else { n.projects.iter().map(|p| clip(&p.name, 40)).collect::<Vec<_>>().join(", ") });
        }
        "version" | "--version" => println!("{}", link_core::VERSION),
        _ => println!("{HELP}"),
    }
    Ok(())
}
