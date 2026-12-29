//! Sample data (`--demo <screen>`): for pictures and tests. Nothing here touches the background program.
use link_core::{ipc::{Msg, Request, SharedView, Snapshot}, now_ms, projects::{Project, Session}};

fn s(title: &str, min: u64, live: Option<&str>) -> Session {
    Session { id: format!("{title}-id"), title: title.into(), at: now_ms() - min * 60_000, live: live.map(String::from) }
}
fn m(id: &str, dir: &str, min: u64, from: &str, to: &str, text: &str, state: &str, reply: &str, denied: &str) -> Msg {
    Msg { id: id.into(), dir: dir.into(), at: now_ms() - min * 60_000, from: from.into(), to: to.into(), text: text.into(), state: state.into(), reply: reply.into(), denied: denied.into() }
}
pub fn snapshot(screen: &str) -> Snapshot {
    let mut x = Snapshot {
        rev: 1,
        version: link_core::VERSION.into(),
        state: "connected".into(),
        url: "https://my-box.example.net".into(),
        name: "work-laptop".into(),
        claude: Some("2.1.358 (Claude Code)".into()),
        mode: "acceptEdits".into(),
        relay: true,
        autostart: true,
        update: Some("3.1.0".into()),
        outside: 1,
        working: 1,
        projects: vec![
            SharedView { name: "shop-app".into(), folder: r"C:\Users\me\code\shop-app".into(), busy: true, sessions: vec![s("Fix login", 1, Some("waiting")), s("Checkout page", 0, Some("busy")), s("shop-ui-ux", 4, Some("idle")), s("Set up tests", 900, None)], ..Default::default() },
            SharedView { name: "notes".into(), folder: r"C:\Users\me\notes".into(), warnings: vec!["secrets".into()], sessions: vec![s("Weekly notes", 3000, None)], ..Default::default() },
            SharedView { name: "everything".into(), folder: r"C:\Users\me".into(), blocked: Some("It holds CCC Link's or Claude's own settings, so it can't be shared.".into()), ..Default::default() },
        ],
        messages: vec![
            m("m4", "in", 1, "Vm-Manager", "shop-app", "Is the checkout page ready for a review?", "working", "", ""),
            m("m3", "out", 6, "Claude in shop-app", "UI-UX", "Which chart type fits monthly sales by region, on a phone?", "answered", "**Small multiples**: one line per region, all on the same scale.\n\n- Sort regions by last month's sales.\n- Label the last point directly, so no legend is needed.", ""),
            m("m2", "in", 25, "Vm-Manager", "shop-app", "Run the test suite and tell me what fails.", "answered", "I couldn't run the tests: that command was refused here. From reading the code, `cart.test.ts` looks out of date.", "Bash: npm test"),
            m("m1", "in", 70, "UI-UX", "notes", "Summarise the notes on onboarding.", "failed", "Claude stopped (exit code: 1): not signed in", ""),
        ],
        requests: vec![
            Request { id: "q1".into(), at: now_ms() - 2 * 60_000, from: "Vm-Manager".into(), kind: "open".into(), name: "shop-ui-ux".into(), project: "shop-app".into(), folder: r"C:\Users\me\code\shop-app".into(), text: "You are the design partner for the shop app.\n\n- Work with the main agent in this folder.\n- Look at the real screens before you suggest anything.\n- Say what you changed, with a picture.".into(), first: "Say hello to the main agent and ask what it is working on.".into(), replaces: false },
            Request { id: "q2".into(), at: now_ms() - 9 * 60_000, from: "UI-UX".into(), kind: "skill".into(), name: "ui-ux-review".into(), text: "---\nname: ui-ux-review\ndescription: How to review a screen.\n---\nLook at the real screen first.".into(), ..Default::default() },
        ],
        ..Default::default()
    };
    match screen {
        "connect" => x = Snapshot { state: "unpaired".into(), url: "https://my-box.example.net".into(), version: x.version, claude: x.claude, mode: "default".into(), ..Default::default() },
        "offline" => (x.state, x.retry_at) = ("offline".into(), now_ms() + 20_000),
        "paused" => (x.state, x.working) = ("paused".into(), 0),
        "refused" => x.state = "refused".into(),
        "noclaude" => x.claude = None,
        "auto" => x.mode = "auto".into(),
        "empty" => (x.projects, x.messages, x.requests, x.working, x.outside) = (vec![], vec![], vec![], 0, 0),
        _ => {}
    }
    x
}
pub fn candidates() -> Vec<Project> {
    let p = |folder: &str, at: u64, n: usize, w: &[&str]| Project { folder: folder.into(), at: now_ms() - at * 60_000, sessions: (0..n).map(|i| s(&format!("Session {i}"), at, None)).collect(), warnings: w.iter().map(|x| x.to_string()).collect() };
    vec![
        p(r"C:\Users\me\code\shop-app", 1, 4, &[]),
        p(r"D:\projects\market-bot", 300, 7, &["secrets", "trading"]),
        p(r"C:\Users\me\notes", 3000, 1, &["secrets"]),
        p(r"C:\Users\me\Documents", 9000, 2, &["broad"]),
        p(r"D:\projects\portfolio-site", 20000, 3, &[]),
        p(r"D:\projects\a-project-with-a-rather-long-name\services\backend\src", 30000, 1, &[]),
    ]
}
