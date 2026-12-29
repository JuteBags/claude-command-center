# CCC visual and interaction spec: Vanta Pearl

The owner picked this on 3 Dec 2026, after two mockup rounds. It is dark only. It is not a Claude/Anthropic clone: there is no coral and no warm brown.
(This file is the visual spec. `docs/DESIGN.md` is the system-design doc.)

## Idea
A matte black instrument with one pearl control. The field is Vanta black with fine grain and a soft light from the top. Panels are matte graphite. Real frosted glass sits only where content slides underneath it. Colour is spent on agent state; the one primary action is pearl white.

## Colour tokens
| Token | Value | Use |
|---|---|---|
| field | #050506 | page background (under the backdrop) |
| backdrop | top light `radial(85% 38% at 50% -4%, #fff 13%)`, side light `radial(60% 40% at 105% 55%, #fff 5%)`, brushed lines `repeating-linear 90deg #fff 1.6% 1px / 3px`, base `#0C0C0E → #050506` | fixed layer behind everything |
| grain | fractal noise, 7% on the field, 22% (baked) on the glass bars, 6% on panels | the matte, textured finish |
| panel | rgba(30,32,36,.56) + 1px top highlight rgba(255,255,255,.11) + hairline rgba(255,255,255,.06) | cards, row groups, tool cards |
| panel-2 / panel-3 | rgba(52,55,60,.62) / rgba(72,75,82,.66) | inputs, chips, nested |
| solid | #18191C | every panel and bar when glass is off |
| ink / ink-2 / ink-3 | #F3F2EE / #B4B5B9 / #96979C | text; ink-3 is never used on panels |
| pearl (primary) | #EEEAE2 on #0A0A0B | one primary action per view |
| needs | #F5BE4F | waiting on you; the amber band of the gauges below |
| working | #8CB8FF | working |
| done | #62D6A0 | new result, additions; healthy ping, the green band of the plan-limit rings |
| failed | #FF7A70 | errors, deletions, risk tags, offline or very slow ping, the red band of the plan-limit rings (mixed 55% with white for text) |

## Gauges: green until it matters (owner, 29 Dec 2026; replaces the 4 Dec bands)
These two gauges show a colour at every level, not grey until something's wrong. They reuse the state tokens and add no new colours.
- **Plan limits (5h, wk)**, in the top bar rings and the Settings bars: green under 80%, amber from 80%, red from 95%. The ring arc (or bar) and its label take the colour; the top bar shows the number from 40%. A window that has reset is grey.
- **Ping**, everywhere it shows (top bar, agent header, its sheet, Settings > Connection), through one rule, `pingTone()`: green under 150 ms, amber up to 400 ms, red above that or offline. Grey only while the first round trip is measured.
- An agent's context ring uses the same scale: green under 80%, amber from 80%, red from 95%.

## Materials
- **Matte:** the field and all panels. Panels have no blur; a test showed blur adds nothing on near-black.
- **Frosted glass:** only the top bar, tab bar, composer and sheets.
  - Spec: tint rgba(12,12,14,.44), `blur(30px) saturate(140%)`, grain, a top highlight and a hairline.
  - Content must visibly blur as it scrolls under the glass.
- **Fallback:** under `prefers-reduced-transparency`, without `backdrop-filter`, or with the Settings switch "Solid chrome", every glass and panel surface becomes `solid` with no blur.

## Type
- **Family:** Hanken Grotesk, self-hosted, Latin subset. Plex Mono for code and the terminal only.
- **Scale:** 12 caption · 13 meta · 15 body · 17 title · 20 section · 30 page.
- **Weights:** 400, 560 and 680. Titles carry weight; labels don't.
- **Root size:** stays 16px; body text is 15px.

## Shape and motion
- **Radii:** 26 composer · 24 sheets · 18 cards · 14 rows and buttons · full chips.
- **Logo:** the three rings always drift slowly (36 s, 24 s, 16 s a turn), turn faster while an agent works, and the inner ring glows amber while something waits. Still under reduced motion.
- **Motion:** tap 140ms `cubic-bezier(.2,.8,.2,1)` · sheet 360ms `cubic-bezier(.32,.72,0,1)` · state light 600ms fade. Reduced motion means fades only.

## State light
A soft amber pool sits behind the Needs-you group and behind a waiting agent's header. It goes dark when nothing waits.

## Interaction rules
1. **Menu and thumb zones** (owner, 29 Dec 2026).
   - Phone: Inbox, Agents, New agent (the pearl button in the middle), Files, Monitor. Settings is the gear in the top bar. Nothing floats over content.
   - Laptop: a 286 px column with New agent, the five sections, every agent, and the gauges at its foot. The section or the open agent fills the rest.
   - A page's name never changes. What is going on is the sentence under it ("Six things need you").
2. **One decision at a time.**
   - The Inbox shows the oldest request as a "from" card: who (a link), what, why, the full command, the risk, the answers. Answering brings the next one up. "Later" puts it at the back. "See all" lists everyone; Detail: Detailed always lists.
   - The heading uses Claude's own description of a command when there is one. The full command always stays right under it.
   - New results are "from" tabs. When nothing waits, one green card says so.
