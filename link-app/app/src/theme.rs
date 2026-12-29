//! CCC's palette (Vanta Pearl) on the component library. Colour only means state.
use gpui_kit::component::{Theme, ThemeMode};
use gpui_kit::{App, Hsla, px, rgb};

pub fn c(hex: u32) -> Hsla {
    rgb(hex).into()
}
pub const GROUND: u32 = 0x0e0f11;
pub const SIDE: u32 = 0x131417;
pub const SURFACE: u32 = 0x1c1d21;
pub const RAISED: u32 = 0x28292e;
pub const HOVER: u32 = 0x222327;
pub const LINE: u32 = 0x2f3035;
pub const OUTLINE: u32 = 0x74767e;
pub const TEXT: u32 = 0xf3f2ee;
pub const SOFT: u32 = 0xb4b5b9;
pub const PRIMARY: u32 = 0xeeeae2;
pub const INK: u32 = 0x0a0a0b;
pub const WORK: u32 = 0x8cb8ff;
pub const NEED: u32 = 0xf5be4f;
pub const OK: u32 = 0x62d6a0;
pub const BAD: u32 = 0xff7a70;

pub fn apply(cx: &mut App) {
    Theme::change(ThemeMode::Dark, None, cx);
    Theme::update(cx, |t| {
        t.scrollbar_mode = gpui_kit::component::scroll::ScrollbarMode::Always; // so it shows that there is more
        if cfg!(windows) {
            t.font_family = "Segoe UI".into();
            t.mono_font_family = "Cascadia Mono".into();
        }
        t.font_size = px(14.);
        t.mono_font_size = px(12.);
        t.radius = px(6.);
        t.radius_lg = px(10.);
        let k = &mut t.colors;
        k.background = c(GROUND);
        k.foreground = c(TEXT);
        k.muted = c(SURFACE);
        k.muted_foreground = c(SOFT);
        k.border = c(LINE);
        k.input = c(OUTLINE);
        k.ring = c(PRIMARY);
        k.caret = c(TEXT);
        k.accent = c(HOVER);
        k.accent_foreground = c(TEXT);
        k.popover = c(SURFACE);
        k.popover_foreground = c(TEXT);
        k.title_bar = c(SIDE);
        k.title_bar_border = c(LINE);
        k.skeleton = c(RAISED);
        k.overlay = c(0x000000).opacity(0.55);
        k.switch = c(OUTLINE);
        (k.primary, k.primary_hover, k.primary_active, k.primary_foreground) = (c(PRIMARY), c(0xffffff), c(0xd8d4cb), c(INK));
        (k.button_primary, k.button_primary_hover, k.button_primary_active, k.button_primary_foreground) = (c(PRIMARY), c(0xffffff), c(0xd8d4cb), c(INK));
        (k.secondary, k.secondary_hover, k.secondary_active, k.secondary_foreground) = (c(RAISED), c(0x33343a), c(0x3b3c43), c(TEXT));
        (k.button_secondary, k.button_secondary_hover, k.button_secondary_active, k.button_secondary_foreground) = (c(RAISED), c(0x33343a), c(0x3b3c43), c(TEXT));
        (k.danger, k.danger_hover, k.danger_active, k.danger_foreground) = (c(BAD), c(0xff938b), c(0xe8665c), c(INK));
        (k.button_danger, k.button_danger_hover, k.button_danger_active, k.button_danger_foreground) = (c(BAD), c(0xff938b), c(0xe8665c), c(INK));
        (k.sidebar, k.sidebar_border, k.sidebar_foreground) = (c(SIDE), c(LINE), c(SOFT));
        (k.sidebar_accent, k.sidebar_accent_foreground) = (c(RAISED), c(TEXT));
        k.link = c(TEXT);
    });
}
