//! All screens. State comes from the background program as a `Snapshot`; every choice goes back to it as one request.
use crate::{demo, setup, theme::*};
use gpui_kit::component::{
    ActiveTheme as _, Disableable as _, Icon, IconName, Sizable as _, TitleBar, WindowExt as _,
    button::{Button, ButtonVariant, ButtonVariants as _},
    checkbox::Checkbox,
    h_flex,
    input::{Input, InputEvent, InputState},
    radio::Radio,
    scroll::ScrollableElement as _,
    skeleton::Skeleton,
    switch::Switch,
    text::TextView,
    v_flex,
};
use gpui_kit::prelude::FluentBuilder as _;
use gpui_kit::*;
use link_core::{conf::Conf, dir, ipc::{self, Msg, Request, SharedView, Snapshot}, now_ms, projects::{self, Project}};
use serde_json::{Value, json};
use std::{collections::BTreeSet, time::Duration};

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Page {
    Now,
    Requests,
    Projects,
    Messages,
    Settings,
}
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Filter {
    All,
    Failed,
    Refused,
}
pub const MODES: [(&str, &str, &str); 3] = [
    ("default", "Look only", "Read files and answer. Anything your own Claude settings already allow still works."),
    ("acceptEdits", "Edit files", "Also create, change and delete files in the project."),
    ("auto", "Auto", "Also run commands that pass Claude's safety check. Commands can reach outside the folder and use the internet."),
];
const RELAY: (&str, &str) = ("Let agents write to sessions I have open", "Any open Claude session, not only shared projects. Each keeps its own permissions.");
const OPEN: (&str, &str) = ("Let agents open new sessions without asking", "Only in shared projects, in a window you can see, with the permission chosen above. Off: each one waits for your yes under Requests.");
const TELLS: &str = "Your CCC gets each project's name, folder, the start of its CLAUDE.md or README, and recent session names. Agents there can ask about anything in the folder and those sessions.";

#[derive(Clone, Default, Debug)]
pub struct Setup {
    pub remove: bool,
    pub found: setup::Found,
    pub working: bool,
    /// Finished, with a note if something is left to do.
    pub done: Option<Option<String>>,
}
pub struct Link {
    pub demo: Option<String>,
    pub s: Option<Snapshot>,
    /// The background program doesn't answer.
    pub down: bool,
    pub page: Page,
    /// First run after pairing: 1 projects, 2 permissions.
    pub step: Option<usize>,
    /// Choosing projects from the Projects page.
    pub picking: bool,
    pub found: Option<Vec<Project>>,
    pub picked: BTreeSet<String>,
    pub mode: String,
    pub relay: bool,
    pub open_new: bool,
    /// Installing or removing instead of the usual window.
    pub setup: Option<Setup>,
    pub open: BTreeSet<String>,
    pub message: Option<String>,
    pub filter: Filter,
    pub log: Option<String>,
    pub busy: bool,
    pub error: Option<String>,
    pub url: Entity<InputState>,
    pub code: Entity<InputState>,
    pub search: Entity<InputState>,
    pub sent: Vec<Value>,
    focus: FocusHandle,
    /// The screen drawn last: a new one takes the keyboard, or it would stay with a button that is gone.
    seen: String,
    _subs: Vec<Subscription>,
}

fn when(at: u64) -> String {
    let m = now_ms().saturating_sub(at) / 60_000;
    match m {
        0 => "now".into(),
        1..60 => format!("{m} min"),
        60..1440 => format!("{} h", m / 60),
        _ => format!("{} d", m / 1440),
    }
}
fn many(n: usize, what: &str) -> String {
    format!("{n} {what}{}", if n == 1 { "" } else { "s" })
}
fn last(f: &str) -> String {
    f.trim_end_matches(['\\', '/']).rsplit(['\\', '/']).next().unwrap_or(f).to_string()
}
fn warning(w: &str) -> &'static str {
    match w {
        projects::SECRETS => "Contains .env or key files. Even Look only can read them and send them to CCC.",
        projects::TRADING => "May contain trading or wallet keys. Auto could place real orders.",
        _ => "This shares everything inside, including other projects.",
    }
}
fn mode_name(m: &str) -> &'static str {
    MODES.iter().find(|x| x.0 == m).map_or("Look only", |x| x.1)
}

// ---------- small pieces ----------
fn soft(t: impl Into<SharedString>) -> Div {
    div().text_size(px(12.)).line_height(px(17.)).text_color(c(SOFT)).child(t.into())
}
fn title(t: impl Into<SharedString>) -> Div {
    div().text_size(px(20.)).line_height(px(26.)).font_weight(FontWeight::SEMIBOLD).child(t.into())
}
fn head(t: impl Into<SharedString>) -> Div {
    div().pt(px(20.)).pb(px(4.)).text_size(px(12.)).font_weight(FontWeight::SEMIBOLD).text_color(c(TEXT)).child(t.into())
}
/// A dot and a word: never colour alone.
fn state(color: u32, word: impl Into<SharedString>) -> Div {
    h_flex().flex_none().gap(px(6.)).child(div().size(px(8.)).rounded_full().bg(c(color))).child(div().text_size(px(12.)).text_color(c(TEXT)).child(word.into()))
}
fn live(l: &str) -> Div {
    match l {
        "waiting" => state(NEED, "needs you"),
        "busy" => state(WORK, "working"),
        _ => state(OUTLINE, "idle"),
    }
}
fn sent_state(m: &Msg) -> Div {
    if m.state == "answered" && !m.denied.is_empty() {
        return state(NEED, "part refused");
    }
    match m.state.as_str() {
        "waiting" => state(OUTLINE, "waiting"),
        "working" => state(WORK, "working"),
        "answered" => state(OK, "answered"),
        "failed" => state(BAD, "failed"),
        _ => state(OK, "sent"),
    }
}
fn caution(t: impl Into<SharedString>) -> Div {
    h_flex().items_start().gap(px(6.)).child(div().pt(px(1.)).child(Icon::new(IconName::TriangleAlert).size(px(14.)).text_color(c(NEED)))).child(div().flex_1().min_w_0().text_size(px(12.)).line_height(px(17.)).child(t.into()))
}
fn row() -> Div {
    h_flex().w_full().min_h(px(52.)).py(px(8.)).gap(px(12.)).border_b_1().border_color(c(LINE))
}
fn path(t: &str) -> Div {
    div().w_full().min_w_0().truncate().font_family(if cfg!(windows) { "Cascadia Mono" } else { "DejaVu Sans Mono" }).text_size(px(12.)).text_color(c(SOFT)).child(t.to_string())
}
/// A line that says something isn't as it should be, with what to do about it.
fn banner(color: u32, t: impl Into<SharedString>) -> Div {
    h_flex().flex_wrap().w_full().gap(px(12.)).px(px(12.)).py(px(8.)).rounded(px(10.)).bg(c(SURFACE)).border_1().border_color(c(LINE)).child(div().size(px(8.)).flex_none().rounded_full().bg(c(color))).child(div().flex_1().min_w(px(200.)).child(t.into()))
}

