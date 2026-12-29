//! config.json: who this computer is to the box, and what the owner allows. Only the owner's own programs write it.
use crate::{clip, dir, projects};
use serde::{Deserialize, Serialize};
use std::{fs, io, path::Path};

pub const MODES: [&str; 3] = ["default", "acceptEdits", "auto"];

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Shared {
    pub name: String,
    pub folder: String,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Conf {
    pub url: String,
    pub id: String,
    pub token: String,
    pub name: String,
    pub projects: Vec<Shared>,
    pub mode: String,
    /// Agents on the box may write to any Claude session open here.
    pub relay: bool,
    /// Agents may open new sessions in shared projects without a click here each time.
    pub open: bool,
    pub paused: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub claude: Option<String>,
}

impl Conf {
    pub fn load() -> Self {
        let mut c: Conf = read_json(&dir().join("config.json")).unwrap_or_default();
        if !MODES.contains(&c.mode.as_str()) {
            c.mode = MODES[0].into();
        }
        c
    }
    pub fn paired(&self) -> bool {
        !self.token.is_empty() && !self.url.is_empty()
    }
    pub fn save(&self) -> io::Result<()> {
        write_json(&dir().join("config.json"), self)
    }
    /// The projects that really are shared: a folder that would open CCC Link's or Claude's own settings never is.
    pub fn sharing(&self) -> Vec<Shared> {
        self.projects.iter().filter(|p| projects::blocked(Path::new(&p.folder)).is_none()).cloned().collect()
    }
    /// Share exactly these folders. Projects that stay keep their name; new ones get a short unique one.
    pub fn share(&mut self, folders: &[String]) {
        let mut out: Vec<Shared> = Vec::new();
        for f in folders {
            if out.iter().any(|p| projects::same(&p.folder, f)) || projects::blocked(Path::new(f)).is_some() {
                continue;
            }
            if let Some(p) = self.projects.iter().find(|p| projects::same(&p.folder, f)) {
                out.push(p.clone());
                continue;
            }
            let taken = |n: &str| n.eq_ignore_ascii_case("ccc-link") || out.iter().chain(&self.projects).any(|p| p.name.eq_ignore_ascii_case(n));
            let base = short_name(f);
            let mut name = base.clone();
            let mut i = 2;
            while taken(&name) {
                name = format!("{base}-{i}");
                i += 1;
            }
            out.push(Shared { name, folder: f.clone() });
        }
        self.projects = out;
    }
}

fn short_name(folder: &str) -> String {
    let last = Path::new(folder).file_name().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    let mut s = String::new();
    for c in last.chars() {
        if c.is_ascii_alphanumeric() || "._-".contains(c) {
            s.push(c);
        } else if !s.ends_with('-') {
            s.push('-');
        }
    }
    let s = clip(s.trim_start_matches(|c: char| !c.is_ascii_alphanumeric()), 34);
    if s.is_empty() { "project".into() } else { s }
}

pub fn read_json<T: for<'a> Deserialize<'a>>(f: &Path) -> Option<T> {
    serde_json::from_slice(&fs::read(f).ok()?).ok()
}
/// Written whole or not at all.
pub fn write_json<T: Serialize>(f: &Path, v: &T) -> io::Result<()> {
    if let Some(d) = f.parent() {
        fs::create_dir_all(d)?;
    }
    let tmp = f.with_extension(format!("{}.tmp", std::process::id()));
    let mut o = fs::OpenOptions::new();
    o.write(true).create(true).truncate(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut o, 0o600);
    io::Write::write_all(&mut o.open(&tmp)?, &serde_json::to_vec_pretty(v)?)?;
    fs::rename(tmp, f)
}
