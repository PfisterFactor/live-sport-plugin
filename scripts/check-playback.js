/**
 * check-playback.js — end-to-end playback check for every provider.
 *
 * For each source the add-on offers, it picks matches that source lists, asks
 * the add-on for that source's streams only (config `{"sources": "<id>"}`), and
 * plays each direct stream the way a player would: master playlist -> variant
 * -> key and init segment -> one media segment, which must decode to MPEG-TS,
 * fMP4 or AAC. AES-128 segments are decrypted first. Web player links cannot be
 * played outside a browser; their page is only fetched.
 *
 * Usage:
 *   bun scripts/check-playback.js [--url http://127.0.0.1:7000] [--source ppv,dlive]
 *                                 [--matches 6] [--streams 3] [--want 2]
 *
 * Without --url a server is started on a spare port. /api/matches answers
 * loopback requests only, so --url must point at a local instance.
 * Exit code 1 when a source lists matches but plays none of them.
 */

const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const net = require('node:net');
const path = require('node:path');

const PLAYER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const REQUEST_TIMEOUT_MS = 20000;
const STREAM_LIST_TIMEOUT_MS = 60000;
const SOURCE_BUDGET_MS = 150000;
const SOURCE_CONCURRENCY = 4;
const STATUS_ORDER = { live: 0, '': 1, upcoming: 2, MatchNotStart: 2, finished: 3 };
const FMP4_BOXES = new Set(['ftyp', 'styp', 'moof', 'sidx', 'emsg', 'moov', 'free', 'prft']);

/** Parses `--name value` flags. */
function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) out[argv[i].slice(2)] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : 'true';
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
const MATCHES_PER_SOURCE = Number(args.matches) || 6;
const STREAMS_PER_MATCH = Number(args.streams) || 3;
const WANT_PLAYABLE = Number(args.want) || 2;
const started = Date.now();

/** Seconds since the script started, for progress lines. */
const elapsed = () => `${((Date.now() - started) / 1000).toFixed(0)}s`.padStart(5);
const log = (msg) => console.log(`[${elapsed()}] ${msg}`);

/** fetch with a hard timeout and the player's headers. */
function get(url, headers = {}, timeoutMs = REQUEST_TIMEOUT_MS) {
  return fetch(url, { headers: { 'User-Agent': PLAYER_UA, ...headers }, redirect: 'follow', signal: AbortSignal.timeout(timeoutMs) });
}

/** A free TCP port on loopback. */
function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
  });
}

/** Starts `bun src/index.js` and resolves once /health answers. */
async function startServer() {
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'index.js')], {
    env: { ...process.env, PORT: String(port) },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-4000); });
  process.on('exit', () => child.kill());
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => process.exit(130));
  const base = `http://127.0.0.1:${port}`;
  log(`Starting server on port ${port}...`);
  for (let i = 0; i < 120; i++) {
    if (child.exitCode !== null) throw new Error(`server exited with code ${child.exitCode}\n${stderr}`);
    try { if ((await get(`${base}/health`, {}, 1000)).ok) return base; } catch (_) {}
    await Bun.sleep(500);
  }
  throw new Error('server did not answer /health within 60s');
}

/**
 * Polls /api/matches until the set of sources with matches stops growing for
 * three polls (providers load in the background after start-up).
 */
async function waitForMatches(base) {
  let last = -1, stable = 0, matches = [];
  for (let i = 0; i < 90 && stable < 3; i++) {
    const res = await get(`${base}/api/matches`);
    if (res.status === 403) throw new Error('/api/matches answers loopback requests only; run against a local server');
    matches = await res.json();
    const count = new Set(matches.flatMap((m) => (m.sources || []).map((s) => s.source))).size;
    stable = count === last && count > 0 ? stable + 1 : 0;
    if (count !== last) log(`Catalog: ${matches.length} matches from ${count} sources`);
    last = count;
    if (stable < 3) await Bun.sleep(2000);
  }
  return matches;
}

/** Path segment that limits the add-on to one source. */
const configFor = (source) => Buffer.from(JSON.stringify({ sources: source })).toString('base64url');