impl Link {
    pub fn new(demo: Option<String>, start: Option<&str>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let url = cx.new(|cx| InputState::new(window, cx).placeholder("https://…"));
        let code = cx.new(|cx| InputState::new(window, cx).placeholder("XXXX-XXXX"));
        let search = cx.new(|cx| InputState::new(window, cx).placeholder("Search folders"));
        let known = Conf::load().url;
        if demo.is_none() && !known.is_empty() {
            url.update(cx, |i, cx| i.set_value(known, window, cx));
        }
        let subs = vec![
            cx.observe_keystrokes(|t, e, window, cx| if e.action.is_none() && !window.has_active_dialog(cx) { t.keys(&e.keystroke, window, cx) }),
            cx.subscribe_in(&search, window, |_, _, e, _, cx| if matches!(e, InputEvent::Change) { cx.notify() }),
            cx.subscribe_in(&code, window, |t: &mut Self, _, e, window, cx| match e {
                InputEvent::Change => { t.error = None; cx.notify() }
                InputEvent::PressEnter { .. } => t.connect(window, cx),
                _ => {}
            }),
        ];
        let mut t = Self {
            s: None, down: false, page: Page::Now, step: None, picking: false, found: None, picked: BTreeSet::new(), mode: "default".into(), relay: false, open_new: false, setup: start.map(|x| Setup { remove: x == "uninstall", found: setup::found(), ..Default::default() }), open: BTreeSet::new(), message: None,
            filter: Filter::All, log: None, busy: false, error: None, url, code, search, sent: vec![], focus: cx.focus_handle(), seen: String::new(), _subs: subs, demo,
        };
        match t.demo.clone() {
            Some(d) => t.show_demo(&d, window, cx),
            None if t.setup.is_some() => {}
            None => t.follow(cx),
        }
        t
    }
    pub fn show_demo(&mut self, d: &str, window: &mut Window, cx: &mut Context<Self>) {
        self.s = Some(demo::snapshot(d));
        match d {
            "connect" => self.url.update(cx, |i, cx| i.set_value("https://my-box.example.net", window, cx)),
            "choose" | "permissions" => {
                self.step = Some(if d == "choose" { 1 } else { 2 });
                self.found = Some(demo::candidates());
                self.picked.extend([r"D:\projects\market-bot".to_string(), r"C:\Users\me\code\shop-app".to_string()]);
            }
            "setup" => self.setup = Some(Setup { found: setup::Found { any: true, app: false, script: true, name: "work-laptop".into(), projects: 17 }, ..Default::default() }),
            "setup-new" => self.setup = Some(Setup::default()),
            "setup-app" => self.setup = Some(Setup { found: setup::Found { any: true, app: true, script: false, name: "work-laptop".into(), projects: 2 }, ..Default::default() }),
            "uninstall" => self.setup = Some(Setup { remove: true, found: setup::Found { any: true, app: true, script: false, name: "work-laptop".into(), projects: 2 }, ..Default::default() }),
            "requests" => self.page = Page::Requests,
            "projects" => (self.page, _) = (Page::Projects, self.open.extend(["shop-app".to_string(), "notes".into()])),
            "messages" => (self.page, self.message) = (Page::Messages, Some("m2".into())),
            "ask" => {
                self.show_demo("choose", window, cx);
                cx.on_next_frame(window, |t, window, cx| t.chosen(window, cx));
            }
            "log" => (self.page, self.log) = (Page::Settings, Some("2026-01-05T09:00:00Z CCC Link 3.0.0: Claude 2.1.358 (Claude Code), mode default, sharing shop-app\n2026-01-05T09:00:01Z connected as work-laptop\n2026-01-05T09:12:40Z Vm-Manager -> shop-app: working\n2026-01-05T09:13:05Z shop-app: answered".into())),
            "settings" => self.page = Page::Settings,
            "loading" => self.s = None,
            "stopped" => (self.s, self.down) = (None, true),
            _ => {}
        }
    }
    /// Keep the snapshot current: each request returns when something changed. No clock of our own.
    fn follow(&mut self, cx: &mut Context<Self>) {
        cx.spawn(async move |this, cx| {
            let (mut started, mut tries) = (false, 0);
            loop {
                let Ok(rev) = this.read_with(cx, |t, _| t.s.as_ref().map(|s| s.rev)) else { return };
                match cx.background_spawn(async move { ipc::snapshot(rev) }).await {
                    Ok(s) => {
                        if this.update(cx, |t, cx| { (t.s, t.down) = (Some(s), false); cx.notify() }).is_err() { return }
                    }
                    Err(_) => {
                        tries += 1;
                        if tries < 4 {
                            cx.background_executor().timer(Duration::from_millis(700)).await;
                            continue;
                        }
                        if !started {
                            started = true;
                            start_background();
                        } else if this.update(cx, |t, cx| { (t.s, t.down) = (None, true); cx.notify() }).is_err() {
                            return;
                        }
                        cx.background_executor().timer(Duration::from_secs(2)).await;
                    }
                }
            }
        })
        .detach();
    }
    /// Send one request; an error is shown where it happened.
    pub fn act(&mut self, v: Value, cx: &mut Context<Self>, then: impl FnOnce(&mut Self, Result<Value, String>, &mut Context<Self>) + 'static) {
        self.sent.push(v.clone());
        self.error = None;
        if self.demo.is_some() {
            return then(self, Ok(json!(true)), cx);
        }
        self.busy = true;
        cx.notify();
        cx.spawn(async move |this, cx| {
            let r = cx.background_spawn(async move { ipc::call(v, Duration::from_secs(40)) }).await;
            let _ = this.update(cx, |t, cx| {
                t.busy = false;
                if let Err(e) = &r {
                    t.error = Some(e.clone());
                }
                then(t, r, cx);
                cx.notify();
            });
        })
        .detach();
    }
    fn send(&mut self, v: Value, cx: &mut Context<Self>) {
        self.act(v, cx, |_, _, _| {});
    }
    fn confirm(&self, title: &'static str, text: impl Into<SharedString>, ok: &'static str, danger: bool, window: &mut Window, cx: &mut Context<Self>, yes: impl Fn(&mut Self, &mut Window, &mut Context<Self>) + 'static) {
        let (me, text, yes) = (cx.weak_entity(), text.into(), std::rc::Rc::new(yes));
        window.open_alert_dialog(cx, move |d, _, _| {
            let (me, yes) = (me.clone(), yes.clone());
            d.confirm().title(title).description(div().whitespace_normal().child(text.clone())).ok_text(ok).cancel_text("Cancel").ok_variant(if danger { ButtonVariant::Danger } else { ButtonVariant::Secondary }) // not Primary: it would take the focus, and Enter would say yes
            .on_ok(move |_, window, cx| {
                let _ = me.update(cx, |t, cx| yes(t, window, cx));
                true
            })
        });
    }

