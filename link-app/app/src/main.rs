//! CCC Link's window. It runs only while open: the background program (ccc-linkd) holds the connection.
#![cfg_attr(windows, windows_subsystem = "windows")]
extern crate gpui_kit as gpui;
mod demo;
mod setup;
mod theme;
mod ui;
#[cfg(test)]
mod tests;

use gpui_kit::component::TitleBar;
use gpui_kit::*;

fn main() {
    let a: Vec<String> = std::env::args().collect();
    let demo = a.iter().position(|x| x == "--demo").map(|i| a.get(i + 1).cloned().unwrap_or_default());
    if demo.is_none() && setup::quietly(&a) {
        return;
    }
    let start = if a.iter().any(|x| x == "--uninstall") { Some("uninstall") } else if demo.is_none() && setup::is_setup() { Some("install") } else { None };
    gpui_kit::application().with_assets(gpui_kit::assets::Assets).run(move |cx| {
        gpui_kit::init(cx);
        theme::apply(cx);
        // One small window; closing it ends this program.
        cx.on_window_closed(|cx, _| if cx.windows().is_empty() { cx.quit() }).detach();
        let (w, h) = std::env::var("CCC_LINK_SIZE").ok().and_then(|s| { let (w, h) = s.split_once('x')?; Some((w.parse().ok()?, h.parse().ok()?)) }).unwrap_or((900., 640.));
        let o = WindowOptions {
            window_bounds: Some(WindowBounds::Windowed(Bounds::centered(None, size(px(w), px(h)), cx))),
            window_min_size: Some(size(px(640.), px(480.))),
            app_id: Some("ccc-link".into()),
            ..TitleBar::window_options()
        };
        gpui_kit::open_window(o, cx, move |window, cx| {
            window.set_window_title("CCC Link");
            cx.new(|cx| ui::Link::new(demo.clone(), start, window, cx))
        })
        .detach_and_log_err(cx);
        cx.activate(true);
    });
}
