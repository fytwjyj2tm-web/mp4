# MP4 Source API, version 1

This is the contract between the MP4 Home app and a video site you run yourself.
Build your site so it serves these JSON files, paste the site's address into
**Sources → Add source** in the app, and your films show up on the home screen,
play in the app, and can be saved for offline viewing.

The whole API is plain JSON over HTTPS. Every endpoint can be a **static file**,
so a site made of HTML pages plus a few `.json` files on any host (GitHub Pages,
Netlify, Cloudflare Pages, S3, your own server) already works. A real backend
is only needed if you want login tokens or signed video links.

The app only ever talks to the endpoints described here. It does not read your
HTML pages.

---

## 1. Quick checklist for your site

1. Serve `mp4source.json` at the root of the site (the manifest).
2. Serve a catalog JSON file listing your titles.
3. Serve one details JSON file per title, with its video links.
4. Host your videos as **MP4 (H.264/AAC)** or **HLS (`.m3u8`)**.
5. Use **HTTPS** and send a CORS header (section 7).

The mock server in `mock-source/` implements all of this. Run it, then open the
URLs below in a browser to see working examples.

---

## 2. How the app finds your site

You paste any of these into the app:

| You paste | The app loads |
|---|---|
| `https://films.example.com` | `https://films.example.com/mp4source.json` |
| `https://films.example.com/some/path/` | `https://films.example.com/some/path/mp4source.json` |
| `https://films.example.com/api/manifest.json` | that exact file (any URL ending in `.json`) |

**Relative links.** Every URL inside a JSON document may be relative. The app
resolves it against the URL of the document it appears in, exactly like a link
in a web page. So `"catalog": "catalog.json"` inside
`https://films.example.com/mp4source.json` means
`https://films.example.com/catalog.json`.

---

## 3. Manifest: `mp4source.json`

```json
{
  "mp4source": 1,
  "name": "Corb Films",
  "description": "Everything I've cut in iMovie.",
  "logo": "logo.png",
  "accent": "#e50914",
  "catalog": "catalog.json",
  "search": "search.json?q={query}",
  "auth": {
    "type": "token",
    "hint": "Find your token on films.example.com/account"
  }
}
```

| Field | Required | Meaning |
|---|---|---|
| `mp4source` | yes | API version. Must be `1`. |
| `name` | yes | Shown as the source's name and row title. |
| `catalog` | yes | URL of the catalog (section 4). |
| `description` | no | One line shown under the name in Sources. |
| `logo` | no | Square image, at least 128×128. |
| `accent` | no | Hex colour used for the source's badge. |
| `search` | no | URL template. `{query}` is replaced by the URL-encoded search text. Returns the same shape as a catalog. Leave it out and the app searches the catalog it already has. |
| `auth` | no | `{"type": "none"}` (default) or `{"type": "token", "hint": "..."}`. See section 6. |

---

## 4. Catalog

```json
{
  "updated": "2026-12-20T12:00:00Z",
  "rows": [
    { "title": "New this month", "items": ["backyard-odyssey", "lake-days"] }
  ],
  "items": [
    {
      "id": "backyard-odyssey",
      "type": "movie",
      "title": "Backyard Odyssey",
      "year": 2025,
      "poster": "posters/backyard-odyssey.jpg",
      "backdrop": "backdrops/backyard-odyssey.jpg",
      "overview": "Two kids, one tent, and a very long night.",
      "genres": ["Adventure", "Comedy"],
      "runtime": 94,
      "details": "titles/backyard-odyssey.json"
    }
  ],
  "next": "catalog-page-2.json"
}
```

| Field | Required | Meaning |
|---|---|---|
| `items` | yes | Array of title summaries. |
| `items[].id` | yes | Stable unique id within your site. Letters, digits, `-`, `_`. Never reuse an id for a different film: watch progress and ratings are keyed on it. |
| `items[].type` | yes | `"movie"` or `"series"`. |
| `items[].title` | yes | Display title. |
| `items[].details` | yes | URL of the title details (section 5). |
| `items[].year` | no | Release year (number). |
| `items[].poster` | no | Portrait image, 2:3, around 500×750. If missing, the app draws a text poster. |
| `items[].backdrop` | no | Landscape image, 16:9, around 1280×720. |
| `items[].overview`, `genres`, `runtime` | no | Same meaning as in section 5. `runtime` is minutes. |
| `rows` | no | Curated rows shown on the source's page, each a title plus a list of item ids. |
| `updated` | no | ISO 8601 timestamp. Lets you see when the app last saw a change. |
| `next` | no | URL of the next page, for very large catalogs. The app follows up to 50 pages. |

---

## 5. Title details

One JSON document per title, at the URL given by `items[].details`.

### Movie