3. **Risky commands** (any risk tag):
   - Deny is the primary button.
   - Allow is press-and-hold for 600ms, with a fill. It also works with a long keyboard press, and there is an accessible "Allow" action for screen readers.
   - "Always allow" is never offered for these.
4. **Questions.** Single choice uses numbered buttons. Multi choice uses checkboxes, a "Send N" button and "Or write your own answer". Several questions show one at a time, with "1 of N".
5. **Honest state.**
   - Nothing says allowed, sent or done until the box confirms it.
   - Pending is a readable status ("Allowing", with a spinner), never a faded button.
   - Failure says "Allow didn't reach the box. Nothing ran." with "Try again", and the decision stays open.
   - While reconnecting, a banner says answers unlock when the box is back.
   - There is no undo after Allow.
6. **Keyboard open.** The header shrinks to one line, the tabs hide, and the decision folds into a one-line strip ("Allow a push? 1 of 2 · Review"). The composer stays above the keyboard.
7. **Gestures.** Every gesture has a visible tap equivalent. In the terminal, a tap is a click and a long-press is a right click (unchanged).
8. **Floors.**
   - Touch targets are 44px or more.
   - Inputs are 16px, so iOS doesn't zoom on focus.
   - WCAG AA on every text, including over glass and in the solid fallback.

## Calm by default (owner, 29 Dec 2026)
- Amber and red mean something is wrong or waits on the owner. Routine facts are grey text, or out of sight until opened.
- An errored step in a finished turn is counted in grey inside the opened steps, not on the turn. A declined or stopped step is one grey line; one blocked by a rule or check keeps an amber shield, since it can be why an agent is stuck.
- Status lines say what an agent is doing in plain words (`doing`), never a raw command. The command is in the steps, and at Detail: Detailed.
- Text meant for the model (relay footers, CCC Link and @tag frames) is taken off for display only, by exact match (`web/src/frames.ts`).
- A message from someone is a "from" tab whose name is a link. A pop-up about an agent has Open.

## An agent's screen: Chat, Work, Terminal (owner, 29 Dec 2026)
- **Chat** holds the conversation. Under a finished reply sit up to four rows, one per page, picture or file that turn made or changed; each opens the thing itself. More than four: three and "N more in Work". What the reply already shows or links is not repeated.
- **Work** replaces Changes and Artifacts: Files first (its whole folder), then what it made, by kind (Pictures as a grid, Videos, Pages, Documents), what it Changed, and its processes. Old links to those tabs land here.
- **Laptop:** Work sits beside the chat from 1180 px, Terminal from 1360 px. One button at the end of the tab row ("Hide work", "Show terminal") closes the panel and brings back the last one; the tabs still do it too. The choice is remembered.
- A declined step waits inside "Worked for…". A blocked one keeps its amber line. Removed lines are grey; red is for trouble.

## The other pages (owner, 29 Dec 2026)
- **The name stays, the line under it speaks:** "Agents / Six awake, two asleep.", "Monitor / grafana isn't answering. The machine itself is fine." (`web/src/ui/page-lines.ts`).
- **Agents** are people: Your turn, Awake, Asleep (folded), each with one line saying what it asks, does or last said. "By folder" keeps the folder groups.
- **Files** opens on what agents made, then projects. Buttons narrow it to pictures, videos, pages or documents. The browser is one tap in (`#/files/all`).
- **Monitor:** open links, services, room left. Load, traffic, GPU, containers and every program sit in "Everything running". Kill is always behind the row's ⋯. A request to go public is answered in the Inbox. A service that is off is amber.
- **Settings** is a list; every line shows its current value and opens its own page (`#/settings/<page>`). Laptop: the page opens beside the list.

## Files: colour by meaning (owner, 4 Dec 2026)
The icon carries the kind; the name is coloured only when it matters. All hues are the code palette below, the state tokens, or ink, so nothing new enters Vanta Pearl.
| Meaning | How it shows |
|---|---|
| Sensitive (`.env*`, `.ssh`, keys, `*.pem`, credentials, `secrets*.json`, auth/token files, `.netrc`, `.npmrc`) | key icon and name in failed-for-text red #FF9F97 |
| Can't write (read-only, root-owned) | a small lock after the name, the name in ink-2 |
| Executable file | terminal icon, name in done green #62D6A0 |
| Symlink | italic name, a link mark and "→ target"; a link to nothing is struck through |
| Hidden dotfile | name and icon at 62% |
| Project folder (has `.git`) or an important one (`work`, `src`, `projects`, `repos`, `code`) | pearl icon (git folder icon for repos), name in ink at 650 |
| Plain folder | ink-2 icon |
| Kinds (icon hue only) | code by language: TS/JS blue #9DB7EC, Python/SQL gold #EAD9A6, shell sage #A9D3B6, Rust/Go/C peach #E3B59C, web violet #C2B4EE · config gold · docs ink-2 · media violet · archives peach · data sage · other ink-3 |

## Code (syntax colours)
Files and chat code blocks use one Shiki theme (`web/src/highlight.ts`), desaturated so keywords and functions stand out without a rainbow:
text #D9DADD · comments #7D7F86 italic · keywords #9DB7EC · functions #EAD9A6 at 650 · strings #A9D3B6 · numbers #E3B59C · types #C2B4EE · properties #C9CCD3 · punctuation #9A9CA3 · tags #9DB7EC · attributes #E3C79C.