/** Asks the add-on for one source's streams of a match; retries once to pick up results that missed the soft deadline. */
async function listStreams(base, source, match) {
  const url = `${base}/${configFor(source)}/stream/tv/nuvio_sport_${encodeURIComponent(match.id)}.json`;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const body = await (await get(url, {}, STREAM_LIST_TIMEOUT_MS)).json();
      if (body.streams && body.streams.length) return body.streams;
    } catch (_) {}
    if (attempt === 0) await Bun.sleep(4000);
  }
  return [];
}

/** Non-comment lines of a playlist resolved against its URL. */
function playlistUris(text, baseUrl) {
  return text.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#')).map((l) => new URL(l, baseUrl).href);
}

/** Attribute value from an HLS tag line, e.g. URI="..." or METHOD=AES-128. */
function attr(line, name) {
  const m = line.match(new RegExp(`(?:^|[:,])${name}=("([^"]*)"|[^,]*)`));
  return m ? (m[2] !== undefined ? m[2] : m[1]) : null;
}

/** Names the container of media bytes, or null when they are not playable media. */
function mediaKind(buf) {
  if (buf.length < 16) return null;
  let off = 0;
  if (buf.toString('latin1', 0, 3) === 'ID3') {
    off = 10 + ((buf[6] & 0x7f) << 21 | (buf[7] & 0x7f) << 14 | (buf[8] & 0x7f) << 7 | (buf[9] & 0x7f));
  }
  if (buf[off] === 0x47 && (buf.length < off + 189 || buf[off + 188] === 0x47)) return 'MPEG-TS';
  if (FMP4_BOXES.has(buf.toString('latin1', off + 4, off + 8))) return 'fMP4';
  if (buf[off] === 0xff && (buf[off + 1] & 0xf6) === 0xf0) return 'AAC';
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) return 'Matroska';
  return null;
}

/** Short reason for bytes that are not media. */
function describeNonMedia(buf) {
  if (buf.length >= 8 && buf.readUInt32BE(0) === 0x89504e47) return 'PNG-cloaked segment the player cannot decode';
  const head = buf.toString('utf8', 0, 200).trim();
  if (/^<(!doctype|html)/i.test(head)) return 'HTML page instead of media';
  if (head.startsWith('{')) return `JSON instead of media: ${head.slice(0, 60)}`;
  return `unknown bytes ${buf.subarray(0, 8).toString('hex')}`;
}

/**
 * Fetches at most `limit` bytes of a URL, then cancels the body, so a direct
 * VOD file is sniffed without downloading it.
 */
async function fetchHead(url, headers, what, limit = 512 * 1024) {
  const res = await get(url, headers);
  const chunks = [];
  let size = 0;
  const reader = res.body.getReader();
  while (size < limit) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.length;
  }
  reader.cancel().catch(() => {});
  const buf = Buffer.concat(chunks);
  if (!res.ok) throw new Error(`${what} HTTP ${res.status}${buf.length < 300 ? ` ${buf.toString('utf8').trim().slice(0, 80)}` : ''}`);
  return buf;
}

/** Fetches a URL into a Buffer and fails on a non-2xx status. */
async function fetchBytes(url, headers, what) {
  const res = await get(url, headers);
  const buf = Buffer.from(await res.arrayBuffer());
  if (!res.ok) throw new Error(`${what} HTTP ${res.status}${buf.length < 300 ? ` ${buf.toString('utf8').trim().slice(0, 80)}` : ''}`);
  return buf;
}

/**
 * Plays a stream URL down to one media segment.
 * @returns {Promise<string>} what played, e.g. "1080p MPEG-TS 2.1 MB"
 * @throws {Error} with the step that failed
 */
