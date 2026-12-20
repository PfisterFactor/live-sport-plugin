const zlib = require('node:zlib');
const { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, spyOn } = require('bun:test');

const impitClient = require('../../../src/impitClient');
const { parseSafeTargetUrl } = require('../../../src/routes/manifestProxy');
const app = require('../../../src/app');
const container = require('../../../src/container');
const guard = require('../../../src/services/OutboundUrlGuard');
const renewal = require('../../../src/services/StreamRenewal');

let server;
let base;
let safeFetchSpy;
let calls;

const upstream = (body, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: {},
  text: async () => body,
  json: async () => JSON.parse(body),
});

let uid = 0;
const freshUrl = () => `https://cdn.example.com/live/${++uid}/index.m3u8`;

beforeAll(async () => {
  server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});

afterAll(() => server.close());

beforeEach(() => {
  calls = [];
  safeFetchSpy = spyOn(impitClient, 'safeFetch').mockImplementation(async (url, opts) => {
    calls.push({ url, opts });
    return upstream('#EXTM3U\n#EXT-X-TARGETDURATION:6\nseg1.ts\n');
  });
});

afterEach(() => safeFetchSpy.mockRestore());

const proxy = (target, extra = '') =>
  fetch(`${base}/api/manifest?url=${encodeURIComponent(target)}${extra}`);

describe('parseSafeTargetUrl', () => {
  it('accepts public http(s) targets', () => {
    expect(parseSafeTargetUrl('https://cdn.example.com/a.m3u8').hostname).toBe('cdn.example.com');
    expect(parseSafeTargetUrl('http://8.8.8.8/a.m3u8').hostname).toBe('8.8.8.8');
  });

  it('rejects non-http schemes and internal hosts', () => {
    for (const bad of [
      'file:///etc/passwd',
      'gopher://cdn.example.com/',
      'http://localhost:7000/health',
      'http://app.localhost/health',
      'http://127.0.0.1/admin',
      'http://127.1.2.3/admin',
      'http://0.0.0.0/',
      'http://10.1.2.3/',
      'http://172.16.0.9/',
      'http://172.31.255.1/',
      'http://192.168.1.1/',
      'http://169.254.169.254/latest/meta-data/',
      'http://100.100.100.200/',
      'http://[::1]/',
      'http://[fd00::1]/',
      'http://[fe80::1]/',
      'http://[::ffff:127.0.0.1]/',
      '',
      'not a url',
    ]) {
      expect(parseSafeTargetUrl(bad)).toBeNull();
    }
  });

  it('still allows public addresses adjacent to the private ranges', () => {
    expect(parseSafeTargetUrl('http://172.32.0.1/')).not.toBeNull();
    expect(parseSafeTargetUrl('http://172.15.0.1/')).not.toBeNull();
    expect(parseSafeTargetUrl('http://169.253.0.1/')).not.toBeNull();
  });

  it('resolves percent-encoded targets before validating them', () => {
    expect(parseSafeTargetUrl(encodeURIComponent('http://127.0.0.1/x'))).toBeNull();
  });
});

