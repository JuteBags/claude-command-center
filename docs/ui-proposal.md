# UI redesign proposal

**Decided (3 Dec 2026):** the owner rejected Signal and Ember in round 2. Round 3 combined Vanta with Graphite and Pearl into **Vanta Pearl**, which he picked, together with hold-to-allow for risky commands and "New agent" at the bottom right. The binding spec is `docs/VISUAL.md`; sections 2 and the glass notes below are superseded by it. The swaps, migration notes and work order still apply.

Status: proposal only. Nothing is implemented. Every image is MOCKUP (sandbox): real shadcn/Base UI components with demo data (`web/src/demo.ts`) at 390×844, not the shipped app. The sandbox never ran beside the real `styles.css`.

Inputs: `PRODUCT.md` (owner answers of 3 Dec 2026: just him, phone first, anytime and anywhere, no brand commitment, dark only) and the impeccable critique (24/40, degraded single-context run, `.impeccable/critique/`).

Note: `docs/DESIGN.md` is the system-design doc. impeccable's resolver picks it up as the visual design file. The visual spec for the picked direction will need a different name (for example `docs/VISUAL.md`), or that doc gets renamed.

## 1. What this fixes

| Finding | P | Where it is handled |
|---|---|---|
| F1 pills and header meta truncate | P1 | Swap 1 (icon+count badges, reason on line 2, commands never cut), swap 2 (header slots; all 5 tabs fit down to 360px) |
| F2 rows don't say what is waiting | P1 | Swap 1 (line 2 = the question or the full command) |
| F10 raw crash screen after deploy | P1 | Not a visual swap: the parked stale-chunk fix (reload once, then "CCC was updated. Tap to reload.") goes in the first PR |
| F3 no light theme | P1 | Dropped: the owner wants dark only. Bright light is *mitigated*, not solved: every text is AA (below). Whether that is enough in direct sun is the owner's call after trying it |
| F4 no type system | P2 | One self-hosted family, weights 400/560/680, scale 12 caption · 13 meta · 15 body · 17 title · 20 section · 30 page |
| F6 side-tab bars, F8 decision cards fill the chat | P2 | Swap 3 (decision dock) |
| F12 Monitor amber overload, mixed units | P3 | Swap 6 |
| F14 empty full-screen New-agent page | P2 | Swap 5 |

## 2. Design language: two directions (pick one)

Both directions share one system. They differ in the field colour, the typeface, and whether there is a brand hue. Boards: `ui-proposal/dir-a.png`, `ui-proposal/dir-b.png`.

| | A · Signal (a departure) | B · Ember (an evolution) |
|---|---|---|
| Idea | Colour means agent state only, like lights on a rack. No brand hue; the primary action is ink-white | Today's warm field, cleaned up. Coral is the brand mark and the one primary action per screen |
| Field / surfaces | #10151C · #18202A · #202935 | #1E1C19 · #292623 · #33302B |
| Ink | #E8EDF4 · #A3AEBD · #8692A2 | #F3EEE8 · #B8AFA4 · #9C9388 |
| States | needs #F5B841 · working #6EA8FE · done #5BD39A · failed #F2706A | needs #F2B33D · working #82A9F5 · done #6CCB8E · failed #EE6B5F |
| Type | IBM Plex Sans (Plex Mono for code) | Hanken Grotesk (Plex Mono for code) |
| Risk | Looks less like "a Claude app" | Coral #E07A55 sits next to failed #EE6B5F, so in the dock Allow wears nearly the risk tag's colour. It also stays close to Claude's own look (F16) |

**Recommendation: A**, mainly because of B's coral/danger clash. The owner picks.

**A conscious call in both:** Allow is the brightest thing in the dock (white in A, coral in B), which the critique flagged as a push toward allowing. An option is to show Allow at secondary weight for commands with a risk tag. That is the owner's call.

