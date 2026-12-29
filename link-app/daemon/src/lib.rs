//! CCC Link's background program: keeps one outgoing connection to the owner's CCC box and runs Claude here when an agent
//! there writes. What the box can do is send text to a shared project, or (if allowed) to "ccc-link", an agent that passes
//! messages on to open sessions. Mode and projects come only from this computer.
pub mod claude;
pub mod cli;
pub mod run;
pub mod sys;
pub mod ws;

pub fn log(m: &str) {
    use std::io::Write;
    let line = format!("{} {m}\n", stamp(link_core::now_ms()));
    print!("{line}");
    let f = link_core::dir().join("link.log");
    if std::fs::metadata(&f).is_ok_and(|m| m.len() > 1_000_000) {
        let _ = std::fs::rename(&f, f.with_extension("log.old"));
    }
    if let Ok(mut h) = std::fs::OpenOptions::new().create(true).append(true).open(f) {
        let _ = h.write_all(line.as_bytes());
    }
}
/// UTC, ISO 8601 (days-to-date after Howard Hinnant).
fn stamp(ms: u64) -> String {
    let s = ms / 1000;
    let z = (s / 86400) as i64 + 719_468;
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let (d, m) = (doy - (153 * mp + 2) / 5 + 1, if mp < 10 { mp + 3 } else { mp - 9 });
    let y = yoe + z.div_euclid(146_097) * 400 + i64::from(m <= 2);
    format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z", s / 3600 % 24, s / 60 % 60, s % 60)
}
pub fn random_hex(n: usize) -> String {
    let mut b = vec![0u8; n];
    getrandom::fill(&mut b).expect("the system's random numbers");
    b.iter().map(|x| format!("{x:02x}")).collect()
}
pub fn uuid() -> String {
    let h = random_hex(16);
    format!("{}-{}-4{}-a{}-{}", &h[..8], &h[8..12], &h[13..16], &h[17..20], &h[20..])
}
#[cfg(test)]
mod tests {
    #[test]
    fn dates_and_ids() {
        assert_eq!(super::stamp(1_798_542_315_000), "2026-12-29T11:05:15Z");
        assert_eq!(super::stamp(951_782_400_000), "2000-02-29T00:00:00Z");
        assert!(link_core::projects::is_uuid(&super::uuid()));
    }
}