describe('GET /api/manifest', () => {
  it('requires a url', async () => {
    const res = await fetch(`${base}/api/manifest`);
    expect(res.status).toBe(400);
    expect(await res.text()).toBe('Missing url');
  });

  it('refuses to proxy internal or non-http targets without calling upstream', async () => {
    for (const bad of [
      'file:///etc/passwd',
      'http://127.0.0.1/admin',
      'http://169.254.169.254/latest/meta-data/',
      'http://[::1]/',
      'http://localhost:7000/health',
      'http://192.168.0.10/x.m3u8',
    ]) {
      const res = await proxy(bad);
      expect(res.status).toBe(400);
      expect(await res.text()).toBe('Invalid url');
    }
    expect(calls).toHaveLength(0);
  });

  it('hands safeFetch a DNS-aware validator so every redirect hop is vetted', async () => {
    const assertSpy = spyOn(guard, 'assertOutboundUrl').mockResolvedValue({ ok: true });
    await proxy(freshUrl());
    const { validateUrl } = calls[0].opts;
    await validateUrl('http://hop.example.com/x');
    expect(assertSpy).toHaveBeenCalledWith('http://hop.example.com/x');
    assertSpy.mockRestore();
  });

  it('answers 403 and does not negative-cache when the guard blocks the fetch', async () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    safeFetchSpy.mockImplementation(async () => {
      throw Object.assign(new Error('Blocked outbound URL (blocked_address): 10.0.0.7 (private)'), { blocked: true });
    });
    const res = await proxy(freshUrl());
    warn.mockRestore();
    expect(res.status).toBe(403);
    expect(await res.text()).toBe('Blocked outbound URL');
  });

  it('rewrites media segment URIs to absolute and inherits manifest query params', async () => {
    const target = 'https://cdn.example.com/live/q/index.m3u8?token=abc';
    safeFetchSpy.mockImplementation(async () => upstream(
      '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:6\n#EXTINF:6,\nseg1.ts\n#EXTINF:6,\n/abs/seg2.ts?token=own\n#EXT-X-ENDLIST\n'
    ));
    const body = await (await proxy(target)).text();
    expect(body).toContain('https://cdn.example.com/live/q/seg1.ts?token=abc');
    expect(body).toContain('https://cdn.example.com/abs/seg2.ts?token=own');
  });

  it('routes master playlist variants back through the proxy with referer and origin', async () => {
    const target = 'https://cdn.example.com/live/m/master.m3u8';
    safeFetchSpy.mockImplementation(async () => upstream(
      '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1200000\n720/index.m3u8\n#EXT-X-ENDLIST\n'
    ));
    const body = await (await proxy(target, '&referer=https%3A%2F%2Fref.example%2F&origin=https%3A%2F%2Fref.example')).text();
    const line = body.split('\n').find((l) => l.startsWith('/api/manifest'));
    expect(line).toBeDefined();
    const q = new URL(`http://x${line}`).searchParams;
    expect(q.get('url')).toBe('https://cdn.example.com/live/m/720/index.m3u8');
    expect(q.get('referer')).toBe('https://ref.example/');
    expect(q.get('origin')).toBe('https://ref.example');
  });

  it('proxies master variants whose URL has no .m3u8 and leaves segments direct even when they inherit one', async () => {
    safeFetchSpy.mockImplementation(async (url) => upstream(url.includes('/caxi')
      ? '#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6,\nhttps://seg.example.net/redirect/s1.txt?path=x\n'
      : '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=4000000\nhttps://pl.example.net/playlist/1/caxi\n'));
    const master = await (await proxy('https://pl.example.net/playlist/1/load-playlist?&.m3u8')).text();
    const variant = master.split('\n').find((l) => l.startsWith('/api/manifest'));
    expect(variant).toBeDefined();
    const media = await (await fetch(`${base}${variant}`)).text();
    const segment = media.split('\n').find((l) => l && !l.startsWith('#'));
    expect(segment.startsWith('https://seg.example.net/redirect/s1.txt?path=x')).toBe(true);
  });

  const segments = (n, dur) => Array.from({ length: n }, (_, i) => `#EXTINF:${dur},\nseg${i}.ts`).join('\n');
  const startTag = (body) => body.split('\n').filter((l) => l.startsWith('#EXT-X-START'));

  it('starts a wide live window 15s behind the edge', async () => {
    safeFetchSpy.mockImplementation(async () => upstream(`#EXTM3U\n#EXT-X-TARGETDURATION:4\n${segments(10, 4)}\n`));
    expect(startTag(await (await proxy(freshUrl())).text())).toEqual(['#EXT-X-START:TIME-OFFSET=-15']);
  });

  it('caps the start offset so three target durations of old segments remain', async () => {
    safeFetchSpy.mockImplementation(async () => upstream(`#EXTM3U\n#EXT-X-TARGETDURATION:2\n${segments(10, 2)}\n`));
    expect(startTag(await (await proxy(freshUrl())).text())).toEqual(['#EXT-X-START:TIME-OFFSET=-14']);
  });

  it('leaves the player default on short windows, master playlists, and VOD', async () => {
    safeFetchSpy.mockImplementation(async () => upstream(`#EXTM3U\n#EXT-X-TARGETDURATION:4\n${segments(6, 4)}\n`));
    expect(startTag(await (await proxy(freshUrl())).text())).toHaveLength(0);

    safeFetchSpy.mockImplementation(async () => upstream('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1200000\n720/index.m3u8\n'));
    expect(startTag(await (await proxy(freshUrl())).text())).toHaveLength(0);

    safeFetchSpy.mockImplementation(async () => upstream(`#EXTM3U\n#EXT-X-TARGETDURATION:4\n${segments(10, 4)}\n#EXT-X-ENDLIST\n`));
    expect(startTag(await (await proxy(freshUrl())).text())).toHaveLength(0);
  });

  it('marks every playlist response no-store', async () => {
    const target = freshUrl();
    expect((await proxy(target)).headers.get('cache-control')).toBe('no-store');
    expect((await proxy(target)).headers.get('cache-control')).toBe('no-store');
  });

  it('serves the second request from cache', async () => {
    const target = freshUrl();
    const first = await proxy(target);
    expect(first.headers.get('x-manifest-cache')).toBe('MISS');
    expect(first.headers.get('content-type')).toContain('mpegurl');
    const firstBody = await first.text();

    const second = await proxy(target);
    expect(second.headers.get('x-manifest-cache')).toBe('HIT');
    expect(await second.text()).toBe(firstBody);
    expect(calls).toHaveLength(1);
  });

  it('keys the cache on referer and origin as well as url', async () => {
    const target = freshUrl();
    await proxy(target, '&referer=https%3A%2F%2Fa.example%2F');
    const other = await proxy(target, '&referer=https%3A%2F%2Fb.example%2F');
    expect(other.headers.get('x-manifest-cache')).toBe('MISS');
    expect(calls).toHaveLength(2);
    expect(calls[0].opts.headers.Referer).toBe('https://a.example/');
    expect(calls[1].opts.headers.Referer).toBe('https://b.example/');
  });

  it('maps a non-m3u8 upstream body to 404 and caches it negatively', async () => {
    const target = freshUrl();
    safeFetchSpy.mockImplementation(async () => {
      calls.push({});
      return upstream('<html>blocked</html>');
    });
    const first = await proxy(target);
    expect(first.status).toBe(404);
    expect(await first.text()).toBe('Stream not found or expired');

    const second = await proxy(target);
    expect(second.status).toBe(404);
    expect(second.headers.get('x-manifest-cache')).toBe('NEGATIVE');
    expect(calls).toHaveLength(1);
  });

  it('maps an upstream error status to 502 and caches it negatively', async () => {
    const target = freshUrl();
    safeFetchSpy.mockImplementation(async () => {
      calls.push({});
      return upstream('nope', 500);
    });
    const first = await proxy(target);
    expect(first.status).toBe(502);
    expect(await first.text()).toContain('HTTP 500');

    const second = await proxy(target);
    expect(second.status).toBe(502);
    expect(second.headers.get('x-manifest-cache')).toBe('NEGATIVE');
    expect(calls).toHaveLength(1);
  });

  it('coalesces concurrent misses into one upstream fetch', async () => {
    const target = freshUrl();
    let release;
    const gate = new Promise((r) => { release = r; });
    safeFetchSpy.mockImplementation(async () => {
      calls.push({});
      await gate;
      return upstream('#EXTM3U\n#EXT-X-TARGETDURATION:6\nseg1.ts\n');
    });

    const pending = [proxy(target), proxy(target), proxy(target)];
    await new Promise((r) => setTimeout(r, 20));
    release();
    const bodies = await Promise.all((await Promise.all(pending)).map((r) => r.text()));

    expect(calls).toHaveLength(1);
    expect(new Set(bodies).size).toBe(1);
  });

  it('fetches upstream once with a 5s budget', async () => {
    await proxy(freshUrl());
    expect(calls[0].opts.timeoutMs).toBe(5000);
    expect(calls[0].opts.attempts).toBe(1);
  });
});