    // ---------- what the buttons do ----------
    pub fn connect(&mut self, _: &mut Window, cx: &mut Context<Self>) {
        let (url, code) = (self.url.read(cx).value().trim().to_string(), self.code.read(cx).value().trim().to_string());
        if self.busy || url.is_empty() || code.is_empty() {
            return;
        }
        self.act(json!({ "op": "pair", "url": url, "code": code }), cx, |t, r, cx| match r {
            // Pairing again keeps what was shared; a new computer chooses first.
            Ok(_) if t.s.as_ref().is_none_or(|s| s.projects.is_empty()) => {
                t.step = Some(1);
                t.look(cx);
            }
            Ok(_) => t.step = None,
            Err(e) => t.error = Some(if e.contains("not right") || e.contains("no code") { "That code didn't work. Make a new one in CCC.".into() } else { e }),
        });
    }
    /// Find folders to offer.
    pub fn look(&mut self, cx: &mut Context<Self>) {
        self.picked = self.s.iter().flat_map(|s| &s.projects).filter(|p| p.blocked.is_none()).map(|p| p.folder.clone()).collect();
        if self.demo.is_some() {
            self.found = Some(demo::candidates());
            return cx.notify();
        }
        self.found = None;
        cx.spawn(async move |this, cx| {
            let r = cx.background_spawn(async { ipc::candidates() }).await;
            let _ = this.update(cx, |t, cx| {
                let mut l = r.unwrap_or_default();
                for f in &t.picked {
                    if !l.iter().any(|p| projects::same(&p.folder, f)) {
                        l.insert(0, Project { folder: f.clone(), at: 0, sessions: vec![], warnings: projects::warnings(f.as_ref()) });
                    }
                }
                // One spelling per folder, so that ticks match.
                t.picked = l.iter().filter(|p| t.picked.iter().any(|f| projects::same(f, &p.folder))).map(|p| p.folder.clone()).collect();
                t.found = Some(l);
                cx.notify();
            });
        })
        .detach();
    }
    fn add_folder(&mut self, cx: &mut Context<Self>) {
        let ask = cx.prompt_for_paths(PathPromptOptions { files: false, directories: true, multiple: false, prompt: None });
        cx.spawn(async move |this, cx| {
            let Ok(Ok(Some(l))) = ask.await else { return };
            let _ = this.update(cx, |t, cx| {
                for p in l {
                    if let Some(why) = projects::blocked(&p) {
                        t.error = Some(why.into());
                        continue;
                    }
                    let f = p.to_string_lossy().into_owned();
                    let list = t.found.get_or_insert_default();
                    let f = match list.iter().find(|x| projects::same(&x.folder, &f)) {
                        Some(x) => x.folder.clone(),
                        None => {
                            list.insert(0, Project { folder: f.clone(), at: 0, sessions: vec![], warnings: projects::warnings(&p) });
                            f
                        }
                    };
                    t.picked.insert(f);
                    t.error = None;
                }
                cx.notify();
            });
        })
        .detach();
    }
    /// The warnings of ticked folders that aren't shared yet.
    pub fn risks(&self) -> Vec<String> {
        let had = |f: &str| self.s.iter().flat_map(|s| &s.projects).any(|p| projects::same(&p.folder, f));
        self.found.iter().flatten().filter(|p| self.picked.contains(&p.folder) && !p.warnings.is_empty() && !had(&p.folder)).map(|p| format!("{}: {}", last(&p.folder), p.warnings.iter().map(|w| warning(w)).collect::<Vec<_>>().join(" "))).collect()
    }
    fn trading(&self) -> bool {
        self.found.iter().flatten().any(|p| self.picked.contains(&p.folder) && p.warnings.iter().any(|w| w == projects::TRADING)) || self.s.iter().flat_map(|s| &s.projects).any(|p| p.warnings.iter().any(|w| w == projects::TRADING))
    }
    /// Go on from choosing projects, after a question about the risky ones.
    pub fn chosen(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let r = self.risks();
        if r.is_empty() {
            return self.go_on(cx);
        }
        self.confirm("Share these folders?", r.join("\n\n"), "Share anyway", false, window, cx, |t, _, cx| t.go_on(cx));
    }
    fn go_on(&mut self, cx: &mut Context<Self>) {
        if self.step.is_some() {
            self.step = Some(2);
            return cx.notify();
        }
        let f: Vec<_> = self.picked.iter().cloned().collect();
        self.act(json!({ "op": "set", "folders": f }), cx, |t, r, _| if r.is_ok() { t.picking = false });
    }
    pub fn start_sharing(&mut self, cx: &mut Context<Self>) {
        let f: Vec<_> = self.picked.iter().cloned().collect();
        let v = json!({ "op": "set", "folders": f, "mode": self.mode, "relay": self.relay, "open": self.open_new });
        self.act(v, cx, |t, r, cx| if r.is_ok() {
            (t.step, t.page) = (None, Page::Now);
            t.send(json!({ "op": "skill" }), cx);
            t.send(json!({ "op": "autostart", "on": true }), cx);
        });
    }
    pub fn choose_mode(&mut self, m: &'static str, window: &mut Window, cx: &mut Context<Self>) {
        if m != "auto" {
            return self.set_mode(m, cx);
        }
        let t = if self.trading() { "Agents on your CCC will be able to run commands here when they write to a shared project. A shared folder may contain trading or wallet keys: Auto could place real orders." } else { "Agents on your CCC will be able to run commands here when they write to a shared project. Commands can reach outside the folder and use the internet." };
        self.confirm("Turn on Auto?", t, "Turn on Auto", false, window, cx, |t, _, cx| t.set_mode("auto", cx));
    }
    fn set_mode(&mut self, m: &'static str, cx: &mut Context<Self>) {
        if self.step.is_some() {
            self.mode = m.into();
            return cx.notify();
        }
        if let (Some(_), Some(s)) = (&self.demo, &mut self.s) {
            s.mode = m.into();
        }
        self.send(json!({ "op": "set", "mode": m }), cx);
        cx.notify();
    }
    pub fn stop_sharing(&mut self, folder: String, window: &mut Window, cx: &mut Context<Self>) {
        self.confirm("Stop sharing this project?", format!("Agents can no longer write to {}. CCC keeps what it already received.", last(&folder)), "Stop sharing", false, window, cx, move |t, _, cx| {
            let f: Vec<_> = t.s.iter().flat_map(|s| &s.projects).filter(|p| p.folder != folder).map(|p| p.folder.clone()).collect();
            t.send(json!({ "op": "set", "folders": f }), cx);
        });
    }
    pub fn pause(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(s) = &self.s else { return };
        if s.state == "paused" || s.working == 0 {
            let on = s.state != "paused";
            return self.send(json!({ "op": "pause", "on": on }), cx);
        }
        let (me, n) = (cx.weak_entity(), s.working);
        window.open_dialog(cx, move |d, _, _| {
            let b = |id: &'static str, label: &'static str, stop: bool| {
                let me = me.clone();
                Button::new(id).label(label).on_click(move |_, window, cx| {
                    let _ = me.update(cx, |t, cx| t.send(json!({ "op": "pause", "on": true, "stop": stop }), cx));
                    window.close_dialog(cx);
                })
            };
            d.w(px(420.)).title("Pause").child(format!("Claude is working on {}.", many(n, "message"))).footer(h_flex().gap(px(8.)).justify_end().child(b("stop", "Stop it now", true)).child(b("finish", "Let it finish", false).primary()))
        });
    }
    fn go(&mut self, p: Page, cx: &mut Context<Self>) {
        (self.page, self.picking, self.log, self.error) = (p, false, None, None);
        if p != Page::Messages {
            self.message = None;
        }
        cx.notify();
    }

