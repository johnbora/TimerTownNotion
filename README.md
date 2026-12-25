# Watch Town (retired version)

> **This repository is retired.** Watch Town now lives in one place:
>
> - **Code:** [johnbora/watch-town](https://github.com/johnbora/watch-town) — all seven themes (Pearl, Christmas, Halloween, Sakura, Fontaine, Stardew, Jaina Stormwind), the cloud memory from this repository, and the new lighting.
> - **Site:** https://watch.xhonibora.com (also https://watch-town.vercel.app). The Vercel project `watch-town` builds only from johnbora/watch-town now.
>
> The cloud memory is the same one, so a browser that held days on the old GitHub Pages address can still connect and upload them. Nothing new is built from here; you can archive this repository on GitHub (Settings → Archive).


A 3D watch-time ledger. Log the long videos you're working through (lectures, courses), deduct sections as you watch, and a small night-time street shows how far you've come:

- **Street lamps light up one by one** as you near the end of a video (or the whole day, in Day mode).
- The **theater marquee** shows the time left. The **parapet clock** keeps real local time (with AM/PM), and a gold arc around its rim fills with your progress.
- **Bartholomew**, a monocled gentleman, walks down the sidewalk to your place in the video.
- Finishing a video opens the doors and brings out his friends; finishing the day adds fireworks and lights every window.

It continues the 2D "Marquee Watch Ledger" widget and uses the same data, so both read the same ledger.

## Run it

```bash
npm install
npm run dev      # http://localhost:5173
npm run build    # static site in dist/
npm run preview  # serve dist/ locally
```

Vite, vanilla JavaScript, [three.js](https://threejs.org) and [GSAP](https://gsap.com), plus one small Vercel Function (`api/memory.js`) for cloud memory. Fonts (EB Garamond, Pinyon Script) come from Google Fonts, and every texture is drawn on a canvas at runtime.

## Where it runs

**https://watch.xhonibora.com**, a Vercel project connected to this repository: every push to the production branch redeploys it. `vercel.json` pins the build (Vite → `dist/`), and `api/memory.js` is deployed as a Vercel Function next to it.

The subdomain needs one DNS record at the registrar (Squarespace): `watch` CNAME to the target Vercel shows for the domain. The rest of xhonibora.com (the personal site and email) is untouched.

The old GitHub Pages address (`johnbora.github.io/TimerTownNotion/`) is retired. `.github/workflows/deploy-pages.yml` now runs only by hand, to bring that address back once if a browser there still holds ledger data to upload (see *Cloud memory*).

In Notion, type `/embed` and paste the deployed URL. Drag the embed's corner to make it tall enough (about 700 px is comfortable). Below 760 px wide the panel becomes a bottom sheet you can drag between peek, half and full.

Inside an embed, some browsers block storage or downloads:

- If `localStorage` is blocked, the ledger still works for the session, but nothing is saved.
- If the screenshot download is blocked, the picture is shown on screen so you can save it by hand.
- If the native date picker is refused, a plain date field appears instead.

## Cloud memory

Every date of the ledger is also kept in **cloud memory**, so phone, desktop and the Notion embed show the same ledger, and nothing is lost if the address or browser changes.

- **Set up once:** at the bottom of the Ledger tab, *Cloud memory* → choose a passphrase (8+ characters). On every other device, enter the same passphrase. It is remembered on that device until you press *Forget on this device*.
- **One record per date:** each date is saved as its own record (`watch-town/days/YYYY-MM-DD.json`) in a **private** Vercel Blob store, readable only by the function with the store's token. The passphrase is stored only as a salted scrypt hash.
- **How changes move:** an edit is saved about a second later. The memory is pulled when you connect, when you come back to the tab, and every two minutes. For each date the newer copy wins. A date a device held *before* it ever connected is merged with the memory by video, never dropped. Example videos are never uploaded. While offline, changes wait and are sent when the network returns.
- **First device claims it:** the first passphrase set becomes the memory's passphrase. To start over, delete `watch-town/auth.json` in the Blob store (Vercel → Storage); the dates stay.
- **Rescuing data from the old address:** turn GitHub Pages back on (Settings → Pages → Source: GitHub Actions), run *Deploy to GitHub Pages* from the Actions tab, open the old link in the browser that holds the data, and connect it to cloud memory. Its dates upload and merge. Then turn Pages off again.

API (`?op=` on `/api/memory`): `status`, `claim`, `check`, `days` (all dates) and `day&date=YYYY-MM-DD` (save one date). Auth is `Authorization: Bearer <base64 passphrase>`. Tests: `npm test`.

## Data

The ledger is stored in `localStorage` under **`watch-time-budget-v3`**, in the same format as the 2D widget:

```json
{
  "days": {
    "2026-10-10": {
      "example": true,
      "videos": [
        { "id": "lq3k9a1x", "title": "Module 3 lecture", "total": 7200,
          "entries": [ { "sec": 900, "note": "Intro and course overview" } ] }
      ]
    }
  },
  "sel": { "2026-10-10": "lq3k9a1x" }
}
```

All times are whole seconds. Date keys are local `YYYY-MM-DD`, and `sel` maps each date to its selected video. On first run, today is seeded with three example videos marked `example: true`. Any real edit removes the flag.

Environment settings (time of night, fog, lamps, weather and so on) are kept separately under `watch-town-settings-v1`.

## Layout

```
index.html, styles.css
api/memory.js            Vercel Function: cloud memory endpoint
server/memory.js         cloud memory logic (passphrase, per-date records, newest wins)
server/blobStorage.js    private Vercel Blob storage adapter
src/main.js              boot: store, scene, panel, wiring
src/state/store.js       data model, persistence, change events
src/state/settings.js    environment settings + persistence
src/state/sync.js        cloud memory client: push, pull, merge per date
src/scene/renderer.js    renderer, bloom composer, resize, loop (pauses when hidden)
src/scene/town.js        ground, sidewalk, buildings, the picture house, windows
src/scene/lineStyle.js   cream outlines (hairline or LineMaterial), flat fills, merging
src/scene/lamps.js       ten street lamps and the progress → light logic
src/scene/marquee.js     marquee face texture, chasing bulbs, parapet clock
src/scene/characters.js  Bartholomew and friends as billboard sprites
src/scene/weather.js     sky, moon, stars, fog, rain / snow / leaves
src/scene/celebrate.js   video + day sequences, confetti, fireworks
src/scene/camera.js      presets, follow cam, auto-orbit
src/ui/panel.js          side panel: ledger + environment controls
src/ui/format.js         clock(), words(), dates
```

## Accessibility

- The panel works with the keyboard alone.
- Sliders announce their values.
- A live region reads out the time left after each deduction.
- The canvas carries a text description of the scene.
- With `prefers-reduced-motion`, lamps and characters change state without animating, auto-orbit stays off, and confetti and fireworks become a still glow.
- Without WebGL, the street is replaced by a styled message and the full ledger keeps working.
