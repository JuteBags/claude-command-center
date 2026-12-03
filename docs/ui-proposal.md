# UI redesign proposal (for the owner to pick)

Status: proposal only. Nothing is implemented. All images are MOCKUP (sandbox): real shadcn/Base UI components rendered with demo data at 390×844, not the shipped app.

Inputs: `PRODUCT.md` (owner answers of 3 Dec 2026: just him, phone first, anytime and anywhere, no brand commitment, dark only) and the impeccable critique (24/40, degraded single-context run, `.impeccable/critique/`).

## 1. What this fixes

| Finding | P | Where it is handled |
|---|---|---|
| F1 pills and header meta truncate | P1 | Swap 1 (icon+count badges, reason on line 2), swap 2 (header slots, 5 tabs fit) |
| F2 rows don't say what is waiting | P1 | Swap 1 (second line: the question or command) |
| F10 raw crash screen after deploy | P1 | Not a visual swap: the parked stale-chunk fix (auto-reload once, then "CCC was updated. Tap to reload.") ships with the first PR |
| F3 no light theme | P1 | Dropped: the owner wants dark only. Sunlight is handled by AA contrast on every text, checked from rendered pixels |
| F4 no type system | P2 | Both directions: one self-hosted family, 3 weights, a 13/15/17/20/30 scale |
| F6 side-tab bars, F8 decision cards fill the chat | P2 | Swap 3 (decision dock) |
| F12 Monitor amber overload, mixed units | P3 | Swap 6 |
| F14 empty full-screen New-agent sheet | P2 | Swap 5 |

## 2. Design language: two directions (pick one)

Both share the same system; they differ in field colour, typeface and whether there is a brand hue.

| | A · Signal (a departure) | B · Ember (an evolution) |
|---|---|---|
| Idea | Colour means agent state only, like lights on a rack. No brand hue; primary action is ink-white | Today's warm field, cleaned up. Coral is the brand mark and the one primary action per screen |
| Field / surfaces | #10151C · #18202A · #202935 | #1E1C19 · #292623 · #33302B |
| Ink | #E8EDF4 · #A3AEBD · #8692A2 | #F3EEE8 · #B8AFA4 · #9C9388 |
| States | needs #F5B841 · working #6EA8FE · done #5BD39A · failed #F2706A | needs #F2B33D · working #82A9F5 · done #6CCB8E · failed #EE6B5F |
| Type | IBM Plex Sans (Plex Mono for code) | Hanken Grotesk (Plex Mono for code) |
| Risk | Looks less like "a Claude app" | Stays close to Claude's own look (critique F16) |

Shared tokens: radii 26 composer · 24 sheets · 18 cards · 14 rows/buttons · full chips. Glass: chrome blur 24 + saturate 160% + 62% tint + 1px top highlight; sheets blur 32 + 72% tint + 45% scrim. Elevation 0 field · 1 surface (tone only) · 2 glass chrome · 3 sheet. Motion: tap 140ms, sheet 360ms, state light 600ms fade; reduced motion = fades only.

The one bold idea in both: **state light**, a soft pool of amber behind whatever waits on you (the Needs-you group, a waiting agent's header), visible through the glass. It goes dark when nothing waits, so it never becomes wallpaper.

### Where glass goes
- Glass: fixed chrome only (top bar, tab bar, composer, sheets).
- Never: message list, terminal, rows, cards. At most 2 blurred layers on screen, never nested.

### Mobile performance and fallback
- `.solid` mode (opaque surface-2 chrome, no blur) switches on for: `@supports not (backdrop-filter)`, `prefers-reduced-transparency: reduce`, and low-end devices (`deviceMemory <= 4` or `hardwareConcurrency <= 4`). Shown in the A board, third phone.

### Contrast (rendered pixels, WCAG AA 4.5:1 floor)
| Element | A | B |
|---|---|---|
| Amber badge over the amber light | 7.83 | 6.82 |
| Row reason line | 6.57 | 6.23 |
| Tab label on glass | 5.38 | 5.20 |
| Risk tag | 6.27 | 5.62 |
| "Waiting on you" on glass | 7.72 | 6.73 |

## 3. The six swaps

All parts come from one primitive family: **shadcn on Base UI** (style base-nova), plus lucide icons. HeroUI v3 was considered as an alternative base, not a mix-in: two primitive families would double focus, portal and theming rules.

| # | Today | Swap | Library and why |
|---|---|---|---|
| 1 | Inbox/Agents rows with truncating text pills | Item + Badge: icon+count badges, reason on line 2 | shadcn Item is a ready list-row layout (media, content, actions); Badge gives one count style (F7) |
| 2 | Header with dot-joined meta, clipped chip | Tabs (line variant) + Badge counts; header slots: name, state, model chip, context ring | Base UI Tabs: animated indicator, roving focus, scrolls when needed |
| 3 | Two stacked approval cards with side bars | Decision dock above the composer: Card + Button (primary/secondary/ghost), risk tag kept | Keeps the chat visible; no side-tab bars |
| 4 | Composer pill | InputGroup + InputGroupTextarea/Button (the base of AI Elements PromptInput) | Same logic (uploads, queue, drafts, slash commands); glass pill; attach, voice, send |
| 5 | Full-screen New-agent page | Drawer (Base UI, swipe to close, keyboard-aware); folder and mode as chips | Fits the content; no empty 60% |
| 6 | Monitor bars, amber everywhere | Card + Progress; one number per card, neutral fill, amber only past 80% | Colour spent only near limits |
| + | toasts, segmented control, search | Sonner, ToggleGroup, Input | Cheap follow-ons |

## 4. Stack cost (measured in the sandbox)
- JS: about +73 KB gzip for Base UI, the components, lucide and Sonner (bare React 68.5 KB → sandbox 141.2 KB). Today's CCC index is 146.5 KB gzip; most of the gain is offset where hand-built widgets are deleted, but plan for net growth.
- CSS: about the same as today (15.5 vs 15.1 KB gzip).
- Fonts (Latin subsets, self-hosted, unicode-range): Plex Sans 45.7 KB or Hanken 34.7 KB, plus Plex Mono 14.7 KB.
- New deps: tailwindcss + @tailwindcss/vite (v4), @base-ui/react, class-variance-authority, clsx, tailwind-merge, lucide-react, sonner, tw-animate-css, fontsource packages.

## 5. Migration notes (found while building the sandbox)
1. Tailwind v4 via the Vite plugin with **preflight off** during migration, so today's screens don't shift. The resets the components rely on (border style, font inherit on form controls, link colour, margins) go back in, scoped and inside `@layer base`.
2. Today's `styles.css` is unlayered, and unlayered CSS beats every Tailwind utility. Move it into a layer (or migrate screen by screen) before swapping.
3. Lightning CSS (inside Tailwind v4) collapses a `backdrop-filter` + `-webkit-backdrop-filter` pair to the `-webkit-` one only, so Chrome loses the blur. Write the value through a variable.
4. Portalled parts (Drawer, toasts) need the theme on `<html>`, not on an inner wrapper.
5. shadcn variant-prefixed sizes (`group-data-horizontal/tabs:h-8`) beat plain `h-*`; override with the same prefix.
6. The shadcn CLI wrote `import { cn } from "cn"`; fix to `@/lib/utils`.

## 6. Order of work after the pick
1. Stale-chunk fix (F10) and the token layer (`DESIGN.md` written for the picked direction).
2. Swaps 1 and 3 (the triage path), then 2 and 4, then 5 and 6, one PR each, each tested in the real TUI with mobile emulation.
