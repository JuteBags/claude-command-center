//! Installing, updating and removing CCC Link, for this user only. The window shows `found()` and `list()` before anything
//! happens; the same steps run without a window for an update (`--update`) and in tests (`--install`, `--remove`).
use link_core::{WIN, claude_dir, conf::Conf, dir, home};
use std::{fs, io::{Read, Seek, SeekFrom}, path::{Path, PathBuf}, process::{Command, Stdio}, time::Duration};

pub const APP: &str = "ccc-link-app.exe";
#[cfg(feature = "setup")]
const PARTS: [(&str, &[u8]); 2] = [("ccc-link.exe", include_bytes!(concat!(env!("CCC_LINK_BINS"), "/ccc-link.exe"))), ("ccc-linkd.exe", include_bytes!(concat!(env!("CCC_LINK_BINS"), "/ccc-linkd.exe")))];
#[cfg(not(feature = "setup"))]
const PARTS: [(&str, &[u8]); 0] = [];

pub fn place() -> PathBuf {
    std::env::var_os("LOCALAPPDATA").map(PathBuf::from).unwrap_or_else(home).join("Programs").join("CCC Link")
}
/// This copy is the setup program: it carries the others and isn't the installed one.
pub fn is_setup() -> bool {
    let me = std::env::current_exe().unwrap_or_default();
    !PARTS.is_empty() && !link_core::projects::inside(&place(), &me)
}
fn vbs() -> PathBuf {
    std::env::var_os("APPDATA").map(PathBuf::from).unwrap_or_else(home).join(r"Microsoft\Windows\Start Menu\Programs\Startup\CCC Link.vbs")
}
fn shortcut() -> PathBuf {
    std::env::var_os("APPDATA").map(PathBuf::from).unwrap_or_else(home).join(r"Microsoft\Windows\Start Menu\Programs\CCC Link.lnk")
}

/// What an earlier CCC Link left here.
#[derive(Clone, Default, Debug, PartialEq)]
pub struct Found {
    pub any: bool,
    /// This app, so that updating is a choice.
    pub app: bool,
    pub script: bool,
    pub name: String,
    pub projects: usize,
}
pub fn found() -> Found {
    let c = Conf::load();
    let script = vbs().exists() || dir().join("ccc-link.mjs").exists();
    let app = place().join(APP).exists();
    Found { any: script || app || dir().join("config.json").exists(), app, script, name: if c.paired() { c.name } else { String::new() }, projects: c.projects.len() }
}
/// What starting fresh takes away, in the owner's words.
pub fn list(f: &Found) -> Vec<String> {
    let mut l = vec![];
    if f.script {
        l.push("The PowerShell version of CCC Link, and its start at sign-in".into());
    }
    if !f.name.is_empty() {
        l.push(format!("The pairing of this computer (\"{}\"). You pair again with a new code", f.name));
    }
    if f.any {
        l.push(format!("CCC Link's settings: {} shared project{}, permissions", f.projects, if f.projects == 1 { "" } else { "s" }));
        l.push("CCC Link's message list, log and saved briefings".into());
    }
    l
}

fn quiet(c: &mut Command) -> &mut Command {
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(c, 0x0800_0000);
    c.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null())
}
fn stop() {
    if !WIN {
        return;
    }
    let me = std::env::current_exe().unwrap_or_default();
    for n in ["ccc-link.exe", "ccc-linkd.exe", APP] {
        if me.file_name().is_none_or(|m| !m.eq_ignore_ascii_case(n)) {
            let _ = quiet(Command::new("taskkill").args(["/F", "/IM", n])).status();
        }
    }
    if dir().join("ccc-link.mjs").exists() {
        let s = "Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { $_.CommandLine -like '*\\.ccc-link\\ccc-link.mjs*' } | ForEach-Object { Stop-Process -Force -Id $_.ProcessId }";
        let _ = quiet(Command::new("powershell.exe").args(["-NoProfile", "-Command", s])).status();
    }
    std::thread::sleep(Duration::from_millis(400));
}
/// Tell the box this computer leaves. True when the box heard it (or there was nothing to tell).
fn leave(cli: &Path) -> bool {
    !Conf::load().paired() || quiet(Command::new(cli).arg("leave")).status().is_ok_and(|s| s.success())
}
/// Only what CCC Link itself put there; anything else in the folder stays.
fn forget() {
    let d = dir();
    for n in ["config.json", "state.json", "messages.json", "ipc.json", "link.log", "link.log.old", "running.lock", "ccc-link.mjs", "CCC Link (old).vbs"] {
        let _ = fs::remove_file(d.join(n));
    }
    for n in ["agent", "agents", "update"] {
        let _ = fs::remove_dir_all(d.join(n));
    }
    let _ = fs::remove_file(vbs());
    let _ = fs::remove_dir_all(claude_dir().join("skills").join("ccc-link"));
    let _ = fs::remove_dir(d); // only if empty
}
fn put(to: &Path, b: &[u8]) -> Result<(), String> {
    let mut last = String::new();
    for _ in 0..20 {
        match fs::write(to, b) {
            Ok(()) => return Ok(()),
            Err(e) => last = e.to_string(), // still being let go of
        }
        std::thread::sleep(Duration::from_millis(250));
    }
    Err(format!("Couldn't write {}: {last}", to.display()))
}
/// The box's address, which it appends to the setup program it hands out.
pub fn address() -> Option<String> {
    let mut f = fs::File::open(std::env::current_exe().ok()?).ok()?;
    let n = f.metadata().ok()?.len();
    f.seek(SeekFrom::Start(n.saturating_sub(300))).ok()?;
    let mut b = vec![];
    f.read_to_end(&mut b).ok()?;
    let s = String::from_utf8_lossy(&b).into_owned();
    let u = s.rsplit_once("\nCCC-LINK-URL:")?.1.trim().to_string();
    (u.starts_with("https://") || u.starts_with("http://127.0.0.1:")).then_some(u)
}