describe('GET /api/manifest token renewal', () => {
  const PLAYLIST = '#EXTM3U\n#EXT-X-TARGETDURATION:6\nseg1.ts\n';
  let embed;
  let dead;
  let fresh;
  let extractSpy;

  const renewable = (extra = '') =>
    proxy(dead, `&renew=embedindia&embed=${encodeURIComponent(embed)}${extra}`);

  beforeEach(() => {
    renewal.reset();
    uid++;
    embed = `https://embed.example.com/e${uid}`;
    dead = `https://cdn.example.com/secure/dead${uid}/1000/live.m3u8`;
    fresh = `https://cdn.example.com/secure/fresh${uid}/9999/live.m3u8`;
    extractSpy = spyOn(container.resolve('embedIndiaProvider'), 'extractM3u8')
      .mockImplementation(async () => ({ m3u8: fresh, referer: 'https://embed.example.com' }));
    safeFetchSpy.mockImplementation(async (url, opts) => {
      calls.push({ url, opts });
      return url === fresh ? upstream(PLAYLIST) : upstream('Gone - Token expired', 410);
    });
  });

  afterEach(() => extractSpy.mockRestore());

  it('re-mints an expired token and serves the fresh manifest', async () => {
    const res = await renewable();
    expect(res.status).toBe(200);
    expect(await res.text()).toContain(`https://cdn.example.com/secure/fresh${uid}/9999/seg1.ts`);
    expect(extractSpy).toHaveBeenCalledTimes(1);
  });

  it('reuses the re-minted token instead of scraping the embed on every poll', async () => {
    await renewable();
    const second = await renewable('&origin=https%3A%2F%2Fother.example');
    expect(second.status).toBe(200);
    expect(extractSpy).toHaveBeenCalledTimes(1);
    expect(calls.filter((c) => c.url === dead)).toHaveLength(1);
  });

  it('fails without renewing when the stream is dead rather than the token', async () => {
    safeFetchSpy.mockImplementation(async (url) => {
      calls.push({ url });
      return upstream('upstream down', 500);
    });
    const res = await renewable();
    expect(res.status).toBe(502);
    expect(extractSpy).not.toHaveBeenCalled();
  });

  it('ignores a renewal descriptor naming an unknown source', async () => {
    const res = await proxy(dead, `&renew=nosuchsource&embed=${encodeURIComponent(embed)}`);
    expect(res.status).toBe(502);
    expect(extractSpy).not.toHaveBeenCalled();
  });

  it('passes the renewal descriptor down to variant playlists of a master', async () => {
    const master = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=8000000\nhigh/mono.m3u8\n';
    safeFetchSpy.mockImplementation(async (url) => {
      calls.push({ url });
      return url === fresh ? upstream(master) : upstream('Gone - Token expired', 410);
    });
    const body = await (await renewable()).text();
    const child = body.split('\n').find((l) => l.startsWith('/api/manifest'));
    const q = new URL(`http://x${child}`).searchParams;
    expect(q.get('renew')).toBe('embedindia');
    expect(q.get('embed')).toBe(embed);
    expect(q.get('base')).toBe(dead);
    expect(q.get('rel')).toBe('high/mono.m3u8');
  });

  it('rebuilds a dead variant playlist against the re-minted master', async () => {
    const freshVariant = new URL('high/mono.m3u8', fresh).toString();
    safeFetchSpy.mockImplementation(async (url) => {
      calls.push({ url });
      return url === freshVariant ? upstream(PLAYLIST) : upstream('Gone - Token expired', 410);
    });
    const deadVariant = new URL('high/mono.m3u8', dead).toString();
    const res = await proxy(deadVariant,
      `&renew=embedindia&embed=${encodeURIComponent(embed)}&base=${encodeURIComponent(dead)}&rel=${encodeURIComponent('high/mono.m3u8')}`);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain(new URL('seg1.ts', freshVariant).toString());
    expect(extractSpy).toHaveBeenCalledTimes(1);
  });

  it('drops a re-minted url whose edge host stops answering and mints another', async () => {
    const second = `https://cdn.example.com/secure/second${uid}/9999/live.m3u8`;
    let minted = 0;
    extractSpy.mockImplementation(async () => ({ m3u8: ++minted === 1 ? fresh : second, referer: null }));
    safeFetchSpy.mockImplementation(async (url) => {
      calls.push({ url });
      if (url === second) return upstream(PLAYLIST);
      if (url === fresh) throw new Error('The operation timed out.');
      return upstream('Gone - Token expired', 410);
    });

    expect((await renewable()).status).toBe(502);
    await new Promise((r) => setTimeout(r, renewal.MIN_RENEW_INTERVAL_MS + 50));
    const healed = await renewable();
    expect(healed.status).toBe(200);
    expect(await healed.text()).toContain(`https://cdn.example.com/secure/second${uid}/9999/seg1.ts`);
    expect(minted).toBe(2);
  }, renewal.MIN_RENEW_INTERVAL_MS + 10000);
});

