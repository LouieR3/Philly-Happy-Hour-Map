# Mappy Hour style guide

Each color has one job, and it keeps that job on every map and in both modes. If a color would only be
decoration, leave it out.

Color values live in one file, [public/css/tokens.css](../public/css/tokens.css). Open
[style-guide.html](style-guide.html) to see them. That page holds a copy,
and `lib/style.test.js` fails if the copy, this table or the contrast rule below stops matching.

## Colors

| Role | Name | Dark | Light | Use it for |
|---|---|---|---|---|
| **Primary** | Pin amber | `#FFB547` | `#FFB547` | Main buttons, what is selected, what is on now, stars and ratings |
| **Secondary** | Dusk violet | `#B69CFF` | `#6A45D6` | Your progress: collected bars, neighborhoods, levels, badges, points |
| **Tertiary** | Last-round teal | `#4FD6B8` | `#00705E` | Done: sent, saved, approved. |
| Danger | | `#FF9D9D` | `#B3261E` | Something failed or is missing |
| Here | | `#6FB6FF` | `#1560D4` | You: the dot, the ring around you, and Near me while it is on |

| Neutral | Dark | Light | Use it for |
|---|---|---|---|
| `--bg` | `#1D1838` | `#F1EFF8` | Behind everything |
| `--surface` | `#29224A` | `#FFFFFF` | Header, list, dialogs |
| `--surface2` | `#362E60` | `#E9E5F5` | Cards, chips and boxes on a surface |
| `--ink` | `#F5F1FF` | `#1D1838` | Main text |
| `--muted` | `#B5ACD8` | `#5D5580` | Second-line text, anything off or later |
| `--faint` | `#7A70AB` | `#B9B0D6` | Empty stars. Never text |

Amber, dusk indigo (`#1D1838`) and cream (`#FFF8EA`) are the logo's colors. The rest was chosen to fit them.

### The three ambers
- `--primary` is the fill, with `--on-primary` text on it. It is the same in both modes.
- `--primary-text` is amber text. In light mode it darkens to `#9A5200`, because `#FFB547` on white cannot be read.
- `--primary-mark` is amber shapes: pins, stars, outlines, underlines. In light mode it is `#C46F00`.

## Rules
1. No color values outside `tokens.css`. The exceptions are white behind logos, team colors and the Draw heat map scale.
2. The maps share one color. Icons and names tell them apart, so changing maps never recolors the page. Only ratings
   have a color per kind.
3. One amber button per screen area. Everything beside it uses `--surface2`.
4. Never let color carry the meaning alone. Pair it with a word, an icon or a shape.
5. Text needs 4.5 to 1 contrast on what it sits on. Shapes need 3 to 1.
6. Light mode changes colors only, never fonts, sizes, corners or layout.

## Rating the bar or one part of it
A rating is about the bar itself or about one part of it: the happy hour, the quizzo, the pool or the sports.

| What | Color | Dark | Light | Icon |
|---|---|---|---|---|
| The bar | Amber | `#FFB547` | `#FFB547` | Storefront |
| Happy hour | Pink | `#FF85C2` | `#B01C7E` | Glass |
| Quizzo | Blue | `#74BDFF` | `#0B5CB5` | Question bubble |
| Pool | Felt green | `#A6DD55` | `#4C6A00` | 8 ball |
| Sports | Cyan | `#4ADDE0` | `#006A7A` | Screen |

These four are only for ratings. They never color a tab, a map or a main button, so the page still reads as amber and
indigo. Some of them look alike to a color-blind person, which is why the icon and the name always come along.

The color, icon and name go together everywhere a rating shows: the switch, the stars, the post button, reviews and
pins. A bar you rated shows your number on the map instead of a dot. The values
are in `tokens.css` and `.cat-*` in `app.css` applies them.

## Dark and light
Dark is the default for everyone, whatever the phone is set to. The sun or moon button in the header switches,
and the choice is remembered on that device.

## Type
| Font | Use it for |
|---|---|
| Bricolage Grotesque, 800 | Headings, the clock, big counts |
| Figtree, 400 to 700 | Everything else |

## Shape
Cards have 18px corners. Buttons and chips are full pills. Filter pills are 32px high, 13px text
and outlined, and fill with amber when on. Dialogs have 22px corners and slide up from the bottom on phones.

## Words
Always "quizzo". Sentence case. Buttons say what happens: "Add a bar", "Save", "Sent".

## Phones
The map gets the room. The list has one line of title and one row of pills. The time and the teams fold behind their own
pill. A bar opens in its own sheet over the map, never inside the list. On desktop it opens in the list.

**Near me** is always on the map, on every map. Pressing it again finds you again. The distance pill, which also turns
location off, only appears while it is on.

**Drinks** are picked by name (Guinness, Stateside, espresso martini), never by type. The list is `MENU` in
`public/js/drinks.js`, and only drinks some bar lists are shown. Prices come from bar menus, so results always say they
may be the regular price.

## The full site
The older maps page (`index.html`), `profile.html` and the Draw page use the same colors, from the same file, since
2026-12-24. They are dark only: the light button is in the app. They keep their own fonts.

What is particular to those pages:
- **Filters** are quiet (`--surface2`) and turn amber only when one is on.
- **Neighborhood outlines** on the happy hour map are violet. The one you picked is amber.
- **Pool pins** show how you pay: amber is per game, indigo is hourly, pale lavender is free. The map has a key.
- **Sports pins** use a team's own color only behind that team's logo. Every other pin is amber.
- **Draw Philly:** violet is your drawing, amber is the official shape, teal is where they agree.
- **The Draw heat map** keeps its blue to red scale, because it shows amounts.

On a phone, the home address and links to a map open the app. The full site shows there only after someone picks it in
the app's More menu, and it links to Softball, BKI and Draw along the bottom.

Not part of this palette: the BKI page, the admin page, the softball page and the birthday and Eye of Eden pages.
