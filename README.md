<p align="center">
  <img src="public/logo.png" width="120" height="120" alt="Nuvio Live Sports Logo">
</p>

# 🔴 Nuvio Live Sports Plugin

[![Ko-fi](https://img.shields.io/badge/Support_on_Ko--fi-FF5E5B?logo=kofi&logoColor=white)](https://ko-fi.com/rajodedara)
[![GitHub](https://img.shields.io/badge/GitHub-Repository-181717?logo=github&logoColor=white)](https://github.com/rajhodedara/live-sport-plugin)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](https://opensource.org/licenses/MIT)
[![Version](https://img.shields.io/badge/version-3.0.0-brightgreen.svg)](#)

> ⚠️ **IMPORTANT HOSTING NOTICE:**
> **Do NOT deploy this addon to free/shared PaaS clouds like Render.com, Vercel, or Railway.** Their automated Acceptable Use Policy (AUP) scanners detect web scrapers and media proxying, which will result in **immediate and permanent suspension of your account**.
> 
> **Recommended setup:** Self-host on a spare PC / laptop / Raspberry Pi, or use a cheap unmanaged Linux VPS (e.g., Hetzner, DigitalOcean, Oracle Cloud Free Tier) using Docker or Cloudflare Tunnels (`cloudflared`).

> 🛡️ **OFFICIAL NOTICE ON THIRD-PARTY FORKS & PAID SERVICES:**
> - **100% Free & Open-Source:** This project is, and will always remain, completely free and open-source under the MIT license. **There are NO paid subscriptions, NO device limits, and NO license keys.**
> - **Unauthorized Monetization:** If any third-party fork, website, or instance claims to be this addon while selling "premium access", "license keys", or monthly subscriptions (e.g., via PayPal or crypto), **they are NOT affiliated with, supported by, or endorsed by this project**.
> - **Content Scope:** This addon exclusively indexes public live sports fixtures. The official repository does not distribute or endorse adult content, shock media, or paid pirated IPTV bundles.
> - **Official Support:** The only official repository is [github.com/rajhodedara/live-sport-plugin](https://github.com/rajhodedara/live-sport-plugin). Voluntary community support is solely via [Ko-fi](https://ko-fi.com/rajodedara).

> ☕ **Enjoying Nuvio Live Sports?** Help keep the public instance alive and cover server maintenance!
> - **Credit/Debit/PayPal:** [Support on Ko-fi](https://ko-fi.com/rajodedara)
> - **Ethereum / Polygon (EVM):** `0x619eA99F0D725BEE8e0CFe9552d5F4099d15724c`
> - **Solana (SOL):** `CmuehW4PQn4yyQeXqguEpR3DjXwPPdS9Qqo4W5aWN8UU`
> - **Bitcoin (BTC):** `bc1q9dd4nflxx8ja0vzy2phzsf8h9tr6590txgd07u`

A production-grade live sports streaming add-on for [Nuvio](https://nuvio.tv) and [Stremio](https://www.stremio.com/). It serves as a powerful multi-source aggregator that provides native live sports streams (Football, Basketball, Motorsport, Cricket, and more) inside your client.

---

## 📱 App Preview & Screenshots

<p align="center">
  <img src="docs/screenshots/nuvio-live-soccer.jpg" alt="Live Sports & Soccer Catalog" width="100%">
</p>

| 🏎️ F1 & Baseball Catalogs | ⚡ 1080p Direct Stream Picker | ⚙️ Addon Details & Luffy Logo |
|:---:|:---:|:---:|
| <img src="docs/screenshots/nuvio-sports-catalog.jpg" width="100%" alt="F1 & Baseball Catalogs"> | <img src="docs/screenshots/nuvio-stream-selector.jpg" width="100%" alt="Direct Stream Selector"> | <img src="docs/screenshots/nuvio-addon-details.jpg" width="100%" alt="Addon Details"> |

---

## 🚀 Self-Hosting Guides (Recommended)

### Option 1: Docker / Docker Compose (Easiest for Servers & Raspberry Pi)

Run the addon container in seconds:

```bash
# Clone the repository
git clone https://github.com/rajhodedara/live-sport-plugin.git
cd live-sport-plugin

# Start the container in background
docker compose up -d
```

The addon is now available at `http://localhost:7000` (or `http://YOUR_SERVER_IP:7000`).

---

### Option 2: Local Bun (Same Wi-Fi / Local Network or Cloudflare Tunnel)

1. **Install and run the addon:**
   ```bash
   git clone https://github.com/rajhodedara/live-sport-plugin.git
   cd live-sport-plugin
   bun install --frozen-lockfile
   bun run start
   ```

2. **Access from other Devices on the Same Wi-Fi (Phone, TV, another Laptop):**
   - Find your host computer's local IPv4 address:
     - **Windows:** Open Command Prompt (`cmd`) and type `ipconfig` (look for `IPv4 Address`, e.g., `192.168.1.50`).
     - **Mac / Linux:** Open Terminal and type `ifconfig` or `ip a` (e.g., `192.168.1.50`).
   - On any phone/tablet/laptop connected to the same Wi-Fi, open your browser:
     ```
     http://<YOUR_IPV4_ADDRESS>:7000/configure
     ```
     *(Example: `http://192.168.1.50:7000/configure`)*
   - Configure your settings, copy the link, and paste into Nuvio / Stremio!

3. **(Optional) Expose Outside Home via Cloudflare Tunnel (`cloudflared`):**
   - Download [`cloudflared`](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/).
   - Run a quick tunnel:
     ```bash
     cloudflared tunnel --url http://127.0.0.1:7000
     ```
   - Open `https://your-tunnel-url.trycloudflare.com/configure` and install anywhere outside your home network!

*(Alternative: You can also use [Ngrok](https://ngrok.com) by running `ngrok http 127.0.0.1:7000`).*

---

### Option 3: Linux VPS with PM2 (Production 24/7)

```bash
# Clone and build
git clone https://github.com/rajhodedara/live-sport-plugin.git
cd live-sport-plugin
bun install --frozen-lockfile

# Run under PM2 via bunx (no global install required)
bunx pm2 start src/index.js --name "nuvio-sports" --interpreter bun
bunx pm2 save
bunx pm2 startup
```

---

### Option 4: Nix Flake (Reproducible Build)

The flake builds the addon with [bun2nix](https://github.com/nix-community/bun2nix). Every dependency is pinned by hash in `bun.nix` and `flake.lock`, so the build needs no network and produces the same store path on every machine. The package runs on Bun (`aarch64-darwin`, `x86_64-linux`, `aarch64-linux`).

```bash
# Run without installing
PORT=7000 nix run github:PfisterFactor/live-sport-plugin

# Or build a store path
nix build .#default
./result/bin/live-sport-plugin
```

After you change dependencies, run `bun install`, then regenerate the Nix lock with `bunx bun2nix -o bun.nix` and commit both files.

---

## ✨ Key Features

- **🏟️ Multi-Source Live Aggregator:** Concurrently scrapes and unifies live fixtures and 24/7 channels from many scrapers (StreamFree, SportyHunter (sportsindx.st), TimStreams (tim-streams.com), StreamSports99, Streamic, CDNLiveTV, PPV.st, Ak47Live, StreamCorner, DaddyLive (thedaddy.li), StreamEast, PitSport, ScoreZone, SK Tech (the app's backend via Firebase Remote Config, plus the FanCode / Sony LIV playlists), MovieBox (live fixtures and 24/7 sports channels), Vavoo (opt-in via `VAVOO_ENABLED=true`), MLBLive replays) into a deduplicated catalog with merged stream choices.
- **⏪ Replays:** LiveTV feeds a 21-day replay archive with an all-sports replay catalog and one replay row per sport. The `/configure` page can show all replays, only mainstream competitions, or hide replays.
- **🛡️ Outbound URL Guard:** The image, manifest and embed proxies refuse loopback, private, link-local and metadata addresses, including after DNS resolution and on every redirect hop.
- **⚡ Coalescing Zero-Lag HLS Manifest Proxy (`/api/manifest`):** High-speed HLS proxy powered by `impit` with persistent keep-alive connections. Coalesces concurrent in-flight upstream requests (`manifestInFlight`) to eliminate duplicate fetches during live player segment polls and prevent ISP/upstream throttling.
- **🔓 ClearKey DASH to HLS Relay (`/api/dash`):** Ak47Live and SK Tech ClearKey DASH channels (Amazon/Akamai feeds) play as plain unencrypted HLS. The addon fetches each segment, decrypts the CENC AES-CTR payload in memory and re-serves it, so every viewer costs the stream's full bitrate in server traffic (about 3-4 GB per viewer-hour at 1080p). Links are HMAC-signed and expire; the key is `DASH_SIGN_SECRET`, or else a generated key stored in the state directory (`STATE_DIRECTORY`, the `nuvio-state` volume in Docker) so links survive restarts. Upstream hosts are limited to those the MPD names and pass the outbound URL guard.
- **🧩 PNG Segment Decoder (`/api/segment`):** Some PitSport, TimStreams and StreamEast feeds hide MPEG-TS inside PNG images: packed into the pixels (KWP1, or TIKTIKPX + gzip), or appended raw after a tiny PNG header. For those streams, the manifest proxy routes segments through `/api/segment/<token>.ts`, which unpacks them back to plain MPEG-TS so normal players can play them. Oversized or inflate-bomb PNGs are rejected.
- **🔐 Native WebAssembly (WASM) Decryption:** Executes native WebAssembly binaries (`gasm.wasm`) directly in Bun to decrypt obfuscated tokens and unlock protected third-party stream endpoints.
- **🌐 Universal Dynamic Host Routing:** Zero hardcoded local IPs. Automatically inspects incoming `Host`, `X-Forwarded-Host`, `X-Forwarded-Proto`, and `cf-visitor` headers to dynamically rewrite all manifests, streams, and asset URLs to match the client's gateway (local LAN, Cloudflare Tunnels, Ngrok, or custom domains).
- **🛡️ Circuit Breakers & Negative Caching:** Every provider scraper is isolated via a circuit breaker to instantly trip on timeouts or failures. Dead upstreams are negatively cached for 15s so video players seamlessly fail over to alternate sources without freezing.
- **🖼️ Resilient 100% 200 OK Image Pipeline (`/img`):** High-performance image proxy with LRU caching (`stale-while-revalidate`), protocol-relative normalization (`//`), and dynamic inline SVG fallback cards to ensure clients never encounter broken posters or missing team crests.
- **🧠 Algorithmic Stream Scoring & Ranking:** Evaluates and sorts stream links in real time based on resolution (1080p > 720p > SD), latency, direct M3U8 vs. webview embeds, and commentary language (English first, then the languages chosen on `/configure`). Web-player streams can be hidden. Catalogs rank mainstream fixtures above local and lower-division ones.
- **🧱 Clean Architecture:** Built with Domain-Driven Design (DDD) entities (`MatchEntity`, `StreamEntity`), modular service layers, and a lazy singleton dependency registry (`src/container.js`).
- **⚙️ Responsive Glassmorphic Web Dashboard:** Includes a local browser player (`/`) and a full configuration interface (`/configure`) to filter sports categories, toggle active providers, localize match kickoffs to your timezone, and track favorite clubs.

---

## 🛠️ Tech Stack

| Layer | Technologies |
|---|---|
| **Runtime & Core** | [Bun](https://bun.sh/) (v1.4.2+), `node:http` with an in-house router (`src/httpApp.js`) |
| **Addon Protocol** | In-house Stremio v1 router (`src/addonRouter.js`), no SDK dependency |
| **Architecture** | Lazy singleton dependency registry, Domain-Driven Design (DDD) |
| **High-Performance HTTP & TLS** | [Impit](https://github.com/impit-dev/impit) (Native HTTP client with TLS/browser fingerprint impersonation), [Undici](https://undici.nodejs.org/) |
| **WASM Decryption Engines** | Native WebAssembly execution (`gasm.wasm`) |
| **Resilience & Fault Tolerance** | In-process circuit breakers, In-Flight Request Coalescing, Negative Cache Maps |
| **Streaming & Playlists** | In-house HLS attribute parser (`src/services/m3u8.js`), Dynamic M3U8 segment rewriter |

---

## 📋 Prerequisites

Before setting up the project locally:
- **Bun**: Version `1.4.2` or higher ([bun.sh](https://bun.sh/)). It is the only runtime: the vendored StreamCorner runner needs Bun.
- **Git**: Installed and accessible from your terminal

---

## 🚀 Development Workflow

```bash
# 1. Install dependencies
bun install --frozen-lockfile

# 2. Start development mode with native watch reload
bun run dev

# 3. Launch the production server
bun run start
```

---

## 🎛️ Configuration Options

Through the interactive `/configure` UI (or via URL-safe base64 config segments), you can customize:
- **Sports Filtering:** Select from 14+ sports categories (Soccer, Basketball, Cricket, F1 & Racing, NFL, Hockey, Baseball, MMA, Golf, Tennis, Rugby, College Sports, Darts, Other).
- **Streaming Sources Selection:** Individually enable or disable each scraper. The `/configure` page lists every source the add-on knows.
- **Localization & Timezones:** Auto-detects or manually configures your local IANA timezone to render match kick-off schedules in your local time.
- **Priority Tracking ("⭐ Your Teams"):** Enter comma-separated favorite clubs or athletes (e.g. `Arsenal, Lakers, Ferrari`) to dynamically generate a dedicated priority catalog.

---

## 🧪 Testing & Verification Suites

The project ships standalone verification runners covering provider sanity, a simulated Stremio client, 24/7 channel endpoints, and live upstream health:

```bash
# Zero-cache provider sanity run
bun run test:sanity

# Simulated Stremio client E2E test (verifies manifest, catalogs, and streams)
bun run test:e2e-client

# Validate 24/7 channel and live TV endpoints
bun run test:247

# Live upstream scraper health check across all providers
bun run check-sources

# Plays a segment of each provider's streams end to end (starts its own server)
bun run check-playback
```

---

## 📄 License & Disclaimer

This project is licensed under the [MIT License](LICENSE).

- **Personal & Educational Use:** This software is an experimental media aggregator and protocol scraper developed solely for personal, non-commercial, and educational purposes.
- **No Hosting of Media:** This addon does not host, broadcast, or store any video content or media streams on its own servers. It merely parses publicly reachable web manifests.
- **Third-Party Integrity:** The authors assume no liability for unofficial third-party forks, paid reseller bundles, or modified distributions operating under independent domains.