describe('PNG-wrapped segments', () => {
  const { pngSegment, tsBytes } = require('../providers/fixtures/pngSegment');
  const { decodePngSegment } = require('../../../src/services/PngSegmentDecoder');
  const realFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = realFetch; });
  const segmentPath = (url, referer = '', origin = '') => `/api/segment/${Buffer.from(JSON.stringify({ url, referer, origin })).toString('base64url')}.ts`;

  it('decodes KWP1-packed and bare TS payloads, with row filters', () => {
    const ts = tsBytes(40);
    const kwp = Buffer.concat([Buffer.from('KWP1'), Buffer.from([0, 0, 0x1d, 0x60]), ts]);
    expect(decodePngSegment(pngSegment(kwp)).equals(ts)).toBe(true);
    expect(decodePngSegment(pngSegment(kwp, { filter: 1 })).equals(ts)).toBe(true);
    expect(decodePngSegment(pngSegment(kwp, { filter: 2 })).equals(ts)).toBe(true);
    expect(decodePngSegment(pngSegment(ts)).equals(ts)).toBe(true);
  });

  it('passes non-PNG bytes through and rejects PNGs without media', () => {
    const ts = tsBytes(3);
    expect(decodePngSegment(ts).equals(ts)).toBe(true);
    expect(() => decodePngSegment(pngSegment(Buffer.alloc(300, 1)))).toThrow();
  });

  it('trims a RIFF/WebP-style wrapper down to the first TS sync run', () => {
    const ts = tsBytes(3);
    const riff = Buffer.concat([Buffer.from('RIFF\x10\x00\x00\x00WEBPVP8 ', 'latin1'), Buffer.alloc(7, 0x20), ts]);
    expect(decodePngSegment(riff).equals(ts)).toBe(true);
    expect(decodePngSegment(ts).equals(ts)).toBe(true);
  });

  it('unwraps a TIKTIKPX + gzip payload carried in PNG pixels', () => {
    const ts = tsBytes(3);
    const gz = zlib.gzipSync(ts);
    const header = Buffer.alloc(12);
    header.write('TIKTIKPX', 0, 'latin1');
    header.writeUInt32BE(gz.length, 8);
    expect(decodePngSegment(pngSegment(Buffer.concat([header, gz]))).equals(ts)).toBe(true);
  });

  it('extracts the raw TS that follows a tiny PNG header, after IDAT or after IEND', () => {
    const { pngPrefixSegment } = require('../providers/fixtures/pngSegment');
    const ts = tsBytes(40);
    expect(decodePngSegment(pngPrefixSegment(ts)).equals(ts)).toBe(true);
    expect(decodePngSegment(pngPrefixSegment(ts, { afterIend: true })).equals(ts)).toBe(true);
  });

  it('rejects a PNG whose pixel data inflates past its declared size', () => {
    const { chunk } = require('../providers/fixtures/pngSegment');
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(16, 0);
    ihdr.writeUInt32BE(1, 4);
    ihdr[8] = 8;
    ihdr[9] = 2;
    const bomb = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk('IHDR', ihdr),
      chunk('IDAT', zlib.deflateSync(Buffer.alloc(64 * 1024 * 1024))),
      chunk('IEND', Buffer.alloc(0)),
    ]);
    expect(() => decodePngSegment(bomb)).toThrow(/exceeds expected/);
    ihdr.writeUInt32BE(20000, 0);
    expect(() => decodePngSegment(Buffer.concat([bomb.subarray(0, 8), chunk('IHDR', ihdr), chunk('IEND', Buffer.alloc(0))]))).toThrow(/Invalid PNG dimensions/);
  });

  it('routes segments of a flagged playlist through /api/segment and keeps others direct', async () => {
    const media = '#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4,\nhttps://img.example.com/a.png\n';
    safeFetchSpy.mockImplementation(async () => upstream(media));
    const flagged = await (await proxy(freshUrl(), '&seg=1&referer=https%3A%2F%2Fr.example%2F')).text();
    const token = flagged.match(/\/api\/segment\/([A-Za-z0-9_-]+)\.ts/);
    expect(token).not.toBeNull();
    expect(JSON.parse(Buffer.from(token[1], 'base64url').toString()).url).toBe('https://img.example.com/a.png');
    const plain = await (await proxy(freshUrl())).text();
    expect(plain).toContain('https://img.example.com/a.png');
    expect(plain).not.toContain('/api/segment');
  });

  it('propagates the flag to variant playlists of a master', async () => {
    const master = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000\nv1.m3u8\n';
    safeFetchSpy.mockImplementation(async () => upstream(master));
    const body = await (await proxy(freshUrl(), '&seg=1')).text();
    expect(body).toMatch(/\/api\/manifest\?url=.*&seg=1/);
  });

  it('serves the decoded transport stream as video/mp2t', async () => {
    const ts = tsBytes(20);
    const png = pngSegment(Buffer.concat([Buffer.from('KWP1'), Buffer.from([0, 0, 0x0e, 0xb0]), ts]));
    safeFetchSpy.mockImplementation(async () => ({ ok: true, status: 200, headers: {}, arrayBuffer: async () => png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength) }));
    const res = await fetch(`${base}${segmentPath('https://img.example.com/a.png', 'https://r.example/')}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('video/mp2t');
    expect(Buffer.from(await res.arrayBuffer()).equals(ts)).toBe(true);
    expect(safeFetchSpy.mock.calls[0][1].headers.Referer).toBe('https://r.example/');
  });

  it('appends a #.ts fragment to segments whose extension ffmpeg refuses, and leaves accepted ones alone', async () => {
    safeFetchSpy.mockImplementation(async () => upstream(
      '#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6,\nhttps://s.example/redirect/a.txt?path=x%2Fy.ts&.m3u8=\n#EXTINF:6,\nhttps://s.example/b.ts\n#EXTINF:6,\nhttps://s.example/c.m4s?x=1\n'
    ));
    const lines = (await (await proxy(freshUrl())).text()).split('\n').filter((l) => l.startsWith('https://s.example'));
    expect(lines).toEqual([
      'https://s.example/redirect/a.txt?path=x%2Fy.ts&.m3u8=#.ts',
      'https://s.example/b.ts',
      'https://s.example/c.m4s?x=1#.ts',
    ]);
  });

  it('routes playlist URLs listed inside a media playlist, and bare URL lists, back through the proxy', async () => {
    safeFetchSpy.mockImplementation(async () => upstream(
      '#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6,\nhttps://s.example/inner/index.m3u8?t=1\n#EXTINF:6,\nhttps://s.example/seg.ts\n'
    ));
    const media = (await (await proxy(freshUrl())).text()).split('\n').filter((l) => l && !l.startsWith('#'));
    expect(media[0].startsWith('/api/manifest?url=')).toBe(true);
    expect(media[1]).toBe('https://s.example/seg.ts');

    safeFetchSpy.mockImplementation(async () => upstream('#EXTM3U\nhttps://s.example/v/low.m3u8\nhttps://s.example/v/high.m3u8\n'));
    const bare = (await (await proxy(freshUrl())).text()).split('\n').filter((l) => l && !l.startsWith('#'));
    expect(bare.every((l) => l.startsWith('/api/manifest?url='))).toBe(true);
  });

  it('seg=1 relays every segment through /api/segment and passes the flag to variants', async () => {
    safeFetchSpy.mockImplementation(async () => upstream('#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6,\nhttps://s.example/a.txt?p=1\n'));
    const body = await (await proxy(freshUrl(), '&seg=1&referer=https%3A%2F%2Fr.example%2F')).text();
    const token = body.match(/\/api\/segment\/([A-Za-z0-9_-]+)\.ts/);
    expect(token).not.toBeNull();
    const decoded = JSON.parse(Buffer.from(token[1], 'base64url').toString());
    expect(decoded.url).toBe('https://s.example/a.txt?p=1');
    expect(decoded.referer).toBe('https://r.example/');

    safeFetchSpy.mockImplementation(async () => upstream('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000\nv1.m3u8\n'));
    expect(await (await proxy(freshUrl(), '&seg=1')).text()).toMatch(/\/api\/manifest\?url=.*&seg=1/);
  });

  it('rejects unsafe segment targets', async () => {
    const res = await fetch(`${base}${segmentPath('http://127.0.0.1/x.png')}`);
    expect(res.status).toBe(400);
  });
});