    // ---------- first run ----------
    fn first_run(&mut self, step: usize, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let steps = soft(format!("Step {} of 3 · {}", step + 1, ["Connect", "Projects", "Permissions"][step]));
        let body = match step {
            0 => self.connect_form(cx).into_any_element(),
            1 => self.picker(window, cx).into_any_element(),
            _ => {
                let (mode, relay, open) = (self.mode.clone(), self.relay, self.open_new);
                v_flex()
                    .flex_1().min_h_0().gap(px(8.))
                    .child(title("What may Claude do here?"))
                    .child(div().flex_1().min_h_0().overflow_y_scrollbar().child(self.permissions(&mode, relay, open, cx)))
                    .child(soft("Start sharing also starts CCC Link when you sign in, and adds a small skill so Claude here can write to your CCC's agents."))
                    .child(self.bad())
                    .child(h_flex().gap(px(8.)).justify_end().pt(px(8.)).child(Button::new("back").label("Back").on_click(cx.listener(|t, _, _, cx| { t.step = Some(1); cx.notify() }))).child(Button::new("start").primary().label("Start sharing").loading(self.busy).on_click(cx.listener(|t, _, _, cx| t.start_sharing(cx)))))
                    .into_any_element()
            }
        };
        v_flex().flex_1().min_h_0().items_center().child(v_flex().size_full().max_w(px(620.)).p(px(24.)).gap(px(12.)).child(steps).child(body)).into_any_element()
    }
    fn bad(&self) -> Div {
        div().when_some(self.error.clone(), |d, e| d.child(h_flex().gap(px(6.)).child(Icon::new(IconName::CircleAlert).size(px(14.)).text_color(c(BAD))).child(div().flex_1().min_w_0().text_size(px(12.)).child(e))))
    }
    fn connect_form(&mut self, cx: &mut Context<Self>) -> Div {
        let again = self.s.as_ref().is_some_and(|s| s.state == "refused");
        let field = |label: &'static str, i: &Entity<InputState>| v_flex().gap(px(4.)).child(div().text_size(px(12.)).font_weight(FontWeight::SEMIBOLD).child(label)).child(Input::new(i));
        v_flex()
            .gap(px(16.))
            .child(title(if again { "Pair this computer again" } else { "Connect to your CCC" }))
            .child(field("Address", &self.url))
            .child(field("Code", &self.code))
            .child(soft("In CCC, open Settings, then Computers, and choose Pair a computer. The code works once, for 10 minutes. Pairing shares nothing yet."))
            .child(self.bad())
            .child(h_flex().gap(px(8.)).justify_end().when(again, |d| d.child(Button::new("notnow").label("Cancel").on_click(cx.listener(|t, _, _, cx| { (t.step, t.error) = (None, None); cx.notify() })))).child(Button::new("connect").primary().label("Connect").loading(self.busy).on_click(cx.listener(|t, _, window, cx| t.connect(window, cx)))))
    }
    /// Which folders to share: first run, and later from Projects.
    fn picker(&mut self, _: &mut Window, cx: &mut Context<Self>) -> Div {
        let q = self.search.read(cx).value().to_lowercase();
        let n = self.picked.len();
        let list = match &self.found {
            None => v_flex().gap(px(12.)).pt(px(12.)).children((0..5).map(|_| Skeleton::new().w_full().h(px(36.)))).into_any_element(),
            Some(l) if l.is_empty() => soft("Claude hasn't worked in any folder here yet. Add one below, or share nothing for now.").pt(px(12.)).into_any_element(),
            Some(l) => v_flex()
                .children(l.iter().filter(|p| q.is_empty() || p.folder.to_lowercase().contains(&q)).map(|p| {
                    let (f, on) = (p.folder.clone(), self.picked.contains(&p.folder));
                    let f2 = f.clone();
                    row()
                        .id(SharedString::from(format!("row-{f}")))
                        .items_start()
                        .px(px(8.))
                        .cursor_pointer()
                        .hover(|s| s.bg(c(HOVER)))
                        .on_click(cx.listener(move |t, _, _, cx| t.tick(&f2, cx)))
                        .child(div().pt(px(4.)).child(Checkbox::new(SharedString::from(format!("pick-{f}"))).accessibility_label(format!("Share {f}")).checked(on).on_change({ let f = f.clone(); cx.listener(move |t, _, _, cx| { cx.stop_propagation(); t.tick(&f, cx) }) })))
                        .child(v_flex().flex_1().min_w_0().gap(px(2.)).child(h_flex().gap(px(8.)).child(div().flex_1().min_w_0().truncate().child(last(&f))).child(soft(if p.at == 0 { String::new() } else { format!("{} · {}", many(p.sessions.len(), "session"), when(p.at)) }).flex_none())).child(path(&f)).children(p.warnings.iter().map(|w| caution(warning(w)))))
                }))
                .into_any_element(),
        };
        let first = self.step.is_some();
        v_flex()
            .flex_1().min_h_0().gap(px(8.))
            .child(h_flex().child(title("Choose projects to share").flex_1()).child(soft(format!("{n} selected"))))
            .child(Input::new(&self.search).prefix(Icon::new(IconName::Search).size(px(14.))).cleanable(true))
            .child(div().flex_1().min_h(px(80.)).overflow_y_scrollbar().child(list))
            .child(soft(TELLS))
            .child(self.bad())
            .child(
                h_flex()
                    .gap(px(8.))
                    .child(Button::new("add").label("Add folder…").icon(IconName::Plus).on_click(cx.listener(|t, _, _, cx| t.add_folder(cx))))
                    .child(div().flex_1())
                    .when(!first, |d| d.child(Button::new("cancel").label("Cancel").on_click(cx.listener(|t, _, _, cx| { t.picking = false; cx.notify() }))))
                    .child(Button::new("continue").primary().label(if first { "Continue" } else { "Save" }).loading(self.busy).on_click(cx.listener(|t, _, window, cx| t.chosen(window, cx)))),
            )
    }
    pub fn tick(&mut self, f: &str, cx: &mut Context<Self>) {
        if !self.picked.remove(f) {
            self.picked.insert(f.into());
        }
        cx.notify();
    }
    fn permissions(&self, mode: &str, relay: bool, open: bool, cx: &mut Context<Self>) -> Div {
        v_flex()
            .child(head("When an agent writes to a shared project, Claude may"))
            .children(MODES.map(|(id, name, what)| {
                row().items_start().child(div().pt(px(4.)).child(Radio::new(id).accessibility_label(name).checked(mode == id).on_change(cx.listener(move |t, _, window, cx| t.choose_mode(id, window, cx))))).child(
                    v_flex().id(SharedString::from(format!("m-{id}"))).flex_1().min_w_0().gap(px(2.)).cursor_pointer().on_click(cx.listener(move |t, _, window, cx| t.choose_mode(id, window, cx))).child(name).child(soft(what)).when(id == "auto" && mode == "auto" && self.trading(), |d| d.child(caution(warning(projects::TRADING)))),
                )
            }))
            .child(soft("Nobody is here to answer permission questions, so anything else is refused.").pt(px(8.)))
            .child(head("Open sessions"))
            .child(row().child(v_flex().flex_1().min_w_0().gap(px(2.)).child(RELAY.0).child(soft(RELAY.1))).child(Switch::new("relay").accessibility_label(RELAY.0).checked(relay).on_change(cx.listener(|t, on: &bool, _, cx| {
                if t.step.is_some() {
                    t.relay = *on;
                } else {
                    if let (Some(_), Some(s)) = (&t.demo, &mut t.s) { s.relay = *on; }
                    t.send(json!({ "op": "set", "relay": on }), cx);
                }
                cx.notify();
            }))))
            .child(row().child(v_flex().flex_1().min_w_0().gap(px(2.)).child(OPEN.0).child(soft(OPEN.1))).child(Switch::new("open-new").accessibility_label(OPEN.0).checked(open).on_change(cx.listener(|t, on: &bool, _, cx| {
                if t.step.is_some() {
                    t.open_new = *on;
                } else {
                    if let (Some(_), Some(s)) = (&t.demo, &mut t.s) { s.open = *on; }
                    t.send(json!({ "op": "set", "open": on }), cx);
                }
                cx.notify();
            }))))
    }