```json
{
  "id": "backyard-odyssey",
  "type": "movie",
  "title": "Backyard Odyssey",
  "year": 2025,
  "overview": "Two kids, one tent, and a very long night.",
  "poster": "../posters/backyard-odyssey.jpg",
  "backdrop": "../backdrops/backyard-odyssey.jpg",
  "runtime": 94,
  "contentRating": "PG",
  "genres": ["Adventure", "Comedy"],
  "cast": ["Sam Rivera", "Jo Park"],
  "directors": ["Corb"],
  "keywords": ["camping", "summer", "friendship"],
  "tmdbId": null,
  "streams": [
    { "url": "../media/backyard-odyssey-1080.mp4", "type": "mp4", "quality": "1080p" },
    { "url": "../media/backyard-odyssey/master.m3u8", "type": "hls", "quality": "auto" }
  ],
  "subtitles": [
    { "url": "../subs/backyard-odyssey.en.vtt", "lang": "en", "label": "English" }
  ],
  "download": { "url": "../media/backyard-odyssey-720.mp4", "size": 412000000 }
}
```

### Series

A series has `seasons` instead of `streams`. Each episode carries its own
`streams`, `subtitles` and optional `download`.

```json
{
  "id": "summer-vlogs",
  "type": "series",
  "title": "Summer Vlogs",
  "year": 2026,
  "genres": ["Documentary"],
  "seasons": [
    {
      "number": 1,
      "title": "Season 1",
      "episodes": [
        {
          "id": "summer-vlogs-s1e1",
          "number": 1,
          "title": "Day One",
          "overview": "We arrive.",
          "runtime": 12,
          "still": "../stills/s1e1.jpg",
          "streams": [{ "url": "../media/s1e1.mp4", "type": "mp4", "quality": "720p" }]
        }
      ]
    }
  ]
}
```

### Fields

| Field | Required | Meaning |
|---|---|---|
| `id`, `type`, `title` | yes | Same as the catalog entry. |
| `streams` | yes for movies | At least one playable stream (see below). |
| `seasons` | yes for series | Array of `{number, title?, episodes[]}`. |
| `episodes[].id` | yes | Unique across your whole site, not just the series. |
| `genres` | no | Plain words. Used by recommendations, so be consistent (`"Comedy"`, not sometimes `"Comedies"`). |
| `cast`, `directors` | no | Arrays of names. Used by recommendations. |
| `keywords` | no | Arrays of short tags. Used by recommendations. |
| `tmdbId` | no | If your film is also on TMDB, its id. Lets the app pull extra metadata. |
| `contentRating` | no | Free text, for example `"PG-13"`. |
| `subtitles` | no | WebVTT (`.vtt`) files only. `lang` is a BCP 47 code. |
| `download` | no | A single MP4 file the app may save for offline playback. If missing, the app uses the first `mp4` stream. HLS cannot be saved offline. |

### Streams

| Field | Required | Meaning |
|---|---|---|
| `url` | yes | Video URL. |
| `type` | yes | `"mp4"` or `"hls"`. |
| `quality` | no | Label shown in the player, for example `"1080p"`. |

The app tries streams in the order you list them and plays the first one the
device supports. iPhone plays both MP4 and HLS. Desktop Chrome and Firefox
reliably play MP4, so **list at least one MP4** for the widest support.

**Video format.** iMovie's "Export File" with H.264 produces MP4/MOV files that
work. Prefer `.mp4` with H.264 video and AAC audio. Put the `moov` atom at the
start of the file (`ffmpeg -i in.mov -c copy -movflags +faststart out.mp4`) so
playback starts before the whole file loads. Your server must support HTTP
`Range` requests for MP4 (every normal static host does).

---

## 6. Authentication (optional)

Leave `auth` out of the manifest for a public site.

With `"auth": {"type": "token"}`, the app asks for a token when you add the
source and sends it on **every JSON request** as:

```
Authorization: Bearer <token>
```

Rules for your server:

- Return `401` on a missing or wrong token. The app then asks for the token again.
- A `<video>` element cannot send headers, so the video URLs you put in
  `streams`, `subtitles` and `download` must work **without** the header.
  Two easy options:
  - Put a short-lived signature in the URL you return, for example
    `media/film.mp4?exp=1766300000&sig=abc123`, and check it when serving the file.
  - Or keep the videos public but unguessable (long random file names).
- Never put the token itself in a video URL.

The token is stored only on the device, in the app's local storage.

---

## 7. CORS and HTTPS

The app runs on a different domain from your site, so your site must allow it.

On every JSON response (and on `OPTIONS` preflight requests when using a token):

```
Access-Control-Allow-Origin: *
Access-Control-Allow-Headers: Authorization
Access-Control-Allow-Methods: GET, OPTIONS
```

For offline downloads the app fetches the MP4 file with JavaScript, so the
`download` URL (or the MP4 stream it falls back to) needs
`Access-Control-Allow-Origin` too. Playback alone does not.

Use HTTPS. An app installed from an `https://` address cannot load `http://`
URLs (browsers block mixed content). `http://localhost` is fine while testing.

---

## 8. Errors

| Situation | What the app shows |
|---|---|
| Manifest not found or not JSON | "That address doesn't look like an MP4 source." |
| `mp4source` is not `1` | "This source needs a newer version of the app." |
| `401` | Asks for the token again. |
| Network error | Keeps the last catalog it saved and marks the source offline. |

Return normal HTTP status codes. An error body is optional; if you send JSON
with a `message` field, the app shows it.

---

## 9. Versioning

This is version 1. Unknown fields are ignored, so you can add your own extra
fields at any time. A future breaking change would use `"mp4source": 2`.
