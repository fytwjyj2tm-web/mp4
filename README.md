# MP4

A personal streaming home page. It's an installable web app (PWA): open it in
Safari on your iPhone and use **Share → Add to Home Screen**, and it runs full
screen like a normal app, including offline.

## What's in it

- **Home:** Continue Watching, Recommended for you, a row per connected source,
  your Library, and shortcut tiles that open your other streaming apps.
- **Library:** add video files you own. They're stored inside the app on the
  device, so they play with no connection. Name files like `Title (2024).mp4`.
- **Sources:** paste the address of a site that follows the
  [MP4 Source API](docs/SOURCE_API.md) and its films show up on Home, play in
  the app, and can be saved offline. This is the slot for your own site.
- **Ratings:** you're asked to rate a film when you finish it (or tap the stars
  on any title).
- **Recommendations:** plain scoring, no AI. See the comment at the top of
  `app/js/recs.js` for the exact formula.
- **History import (Settings):** Trakt (username + free Client ID), Letterboxd
  export CSVs, Netflix viewing-history CSV, or any CSV with title/year/rating/date.
- **TMDB (Settings):** optional free API key. Fills in cast, director, genres
  and keywords, and finds new films to recommend.
- **Backup:** export/restore ratings, history, sources and settings as a file.

Everything is stored on the device (IndexedDB). There's no server and no account.

## Try it on a computer

```
./mock-source/make-media.sh   # once: makes the sample videos (needs ffmpeg)
node dev.js                    # app on :8080, demo source on :8787
```

Open http://localhost:8080, go to **Sources**, paste `localhost:8787`, tap Connect.

## Your own site

Build it to match [docs/SOURCE_API.md](docs/SOURCE_API.md). The mock source in
`mock-source/` is a complete working example. `node mock-source/server.js --export out/`
writes the same API as plain static files, which shows that a site made of JSON
files on any HTTPS host is enough.

## Putting it on your phone

Every push to `main` deploys to GitHub Pages (`.github/workflows/pages.yml`):
the app at the site root and the demo source at `/demo-source/`. Open the Pages
address in Safari on iPhone, then Share → Add to Home Screen. To try the Sources
slot there, paste the Pages address followed by `/demo-source/`.

## Files

```
app/                 the app (no build step, plain HTML/CSS/JS)
  js/app.js          screens and playback
  js/sources.js      Source API client
  js/recs.js         recommendation scoring
  js/importers.js    Trakt / Letterboxd / Netflix / CSV import
  js/tmdb.js         TMDB metadata
docs/SOURCE_API.md   the spec your site implements
mock-source/         demo source server, sample data and media script
dev.js               local preview server
```

## iPhone app (Xcode)

`ios/MP4.xcodeproj` is a small native app that shows the live site full screen
in a web view. It has no copy of the app's code inside it, so every push that
updates the website also updates the iPhone app the next time it opens. No
rebuild is needed.

1. Open `ios/MP4.xcodeproj` in Xcode.
2. Select the **MP4** target, go to **Signing & Capabilities**, and pick your Team
   (a free Apple ID works).
3. Plug in your iPhone, choose it as the run destination, and press Run.
   On the phone, trust the developer under Settings → General → VPN & Device
   Management the first time.

Notes:
- Apps signed with a free Apple ID stop opening after 7 days. Press Run in Xcode
  again to renew. A paid developer account lasts a year.
- Pull down at the top of the app to reload from the website.
- Links to other apps (the Netflix, YouTube and similar tiles) open those apps.
- If your own video site uses a different domain and you want its pages to open
  inside the app, add it to `WKAppBoundDomains` in `ios/MP4/Info.plist` and to
  `appHosts` in `WebViewController.swift`. Loading its catalog and videos needs
  no change.