    // ---------- everyday ----------
    fn status(&self, s: &Snapshot) -> Div {
        match s.state.as_str() {
            "connected" => state(OK, "Connected to your CCC"),
            "paused" => state(OUTLINE, "Paused"),
            "connecting" => state(NEED, "Connecting…"),
            "refused" => state(BAD, "Not accepted by your CCC"),
            _ => state(NEED, "Offline"),
        }
    }
    fn banners(&self, s: &Snapshot, cx: &mut Context<Self>) -> Vec<Div> {
        let mut b = vec![];
        let op = |id: &'static str, label: &'static str, v: Value, cx: &mut Context<Self>| Button::new(id).small().label(label).on_click(cx.listener(move |t, _, _, cx| t.send(v.clone(), cx)));
        match s.state.as_str() {
            "offline" => {
                let sec = s.retry_at.saturating_sub(now_ms()).div_ceil(1000);
                b.push(banner(NEED, if sec > 0 { format!("Can't reach your CCC. Trying again in {sec} s.") } else { "Can't reach your CCC. Trying again.".into() }).child(op("retry", "Try now", json!({ "op": "retry" }), cx)));
            }
            "paused" => b.push(banner(OUTLINE, "Paused. Messages wait in CCC for up to 24 hours.").child(op("resume", "Resume", json!({ "op": "pause", "on": false }), cx))),
            "refused" => b.push(banner(BAD, "CCC no longer accepts this computer. Your project choices are kept.").child(Button::new("again").small().label("Pair again").on_click(cx.listener(|t, _, _, cx| { t.step = Some(0); cx.notify() })))),
            _ => {}
        }
        if s.claude.is_none() {
            b.push(banner(BAD, "Claude Code wasn't found, so agents get no answers.").child(Button::new("find").small().label("Find it…").on_click(cx.listener(|t, _, _, cx| t.find_claude(cx)))).child(op("check", "Check again", json!({ "op": "claude" }), cx)));
        }
        b
    }
    fn find_claude(&mut self, cx: &mut Context<Self>) {
        let ask = cx.prompt_for_paths(PathPromptOptions { files: true, directories: false, multiple: false, prompt: None });
        cx.spawn(async move |this, cx| {
            let Ok(Ok(Some(l))) = ask.await else { return };
            let _ = this.update(cx, |t, cx| if let Some(p) = l.first() { t.send(json!({ "op": "claude", "path": p.to_string_lossy() }), cx) });
        })
        .detach();
    }
    fn now(&self, s: &Snapshot, cx: &mut Context<Self>) -> Div {
        let shared = s.projects.iter().filter(|p| p.blocked.is_none()).count();
        let mut open: Vec<_> = s.projects.iter().flat_map(|p| p.sessions.iter().filter_map(|x| Some((x.live.clone()?, x.title.clone(), p.name.clone())))).collect();
        open.sort_by_key(|x| match x.0.as_str() { "waiting" => 0, "busy" => 1, _ => 2 });
        v_flex()
            .child(h_flex().flex_wrap().gap(px(12.)).child(v_flex().flex_1().min_w(px(180.)).gap(px(4.)).child(self.status(s)).child(soft(format!("{} · {} shared", mode_name(&s.mode), many(shared, "project"))))).when(s.state != "paused" && s.state != "refused", |d| d.child(Button::new("pause").icon(IconName::Pause).label("Pause").on_click(cx.listener(|t, _, window, cx| t.pause(window, cx))))))
            .when(s.mode == "auto", |d| d.child(caution("Auto is on: agents can run commands here.").pt(px(12.))))
            .when(!s.requests.is_empty(), |d| d.child(banner(NEED, if s.requests.len() == 1 { "An agent asks for your yes.".to_string() } else { format!("Agents ask for your yes on {} things.", s.requests.len()) }).mt(px(12.)).child(Button::new("look").small().primary().label("Look").on_click(cx.listener(|t, _, _, cx| t.go(Page::Requests, cx))))))
            .child(head("Open now"))
            .children(open.iter().map(|(l, t, p)| row().child(div().flex_1().min_w_0().truncate().child(t.clone())).child(soft(p.clone()).flex_none().max_w(px(160.)).truncate()).child(live(l).w(px(84.)))))
            .when(open.is_empty(), |d| d.child(soft("No Claude session is open in a shared project.")))
            .when(s.relay && s.outside > 0, |d| d.child(soft(format!("Agents can also reach {} outside these projects.", many(s.outside, "open session"))).pt(px(8.))))
            .when(shared == 0, |d| d.child(banner(OUTLINE, "Nothing is shared.").mt(px(12.)).child(self.share_button(cx))))
            .child(head("Latest messages"))
            .children(s.messages.iter().take(5).map(|m| self.line(m, false, cx)))
            .when(s.messages.is_empty(), |d| d.child(soft("No messages yet.")))
    }
    /// What agents would like done here, shown in full before the owner decides.
    fn requests(&self, s: &Snapshot, cx: &mut Context<Self>) -> Div {
        v_flex().gap(px(16.)).child(title("Requests")).when(s.requests.is_empty(), |d| d.child(soft("Nothing waits for you. When an agent wants to open a session here or add a skill, it shows up on this page, and happens only if you allow it."))).children(s.requests.iter().map(|r| self.request(s, r, cx)).collect::<Vec<_>>())
    }
    fn request(&self, s: &Snapshot, r: &Request, cx: &mut Context<Self>) -> Div {
        let open = r.kind == "open";
        let fact = |k: &'static str, v: Div| h_flex().items_start().gap(px(12.)).child(soft(k).w(px(96.)).flex_none()).child(v.flex_1().min_w_0());
        let block = |k: &'static str, t: &str| v_flex().gap(px(4.)).child(soft(k)).child(div().id(SharedString::from(format!("{k}-{}", r.id))).w_full().max_h(px(220.)).overflow_y_scroll().p(px(12.)).rounded(px(6.)).bg(c(GROUND)).child(TextView::markdown(SharedString::from(format!("t-{k}-{}", r.id)), if open { t.to_string() } else { format!("```\n{t}\n```") }).selectable(true)));
        let decide = |id: String, yes: bool| cx.listener(move |t: &mut Self, _: &ClickEvent, _, cx| t.send(json!({ "op": "decide", "id": id, "yes": yes }), cx));
        let trading = s.projects.iter().any(|p| p.folder == r.folder && p.warnings.iter().any(|w| w == projects::TRADING));
        v_flex().w_full().gap(px(12.)).p(px(16.)).rounded(px(10.)).bg(c(SURFACE)).border_1().border_color(c(LINE))
            .child(h_flex().gap(px(12.)).child(div().flex_1().min_w_0().font_weight(FontWeight::SEMIBOLD).child(if open { format!("{} wants to open a Claude session", r.from) } else { format!("{} wants to add a skill for Claude", r.from) })).child(soft(when(r.at)).flex_none()))
            .child(fact("Name", div().child(r.name.clone())))
            .when(open, |d| d.child(fact("Project", v_flex().child(r.project.clone()).child(path(&r.folder)))).child(fact("Claude may", v_flex().child(mode_name(&s.mode)).child(soft(MODES.iter().find(|m| m.0 == s.mode).map_or("", |m| m.2))))).child(fact("Where", div().child("In a new window you can see and close"))))
            .when(!open, |d| d.child(fact("Reaches", div().child("Every Claude session on this computer, from the next one you open"))))
            .when(open && s.mode == "auto" && trading, |d| d.child(caution(warning(projects::TRADING))))
            .when(r.replaces, |d| d.child(caution("You already have a skill with this name. It would be replaced.")))
            .when(!r.first.is_empty(), |d| d.child(block("It starts with", &r.first)))
            .child(block(if open { "Its briefing" } else { "The skill, in full" }, &r.text))
            .child(h_flex().gap(px(8.)).justify_end().child(Button::new(SharedString::from(format!("no-{}", r.id))).label("Decline").disabled(self.busy).on_click(decide(r.id.clone(), false))).child(Button::new(SharedString::from(format!("yes-{}", r.id))).primary().label(if open { "Open session" } else { "Add skill" }).disabled(self.busy).on_click(decide(r.id.clone(), true))))
    }

