# 🎤 Karaoke Twitch — synced lyrics in OBS via chat commands

> 🇬🇧 English · 🇪🇸 [Español](README.md)

[![Node.js >=20](https://img.shields.io/badge/Node.js-%3E%3D20-339933)](https://nodejs.org)
[![Vitest](https://img.shields.io/badge/Vitest-5-729517)](https://vitest.dev)
[![Repositorio](https://img.shields.io/badge/GitHub-JorgeMantinan%2Ftwitch--karaoke-181717)](https://github.com/JorgeMantinan/twitch-karaoke)

Live karaoke for Twitch: people type `!cancion1` in chat and the song plays on
screen with karaoke-style lyrics (word by word) on the OBS overlay.

- **Runs on your PC** (the moderator); the streamer just pastes a URL into OBS.
- **No Nightbot/StreamElements**: your own bot with tmi.js in **read-only anonymous
  mode** (no OAuth or streamer privileges needed).
- **Suno songs**: paste the link and the server scrapes the lyrics, decrypts the
  audio (Suno's "mango" AES scheme), converts it to MP3 and syncs the lyrics with
  **local Whisper** (free, no paid APIs).

## Requirements

- Node.js 20+ (you have 24)
- Windows (tested); OBS Studio on the streamer's PC (or on yours to test)
- `cloudflared` for remote access (optional): `winget install --id Cloudflare.cloudflared`

## Getting started

```powershell
cd karaoke
.\iniciar_karaoke.bat
```

First time: create `.env` (from `.env.example`) and generate the tokens:

```powershell
node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"
```

Console on startup:

```
Panel:   http://localhost:7777/panel?token=TU_ADMIN_TOKEN
Overlay: http://localhost:7777/overlay?t=TU_OVERLAY_TOKEN
```

1. Open the **Panel** in your browser.
2. **Add Suno song**: paste the link → Import → **Sync** (the first time Whisper
   downloads the model, ~250 MB, after that it runs offline).
3. The panel shows the **URL for the streamer's OBS** (the public tunnel one if
   cloudflared is installed, otherwise the local one).

## Set up your own karaoke (other streamers, another channel)

This repository is **just the code**: it ships no songs, tokens or configuration for
any channel. To run it for your own streamers:

1. **Clone and start**: `git clone …`, `npm install` and copy `.env.example` to `.env`
   (or run `iniciar_karaoke.bat`, which does it itself the first time).
2. **Generate your tokens** (never use anyone else's; there are two):
   `node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"` — one
   for the **Panel** (`ADMIN_TOKEN`) and another for **OBS** (`OVERLAY_TOKEN`).
3. **Your Twitch channel**: in `.env`, `TWITCH_CHANNEL=tu_canal` — or several at once
   with `TWITCH_CHANNELS=canal1,canal2`.
4. **Your catalog**: `songs/` starts empty; import your songs from the panel
   (Suno links, your own MP3s or YouTube).
5. **Public tunnel** (optional, so the streamer's OBS isn't on your LAN):
   `winget install --id Cloudflare.cloudflared` — the server talks to Cloudflare
   through your account; no Cloudflare account or configuration needed (outgoing
   anonymous Quick Tunnel).
6. **Bot that replies in chat** (optional): create your own Twitch credential
   (scopes `chat:edit chat:read`) and fill in `BOT_USERNAME`/`BOT_OAUTH`. Without
   them the bot only **reads** chat anonymously and the commands work the same.
7. **Each streamer's OBS**: Browser Source → their channel's overlay URL
   (`…/overlay?t=TOKEN&ch=su_canal`), 1920×1080, «Control audio via OBS».
8. **Fixed URL** (optional, see below): your own backend with a shared
   `KARAOKE_PUBLISH_SECRET` — so the streamer pastes the URL only once.

None of this depends on third parties: each installation uses its own songs, tokens,
channel and tunnel.

## Test the sync (preview)

1. Start the server and open the **Panel** (link with `?token=` from the console —
   it's remembered in that browser; after that `http://localhost:7777/panel` is enough).
2. At the very top there's an **overlay preview** (the same one OBS will show).
   Click inside the frame the first time to enable audio (browser autoplay policy;
   not needed in OBS).
3. In **Catalog** press **▶** on a song → it plays in the preview.
4. If the lyrics are ahead/behind: **Lyric adjustment ±0.1s** — applied live.
   You can also check it with the overlay link in another tab.

## OBS setup (the only thing the streamer does)

1. OBS → **Sources** → **+** → **Browser Source**
2. Paste the panel URL (the long one, with the token)
3. Width **1920**, Height **1080**, FPS 30
4. Check **«Control audio via OBS»** (so the song goes into the mixer and you can
   raise it to whatever volume you want)
5. In the mixer's *Advanced Audio Properties* you can monitor it on your headphones

After that nothing else is needed: `!skip` and `!stop` can be typed by anyone in chat.

## Multiple streamers (single instance)

In `.env`: `TWITCH_CHANNELS=ceo_dos,otro_streamer` (or leave it with `TWITCH_CHANNEL`
for just one). Each channel has its **own queue, votes, history, state, song catalog
and overlay**. The panel has a **channel selector** in the header: switching it shows
that streamer's catalog, queue and history, and imports go to their catalog. URLs
carry `&ch=canal`:

- Each streamer's overlay: `.../overlay?t=TOKEN&ch=otro_streamer`
- The bot joins all channels at once; `!cancion` in A's chat only touches A's queue.
- Songs live in `songs/<canal>/`; the old root catalog migrates automatically on the
  first startup.
- **Copy songs between channels**: panel → *Copy songs from another channel* —
  pick the source channel, check the songs and they're copied to the current one
  (audio, synced lyrics and cover included) without re-importing from Suno.

### Behavior on close/reopen

- If the server crashes with a song "playing", **on startup it does NOT resume
  mid-song**: the ghost song is cleaned up and **the queue is preserved**.
- MP3/YouTube songs store their real duration (ffmpeg) on import; if any is missing
  it, it's measured automatically the first time it plays.
- The panel preview starts muted and mutes itself when collapsed.

## Chat commands

The names are **editable in the panel** (Settings → Commands) — defaults:

| Command | Who | What it does |
|---|---|---|
| `!cancion1` / `!cancion humilde` | anyone | Requests by number or searches by name (30 s cooldown per user) |
| `!votar` | anyone | Votes to skip the current song (configurable threshold, default 5) |
| `!cola` | anyone | The queue is shown on the overlay and the bot replies with it |
| `!canciones` | anyone | Lists the catalog (the bot replies if there are few) |
| `!skip` | mods and streamer | Skips the current song |
| `!stop` | streamer only | Stops everything and clears the queue |

**Queue limits**: by default 1 queued song per regular user; subs/VIPs **no limit**
(they can request as many as they want). All adjustable in the panel → *Settings*.

## Panel controls

Mute (lyrics continue, no audio) · Pause/Resume · ↻ Restart · Skip · Stop ·
reorderable queue (↑↓✕) · lyric adjustment ±0.1 s · **Settings** (limits, vote
threshold, lyric color/size/height — applied live to the overlay).

**One-click import + sync**: paste the Suno link (or a **playlist** link, or several
links at once in the big box), the auto-sync checkbox comes enabled and the panel
shows elapsed time (the 1st time Whisper downloads its model, ~250 MB, and takes a
couple of minutes). Suno covers download themselves.

### Optional features (panel → Features)

All switchable with one click: chat notice «🎤 @user te toca», «Up next» widget on
the overlay, cover art on the overlay, a **`/watch` page** so viewers can see the
lyrics on their phone (the link is in the panel), and panel keyboard shortcuts
(space=pause, S=skip, R=restart, M=mute).

### Panel tools

- **Lyric editor**: if a line is out of sync, nudge ±0.1 s line by line and save.
  If a song **has no lyrics** (e.g. MP3/YouTube imported without pasting them), you
  can paste the raw lyrics here and then sync from the catalog.
- **Per-song alias**: each catalog row has an «alias» field (e.g. `ceo`);
  once saved, people request the song with `!cancion ceo` (exact match, no need
  to depend on the title).
- **Repair**: if a Suno lyric got corrupted (e.g. the panel was closed mid-sync),
  the **🔧 Repair** button re-downloads the lyrics from Suno and re-syncs.
  **🗑** deletes the song from the catalog (folder included).
- **History and stats**: recently played, top requesters, how many today.
- **System status**: uptime, disk, recent errors — to diagnose in 10 seconds.
- **Backup**: downloads a zip with catalog + lyrics + covers (no audio) to migrate.
- **Your own songs**: upload an **MP3** or paste a **YouTube link** — all
  bundled: `tools/yt-dlp.exe` with **node as the JS runtime** and **ffmpeg/ffprobe**
  from the npm dependencies (nothing to install). If you paste the lyrics they align
  like Suno's; **if you don't, the AI (local Whisper) transcribes them from the
  audio itself** with the «Transcribe» button (or automatically on import with
  auto-sync enabled). Automatic transcription is good on clear vocals and approximate
  on fast choruses — it can be reviewed/adjusted in the lyric editor.

### Fixed URL for the streamer (optional)

The quick tunnel changes its URL on restart. If you want the streamer to paste the
URL **only once in their life**: configure in `.env` `KARAOKE_PUBLISH_URL` and
`KARAOKE_PUBLISH_SECRET` pointing to **your** backend (for example your own instance
of [manti-twitch-backend](https://github.com/JorgeMantinan/manti-twitch-backend), whose
`/api/public/karaoke` route is built for this) and define the same
`KARAOKE_PUBLISH_SECRET` variable there. Then the overlay URL will be fixed:
`https://tu-backend/karaoke/overlay?t=...` — that server redirects to the current
tunnel. Without that, you copy the tunnel URL on every stream.

### Bot replies (identity)

With `BOT_USERNAME`/`BOT_OAUTH` filled in `.env`, the bot **writes in chat**
(announcing songs, queue, errors). The token from the `manti_tiri_ri_ti` project in
`manti-twitch-backend` was reused. Without those variables, the bot only reads
commands anonymously (also works). Anti-spam: max. 1 message/2 s.

## Structure

```
karaoke/
├── iniciar_karaoke.bat      launcher
├── .env                     tokens and configuration (do not commit)
├── .env.example             variables template (copy to .env)
├── AGENTS.md                maintenance notes and critical points
├── src/
│   ├── server.js            Express + Socket.IO + chat server
│   ├── config.js            environment
│   ├── warnings.js          filters the DEP0040 punycode warning (tmi.js)
│   ├── tunnel.js            Cloudflare Quick Tunnel (public URL)
│   ├── chat/tmiClient.js    anonymous chat + command parsing
│   ├── karaoke/             catalog, queue, player state
│   ├── sockets/             play/skip/stop/state events
│   ├── routes/api.js        panel API (ADMIN_TOKEN)
│   ├── suno/scraper.js      Suno page → lyrics + audio URL + metadata
│   ├── suno/decrypt.js      AES audio decryption (mango scheme)
│   ├── media/converter.js   ffmpeg: m4a→mp3, 16 kHz wav for Whisper
│   ├── sync/whisper.js      transcription with per-word timestamps
│   ├── sync/aligner.js      aligns Suno lyrics ↔ transcript → Enhanced LRC
│   ├── sync/lrc.js          parse/generate LRC with words
│   └── cli/                 import-suno.js, sync.js
├── public/
│   ├── overlay.html         THIS goes in OBS (transparent background)
│   ├── panel.html           YOUR control panel
│   ├── watch.html           lyrics for viewers (mobile, no audio)
│   └── js/ css/
├── state/                   per-channel state + e2e.mjs and test scripts
├── tools/                   yt-dlp.exe and cloudflared.exe
├── songs/                   catalog + MP3 + LRC (local, do not commit)
└── tests/                   vitest (4 suites, 45 tests)
```

## Development commands

| Action | Command |
|---|---|
| Start | `npm start` |
| Development with auto-reload | `npm run dev` (`node --watch src/server.js`) |
| Tests | `npm test` (`vitest run`) · `npm run test:watch` |
| Import songs from Suno | `node src/cli/import-suno.js <url-suno> [...urls]` |
| Sync lyrics | `node src/cli/sync.js <n>` (or `--all` / `npm run sync`) |
| Manual E2E (socket + API) | server running + `node state/e2e.mjs` |

## Tests

```powershell
npm test
```

**45 tests in 4 Vitest suites** (`lrc`, `queue`, `votes` and
`chat-aligner`). The end-to-end socket/API flow is manual:
`node state/e2e.mjs` with the server running.

## How the sync works

- The overlay plays the MP3 and the lyrics come from **`audio.currentTime`** (same
  clock) → zero drift, no clock protocols.
- The LRC is *Enhanced* (timestamp per word) → word-by-word karaoke highlighting.
- If OBS reloads the source, the overlay reconnects and the server sends it the
  current song with the seconds already elapsed (resumes at the exact point).
- If the lyrics are ahead/behind: panel → *Lyric adjustment* (±0.1 s).

## Storage

20-50 songs ≈ 200-400 MB on disk (MP3 256k). All local in `songs/`.

## Security

- Two tokens: `ADMIN_TOKEN` (panel/API) and `OVERLAY_TOKEN` (OBS/audio). The streamer
  only sees the overlay one.
- The server listens on `127.0.0.1` only; the Cloudflare tunnel is outgoing (you
  don't open ports on the router).
- No directory listing; `/audio/*` and `/overlay` require a token.

## Known limitations

- Private Suno links depend on the `?sh=` staying valid.
- The Quick Tunnel changes its URL on restart (copy it again from the panel).
- tmi.js in anonymous mode (without `BOT_USERNAME`/`BOT_OAUTH`) only **reads** chat;
  for the bot to write you must fill in those credentials in `.env`
  (see *Bot replies*).
