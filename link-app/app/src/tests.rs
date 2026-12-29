//! The window's behaviour, on sample data, with real clicks and keys.
use crate::{theme, ui::{Link, Page}};
use gpui_kit::test::TestWindowExt as _;
use gpui_kit::{AppContext as _, ElementId, Entity, SharedString, TestAppContext, VisualTestContext, component, px, size};
use serde_json::json;

fn open(demo: &str, w: f32, h: f32, cx: &mut TestAppContext) -> (Entity<Link>, VisualTestContext) {
    cx.update(|cx| {
        gpui_kit::init(cx);
        theme::apply(cx);
    });
    let got = std::rc::Rc::new(std::cell::RefCell::new(None));
    let (keep, demo) = (got.clone(), demo.to_string());
    let win = cx.add_window(move |window, cx| {
        let v = cx.new(|cx| Link::new(Some(demo), None, window, cx));
        *keep.borrow_mut() = Some(v.clone());
        component::Root::new(v, window, cx)
    });
    cx.simulate_window_resize(win.into(), size(px(w), px(h)));
    let mut v = VisualTestContext::from_window(win.into(), cx);
    draw(&mut v);
    (got.borrow().clone().unwrap(), v)
}
fn draw(v: &mut VisualTestContext) {
    v.run_until_parked();
    v.update(|w, cx| w.render_frame(cx));
}
fn click(id: impl Into<ElementId>, v: &mut VisualTestContext) {
    let id = id.into();
    v.update(|w, cx| w.click(id, cx));
    draw(v);
}
fn press(k: &str, v: &mut VisualTestContext) {
    v.update(|w, cx| w.press(k, cx)); // down and up: buttons act on up
    draw(v);
}
fn s(x: &str) -> SharedString {
    x.to_string().into()
}