    // ---------- installing and removing ----------
    fn setup_page(&self, x: &Setup, cx: &mut Context<Self>) -> Div {
        let item = |t: String| h_flex().items_start().gap(px(8.)).child(div().pt(px(6.)).child(div().size(px(5.)).rounded_full().bg(c(OUTLINE)))).child(div().flex_1().min_w_0().child(t));
        let gone = setup::list(&x.found);
        let run = |id: &'static str, label: &'static str, fresh: bool| Button::new(id).label(label).loading(x.working).on_click(cx.listener(move |t, _, _, cx| t.run_setup(fresh, cx)));
        let (body, foot) = if let Some(note) = &x.done {
            (v_flex().gap(px(12.)).child(title(if x.remove { "CCC Link is removed" } else { "CCC Link is installed" })).children(note.clone().map(caution))
                .child(soft(if x.remove { "Nothing of it is left on this computer. Your projects and Claude sessions are as they were." } else { "It is in your Start menu." })), h_flex().justify_end().child(Button::new("end").primary().label(if x.remove { "Close" } else { "Set it up" }).on_click(cx.listener(|t, _, window, cx| {
                    if t.setup.as_ref().is_some_and(|x| !x.remove) && t.demo.is_none() {
                        let _ = setup::start(setup::APP, &[]);
                    }
                    window.remove_window();
                    cx.notify();
                }))))
        } else {
            let update = !x.remove && x.found.app;
            (v_flex().gap(px(8.))
                .child(title(if x.remove { "Remove CCC Link?" } else { "Install CCC Link" }))
                .child(div().text_color(c(SOFT)).child(if x.remove { "Agents on your CCC can no longer reach this computer." } else { "It lets the agents on your CCC and Claude on this computer write to each other. Nothing is shared until you choose it in the next steps." }))
                .when(!x.remove, |d| d.child(head("Added")).child(item("The app, for you only, with an entry in the Start menu. No administrator rights".into())).child(path(&setup::place().to_string_lossy()).pl(px(13.))))
                .when(!gone.is_empty(), |d| d.child(head(if update { "Removed if you start fresh" } else { "Removed" })).children(gone.iter().cloned().map(item)))
                .when(x.remove, |d| d.child(item("The app and its Start menu entry".into())))
                .child(head("Left alone")).child(item("Your projects, your Claude sessions and Claude's own settings".into())), h_flex().gap(px(8.)).justify_end()
                    .when(x.remove, |d| d.child(Button::new("keep").label("Keep it").on_click(|_, window, _| window.remove_window())).child(run("go", "Remove", false).danger()))
                    .when(update, |d| d.child(run("fresh", "Start fresh", true)).child(run("go", "Update, keep my settings", false).primary()))
                    .when(!x.remove && !update, |d| d.child(run("go", if gone.is_empty() { "Install" } else { "Remove the old one and install" }, true).primary())))
        };
        v_flex().flex_1().min_h_0().items_center().child(v_flex().size_full().max_w(px(620.)).p(px(24.)).gap(px(12.)).child(div().flex_1().min_h_0().overflow_y_scrollbar().child(body)).child(self.bad()).child(foot))
    }
    pub fn run_setup(&mut self, fresh: bool, cx: &mut Context<Self>) {
        let Some(x) = &mut self.setup else { return };
        let remove = x.remove;
        self.sent.push(json!({ "setup": if remove { "remove" } else { "install" }, "fresh": fresh }));
        if self.demo.is_some() {
            x.done = Some(None);
            return cx.notify();
        }
        (x.working, self.error) = (true, None);
        cx.notify();
        cx.spawn(async move |this, cx| {
            let r = cx.background_spawn(async move { if remove { Ok(setup::remove()) } else { setup::install(fresh) } }).await;
            let _ = this.update(cx, |t, cx| {
                if let Some(x) = &mut t.setup {
                    x.working = false;
                    match r {
                        Ok(n) => x.done = Some(n),
                        Err(e) => t.error = Some(e),
                    }
                }
                cx.notify();
            });
        })
        .detach();
    }
    fn share_button(&self, cx: &mut Context<Self>) -> Button {
        Button::new("share").small().icon(IconName::Plus).label("Share a project").on_click(cx.listener(|t, _, _, cx| {
            (t.page, t.picking) = (Page::Projects, true);
            t.look(cx);
            cx.notify();
        }))
    }
    fn line(&self, m: &Msg, on: bool, cx: &mut Context<Self>) -> Stateful<Div> {
        let id = m.id.clone();
        row().id(SharedString::from(format!("msg-{id}"))).tab_index(0).focus_visible(|s| s.border_color(c(PRIMARY))).role(Role::Button).aria_label(format!("{} to {}, {}", m.from, m.to, m.state)).cursor_pointer().px(px(8.)).when(self.page == Page::Now, |d| d.mx(px(-8.)).w_auto()).when(on, |d| d.bg(c(RAISED))).hover(|s| s.bg(c(HOVER))).on_click(cx.listener(move |t, _, _, cx| {
            (t.page, t.message) = (Page::Messages, Some(id.clone()));
            cx.notify();
        })).child(v_flex().flex_1().min_w_0().gap(px(2.)).child(div().truncate().child(format!("{} → {}", m.from, m.to))).child(soft(m.text.lines().next().unwrap_or("").to_string()).truncate()))
            .child(v_flex().flex_none().w(px(84.)).gap(px(2.)).child(sent_state(m)).child(soft(when(m.at))))
    }
    fn project(&self, p: &SharedView, cx: &mut Context<Self>) -> Div {
        let (open, key, f) = (self.open.contains(&p.name), p.name.clone(), p.folder.clone());
        let on = p.sessions.iter().filter(|s| s.live.is_some()).count();
        v_flex()
            .border_b_1().border_color(c(LINE))
            .child(
                row().border_color(c(LINE).opacity(0.)).id(SharedString::from(format!("p-{key}"))).tab_index(0).focus_visible(|s| s.border_color(c(PRIMARY))).role(Role::Button).aria_label(p.name.clone()).aria_expanded(open).px(px(8.)).mx(px(-8.)).w_auto().cursor_pointer().hover(|s| s.bg(c(HOVER)))
                    .on_click(cx.listener(move |t, _, _, cx| { if !t.open.remove(&key) { t.open.insert(key.clone()); } cx.notify() }))
                    .child(Icon::new(if open { IconName::ChevronDown } else { IconName::ChevronRight }).size(px(16.)).text_color(c(SOFT)))
                    .child(div().flex_1().min_w_0().truncate().child(p.name.clone()))
                    .when(!p.warnings.is_empty() || p.blocked.is_some(), |d| d.child(Icon::new(IconName::TriangleAlert).size(px(14.)).text_color(c(NEED))))
                    .child(if p.blocked.is_some() { state(BAD, "not shared") } else if p.busy { state(WORK, "answering") } else { soft(if on > 0 { format!("{on} open · {}", many(p.sessions.len(), "session")) } else { many(p.sessions.len(), "session") }) }),
            )
            .when(open, |d| {
                d.child(
                    v_flex().pl(px(28.)).pb(px(12.)).gap(px(8.))
                        .child(path(&p.folder))
                        .children(p.blocked.clone().map(caution))
                        .children(p.warnings.iter().map(|w| caution(warning(w))))
                        .children(p.sessions.iter().map(|s| h_flex().gap(px(12.)).child(div().flex_1().min_w_0().truncate().child(s.title.clone())).child(match &s.live { Some(l) => live(l), None => soft(when(s.at)) })))
                        .child(h_flex().child(Button::new(SharedString::from(format!("stop-{f}"))).small().label(if p.blocked.is_some() { "Remove" } else { "Stop sharing" }).on_click(cx.listener(move |t, _, window, cx| t.stop_sharing(f.clone(), window, cx))))),
                )
            })
    }
    fn projects(&mut self, s: &Snapshot, window: &mut Window, cx: &mut Context<Self>) -> Div {
        if self.picking {
            return self.picker(window, cx);
        }
        v_flex()
            .child(h_flex().pb(px(8.)).child(title("Projects").flex_1()).child(self.share_button(cx)))
            .children(s.projects.iter().map(|p| self.project(p, cx)).collect::<Vec<_>>())
            .when(s.projects.is_empty(), |d| d.child(soft("Nothing is shared.")))
    }
    fn detail(&self, m: &Msg, narrow: bool, cx: &mut Context<Self>) -> Div {
        let block = |t: &'static str, id: &'static str, text: &str| v_flex().gap(px(4.)).child(soft(t)).child(div().w_full().p(px(12.)).rounded(px(10.)).bg(c(SURFACE)).child(TextView::markdown(SharedString::from(format!("{id}-{}-{}", m.id, m.state)), text.to_string()).selectable(true)));
        v_flex()
            .gap(px(12.)).p(px(16.))
            .when(narrow, |d| d.child(h_flex().child(Button::new("list").small().ghost().icon(IconName::ArrowLeft).label("Messages").on_click(cx.listener(|t, _, _, cx| { t.message = None; cx.notify() })))))
            .child(h_flex().flex_wrap().gap(px(12.)).child(div().flex_1().min_w(px(140.)).font_weight(FontWeight::SEMIBOLD).child(format!("{} → {}", m.from, m.to))).child(soft(when(m.at))).child(sent_state(m)))
            .child(block(if m.dir == "in" { "From your CCC" } else { "From this computer" }, "t", &m.text))
            .when(!m.reply.is_empty(), |d| d.child(block(if m.state == "failed" { "What went wrong" } else { "Answer" }, "r", &m.reply)))
            .when(!m.denied.is_empty(), |d| d.child(v_flex().gap(px(4.)).child(soft("Refused here")).child(h_flex().items_start().gap(px(8.)).child(div().pt(px(3.)).child(Icon::new(IconName::CircleX).size(px(14.)).text_color(c(BAD)))).child(path(&m.denied).whitespace_normal()))))
    }
    fn messages(&self, s: &Snapshot, wide: f32, cx: &mut Context<Self>) -> AnyElement {
        let list: Vec<_> = s.messages.iter().filter(|m| match self.filter { Filter::All => true, Filter::Failed => m.state == "failed", Filter::Refused => !m.denied.is_empty() }).collect();
        let sel = self.message.as_ref().and_then(|id| s.messages.iter().find(|m| m.id == *id));
        let narrow = wide < 760.;
        let left = v_flex()
            .h_full().min_h_0().when(narrow, |d| d.flex_1()).when(!narrow, |d| d.w(px(290.)).flex_none().border_r_1().border_color(c(LINE)))
            .child(h_flex().p(px(12.)).gap(px(4.)).children([(Filter::All, "All"), (Filter::Failed, "Failed"), (Filter::Refused, "Refused")].map(|(f, n)| {
                let b = Button::new(n).small().label(n).on_click(cx.listener(move |t, _, _, cx| { t.filter = f; cx.notify() }));
                if self.filter == f { b } else { b.ghost() }
            })))
            .child(v_flex().flex_1().min_h_0().overflow_y_scrollbar().px(px(4.)).children(list.iter().map(|m| self.line(m, sel.is_some_and(|x| x.id == m.id), cx))).when(list.is_empty(), |d| d.child(soft(if s.messages.is_empty() { "No messages yet." } else { "None." }).p(px(8.)))));
        let right = match sel {
            Some(m) => div().flex_1().min_w_0().h_full().overflow_y_scrollbar().child(self.detail(m, narrow, cx)).into_any_element(),
            None => v_flex().flex_1().h_full().items_center().justify_center().child(soft("Choose a message to read it.")).into_any_element(),
        };
        h_flex().size_full().items_start().map(|d| if narrow { if sel.is_some() { d.child(right) } else { d.child(left) } } else { d.child(left).child(right) }).into_any_element()
    }
    fn settings(&self, s: &Snapshot, cx: &mut Context<Self>) -> Div {
        if let Some(l) = &self.log {
            let text = l.clone();
            return v_flex().gap(px(12.))
                .child(h_flex().gap(px(8.)).child(Button::new("back").small().ghost().icon(IconName::ArrowLeft).label("Settings").on_click(cx.listener(|t, _, _, cx| { t.log = None; cx.notify() }))).child(div().flex_1())
                    .child(Button::new("copy").small().icon(IconName::Copy).label("Copy").on_click(move |_, _, cx| cx.write_to_clipboard(ClipboardItem::new_string(text.clone()))))
                    .child(Button::new("folder").small().label("Open folder").on_click(|_, _, cx| cx.reveal_path(&dir().join("link.log")))))
                .child(v_flex().children(l.lines().rev().map(|x| path(x).whitespace_normal().pb(px(4.)))));
        }
        v_flex()
            .child(title("Settings"))
            .child(self.permissions(&s.mode, s.relay, s.open, cx))
            .child(head("This computer"))
            .child(row().child(v_flex().flex_1().min_w_0().gap(px(2.)).child("Start when I sign in").child(soft("Only the small background program starts, not this window."))).child(Switch::new("autostart").accessibility_label("Start when I sign in").checked(s.autostart).on_change(cx.listener(|t, on: &bool, _, cx| {
                if let (Some(_), Some(s)) = (&t.demo, &mut t.s) { s.autostart = *on; }
                t.send(json!({ "op": "autostart", "on": on }), cx);
            }))))
            .child(row().child(v_flex().flex_1().min_w_0().gap(px(2.)).child("Log").child(soft("What the connection has been doing."))).child(Button::new("log").small().label("View log").on_click(cx.listener(|t, _, _, cx| {
                let l = std::fs::read_to_string(dir().join("link.log")).unwrap_or_default();
                let l: Vec<_> = l.lines().rev().take(300).collect();
                t.log = Some(l.into_iter().rev().collect::<Vec<_>>().join("\n"));
                cx.notify();
            }))))
            .child(row().child(v_flex().flex_1().min_w_0().gap(px(2.)).child("Message history").child(soft("The last 200 messages, kept on this computer only."))).child(Button::new("clear").small().label("Clear").disabled(s.messages.is_empty()).on_click(cx.listener(|t, _, window, cx| t.confirm("Clear the message history?", "The list on this computer is emptied. CCC keeps its own.", "Clear", false, window, cx, |t, _, cx| t.send(json!({ "op": "clear" }), cx))))))
            .child(row().child(v_flex().flex_1().min_w_0().gap(px(2.)).child(format!("{} at {}", s.name, s.url.trim_start_matches("https://"))).child(soft(format!("CCC Link {} · Claude {}", s.version, s.claude.as_deref().unwrap_or("not found"))))).when_some(s.update.clone(), |d, v| d.child(Button::new("update").small().primary().label(format!("Update to {v}")).on_click(cx.listener(|t, _, _, cx| t.send(json!({ "op": "update" }), cx)))))
                .child(Button::new("bye").small().danger().label("Disconnect").on_click(cx.listener(|t, _, window, cx| t.confirm("Disconnect this computer?", "Agents on your CCC can no longer reach it, and work in progress stops. To come back, pair it again with a new code.", "Disconnect", true, window, cx, |t, _, cx| t.send(json!({ "op": "forget" }), cx))))))
            .child(row().child(v_flex().flex_1().min_w_0().gap(px(2.)).child("Remove CCC Link").child(soft("Takes the app and its settings off this computer. You see what goes before it does."))).child(Button::new("remove").small().label("Remove…").on_click(cx.listener(|t, _, _, cx| {
                t.setup = Some(Setup { remove: true, found: setup::found(), ..Default::default() });
                cx.notify();
            }))))
            .child(self.bad().pt(px(8.)))
    }

