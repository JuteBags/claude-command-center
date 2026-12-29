//! What CCC Link's background program and its window share: the settings file, the projects Claude has worked in on this
//! computer, and the messages the two programs exchange.
pub mod conf;
pub mod ipc;
pub mod projects;

use std::path::PathBuf;

pub const VERSION: &str = env!("CARGO_PKG_VERSION");
pub const WIN: bool = cfg!(windows);

pub fn home() -> PathBuf {
    std::env::var_os(if WIN { "USERPROFILE" } else { "HOME" }).map(PathBuf::from).unwrap_or_else(|| PathBuf::from("."))
}
/// Settings, state and log. The same folder as the first (Node) version, so an existing pairing carries over.
pub fn dir() -> PathBuf {
    std::env::var_os("CCC_LINK_HOME").map(PathBuf::from).unwrap_or_else(|| home().join(".ccc-link"))
}
pub fn claude_dir() -> PathBuf {
    std::env::var_os("CLAUDE_CONFIG_DIR").map(PathBuf::from).unwrap_or_else(|| home().join(".claude"))
}
pub fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}
/// The first `n` characters (never splits one).
pub fn clip(s: &str, n: usize) -> String {
    s.chars().take(n).collect()
}
