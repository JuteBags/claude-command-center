//! The background program without a console window: the connection on one thread, the tray icon on the main one.
#![cfg_attr(windows, windows_subsystem = "windows")]

fn main() {
    let (stopped, gone) = std::sync::mpsc::channel::<()>();
    std::thread::spawn(move || {
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().expect("runtime");
        if let Err(e) = rt.block_on(ccc_link::run::run()) {
            ccc_link::log(&format!("stopped: {e}"));
        }
        rt.shutdown_timeout(std::time::Duration::from_secs(1));
        drop(stopped);
    });
    #[cfg(windows)]
    tray::show(&gone);
    #[cfg(not(windows))]
    let _ = gone.recv();
}

#[cfg(windows)]
mod tray {
    use link_core::ipc::{self, Snapshot};
    use serde_json::json;
    use std::{sync::mpsc::{Receiver, TryRecvError}, time::Duration};
    use tray_icon::{Icon, MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent, menu::{Menu, MenuEvent, MenuItem, PredefinedMenuItem}};
    use windows_sys::Win32::UI::WindowsAndMessaging::{DispatchMessageW, GetMessageW, MSG, PostThreadMessageW, SetTimer, TranslateMessage, WM_APP, WM_TIMER};

    /// Two linked rings; a gap when offline, bars when paused. Drawn here, so there is no image file to ship.
    fn icon(state: &str) -> Icon {
        const N: i32 = 32;
        let (ring, full) = match state {
            "connected" => ([0xf3, 0xf2, 0xee], true),
            "asks" => ([0xf5, 0xbe, 0x4f], true),
            "paused" => ([0x9a, 0x9b, 0xa0], true),
            _ => ([0xf5, 0xbe, 0x4f], false),
        };
        let mut px = vec![0u8; (N * N * 4) as usize];
        for y in 0..N {
            for x in 0..N {
                let mut hit = 0;
                for (sx, sy) in [(0.25f32, 0.25), (0.75, 0.25), (0.25, 0.75), (0.75, 0.75)] {
                    let (fx, fy) = (x as f32 + sx, y as f32 + sy);
                    let on = |cx: f32| ((fx - cx).hypot(fy - 16.0) - 7.5).abs() < 2.1;
                    let rings = (on(11.0) || on(21.0)) && (full || !(14.0..18.0).contains(&fx));
                    let bars = state == "paused" && (20.0..32.0).contains(&fx) && (18.0..32.0).contains(&fy);
                    let bar = bars && ((22.0..25.0).contains(&fx) || (27.0..30.0).contains(&fx)) && (20.0..31.0).contains(&fy);
                    hit += i32::from(if bars { bar } else { rings });
                }
                let i = ((y * N + x) * 4) as usize;
                px[i..i + 3].copy_from_slice(&ring);
                px[i + 3] = (hit * 255 / 4) as u8;
            }
        }
        Icon::from_rgba(px, N as u32, N as u32).expect("icon")
    }
    pub fn line(s: &Snapshot) -> &'static str {
        match s.state.as_str() {
            "connected" if s.working > 0 => "Connected, Claude is working",
            "connected" if !s.requests.is_empty() => "An agent asks for your yes",
            "connected" => "Connected to your CCC",
            "paused" => "Paused",
            "unpaired" => "Not connected to a CCC yet",
            "refused" => "CCC no longer accepts this computer",
            "connecting" => "Connecting…",
            _ => "Can't reach your CCC, trying again",
        }
    }
    fn open() {
        let _ = std::process::Command::new(ccc_link::sys::sibling("ccc-link-app")).spawn();
    }
    fn ask(v: serde_json::Value) {
        std::thread::spawn(move || ipc::call(v, Duration::from_secs(5)));
    }

    pub fn show(gone: &Receiver<()>) {
        let (state, go, pause, quit) = (MenuItem::new("Starting…", false, None), MenuItem::new("Open CCC Link", true, None), MenuItem::new("Pause", true, None), MenuItem::new("Quit", true, None));
        let menu = Menu::new();
        let _ = menu.append_items(&[&state, &PredefinedMenuItem::separator(), &go, &pause, &quit]);
        let built = TrayIconBuilder::new().with_menu(Box::new(menu)).with_menu_on_left_click(false).with_tooltip("CCC Link").with_icon(icon("")).build();
        let tray = match built {
            Ok(t) => t,
            Err(e) => {
                ccc_link::log(&format!("no tray icon: {e}"));
                let _ = gone.recv();
                return;
            }
        };
        // Its own thread waits for changes and wakes this one: nothing here runs on a clock.
        let me = unsafe { windows_sys::Win32::System::Threading::GetCurrentThreadId() };
        let (tx, rx) = std::sync::mpsc::channel::<Snapshot>();
        std::thread::spawn(move || {
            let mut rev = None;
            loop {
                match ipc::snapshot(rev) {
                    Ok(s) if Some(s.rev) == rev => {}
                    Ok(s) => {
                        rev = Some(s.rev);
                        if tx.send(s).is_err() {
                            return;
                        }
                        unsafe { PostThreadMessageW(me, WM_APP + 77, 0, 0) };
                    }
                    Err(_) => std::thread::sleep(Duration::from_secs(1)),
                }
            }
        });
        let mut paused = false;
        let mut last = String::new();
        unsafe { SetTimer(std::ptr::null_mut(), 0, 5000, None) }; // only to notice that the connection thread ended
        let mut msg: MSG = unsafe { std::mem::zeroed() };
        while unsafe { GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0) } > 0 {
            unsafe {
                TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
            if msg.message == WM_TIMER && matches!(gone.try_recv(), Err(TryRecvError::Disconnected)) {
                return;
            }
            while let Ok(s) = rx.try_recv() {
                let l = line(&s);
                paused = s.state == "paused";
                if last != format!("{}{l}", s.state) {
                    last = format!("{}{l}", s.state);
                    let _ = tray.set_icon(Some(icon(if s.requests.is_empty() { &s.state } else { "asks" })));
                    let _ = tray.set_tooltip(Some(format!("CCC Link: {l}")));
                    state.set_text(l);
                    pause.set_text(if paused { "Resume" } else { "Pause" });
                    pause.set_enabled(s.state != "unpaired");
                }
            }
            while let Ok(e) = TrayIconEvent::receiver().try_recv() {
                if matches!(e, TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. }) {
                    open();
                }
            }
            while let Ok(e) = MenuEvent::receiver().try_recv() {
                if e.id == go.id() {
                    open();
                } else if e.id == pause.id() {
                    ask(json!({ "op": "pause", "on": !paused }));
                } else if e.id == quit.id() {
                    let _ = ipc::call(json!({ "op": "quit" }), Duration::from_secs(3));
                    return;
                }
            }
        }
    }
}