#[gpui_kit::test]
fn every_screen_draws_at_every_size(cx: &mut TestAppContext) {
    for d in ["connect", "choose", "permissions", "now", "projects", "messages", "settings", "offline", "paused", "refused", "noclaude", "auto", "empty", "loading", "stopped", "setup", "setup-new", "setup-app", "uninstall", "requests", "log"] {
        for (w, h) in [(640., 480.), (900., 640.), (1600., 1000.)] {
            open(d, w, h, cx);
        }
    }
}
#[gpui_kit::test]
fn a_click_on_the_box_or_the_row_ticks_once(cx: &mut TestAppContext) {
    let (t, mut v) = open("choose", 900., 640., cx);
    let f = r"C:\Users\me\notes";
    let has = |v: &mut VisualTestContext| t.read_with(v, |t, _| t.picked.contains(f));
    assert!(!has(&mut v));
    click(s(&format!("pick-{f}")), &mut v);
    assert!(has(&mut v), "the box");
    let b = v.update(|w, _| w.find(s(&format!("pick-{f}"))).bounds());
    v.simulate_click(b.center() + gpui_kit::point(px(120.), px(0.)), Default::default());
    draw(&mut v);
    assert!(!has(&mut v), "the row");
}
#[gpui_kit::test]
fn first_run_asks_about_risky_folders_and_shares_only_at_the_end(cx: &mut TestAppContext) {
    let (t, mut v) = open("choose", 640., 480., cx);
    click("continue", &mut v);
    assert_eq!(t.read_with(&v, |t, _| t.step), Some(1), "asks first");
    press("escape", &mut v);
    assert_eq!(t.read_with(&v, |t, _| t.step), Some(1), "cancel stays");
    t.update(&mut v, |t, cx| t.tick(r"D:\projects\market-bot", cx));
    draw(&mut v);
    click("continue", &mut v);
    assert_eq!(t.read_with(&v, |t, _| t.step), Some(2), "nothing risky: on");
    assert!(t.read_with(&v, |t, _| t.sent.is_empty()), "nothing sent yet");
    click("acceptEdits", &mut v);
    click("start", &mut v);
    let sent = t.read_with(&v, |t, _| t.sent.clone());
    assert_eq!(sent[0], json!({ "op": "set", "folders": [r"C:\Users\me\code\shop-app"], "mode": "acceptEdits", "relay": false, "open": false }));
}
#[gpui_kit::test]
fn auto_needs_a_yes(cx: &mut TestAppContext) {
    let (t, mut v) = open("settings", 900., 640., cx);
    click("auto", &mut v);
    press("enter", &mut v);
    assert!(t.read_with(&v, |t, _| t.sent.is_empty()), "Enter alone is a no");
    click("auto", &mut v);
    click("ok", &mut v);
    assert_eq!(t.read_with(&v, |t, _| t.sent.clone()), [json!({ "op": "set", "mode": "auto" })]);
}
#[gpui_kit::test]
fn pausing_while_claude_works_asks_what_to_do(cx: &mut TestAppContext) {
    let (t, mut v) = open("now", 900., 640., cx);
    click("pause", &mut v);
    assert!(t.read_with(&v, |t, _| t.sent.is_empty()));
    click("finish", &mut v);
    assert_eq!(t.read_with(&v, |t, _| t.sent.clone()), [json!({ "op": "pause", "on": true, "stop": false })]);
    let (t, mut v) = open("paused", 900., 640., cx);
    click("resume", &mut v);
    assert_eq!(t.read_with(&v, |t, _| t.sent.clone()), [json!({ "op": "pause", "on": false })]);
}
#[gpui_kit::test]
fn a_project_can_be_unshared_and_messages_open(cx: &mut TestAppContext) {
    let (t, mut v) = open("projects", 900., 640., cx);
    click(s(r"stop-C:\Users\me\code\shop-app"), &mut v);
    assert!(v.update(|w, cx| component::WindowExt::has_active_dialog(w, cx)), "asks first");
    click("ok", &mut v);
    assert_eq!(t.read_with(&v, |t, _| t.sent.clone()), [json!({ "op": "set", "folders": [r"C:\Users\me\notes", r"C:\Users\me"] })]);
    press("ctrl-4", &mut v);
    assert_eq!(t.read_with(&v, |t, _| t.page), Page::Messages);
    // By keyboard: past the five pages and the three filters comes the first row.
    for _ in 0..9 {
        press("tab", &mut v);
    }
    press("enter", &mut v);
    assert!(t.read_with(&v, |t, _| t.message.is_some()), "a message opens");
    press("escape", &mut v);
    assert_eq!(t.read_with(&v, |t, _| t.message.clone()), None);
}
#[gpui_kit::test]
fn first_run_works_with_the_keyboard_alone(cx: &mut TestAppContext) {
    let (t, mut v) = open("connect", 640., 480., cx);
    // From the top: the address, then the code; Enter connects.
    let mut at_code = false;
    for _ in 0..8 {
        press("tab", &mut v);
        if t.update_in(&mut v, |t, w, cx| gpui_kit::Focusable::focus_handle(t.code.read(cx), cx).is_focused(w)) {
            at_code = true;
            break;
        }
    }
    assert!(at_code, "Tab reaches the code");
    v.simulate_input("ABCD-EFGH");
    press("enter", &mut v);
    assert_eq!(t.read_with(&v, |t, _| t.sent[0]["code"].clone()), "ABCD-EFGH");
    assert_eq!(t.read_with(&v, |t, _| t.step), Some(1), "then projects");
    // Space ticks a folder.
    let n = t.read_with(&v, |t, _| t.picked.clone());
    let mut ticked = false;
    for _ in 0..12 {
        press("tab", &mut v);
        let on: Vec<_> = v.update(|w, _| ["continue", "add"].iter().map(|x| x.to_string()).chain(crate::demo::candidates().iter().map(|p| format!("pick-{}", p.folder))).filter(|id| w.try_find(s(id)).is_some_and(|e| e.focused() == Some(true))).collect());
        if on.iter().any(|x| x.starts_with("pick")) {
            press("space", &mut v);
        }
        if t.read_with(&v, |t, _| t.picked != n) {
            ticked = true;
            break;
        }
    }
    assert!(ticked, "Tab and Space tick a folder");
}
#[gpui_kit::test]
fn a_request_is_done_only_on_a_yes(cx: &mut TestAppContext) {
    let (t, mut v) = open("requests", 900., 1500., cx);
    assert!(t.read_with(&v, |t, _| t.sent.is_empty()));
    click(s("yes-q1"), &mut v);
    click(s("no-q2"), &mut v);
    assert_eq!(t.read_with(&v, |t, _| t.sent.clone()), [json!({ "op": "decide", "id": "q1", "yes": true }), json!({ "op": "decide", "id": "q2", "yes": false })]);
}
#[gpui_kit::test]
fn setup_removes_the_old_one_and_offers_an_update_only_for_this_app(cx: &mut TestAppContext) {
    let (t, mut v) = open("setup", 640., 480., cx);
    assert!(v.update(|w, _| w.try_find("fresh").is_none()));
    click("go", &mut v);
    assert_eq!(t.read_with(&v, |t, _| t.sent.clone()), [json!({ "setup": "install", "fresh": true })]);
    let (t, mut v) = open("setup-app", 900., 640., cx);
    click("go", &mut v);
    assert_eq!(t.read_with(&v, |t, _| t.sent.clone()), [json!({ "setup": "install", "fresh": false })]);
    let (t, mut v) = open("uninstall", 900., 640., cx);
    click("go", &mut v);
    assert_eq!(t.read_with(&v, |t, _| t.sent.clone()), [json!({ "setup": "remove", "fresh": false })]);
}
