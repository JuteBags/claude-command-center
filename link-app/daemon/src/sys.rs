//! The parts that differ per system: finding Claude, hidden child processes, starting at sign-in.
use link_core::{WIN, conf::Conf, home};
use std::path::PathBuf;

pub fn find_claude(c: &Conf) -> Option<PathBuf> {
    if let Some(f) = &c.claude {
        return Some(PathBuf::from(f)).filter(|f| f.is_file());
    }
    let mut dirs: Vec<PathBuf> = std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default()).collect();
    dirs.push(home().join(".local").join("bin"));
    if let Some(a) = std::env::var_os("APPDATA") {
        dirs.push(PathBuf::from(a).join("npm"));
    }
    let names: &[&str] = if WIN { &["claude.exe", "claude.cmd"] } else { &["claude"] };
    names.iter().find_map(|n| dirs.iter().map(|d| d.join(n)).find(|f| f.is_file()))
}
/// No console window for a child.
pub fn hidden(c: &mut std::process::Command) -> &mut std::process::Command {
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(c, 0x0800_0000);
    c
}
/// Stop a process and what it started.
pub fn stop_tree(pid: u32) {
    let mut c = if WIN {
        let mut c = std::process::Command::new("taskkill");
        c.args(["/pid", &pid.to_string(), "/T", "/F"]);
        c
    } else {
        let mut c = std::process::Command::new("kill");
        c.arg(pid.to_string());
        c
    };
    let _ = hidden(&mut c).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null()).status();
}
pub fn host() -> String {
    std::env::var("COMPUTERNAME").ok().or_else(|| std::fs::read_to_string("/etc/hostname").ok()).map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).unwrap_or_else(|| "computer".into())
}
/// "Windows 11 (build 26300)", for the box's list.
pub fn os() -> String {
    #[cfg(windows)]
    {
        let k = winreg::RegKey::predef(winreg::enums::HKEY_LOCAL_MACHINE).open_subkey(r"SOFTWARE\Microsoft\Windows NT\CurrentVersion");
        let build: String = k.and_then(|k| k.get_value("CurrentBuild")).unwrap_or_default();
        return format!("Windows {} (build {build})", if build.parse::<u32>().unwrap_or(0) >= 22000 { 11 } else { 10 });
    }
    #[cfg(not(windows))]
    format!("{} {}", std::env::consts::OS, std::env::consts::ARCH)
}
/// Fetch the newer setup program from the box, check that it is the one named, and run it. Only the owner's click asks for this.
pub fn update(url: &str, sha: &str) -> Result<(), String> {
    use sha2::Digest;
    let d = link_core::dir().join("update");
    std::fs::create_dir_all(&d).map_err(|e| e.to_string())?;
    let f = d.join("CCC-Link-Setup.exe");
    let mut c = std::process::Command::new(if WIN { "curl.exe" } else { "curl" }); // part of Windows since 2018
    let ok = hidden(c.args(["-fsS", "--max-time", "300", "-o"]).arg(&f).arg(format!("{url}/link/update.exe"))).status().is_ok_and(|s| s.success());
    let b = std::fs::read(&f).unwrap_or_default();
    let got: String = sha2::Sha256::digest(&b).iter().map(|x| format!("{x:02x}")).collect();
    if !ok || got != sha {
        let _ = std::fs::remove_file(&f);
        return Err("The update did not arrive as it should. Nothing was changed.".into());
    }
    std::process::Command::new(f).arg("--update").spawn().map(|_| ()).map_err(|e| e.to_string())
}
/// The program next to this one.
pub fn sibling(name: &str) -> PathBuf {
    let me = std::env::current_exe().unwrap_or_default();
    me.with_file_name(if WIN { format!("{name}.exe") } else { name.into() })
}

#[cfg(windows)]
const RUN: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
#[cfg(windows)]
pub fn autostart() -> bool {
    winreg::RegKey::predef(winreg::enums::HKEY_CURRENT_USER).open_subkey(RUN).is_ok_and(|k| k.get_value::<String, _>("CCC Link").is_ok())
}
#[cfg(windows)]
pub fn set_autostart(on: bool) -> std::io::Result<()> {
    let (k, _) = winreg::RegKey::predef(winreg::enums::HKEY_CURRENT_USER).create_subkey(RUN)?;
    if on {
        return k.set_value("CCC Link", &format!("\"{}\"", sibling("ccc-linkd").display()));
    }
    match k.delete_value("CCC Link") {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}
#[cfg(not(windows))]
pub fn autostart() -> bool {
    false
}
#[cfg(not(windows))]
pub fn set_autostart(_: bool) -> std::io::Result<()> {
    Err(std::io::Error::other("only on Windows"))
}