    fn nav(&self, s: &Snapshot, narrow: bool, cx: &mut Context<Self>) -> Div {
        let n = |x: usize| if x == 0 { String::new() } else { x.to_string() };
        let items = [
            (Page::Now, "Now", IconName::LayoutDashboard, String::new()),
            (Page::Requests, "Requests", IconName::Bell, n(s.requests.len())),
            (Page::Projects, "Projects", IconName::Folder, n(s.projects.iter().filter(|p| p.blocked.is_none()).count())),
            (Page::Messages, "Messages", IconName::Inbox, n(s.messages.iter().filter(|m| ["working", "waiting"].contains(&m.state.as_str())).count())),
            (Page::Settings, "Settings", IconName::Settings, String::new()),
        ];
        v_flex().flex_none().h_full().w(px(if narrow { 48. } else { 184. })).p(px(if narrow { 4. } else { 8. })).gap(px(4.)).bg(c(SIDE)).border_r_1().border_color(c(LINE)).children(items.into_iter().enumerate().map(|(i, (p, name, icon, count))| {
            let on = self.page == p;
            let b = Button::new(name).ghost().w_full().justify_start().accessibility_label(name).tooltip(format!("{name}  Ctrl+{}", i + 1)).on_click(cx.listener(move |t, _, _, cx| t.go(p, cx)));
            let b = if on { b.bg(c(RAISED)).text_color(c(TEXT)) } else { b.text_color(c(SOFT)) };
            if narrow { b.icon(icon) } else { b.child(h_flex().w_full().gap(px(10.)).child(Icon::new(icon).size(px(16.))).child(div().flex_1().child(name)).child(soft(count))) }
        }))
    }
    fn keys(&mut self, k: &Keystroke, window: &mut Window, cx: &mut Context<Self>) {
        if k.modifiers.control && self.step.is_none() && self.setup.is_none() && self.s.as_ref().is_some_and(|s| s.state != "unpaired") {
            let p = match k.key.as_str() { "1" => Page::Now, "2" => Page::Requests, "3" => Page::Projects, "4" => Page::Messages, "5" => Page::Settings, _ => Page::Now };
            if ["1", "2", "3", "4", "5"].contains(&k.key.as_str()) {
                self.go(p, cx);
            }
        }
        if k.modifiers.control && k.key == "f" && (self.picking || self.step == Some(1)) {
            self.search.update(cx, |i, cx| i.focus(window, cx));
        }
        if k.key == "escape" && self.step.is_none() {
            (self.picking, self.log, self.message) = (false, None, None);
            cx.notify();
        }
    }
}