async function playStream(url, headers) {
  let buf = await fetchHead(url, headers, 'playlist');
  let text = buf.toString('utf8', 0, Math.min(buf.length, 512 * 1024));
  let label = '';
  if (!text.startsWith('#EXTM3U')) {
    if (text.includes('<MPD')) throw new Error('raw DASH manifest');
    const kind = mediaKind(buf);
    if (!kind) throw new Error(describeNonMedia(buf));
    return `direct ${kind} file`;
  }
  let playlistUrl = url;
  if (text.includes('#EXT-X-STREAM-INF')) {
    const lines = text.split('\n');
    const idx = lines.findIndex((l) => l.startsWith('#EXT-X-STREAM-INF'));
    const res = attr(lines[idx], 'RESOLUTION');
    label = res ? `${res.split('x')[1]}p ` : '';
    const variant = lines.slice(idx + 1).map((l) => l.trim()).find((l) => l && !l.startsWith('#'));
    if (!variant) throw new Error('master playlist has no variant URI');
    playlistUrl = new URL(variant, url).href;
    text = (await fetchBytes(playlistUrl, headers, 'variant playlist')).toString('utf8');
    if (!text.startsWith('#EXTM3U')) throw new Error(`variant playlist is not M3U8: ${describeNonMedia(Buffer.from(text))}`);
  }
  const lines = text.split('\n').map((l) => l.trim());
  const segments = playlistUris(text, playlistUrl);
  if (!segments.length) throw new Error('media playlist has no segments');
  const isLive = !text.includes('#EXT-X-ENDLIST');
  const segIndex = isLive ? Math.max(0, segments.length - 3) : 0;
  const segUrl = segments[segIndex];

  const mediaSeq = Number((text.match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/) || [])[1] || 0);
  let key = null, iv = null, method = 'NONE';
  let seen = 0;
  for (const line of lines) {
    if (line.startsWith('#EXT-X-KEY')) {
      method = attr(line, 'METHOD');
      key = method === 'NONE' ? null : { uri: new URL(attr(line, 'URI'), playlistUrl).href, iv: attr(line, 'IV') };
    } else if (line && !line.startsWith('#')) {
      if (seen++ === segIndex) break;
    }
  }
  if (method === 'SAMPLE-AES' || method === 'SAMPLE-AES-CTR') {
    await fetchBytes(segUrl, headers, 'segment');
    return `${label}${method} segment (not decrypted)`;
  }

  const mapLine = lines.find((l) => l.startsWith('#EXT-X-MAP'));
  if (mapLine) {
    const init = await fetchBytes(new URL(attr(mapLine, 'URI'), playlistUrl).href, headers, 'init segment');
    if (!mediaKind(init)) throw new Error(`init segment: ${describeNonMedia(init)}`);
  }

  let seg = await fetchBytes(segUrl, headers, 'segment');
  if (key) {
    const keyBytes = await fetchBytes(key.uri, headers, 'AES key');
    if (keyBytes.length !== 16) throw new Error(`AES key is ${keyBytes.length} bytes, not 16`);
    iv = key.iv ? Buffer.from(key.iv.replace(/^0x/i, '').padStart(32, '0'), 'hex') : Buffer.alloc(16);
    if (!key.iv) iv.writeBigUInt64BE(BigInt(mediaSeq + segIndex), 8);
    try {
      const d = crypto.createDecipheriv('aes-128-cbc', keyBytes, iv);
      seg = Buffer.concat([d.update(seg), d.final()]);
    } catch (err) {
      throw new Error(`AES-128 decrypt failed: ${err.message}`);
    }
    label += 'AES-128 ';
  }
  const kind = mediaKind(seg);
  if (!kind) throw new Error(`segment: ${describeNonMedia(seg)}`);
  return `${label}${kind} ${(seg.length / 1048576).toFixed(1)} MB${isLive ? '' : ' (VOD)'}`;
}

/** Fetches the embedded page of a web-only stream; returns its status line. */
async function checkWebPage(stream) {
  const link = stream.externalUrl || stream.url;
  let target = link;
  try {
    const u = new URL(link);
    if (u.pathname === '/watch') target = u.searchParams.get('url') || u.searchParams.get('embed') || link;
  } catch (_) {}
  try {
    const res = await get(target, { Referer: new URL(target).origin + '/' }, 10000);
    await res.arrayBuffer();
    return `page HTTP ${res.status}`;
  } catch (err) {
    return `page ${err.name === 'TimeoutError' ? 'timeout' : err.message}`;
  }
}