Shared tokens:
- **Radii:** 26 composer · 24 sheets · 18 cards · 14 rows and buttons · full chips.
- **Glass:** chrome is blur 24, saturate 160%, a 62% tint and a 1px top highlight. Sheets are blur 32 with a 72% tint over a plain 45% scrim, with no blur on the scrim.
- **Elevation:** 0 field · 1 surface (tone only) · 2 glass chrome · 3 sheet.
- **Motion:** tap 140ms, sheet 360ms, state light 600ms fade. Reduced motion means fades only.

The one bold idea, shared by both: **state light**. A soft pool of amber sits behind whatever waits on you (the Needs-you group, a waiting agent's header) and shows through the glass. It goes dark when nothing waits, so it never becomes wallpaper.

### Where glass goes
- **Glass:** fixed chrome only (top bar, tab bar, composer, sheets).
- **Never:** the message list, the terminal, rows and cards.
- **Limit:** at most 2 blurred layers on screen, never nested. shadcn's Drawer overlay ships its own `backdrop-blur-xs`; it is replaced by the plain scrim.

### Fallback
- `.solid` mode gives opaque surface-2 chrome and no blur.
- It turns on for `@supports not (backdrop-filter)` and for `prefers-reduced-transparency: reduce`. Both were tested in the sandbox; see the A board, third phone.
- Low-end detection is a plan only. `deviceMemory` does not exist in Safari, so the iPhone path is reduced-transparency plus a manual "Solid chrome" switch in Settings. Android can also use `deviceMemory <= 4`.

### Measured in the sandbox (Chromium, 390 and 360 px wide, both directions)
- **Contrast:**
  - Scope: 534 visible text items across inbox, agents, chat, question dock, monitor, sheet, the solid chat and sheet, and the toast.
  - Result: all are WCAG AA (4.5:1, or 3:1 for large text). The lowest is 4.93.
  - Method: the background is the rendered pixels under each text with all text hidden. That is slightly optimistic under glass, because text behind the glass is hidden too.
- **Touch targets:** every button, tab, link and input is 44×44 px or more in 28 screen states.
- **Clipping:** no clipped text, including a stress case with long agent names, 2-digit counts and long commands.
- **iOS zoom:** inputs are 16px, so iOS Safari doesn't zoom on focus.

## 3. The six swaps

All parts come from one primitive family, **shadcn on Base UI** (style base-nova), plus lucide icons. HeroUI v3 was considered as an alternative base, not as a mix-in: two primitive families would double the focus, portal and theming rules. Boards: `ui-proposal/1-rows.png` … `7-followons.png`, each Today / A / B at phone width.

| # | Today | Swap | Library and why |
|---|---|---|---|
| 1 | Inbox/Agents rows with truncating text pills | Item + Badge: icon+count badges; line 2 is the question (2 lines max) or the full command (never cut) | shadcn Item is a ready list row (media, content, actions); Badge gives one count style (F7) |
| 2 | Header with dot-joined meta and a clipped chip | Tabs (line) + Badge counts. The header has the name, then state ("2 waiting") and model on line 2, then the context ring with % | Base UI Tabs: indicator, roving focus |
| 3 | Two stacked approval cards with side bars | Decision dock above the composer: Card + Button. Command, reason line, risk tag and "1 of 2" are kept. Questions get numbered option buttons plus "Type an answer" | Keeps the chat visible; no side-tab bars |
| 4 | Composer pill | **Restyle only, done last**: InputGroup + Textarea/Button; 44px buttons | Highest risk (uploads, queue, drafts, slash commands, voice) for the least visible gain, so the logic stays untouched |
| 5 | Full-screen 3-step New-agent page | Drawer (Base UI, swipe to close, keyboard-aware). Task text plus folder and mode buttons that open today's pickers | Fits the content; no empty 60% |
| 6 | Monitor bars, amber everywhere | Card + Progress; one number per card, neutral fill, amber only past 80% | Colour is spent only near limits |
| + | toasts, segmented control, search | Sonner, ToggleGroup, Input | Cheap follow-ons |

### Where moved features go (nothing is dropped)
- **Chat header:**
  - The release/session label and the latency move to the ⋯ sheet. Latency stays in the Inbox top bar, since it describes the connection, not the agent.
  - The context % is on the ring.
  - The pending count is "2 waiting" in the header plus "1 of 2" in the dock.
- **New agent:** the three steps (task, folder, mode) become one sheet. The folder and mode buttons open the existing pickers.
- **Monitor:**
  - Mocked: the top of the screen (CPU, memory, GPU memory, both disks, load, processes, network, disk I/O, services).
  - Kept and restyled with the same parts, not mocked: the box rename, and the Agents, GPU, Containers and Processes sections below (search, sort, stop).

### Not covered by the swaps (the token layer)
The top bar, the tab bar, chat bubbles, tool cards and avatars change through the tokens (colour, type, radii, glass), not through component swaps. That is part of step 1 below and is priced there, not hidden in the swaps.

## 4. Stack cost (measured in the sandbox)
- **JS:** about +73 KB gzip for Base UI, the components, lucide and Sonner (bare React 68.5 KB → sandbox 141.2 KB). Today's CCC index is 146.5 KB gzip. Some hand-built widgets will be deleted, but that saving is not measured, so plan for up to +73 KB.
- **CSS:** the Tailwind output is about 15.5 KB gzip. During migration both stylesheets ship (today's 15.1 KB plus the new one) until old screens are removed.
- **Fonts** (Latin subsets, self-hosted, unicode-range): Plex Sans 45.7 KB or Hanken 34.7 KB, plus Plex Mono 14.7 KB.
- **New deps:** tailwindcss + @tailwindcss/vite (v4), @base-ui/react, class-variance-authority, clsx, tailwind-merge, lucide-react, sonner, tw-animate-css and the fontsource packages.

## 5. Migration notes (found while building the sandbox)
1. **Preflight off.** Use Tailwind v4 via the Vite plugin with preflight off during migration, so today's screens don't shift. The resets the components need (border style, font inherit on form controls, link colour, margins) go back inside `@layer base`. The theme attribute sits on `<html>` (see 4), which makes those resets global. So they must be scoped by a class on migrated screens only, not on `<html>`. This is untested beside the real `styles.css`.
2. **Layer the old CSS.** Today's `styles.css` is unlayered, and unlayered CSS beats every Tailwind utility. Move it into a layer before swapping.
3. **Root stays 16px.** Setting `font-size` on `<html>` shrinks every rem-based size: at 15px, `h-11` measured 41px, not 44. Body text is 15px; the root stays 16px.
4. **Portals.** Portalled parts (Drawer, toasts) need the theme on `<html>`, not on an inner wrapper.
5. **Backdrop-filter pair.** Lightning CSS (inside Tailwind v4) collapses a `backdrop-filter` + `-webkit-backdrop-filter` pair to the `-webkit-` one only, so Chrome loses the blur. Write the value through a variable.
6. **Drawer overlay blur.** shadcn's Drawer overlay adds `backdrop-blur-xs`, a third blurred layer that the fallback doesn't remove. Override it with the scrim.
7. **Variant-prefixed sizes.** shadcn variant-prefixed sizes (`group-data-horizontal/tabs:h-8`) beat a plain `h-*`; override with the same prefix.
8. **Wrong import.** The shadcn CLI wrote `import { cn } from "cn"`; fix it to `@/lib/utils`.
9. **16px inputs.** Inputs must be 16px or iOS Safari zooms on focus.

## 6. Order of work after the pick
1. The stale-chunk fix (F10), then the token layer and the visual spec for the picked direction.
2. Swaps 1 and 3 (the triage path), then 2, 5 and 6, then 4 (restyle only). One PR each, each tested in the real TUI in tmux with mobile emulation.
