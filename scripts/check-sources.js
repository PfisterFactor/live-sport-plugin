const { fetchRemoteConfigEntries } = require('../src/providers/SkTechProvider');
const { safeFetch, BROWSER_UA } = require('../src/impitClient');

/** Covers URL resolution, redirects, headers and body for one source. */
const SOURCE_DEADLINE_MS = 15000;

/** The SK Tech app backend host is published through Firebase Remote Config. */
async function skTechEventsUrl() {
  const { api_url: host } = await fetchRemoteConfigEntries();
  return `${host.replace(/\/$/, '')}/events.txt`;
}

/** UTC date key (YYYYMMDD) the ScoreZone livescore API is indexed by. */
function utcDateKey() {
  return new Date().toISOString().slice(0, 10).replace(/-/g, '');
}

const SCOREZONE_HEADERS = { Origin: 'https://scorezonetv.live', Referer: 'https://scorezonetv.live/' };

/**
 * One entry per upstream endpoint a provider depends on. `json` marks APIs whose
 * body must parse as JSON, which catches sites that answer 200 with an HTML
 * login or closure page.
 */
const sources = [
  { name: 'StreamFree', url: 'https://streamfree.top/streams', json: true },
  { name: 'SportyHunter', url: 'https://sportsindx.st/new' },
  { name: 'CdnLive', url: 'https://api.cdnlivetv.tv/api/v1/events/sports/?user=cdnlivetv&plan=free', json: true },
  { name: 'StreamSports99', url: 'https://api.cdnlivetv.is/api/v1/events/sports/?user=streamsports99&plan=vip', json: true },
  { name: 'Streamic', url: 'https://streamic.st/api/J.php', json: true },
  { name: 'PPV', url: 'https://api.ppv.st/api/streams', json: true },
  { name: 'StreamCorner', url: 'https://streamcorner.cloud/' },
  { name: 'DaddyLive (Dlive)', url: 'https://thedaddy.li/index.php' },
  { name: 'StreamEast', url: 'https://v2.streameast.ga/', headers: { Cookie: 'sso_checked=1' } },
  { name: 'Ak47Live', url: 'https://fawasp.pages.dev/playlist.txt' },
  { name: 'TimStreams', url: 'https://tim-streams.com/api/live-upcoming', json: true },
  { name: 'PitSport', url: 'https://pitsport.st/api/v1/home', json: true, headers: { Referer: 'https://pitsport.st/', Origin: 'https://pitsport.st' } },
  { name: 'ScoreZone (livescore)', url: () => `https://testscore.pxxl.pro/api/livescore/soccer/${utcDateKey()}`, json: true, headers: SCOREZONE_HEADERS },
  { name: 'ScoreZone (24/7 IPTV)', url: 'https://scorezone-live.scorezone.workers.dev/api/iptv/channels', json: true, headers: SCOREZONE_HEADERS },
  { name: 'SK Tech (app backend)', url: skTechEventsUrl, headers: { 'User-Agent': 'okhttp/4.12.0' } },
  { name: 'SK Tech (FanCode feed)', url: 'https://raw.githubusercontent.com/doctor-8trange/zyphx8/refs/heads/main/data/fancode.m3u' },
  { name: 'SK Tech (Sony LIV feed)', url: 'https://nonyliv.saqlainhaider8198.workers.dev/nony2.m3u' },
  { name: 'Vavoo', url: 'https://www.vypn.net/' },
  { name: 'MLBLive', url: 'https://mlblive.net/world-series-replays' },
  { name: 'LiveTV', url: 'https://livetv.sx/' },
  { name: 'MovieBox Sports', url: 'https://sportslive.wine/' },
];

/**
 * Fetches one source within SOURCE_DEADLINE_MS through the providers' own
 * client (browser TLS fingerprint, redirects followed), so Cloudflare
 * fingerprint checks answer the way they answer the providers.
 * @returns {Promise<{name: string, ok: boolean, detail: string, url: string, ms: number}>}
 */
async function checkSource(source) {
  const started = Date.now();
  const signal = AbortSignal.timeout(SOURCE_DEADLINE_MS);
  let url = typeof source.url === 'string' ? source.url : '(resolved at runtime)';
  const result = (ok, detail) => ({ name: source.name, ok, detail, url, ms: Date.now() - started });
  try {
    if (typeof source.url === 'function') {
      url = await Promise.race([
        source.url(),
        new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })),
      ]);
    }
    const res = await safeFetch(url, {
      headers: { 'User-Agent': BROWSER_UA, ...source.headers },
      signal,
      timeoutMs: Math.max(1, SOURCE_DEADLINE_MS - (Date.now() - started)),
      attempts: 1,
    });
    const body = await res.text();
    if (!res.ok) return result(false, `HTTP ${res.status}`);
    if (source.json) {
      try { JSON.parse(body); } catch (_) { return result(false, `HTTP ${res.status} but not JSON`); }
    }
    return result(true, `HTTP ${res.status}, ${body.length} B`);
  } catch (err) {
    const reason = err && err.name === 'TimeoutError' ? `timed out after ${SOURCE_DEADLINE_MS} ms` : (err.cause && err.cause.code) || err.message;
    return result(false, reason);
  }
}

async function checkSources() {
  console.log(`Checking ${sources.length} streaming sources (${SOURCE_DEADLINE_MS / 1000}s limit each)...\n`);
  const width = Math.max(...sources.map((s) => s.name.length));
  const results = await Promise.all(sources.map(async (source) => {
    const res = await checkSource(source);
    console.log(`[${res.ok ? '✓' : '✗'}] ${res.name.padEnd(width)} | ${res.ok ? 'RUNNING' : 'DOWN   '} | ${String(res.ms).padStart(5)} ms | ${res.detail} | ${res.url}`);
    return res;
  }));
  const down = results.filter((r) => !r.ok);
  console.log(`\n${results.length - down.length}/${results.length} sources running.`);
  if (down.length) process.exitCode = 1;
}

checkSources();
