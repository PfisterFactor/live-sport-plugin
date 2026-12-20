/**
 * EmbedIndiaProvider.js
 *
 * A client-IP-aware provider for resolving embedindia.st and structurally
 * similar embed-based sports stream providers into direct HLS/M3U8 streams.
 *
 * Architecture (per multi-agent review — decision log D-01 through D-08):
 *
 *  Tier 2 — Client-side extraction via enhanced /watch page (D-05):
 *    Returns externalUrl → /watch?mode=extract&embed=<url>
 *    The browser fetches /api/proxy-embed, runs extraction client-side, plays via hls.js.
 *    This is IP-consistent because all network calls originate from the user's browser.
 *
 *  Tier 3 — Raw embed fallback (UA-03):
 *    Always appended as last-resort: opens the raw embed URL in the browser.
 *
 * Production safety:
 *  - This provider is DISABLED by default (not in KNOWN_FALLBACKS in streams.js).
 *  - It must be explicitly opted in via the user config: sources=embedindia,...
 *  - Zero changes to any existing provider files.
 */

const BaseProvider = require('./BaseProvider');
const StreamEntity = require('../domain/StreamEntity');
const path = require('path');
const runner = require('./runner');
const { manifestProxyUrl } = require('../proxyUrl');

// 🔒
// Domain flags: known CF-protected domains that must skip server-side scraping.
// Add new domains here - no code change to the provider class required.
// 🔒
const CF_PROTECTED_DOMAINS = new Set([
  'embedindia.st',
  'embedindia.com',
  'embedsport.xyz',
]);

/**
 * Channel path of an embedindia-style embed URL. The host rotates (the ppv.st
 * catalog now serves taifood-blog.asia), so the path shape is what identifies
 * the family; the slug may span segments (nfl/2026-10-11/bal-atl).
 */
const EMBED_PATH_RE = /^https?:\/\/[^/]+\/embed(?:-noads)?\/(?:admin\/)?([^?#]+)/;

const GASM_RETRY_DELAY_MS = 400;

class EmbedIndiaProvider extends BaseProvider {
  constructor(opts) {
    super(opts);
    this.name = 'EmbedIndia';
    this._failureCache = new Map();
    this._inFlight = new Map();
    this.FAILURE_TTL_MS = 5 * 60 * 1000; // 5 minutes
  }

  async getMatches() {
    return [];
  }

  _shouldSkipServerSide(embedUrl) {
    if (process.env.RESIDENTIAL_PROXY) return false;
    try {
      const { hostname } = new URL(embedUrl);
      if (CF_PROTECTED_DOMAINS.has(hostname)) return true;
      const lastFail = this._failureCache.get(hostname);
      if (lastFail && Date.now() - lastFail < this.FAILURE_TTL_MS) return true;
    } catch (_) {}
    return false;
  }

  _markFailure(embedUrl) {
    try {
      const { hostname } = new URL(embedUrl);
      this._failureCache.set(hostname, Date.now());
    } catch (_) {}
  }

  /** True when the url is an embedindia-family embed page that extractM3u8 can resolve. */
  isEmbedUrl(url) {
    return typeof url === 'string' && EMBED_PATH_RE.test(url);
  }

  /**
   * Extracts a signed m3u8 from an embedindia page.
   * Shared by resolveStream and the manifest proxy's token renewal. Concurrent
   * calls for one embed share a single runner; a failed run is retried once.
   */
  extractM3u8(embedUrl, referer) {
    const pending = this._inFlight.get(embedUrl);
    if (pending) return pending;
    const task = this._extractWithRetry(embedUrl, referer).finally(() => this._inFlight.delete(embedUrl));
    this._inFlight.set(embedUrl, task);
    return task;
  }

  async _extractWithRetry(embedUrl, referer) {
    if (!this.isEmbedUrl(embedUrl)) return null;
    const first = await this._runGasmRunner(embedUrl, referer);
    if (first) return first;
    await new Promise((resolve) => setTimeout(resolve, GASM_RETRY_DELAY_MS));
    return this._runGasmRunner(embedUrl, referer);
  }

  async _runGasmRunner(embedUrl, referer) {
    const channelId = embedUrl.match(EMBED_PATH_RE)[1];
    const origin = new URL(embedUrl).origin;
    const effectiveReferer = referer || `${origin}/`;
    const scriptPath = path.join(__dirname, 'run_gasm_india.js');

    const stdout = await runner.runProviderScript(scriptPath, [channelId, 'EMPTY', 'EMPTY', embedUrl]);
    const m = stdout.match(/"file":\s*"(https?:\/\/[^"]+\.m3u8.*?)"/);
    if (!m) return null;

    console.log(`[EmbedIndia] Native WASM Extracted M3U8: ${m[1]}`);
    return { m3u8: m[1], referer: effectiveReferer };
  }

  async _tryWasmExtraction(embedUrl, referer, matchTitle) {
    try {
      const extracted = await this.extractM3u8(embedUrl, referer);
      if (!extracted) return null;

      return new StreamEntity({
        name: 'EmbedIndia',
        title: `EmbedIndia (${matchTitle})`,
        url: manifestProxyUrl({
          url: extracted.m3u8,
          referer: extracted.referer,
          renew: 'embedindia',
          embed: embedUrl,
          proxySegments: true,
        }),
        behaviorHints: { notWebReady: true },
        resolution: 'HD'
      });
    } catch (err) {
      console.warn(`[${this.name}] WASM extraction failed for ${embedUrl}: ${err.message}`);
    }
    return null;
  }

  async resolveStream(sourceId, matchCategory, matchTitle, src = {}) {
    const streams = [];

    const embedUrl = src.embedUrl || sourceId;
    if (!embedUrl || !embedUrl.startsWith('http')) {
      console.warn(`[${this.name}] Invalid embed URL: ${embedUrl}`);
      return streams;
    }

    let referer = src.referer;
    if (!referer) {
      try {
        referer = new URL(embedUrl).origin + '/';
      } catch (err) {
        referer = 'https://embedindia.st/';
      }
    }

    // 🌟 Tier 1: Native WASM Extraction 🌟
    if (streams.length === 0) {
      const wasmStream = await this._tryWasmExtraction(embedUrl, referer, matchTitle);
      if (wasmStream) {
        streams.push(wasmStream);
      }
    }

    // 🛡️ Tier 2: Client-side extraction via /watch?mode=extract 🛡️
    if (streams.length === 0) {
      streams.push(new StreamEntity({
        name: 'EmbedIndia',
        title: `${matchTitle} (Extract)`,
        externalUrl: `/watch?mode=extract&embed=${encodeURIComponent(embedUrl)}&referer=${encodeURIComponent(referer)}&title=${encodeURIComponent(matchTitle || 'Live Event')}`,
      }));
    }

    // 🌍 Tier 3: Raw embed fallback - ALWAYS appended 🌍
    streams.push(new StreamEntity({
      name: 'EmbedIndia',
      title: `${matchTitle} (Web Player)`,
      externalUrl: `/watch?url=${encodeURIComponent(embedUrl)}&title=${encodeURIComponent(matchTitle || 'Live Event')}`,
    }));

    return streams;
  }
}

module.exports = EmbedIndiaProvider;
