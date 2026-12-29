//! The folders Claude has worked in on this computer, their sessions, and what is risky about sharing one.
use crate::{WIN, claude_dir, clip, conf::read_json, dir, home};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::HashMap,
    fs,
    io::{Read, Seek, SeekFrom},
    path::{Component, Path, PathBuf},
    time::UNIX_EPOCH,
};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Session {
    pub id: String,
    pub title: String,
    pub at: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub live: Option<String>,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Project {
    pub folder: String,
    pub at: u64,
    pub sessions: Vec<Session>,
    #[serde(default)]
    pub warnings: Vec<String>,
}
#[derive(Clone, Debug)]
pub struct Running {
    pub id: String,
    pub cwd: String,
    pub name: String,
    pub live: String,
    pub at: u64,
}

pub fn is_uuid(s: &str) -> bool {
    s.len() == 36 && s.bytes().enumerate().all(|(i, b)| if [8, 13, 18, 23].contains(&i) { b == b'-' } else { b.is_ascii_digit() || (b'a'..=b'f').contains(&b) })
}

/// A folder in one comparable form: absolute, without `.` and `..`; on Windows also lower case.
fn norm(p: &Path) -> PathBuf {
    let abs = std::path::absolute(p).unwrap_or_else(|_| p.to_path_buf());
    let mut out = PathBuf::new();
    for c in abs.components() {
        match c {
            Component::ParentDir => {
                out.pop();
            }
            Component::CurDir => {}
            c => out.push(c),
        }
    }
    if WIN { PathBuf::from(out.to_string_lossy().to_lowercase()) } else { out }
}
/// As `norm`, with links followed when the folder exists: a link must not get around a rule.
fn real(p: &Path) -> PathBuf {
    let r = fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
    let s = r.to_string_lossy();
    norm(Path::new(s.strip_prefix(r"\\?\").filter(|x| !x.starts_with("UNC")).unwrap_or(&s)))
}
pub fn same(a: &str, b: &str) -> bool {
    norm(Path::new(a)) == norm(Path::new(b))
}
pub fn inside(dir: &Path, f: &Path) -> bool {
    norm(f).starts_with(norm(dir))
}

/// Why a folder can't be shared at all, or None. A session in a folder holding these settings could rewrite them.
pub fn blocked(f: &Path) -> Option<&'static str> {
    let r = real(f);
    if r.parent().is_none() {
        return Some("A whole drive can't be shared.");
    }
    if real(&dir()).starts_with(&r) || r.starts_with(real(&dir())) || real(&claude_dir()).starts_with(&r) || r.starts_with(real(&claude_dir())) || real(&home()).starts_with(&r) {
        return Some("It holds CCC Link's or Claude's own settings, so it can't be shared.");
    }
    if std::env::var_os("SystemRoot").is_some_and(|w| r.starts_with(real(Path::new(&w)))) {
        return Some("Windows' own folder can't be shared.");
    }
    None
}
/// Not worth offering: temporary and scratch folders.
fn throwaway(f: &Path) -> bool {
    [Some(std::env::temp_dir()), std::env::var_os("LOCALAPPDATA").map(|l| PathBuf::from(l).join("Claude-Data"))].into_iter().flatten().any(|d| inside(&d, f))
}

pub const SECRETS: &str = "secrets";
pub const TRADING: &str = "trading";
pub const BROAD: &str = "broad";
/// What to think about before sharing a folder, from file names only (two levels). Empty never means "safe".
pub fn warnings(f: &Path) -> Vec<String> {
    let (mut secrets, mut trading, mut left) = (false, false, 3000);
    let mut look = vec![(f.to_path_buf(), 0)];
    while let Some((d, depth)) = look.pop() {
        for e in fs::read_dir(d).into_iter().flatten().flatten() {
            left -= 1;
            if left == 0 {
                look.clear();
                break;
            }
            let n = e.file_name().to_string_lossy().to_lowercase();
            let is_dir = e.file_type().is_ok_and(|t| t.is_dir());
            if ["groww", "zerodha", "kiteconnect", "smartapi", "angelone", "angel_one", "binance", "coinbase", "wallet", "keystore"].iter().any(|w| n.contains(w)) || n.split(|c: char| !c.is_alphanumeric()).any(|w| w == "angel" || w == "kite") {
                trading = true;
            }
            if is_dir {
                if depth < 2 && !n.starts_with('.') && !["node_modules", "target", "dist", "build", "venv", "__pycache__"].contains(&n.as_str()) {
                    look.push((e.path(), depth + 1));
                }
            } else if (n == ".env" || (n.starts_with(".env.") && !["example", "sample", "template"].iter().any(|x| n.ends_with(x)))) || [".pem", ".pfx", ".p12", ".jks", ".kdbx", ".key"].iter().any(|x| n.ends_with(x)) || ["id_rsa", "id_ed25519", "credentials.json", "secrets.json", "token.json", ".netrc", ".npmrc"].contains(&n.as_str()) {
                secrets = true;
            }
        }
    }
    let broad = ["Desktop", "Documents", "Downloads", "OneDrive"].iter().any(|d| same(&home().join(d).to_string_lossy(), &f.to_string_lossy()) || same(&home().join("OneDrive").join(d).to_string_lossy(), &f.to_string_lossy()));
    [(secrets, SECRETS), (trading, TRADING), (broad, BROAD)].into_iter().filter(|x| x.0).map(|x| x.1.into()).collect()
}

/// Folder and title of a saved session. Only the start and the end of its file are read: these grow to many MB.
fn peek(f: &Path, size: u64) -> Option<(String, String)> {
    let mut h = fs::File::open(f).ok()?;
    let mut part = |at: u64, n: u64| -> Option<String> {
        h.seek(SeekFrom::Start(at)).ok()?;
        let mut b = Vec::new();
        (&mut h).take(n).read_to_end(&mut b).ok()?;
        Some(String::from_utf8_lossy(&b).into_owned())
    };
    let mut text = part(0, 131_072)?;
    if size > 131_072 {
        text.push('\n');
        text += &part((size - 65_536).max(131_072), 65_536)?;
    }
    let (mut cwd, mut title, mut ai, mut first) = (String::new(), String::new(), String::new(), String::new());
    for l in text.lines() {
        let Ok(d) = serde_json::from_str::<Value>(l) else { continue };
        if d["isSidechain"] == true {
            return None;
        }
        if cwd.is_empty() {
            cwd = d["cwd"].as_str().unwrap_or("").into();
        }
        match d["type"].as_str() {
            Some("custom-title") => title = d["customTitle"].as_str().unwrap_or("").into(),
            Some("ai-title") => ai = d["aiTitle"].as_str().unwrap_or("").into(),
            Some("user") if first.is_empty() && d["isMeta"] != true => {
                let c = &d["message"]["content"];
                let t = c.as_str().or_else(|| c.as_array()?.iter().find(|x| x["type"] == "text")?["text"].as_str()).unwrap_or("");
                if !t.starts_with('<') {
                    first = t.into();
                }
            }
            _ => {}
        }
    }
    let t = if first.starts_with("[CCC Link]") { "CCC Link (background)" } else { [&title, &ai, &first].into_iter().find(|s| !s.is_empty()).map_or("(no title)", |s| s.as_str()) };
    (!cwd.is_empty()).then(|| (cwd, clip(&t.split_whitespace().collect::<Vec<_>>().join(" "), 100)))
}

/// Every folder Claude has worked in here that still exists, most recent first.
pub fn scan(per_project: usize) -> Vec<Project> {
    let mut found: HashMap<PathBuf, Project> = HashMap::new();
    for d in fs::read_dir(claude_dir().join("projects")).into_iter().flatten().flatten() {
        let mut files: Vec<(u64, u64, String, PathBuf)> = fs::read_dir(d.path())
            .into_iter()
            .flatten()
            .flatten()
            .filter_map(|e| {
                let id = e.file_name().to_string_lossy().strip_suffix(".jsonl").filter(|s| is_uuid(s))?.to_string();
                let m = e.metadata().ok()?;
                Some((m.modified().ok()?.duration_since(UNIX_EPOCH).ok()?.as_millis() as u64, m.len(), id, e.path()))
            })
            .collect();
        files.sort_by_key(|f| std::cmp::Reverse(f.0));
        for (at, size, id, path) in files.into_iter().take(per_project) {
            let Some((cwd, title)) = peek(&path, size) else { continue };
            let k = norm(Path::new(&cwd));
            if inside(&dir(), Path::new(&cwd)) || (!found.contains_key(&k) && !Path::new(&cwd).is_dir()) {
                continue;
            }
            let p = found.entry(k).or_insert_with(|| Project { folder: cwd, at: 0, sessions: vec![], warnings: vec![] });
            p.at = p.at.max(at);
            p.sessions.push(Session { id, title, at, live: None });
        }
    }
    let mut v: Vec<_> = found.into_values().collect();
    for p in &mut v {
        p.sessions.sort_by_key(|s| std::cmp::Reverse(s.at));
        p.sessions.truncate(per_project);
    }
    v.sort_by_key(|p| std::cmp::Reverse(p.at));
    v
}
/// What to offer for sharing, with warnings.
pub fn candidates() -> Vec<Project> {
    let mut v: Vec<_> = scan(10).into_iter().filter(|p| !throwaway(Path::new(&p.folder)) && blocked(Path::new(&p.folder)).is_none()).take(60).collect();
    for p in &mut v {
        p.warnings = warnings(Path::new(&p.folder));
    }
    v
}

/// Sessions open now, from the small status file Claude keeps for each (never the key files next to them).
pub fn running() -> Vec<Running> {
    let mut out = vec![];
    for e in fs::read_dir(claude_dir().join("sessions")).into_iter().flatten().flatten() {
        let n = e.file_name().to_string_lossy().into_owned();
        if !n.strip_suffix(".json").is_some_and(|s| s.bytes().all(|b| b.is_ascii_digit())) {
            continue;
        }
        let Some(s) = read_json::<Value>(&e.path()) else { continue };
        let (Some(id), Some(cwd), Some(pid)) = (s["sessionId"].as_str(), s["cwd"].as_str(), s["pid"].as_u64()) else { continue };
        if !is_uuid(id) || inside(&dir(), Path::new(cwd)) || !alive(pid as u32) {
            continue;
        }
        let live = match s["status"].as_str() {
            Some("busy") => "busy",
            Some("waiting") => "waiting",
            _ => "idle",
        };
        out.push(Running { id: id.into(), cwd: cwd.into(), name: clip(s["name"].as_str().unwrap_or(""), 100), live: live.into(), at: s["statusUpdatedAt"].as_u64().or(s["startedAt"].as_u64()).unwrap_or(0) });
    }
    out
}

#[cfg(unix)]
fn alive(pid: u32) -> bool {
    unsafe { libc::kill(pid as i32, 0) == 0 || *libc::__errno_location() == libc::EPERM }
}
#[cfg(windows)]
fn alive(pid: u32) -> bool {
    use windows_sys::Win32::{Foundation::*, System::Threading::*};
    unsafe {
        let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE, 0, pid);
        if h.is_null() {
            return GetLastError() == ERROR_ACCESS_DENIED;
        }
        let there = WaitForSingleObject(h, 0) == WAIT_TIMEOUT;
        CloseHandle(h);
        there
    }
}

/// The start of what the project says about itself.
pub fn brief(f: &Path) -> String {
    ["CLAUDE.md", ".claude/CLAUDE.md", "README.md"].iter().filter_map(|n| fs::read(f.join(n)).ok()).map(|b| clip(String::from_utf8_lossy(&b).trim(), 1500)).find(|t| !t.is_empty()).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn folders_that_can_never_be_shared() {
        let h = home();
        assert!(blocked(Path::new(if WIN { "C:\\" } else { "/" })).is_some());
        assert!(blocked(&h).is_some());
        assert!(blocked(h.parent().unwrap()).is_some());
        assert!(blocked(&h.join(".claude")).is_some());
        assert!(blocked(&h.join(".ccc-link").join("agent")).is_some());
        assert!(blocked(&h.join("code/../")).is_some());
        assert!(blocked(&h.join("code").join("app")).is_none());
    }
    #[test]
    fn warnings_from_names() {
        let t = std::env::temp_dir().join(format!("link-warn-{}", std::process::id()));
        fs::create_dir_all(t.join("lib")).unwrap();
        assert!(warnings(&t).is_empty());
        fs::write(t.join(".env.example"), "").unwrap();
        fs::write(t.join("angelfish.txt"), "").unwrap();
        assert!(warnings(&t).is_empty());
        fs::write(t.join(".env"), "").unwrap();
        fs::write(t.join("lib/groww_api.py"), "").unwrap();
        assert_eq!(warnings(&t), [SECRETS, TRADING]);
        fs::remove_dir_all(t).unwrap();
    }
    #[test]
    fn uuids() {
        assert!(is_uuid("11111111-2222-3333-4444-55555555abcd"));
        assert!(!is_uuid("11111111-2222-3333-4444-55555555abcD") && !is_uuid("--x"));
    }
}