/** Runs the playback check for one source. */
async function checkSource(base, source, matches) {
  const deadline = Date.now() + SOURCE_BUDGET_MS;
  const candidates = matches
    .filter((m) => (m.sources || []).some((s) => s.source === source.id))
    .sort((a, b) => (STATUS_ORDER[a.status] ?? 2) - (STATUS_ORDER[b.status] ?? 2));
  const result = { ...source, listed: candidates.length, tried: 0, streams: 0, playable: 0, web: 0, failed: 0, lines: [] };
  const tested = new Set();
  if (!candidates.length) return result;

  for (const match of candidates.slice(0, MATCHES_PER_SOURCE)) {
    if (result.playable >= WANT_PLAYABLE || Date.now() > deadline) break;
    result.tried++;
    const streams = await listStreams(base, source.id, match);
    result.streams += streams.length;
    const title = `${match.title || match.id} [${match.status || 'channel'}]`.slice(0, 60);
    if (!streams.length) {
      result.lines.push(`   ${title}: no streams`);
      continue;
    }
    for (const stream of streams.filter((s) => !tested.has(s.url || s.externalUrl)).slice(0, STREAMS_PER_MATCH)) {
      tested.add(stream.url || stream.externalUrl);
      const name = (stream.title || stream.name || '').split('\n')[0].slice(0, 50);
      if (!stream.url || /\/watch\?/.test(stream.url)) {
        result.web++;
        result.lines.push(`   ${title} | ${name}: web player only (${await checkWebPage(stream)})`);
        continue;
      }
      const headers = (stream.behaviorHints && stream.behaviorHints.proxyHeaders && stream.behaviorHints.proxyHeaders.request) || {};
      try {
        const played = await playStream(stream.url, headers);
        result.playable++;
        result.lines.push(` ✓ ${title} | ${name}: ${played}`);
      } catch (err) {
        result.failed++;
        const reason = err.name === 'TimeoutError' ? 'timed out' : err.message;
        result.lines.push(` ✗ ${title} | ${name}: ${reason} | ${stream.url.slice(0, 120)}`);
      }
    }
  }
  return result;
}

/** Overall verdict of one source. */
function verdict(r) {
  if (!r.listed) return 'NO MATCHES';
  if (r.playable) return 'PLAYABLE';
  if (!r.streams) return 'NO STREAMS';
  if (!r.failed) return 'WEB ONLY';
  return 'BROKEN';
}

async function main() {
  const base = args.url ? args.url.replace(/\/$/, '') : await startServer();
  const { sources: allSources } = await (await get(`${base}/api/options`)).json();
  const wanted = args.source ? new Set(args.source.split(',')) : null;
  const sources = allSources.filter((s) => (wanted ? wanted.has(s.id) : true));
  const matches = await waitForMatches(base);
  log(`Checking playback for ${sources.length} sources (up to ${MATCHES_PER_SOURCE} matches, ${STREAMS_PER_MATCH} streams each; stop at ${WANT_PLAYABLE} playable)\n`);

  const results = [];
  let next = 0;
  await Promise.all(Array.from({ length: SOURCE_CONCURRENCY }, async () => {
    while (next < sources.length) {
      const source = sources[next++];
      const r = await checkSource(base, source, matches);
      results.push(r);
      log(`${verdict(r).padEnd(10)} ${r.label} — ${r.playable} played, ${r.failed} failed, ${r.web} web-only from ${r.streams} streams over ${r.tried}/${r.listed} matches`);
      for (const line of r.lines) console.log(`        ${line}`);
    }
  }));

  results.sort((a, b) => a.label.localeCompare(b.label));
  console.log('\nSummary');
  console.log('Source           | Verdict    | Played | Failed | Web | Streams | Matches tried/listed');
  for (const r of results) {
    console.log(`${r.label.padEnd(16)} | ${verdict(r).padEnd(10)} | ${String(r.playable).padStart(6)} | ${String(r.failed).padStart(6)} | ${String(r.web).padStart(3)} | ${String(r.streams).padStart(7)} | ${r.tried}/${r.listed}${r.defaultEnabled ? '' : ' (off by default)'}`);
  }
  const bad = results.filter((r) => ['BROKEN', 'NO STREAMS'].includes(verdict(r)));
  console.log(`\n${results.filter((r) => r.playable).length}/${results.length} sources played at least one stream.`);
  process.exit(bad.length ? 1 : 0);
}

main().catch((err) => {
  console.error(err.stack || err.message);
  process.exit(2);
});
