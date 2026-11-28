# Seated

A personal table radar for restaurants that are hard to book.

**See it live: [seated.food](https://seated.food)**, a pixel map of Amsterdam that shows, day by day, which hard-to-book restaurants still have a table for two. Feedback is welcome: [add a restaurant](https://github.com/joelliewweiyi-del/seated/issues/new?template=add-restaurant.yml), [report something wrong](https://github.com/joelliewweiyi-del/seated/issues/new?template=wrong-data.yml), or [start a discussion](https://github.com/joelliewweiyi-del/seated/discussions). Pull requests too: see [CONTRIBUTING.md](CONTRIBUTING.md) and the [good first issues](https://github.com/joelliewweiyi-del/seated/labels/good%20first%20issue).

You tell Seated where you want to eat, for how many people, and which evenings suit you. Seated reads the restaurant's booking system every one to five minutes. When a table opens that fits, your phone gets an alert. One tap opens the restaurant's own booking page, with your date, time and party size filled in where the booking system allows it.

If you want, Seated can also book the table for you, in your name.

```
 You                    Seated                           Restaurant booking page
  │  "Klepel, 2 people,    │                                     │
  │   Fri or Sat, 19-21h"  │                                     │
  │───────────────────────>│  every 1-5 min: any tables open? ──>│
  │                        │<──────────── 19:30 Friday is open ──│
  │<─ push: "Table open:   │                                     │
  │   Café de Klepel,      │                                     │
  │   Fri 9 Oct 19:30" ────│                                     │
  │  tap ──────────────────────────────────────── pre-filled ───>│  book in 20 seconds
```

## Why

The hard part of getting a table is not booking it. Booking takes 30 seconds. The hard part is knowing that a table opened, before someone else does. Seated does the watching.

## What works today

| Booking system | Watch for tables | Link | Book for you |
|---|---|---|---|
| Formitable | Yes | Pre-filled: date, time, party | Yes, opt-in |
| Zenchef | Yes | Pre-filled: date, party | No |
| SevenRooms | Yes | Pre-filled: date, time, party | No |
| Tebi | Yes | The restaurant's Tebi page | Yes, through its booking page in Chrome (table seats only; a deposit only up to `AUTOBOOK_MAX_DEPOSIT`) |
| Guestplan | Yes | The restaurant's Guestplan page | No |
| Frank | Yes | The restaurant's Frank page | No |
| TableCheck, TheFork | Not yet | | |

Seated books only where a booking system allows it without a captcha or another bot check. It never works around one.

The list in [data/restaurants.json](data/restaurants.json) has 339 restaurants in the Netherlands, 161 in Amsterdam, among them every Amsterdam restaurant with MICHELIN stars or a Bib Gourmand in the 2026 guide. 40 of them carry a hard-to-book score (1 to 3): 35 from food guides and reviews, 5 added by hand. Seated can read 30 of those 40; the search box ranks them first. You can add any other Formitable restaurant from the dashboard by pasting its website.

### What we learned watching Amsterdam's hardest tables

- **The scarce thing is Friday and Saturday evening.** On 6 October 2026 most hard-to-book restaurants had plenty of weekday tables. CUE, Rijsel and Toscanini had none on Friday or Saturday, and Vuurtoreneiland had nothing at all. That is why the one-tap **+ Watch** in the search box covers Thursday to Saturday dinners.
- **Formitable restaurants are moving to Zenchef, and the old calendar stays online.** Zenchef owns Formitable. A restaurant that moved keeps a Formitable calendar that no longer takes bookings, so it looks empty. On 7 October 2026 De Kas showed 41 free tables on Formitable and none on Zenchef. 16 Amsterdam restaurants had moved. Seated now refuses to read a Formitable calendar that names a Zenchef id. `scripts/migrate-zenchef.ts` moves such restaurants in the list.

## Run it

You need Node.js 22.13 or later.

```bash
git clone https://github.com/joelliewweiyi-del/seated.git
cd seated
npm install
npm start
```

Open http://127.0.0.1:4310. Then:

1. Go to **Settings** and press **Generate** to make a private alert topic.
2. Install the free [ntfy](https://ntfy.sh) app on your phone and subscribe to that topic.
3. Press **Save and send test alert**. Your phone should buzz.
4. Type a restaurant in the search box at the top and tap **+ Watch**. Seated watches Thursday, Friday and Saturday dinner for two (18:30–21:30).

Seated is one screen: the **watch list**. It shows your restaurants with their free tables on the coming Thursday, Friday and Saturday, fewest first, and a feed of every table that opens or is taken. Tap a number to book. It updates by itself.

Seated only checks while it runs. On a laptop, that means while the laptop is awake. To watch around the clock, run it on a small always-on machine (see [Hosting](#hosting)).

On Windows, this starts Seated in the background every time you log in. It also adds a watchdog task: every 5 minutes it asks Seated whether it is still checking, restarts it if not, and pushes a note to your phone.

```powershell
powershell -ExecutionPolicy Bypass -File scripts\windows-autostart.ps1          # on
powershell -ExecutionPolicy Bypass -File scripts\windows-autostart.ps1 -Remove  # off
```

### Try it without touching real restaurants

```bash
npm run demo
```

Demo mode uses fake restaurants and a database that lives only in memory. Nothing leaves your computer. It is the best way to explore the dashboard or work on the code.

### Observe without alerts (research mode)

```bash
SEATED_DB=data/observe.db PORT=4311 npx tsx src/server/main.ts --observe
```

Observe mode checks real restaurants and records every table that opens and closes, but never pushes and never books. Use it to learn how a restaurant releases tables before you rely on alerts.

### Check one restaurant from the terminal

```bash
npm run peek -- klepel          # party of 2, next 7 days
npm run peek -- "bistro feline" 4 10
```

## Which alerts buzz

An alert is only useful if it is rare. Seated pushes loudly only when a table opens at a restaurant that had **two or fewer** open tables for that watch. Everything else is logged in the watch list's feed, and some of it goes to your phone as a silent notification.

| What happened | Push |
|---|---|
| A table opens where almost nothing was free | Loud |
| A table opens where many tables are already free | Silent |
| A new watch finds tables that were already open | None (they are listed, not "new") |
| A table you were alerted about is taken | Silent: "Gone: …" |
| Seated was not running for a while | None. The feed shows the gap. |
| Anything above between 00:00 and 08:00 | Held until 08:00, and sent only if the table is still open |

## How often Seated looks

Seated reads each restaurant on its own schedule. It looks more often where tables are scarce, because those tables go fastest.

| Open tables for your watches | Read every (with `POLL_SECONDS=120`) |
|---|---|
| 0 to 2 | 1 min |
| 3 to 10 | 2 min |
| more than 10 | 5 min |
| the last reads failed | 4 min |

Nothing is ever read more often than once a minute. After two failed requests in a row, Seated skips that restaurant for the rest of the check. `GET /api/stats` shows, per restaurant, how long its tables stay free, and whether they go faster than Seated looks.

## Auto-book

Auto-book is off by default, and the dashboard has no switch for it since the one-screen redesign (October 2026). The server still supports it, with all the guards below: set `AUTOBOOK=true`, save your guest details through `PUT /api/settings`, and create a watch with `"autoBook": true` through `POST /api/watches`. Formitable and Tebi restaurants can be booked. Tebi needs Google Chrome on the machine that runs Seated.

Seated then books the first table that fits and stops that watch. The restaurant sends its confirmation to your email.

Seated has these guards against bookings you did not want:

- After a booking, the watch stops.
- A watch that already holds a future table is never booked again, even if you resume it.
- If the booking system does not answer clearly (for example, a timeout), Seated assumes the booking may exist. It pauses the watch and asks you to check your email.
- Seated books at most one table per evening, across all watches.
- Seated makes at most one automatic booking in 24 hours.
- Seated never books a table that asks for a deposit, a prepayment or a no-show fee, with one exception. On Tebi, set `AUTOBOOK_MAX_DEPOSIT` (euros for the whole party) to let Seated book a table with a deposit up to that amount. Tebi then holds the table until you pay. The push opens the payment page. With `PAY_CARD` (a 1Password item with `number`, `expiry` and `cvc`), Seated pays the deposit itself; when the bank asks for approval (3-D Secure) or the payment fails, the push carries the reason and the payment link.

`POST /api/watches/:id/got-it` records a table you booked yourself: Seated stops the watch and counts the table as a win.

**Only use auto-book for tables you will really use.** A no-show costs a small restaurant real money and takes the table from someone else.

## Configuration

Copy `.env.example` to `.env`. Every value is optional.

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `4310` | Dashboard port |
| `HOST` | `127.0.0.1` | Listen address. Only change it together with `SEATED_PASSWORD`. |
| `SEATED_DB` | `data/seated.db` | SQLite file with your watches and settings |
| `POLL_SECONDS` | `120` | Base time between reads of one restaurant. Seated adjusts it per restaurant (see above). The minimum is 60. |
| `HORIZON_DAYS` | `14` | How far ahead an open-ended watch looks |
| `AUTOBOOK` | `false` | Master switch for auto-book |
| `AUTOBOOK_MAX_DEPOSIT` | `0` | Highest Tebi deposit auto-book may agree to, in euros for the whole party. You pay it from the push. `0` = never |
| `SEATED_PASSWORD` | empty | Turns on basic auth (user `seated`) |
| `QUIET_HOURS` | `00:00-08:00` | No table pushes in this window (Amsterdam time). A table that opens at night is pushed at the end of it, if it is still open. `off` turns it off. |
| `HEALTHCHECK_URL` | empty | A URL that Seated calls after each check, for example from [healthchecks.io](https://healthchecks.io). If the calls stop, that service alerts you. |
| `MAP_CENSUS_MINUTES` | `15` | Minutes between census passes for the public map (at least 10). `0` turns the census off. |
| `BLOB_READ_WRITE_TOKEN` | empty | A Vercel Blob token. Set, each census puts the map's `data.json` in that store for the hosted map. |
| `MAP_EXPORT_DIR` | empty | Also write the map's `data.json` here after each census and every 5 minutes, for a static host |
| `VITE_MAP_CONTACT` | empty | Build time: the address restaurants mail to come off the public map |

## Hosting

Seated is one Node process and one SQLite file. A small VPS, a Raspberry Pi, or a container platform with a persistent volume all work.

With Docker Compose ([docker-compose.yml](docker-compose.yml)):

```bash
SEATED_PASSWORD=change-me docker compose up -d
```

Or with plain Docker ([Dockerfile](Dockerfile)):

```bash
docker build -t seated .
docker run -d --restart unless-stopped -p 4310:4310 -v seated-data:/app/var -e SEATED_PASSWORD=change-me seated
```

Set `SEATED_PASSWORD` whenever the dashboard is reachable from outside your own computer.

`GET /api/health` answers `200` while Seated checks on time, and `503` when the last check is more than 6 minutes old or a check hangs. It needs no password, so uptime monitors and Docker can use it. The Docker image has a `HEALTHCHECK` on it.

## Public map

Seated also serves a public map at `/map`: a pixel drawing of Amsterdam with every readable restaurant on it. Pick a day and each restaurant's sign shows whether it has a table for two: free, full, closed, not bookable yet, or unknown. Click a restaurant for its room, its free times, a link to its own booking page and a nine-week calendar.

- **What it shows.** Only what each booking page shows to any guest. Every 15 minutes (`MAP_CENSUS_MINUTES`) one census reads each Amsterdam calendar once, for two people and nine weeks ahead, plus free times: the next three days on every pass, every later open day in turns (8 per restaurant per pass, each within about 2 hours; times over 3 hours old are not shown). Where a watch of yours already reads a restaurant for two, the map uses that fresher read. No guest details, watches or bookings are in `data.json`; a test checks this.
- **"Not bookable yet".** A calendar that is open up to some day, and empty after it, has not opened that far yet. The map shows the expected opening date: the day minus the restaurant's booking window.
- **Opting out.** `data/map-optout.json` lists restaurants that are never read for the map nor shown on it. Set `VITE_MAP_CONTACT` so restaurants can ask.
- **Hosting it on its own.** `npm run build` writes the map to `dist/map`. It is a static site that needs one `data.json` next to it: `npm run map:export` writes one from your database, `scripts/map-census.ts` runs a census first, and `MAP_EXPORT_DIR` keeps one up to date. To host it on Vercel, set `BLOB_READ_WRITE_TOKEN` so each census uploads `data.json` to a Blob store, point the `/data.json` rewrite in `deploy/map/vercel.json` at it, and deploy with `scripts/map-deploy.sh --prod`.
- **Your taste, your character, your lists.** A first visit asks two questions and names your profile (Tasting Menu Chaser, Natural Wine Wanderer, Hot Table Hunter, Date Night Planner, Big Table Host or Neighbourhood Regular) with five picks, free tables first. Make a pixel character to keep lists of restaurants; share a list in Community or by its link. There is no email or password: the character's key opens it on another device, so keep it. The places you list pull your profile toward them. The backend is a small Supabase project: `supabase/schema.sql` is all of it, and `npm run demo` runs the same SQL locally in PGlite. To host your own, create a Supabase project, apply the schema with `scripts/api-schema.ts`, and put its REST URL and publishable key in `deploy/map/api.json`.
- **The city.** The city is drawn by [sezlab](https://sezlab.dev/amsterdam) and used with his permission. `scripts/map-sez-sync.ts` copies his images (they are not in this repository) and writes `src/map/public/sez/manifest.json`. `scripts/map-places.ts` places each restaurant from its address and reads its roof height from 3DBAG. Signs and rooms are drawn in code (`src/map/render.ts`, `room.ts`). Noord is drawn by Seated in the same style, from 3DBAG, PDOK and OpenStreetMap.

City art © [sezlab](https://sezlab.dev/amsterdam), used with permission ([sponsor him](https://github.com/sponsors/sezkus)); it is made from OpenStreetMap, 3DBAG and the PDOK aerial photo. Map data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors, under the Open Database License. Building heights from [3DBAG](https://3dbag.nl/) (TU Delft 3D geoinformation group and 3DGI, CC BY 4.0). Addresses are looked up with [PDOK](https://www.pdok.nl/) and Nominatim.

## How it works

```
src/server/
  main.ts          starts the server and the check loop (wakes every ~15 s, reads restaurants that are due)
  radar.ts         one check: read slots, track open tables, alert or auto-book
  match.ts         which dates and slots fit a watch (pure functions)
  db.ts            SQLite (Node's built-in node:sqlite), schema made on start
  api.ts           JSON API for the dashboard, the live board and the health check
  notify.ts        ntfy alerts
  census.ts        the public map's calendar reads (one per restaurant every few hours)
  mapData.ts       builds the map's data.json (day codes, free times, booking links)
  platforms/
    index.ts       the list of booking systems
    formitable.ts  read (month calendar first), refuse calendars that moved to Zenchef, link, book
    zenchef.ts     read (summary first), link
    sevenrooms.ts  read (3-day ranges), link
    tebi.ts        read (month calendar first), refresh rotating ids, link
    guestplan.ts   read (day list first), link
    demo.ts        fake platform for demo mode and tests
src/shared/        code that the server and the dashboard share
src/web/           React dashboard (Vite + Tailwind)
src/map/           public map: world grid, software pixel painter, chunk workers, React panels
src/cli.ts         npm run peek
scripts/
  detect.ts            find which booking system a restaurant website uses
  migrate-zenchef.ts   move restaurants that left Formitable for Zenchef
  watchdog.mjs         restart Seated when it stops checking (Windows task)
  map-sez-sync.ts      copy sezlab's city art for the map (with his permission; not committed)
  map-places.ts        place restaurants on the map from their addresses
  map-census.ts        run one census now and write data.json
  map-export.ts        write data.json from a database
data/restaurants.json  curated restaurant list
```

Each read first asks the platform's calendar which days can have a table, then reads only those days. It reads every (restaurant, date, party size) once, however many watches share it. Seated keeps a record of every open table it sees and when it disappears. That gives the feed, which shows how fast tables go.

## Be a good guest

Seated reads the same public availability that a restaurant's booking page shows. Keep it that way:

- Do not lower `POLL_SECONDS` below 60. Seated will not read one restaurant more often than once a minute anyway.
- Do not run many copies against the same restaurants.
- Never work around a captcha, a bot check or a firewall. If a booking system blocks Seated, leave that restaurant out.
- Read the terms of each booking system before you rely on it. You are responsible for how you use Seated.
- Never use Seated to hold tables you do not plan to use, or to resell them.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Useful next pieces:

- Readers for **TableCheck** and **TheFork**.
- Platform ids for the hot restaurants Seated cannot read yet: Bolenius, Ciel Bleu, Daalder, Gartine, Hatsune, Motief, Roef, Satkara, Tsunarié and Wils. Tacite blocks automated reads; leave it out.
- Restaurant lists for other cities.

## License

[MIT](LICENSE)