pub fn start_background() {
    let me = std::env::current_exe().unwrap_or_default();
    let _ = std::process::Command::new(me.with_file_name(if cfg!(windows) { "ccc-linkd.exe" } else { "ccc-linkd" })).spawn();
}

impl Render for Link {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let wide = f32::from(window.viewport_size().width);
        let now = format!("{:?} {:?} {} {} {}", self.page, self.step, self.picking, self.message.is_some(), self.log.is_some());
        if now != self.seen {
            self.seen = now;
            self.focus.focus(window, cx);
        }
        let body = if let Some(x) = self.setup.clone() {
            self.setup_page(&x, cx).into_any_element()
        } else if self.down {
            v_flex().flex_1().p(px(24.)).child(banner(BAD, "The connection isn't running.").child(Button::new("startd").small().label("Start it").on_click(|_, _, _| start_background()))).into_any_element()
        } else if let Some(s) = self.s.clone() {
            if s.state == "unpaired" && self.step.is_none() {
                self.first_run(0, window, cx)
            } else if let Some(n) = self.step {
                self.first_run(n, window, cx)
            } else {
                let mut b = self.banners(&s, cx);
                if let Some(e) = self.error.clone().filter(|_| self.page != Page::Settings && !self.picking) {
                    b.push(banner(BAD, e));
                }
                let page = match self.page {
                    Page::Messages => self.messages(&s, wide, cx),
                    Page::Projects if self.picking => v_flex().size_full().p(px(24.)).child(self.projects(&s, window, cx)).into_any_element(),
                    p => {
                        let inner = match p { Page::Now => self.now(&s, cx), Page::Requests => self.requests(&s, cx), Page::Projects => self.projects(&s, window, cx), _ => self.settings(&s, cx) };
                        div().size_full().overflow_y_scrollbar().child(inner.p(px(24.)).max_w(px(760.))).into_any_element()
                    }
                };
                h_flex().flex_1().min_h_0().w_full().items_start().child(self.nav(&s, wide < 760., cx)).child(v_flex().flex_1().min_w_0().h_full().when(!b.is_empty(), |d| d.child(v_flex().px(px(24.)).pt(px(16.)).gap(px(8.)).children(b))).child(div().flex_1().min_h_0().w_full().child(page))).into_any_element()
            }
        } else {
            v_flex().flex_1().p(px(24.)).gap(px(12.)).children((0..6).map(|_| Skeleton::new().w_full().h(px(36.)))).into_any_element()
        };
        v_flex().size_full().bg(cx.theme().background).text_color(cx.theme().foreground).track_focus(&self.focus).child(TitleBar::new().child(div().text_size(px(12.)).text_color(c(SOFT)).child("CCC Link"))).child(body)
    }
}