/// Install over whatever is there. `fresh`: without anything from before. Returns a note for the owner, if any.
pub fn install(fresh: bool) -> Result<Option<String>, String> {
    let p = place();
    fs::create_dir_all(&p).map_err(|e| format!("Couldn't make {}: {e}", p.display()))?;
    let me = fs::read(std::env::current_exe().map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    let url = address().or_else(|| Some(Conf::load().url).filter(|u| !u.is_empty()));
    stop();
    for (n, b) in PARTS {
        put(&p.join(n), b)?;
    }
    put(&p.join(APP), &me)?;
    let mut note = None;
    if fresh {
        if !leave(&p.join("ccc-link.exe")) {
            note = Some("Your CCC couldn't be reached, so it still lists this computer's old entry. You can remove it in CCC, under Settings, Computers.".to_string());
        }
        stop();
        forget();
        if let Some(u) = url {
            Conf { url: u, mode: "default".into(), ..Conf::default() }.save().map_err(|e| e.to_string())?;
        }
    }
    register(&p)?;
    start("ccc-linkd.exe", &[])?;
    Ok(note)
}
pub fn start(n: &str, a: &[&str]) -> Result<(), String> {
    Command::new(place().join(n)).args(a).current_dir(home()).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().map(|_| ()).map_err(|e| format!("Couldn't start {n}: {e}"))
}
/// Take CCC Link off this computer.
pub fn remove() -> Option<String> {
    let p = place();
    let note = (!leave(&p.join("ccc-link.exe"))).then(|| "Your CCC couldn't be reached. Remove this computer there, under Settings, Computers.".to_string());
    stop();
    forget();
    unregister();
    let _ = fs::remove_file(shortcut());
    for n in ["ccc-link.exe", "ccc-linkd.exe"] {
        let _ = fs::remove_file(p.join(n));
    }
    // A running program can't be deleted, but it can be moved: to the temporary folder, which Windows clears.
    if fs::remove_file(p.join(APP)).is_err() {
        let _ = fs::rename(p.join(APP), std::env::temp_dir().join(format!("ccc-link-removed-{}.exe", std::process::id())));
    }
    let _ = fs::remove_dir(p);
    note
}

#[cfg(windows)]
const UN: &str = r"Software\Microsoft\Windows\CurrentVersion\Uninstall\CCC Link";
#[cfg(windows)]
fn register(p: &Path) -> Result<(), String> {
    let go = || -> std::io::Result<()> {
        let (k, _) = winreg::RegKey::predef(winreg::enums::HKEY_CURRENT_USER).create_subkey(UN)?;
        let app = p.join(APP).display().to_string();
        k.set_value("DisplayName", &"CCC Link")?;
        k.set_value("DisplayVersion", &link_core::VERSION)?;
        k.set_value("DisplayIcon", &app)?;
        k.set_value("UninstallString", &format!("\"{app}\" --uninstall"))?;
        k.set_value("NoModify", &1u32)?;
        k.set_value("NoRepair", &1u32)
    };
    go().map_err(|e| e.to_string())?;
    mslnk::ShellLink::new(p.join(APP)).and_then(|l| l.create_lnk(shortcut())).map_err(|e| format!("Couldn't add it to the Start menu: {e}"))
}
#[cfg(windows)]
fn unregister() {
    let u = winreg::RegKey::predef(winreg::enums::HKEY_CURRENT_USER);
    let _ = u.delete_subkey_all(UN);
    if let Ok(k) = u.open_subkey_with_flags(r"Software\Microsoft\Windows\CurrentVersion\Run", winreg::enums::KEY_WRITE) {
        let _ = k.delete_value("CCC Link");
    }
}
#[cfg(not(windows))]
fn register(_: &Path) -> Result<(), String> {
    Ok(())
}
#[cfg(not(windows))]
fn unregister() {}

/// `--update`, `--install`, `--remove`: the steps without a window. True when that was all.
pub fn quietly(a: &[String]) -> bool {
    let has = |x: &str| a.iter().any(|y| y == x);
    let r = if has("--update") || has("--install") {
        let r = install(has("--install"));
        if r.is_ok() && !has("--no-window") {
            let _ = start(APP, &[]);
        }
        r
    } else if has("--remove") {
        Ok(remove())
    } else {
        return false;
    };
    if let Err(e) = &r {
        let _ = fs::write(std::env::temp_dir().join("ccc-link-setup.log"), e);
    }
    std::process::exit(i32::from(r.is_err()));
}
