const { describe, test, expect } = require('bun:test');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { signPayload, verifyPayload, normalizePayload } = require('../../../src/services/DashPayload');

const MODULE_PATH = require.resolve('../../../src/services/DashPayload');

const signer = crypto.createHash('sha256').update('dash-payload-unit-tests').digest('hex');
const otherSigner = crypto.createHash('sha256').update('some-other-signer').digest('hex');

const KEY_HEX = 'ca0b64b84edb4f20eb1e135ff03db4f7';
const KID_HEX = '18e6af4a0daf2a1fdfbdc5b541520c88';

const base = () => ({
  mpdUrl: 'https://otte.live.fly.ww.aiv-cdn.net/fra-nitro/out/v1/ab9d1f/cenc.mpd',
  key: KEY_HEX,
  kid: KID_HEX,
  headers: { 'User-Agent': 'okhttp/4.9.2' }
});

describe('DashPayload signing', () => {
  test('round-trips a payload', () => {
    const signed = signPayload(base(), { secret: signer });
    const result = verifyPayload(signed, { secret: signer });

    expect(result.ok).toBe(true);
    expect(result.payload).toMatchObject({ mpdUrl: base().mpdUrl, key: KEY_HEX, kid: KID_HEX });
    expect(result.payload.headers['User-Agent']).toBe('okhttp/4.9.2');
  });

  test('is deterministic for the same payload (no random nonce in the token)', () => {
    expect(signPayload(base(), { secret: signer })).toBe(signPayload(base(), { secret: signer }));
  });

  test('rejects a tampered payload body', () => {
    const signed = signPayload(base(), { secret: signer });
    const [body, sig] = signed.split('.');
    const decoded = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    decoded.mpdUrl = 'http://169.254.169.254/latest/meta-data/';
    const forged = `${Buffer.from(JSON.stringify(decoded)).toString('base64url')}.${sig}`;

    expect(verifyPayload(forged, { secret: signer })).toMatchObject({ ok: false, code: 'BAD_SIGNATURE' });
  });

  test('rejects a token signed by a different key', () => {
    const signed = signPayload(base(), { secret: otherSigner });
    expect(verifyPayload(signed, { secret: signer })).toMatchObject({ ok: false, code: 'BAD_SIGNATURE' });
  });

  test('rejects a signature of a different length without throwing', () => {
    const signed = signPayload(base(), { secret: signer });
    const [body] = signed.split('.');
    // timingSafeEqual throws on length mismatch; a 403 must not become a 500
    expect(() => verifyPayload(`${body}.short`, { secret: signer })).not.toThrow();
    expect(verifyPayload(`${body}.short`, { secret: signer })).toMatchObject({ ok: false, code: 'BAD_SIGNATURE' });
  });

  test('rejects an expired token and accepts one that has not expired yet', () => {
    const now = 1_700_000_000_000;
    const expired = signPayload(base(), { secret: signer, ttlSec: 60, now });
    expect(verifyPayload(expired, { secret: signer, now: now + 61_000 })).toMatchObject({ ok: false, code: 'EXPIRED' });
    expect(verifyPayload(expired, { secret: signer, now: now + 30_000 }).ok).toBe(true);
  });

  test('catalogue tokens (no ttl) never expire', () => {
    const catalogue = signPayload(base(), { secret: signer });
    expect(verifyPayload(catalogue, { secret: signer, now: Date.now() + 30 * 24 * 3600 * 1000 }).ok).toBe(true);
  });

  test('flags missing, malformed and oversized tokens', () => {
    expect(verifyPayload('', { secret: signer })).toMatchObject({ ok: false, code: 'MISSING', status: 400 });
    expect(verifyPayload(undefined, { secret: signer })).toMatchObject({ ok: false, code: 'MISSING' });
    expect(verifyPayload('no-dot-here', { secret: signer })).toMatchObject({ ok: false, code: 'MALFORMED' });
    expect(verifyPayload(`${'a'.repeat(9000)}.sig`, { secret: signer }))
      .toMatchObject({ ok: false, code: 'TOKEN_TOO_LARGE', status: 403 });
  });

  test('refuses to sign a payload with an invalid key or mpdUrl', () => {
    expect(() => signPayload({ ...base(), key: 'not-hex' }, { secret: signer })).toThrow();
    expect(() => signPayload({ ...base(), mpdUrl: 'file:///etc/passwd' }, { secret: signer })).toThrow();
  });

  test('drops headers outside the allowlist and any CRLF injection', () => {
    const payload = normalizePayload({
      ...base(),
      headers: {
        'User-Agent': 'ua',
        Referer: 'https://ok.example/',
        Cookie: 'session=abc',
        Authorization: 'Bearer x',
        'X-Evil': 'y\r\nHost: internal'
      }
    });

    expect(Object.keys(payload.headers)).toEqual(['User-Agent', 'Referer']);
    expect(payload.headers.Cookie).toBeUndefined();
  });

  test('normalises a dashed KID and rejects a malformed one', () => {
    expect(normalizePayload({ ...base(), kid: '18E6AF4A-0DAF-2A1F-DFBD-C5B541520C88' }).kid).toBe(KID_HEX);
    expect(normalizePayload({ ...base(), kid: 'nope' }).kid).toBe('');
  });
});

describe('DashPayload generated key', () => {
  /** Loads a fresh copy of the module so its cached key starts empty. */
  const freshModule = () => {
    delete require.cache[MODULE_PATH];
    return require(MODULE_PATH);
  };

  /** Runs `fn` with DASH_SIGN_SECRET unset and STATE_DIRECTORY at `dir`. */
  const withStateDir = (dir, fn) => {
    const saved = { secret: process.env.DASH_SIGN_SECRET, state: process.env.STATE_DIRECTORY };
    delete process.env.DASH_SIGN_SECRET;
    process.env.STATE_DIRECTORY = dir;
    try {
      return fn();
    } finally {
      if (saved.secret === undefined) delete process.env.DASH_SIGN_SECRET; else process.env.DASH_SIGN_SECRET = saved.secret;
      if (saved.state === undefined) delete process.env.STATE_DIRECTORY; else process.env.STATE_DIRECTORY = saved.state;
      delete require.cache[MODULE_PATH];
    }
  };

  test('a link signed before a restart still verifies after it', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dash-state-'));
    try {
      withStateDir(dir, () => {
        const signed = freshModule().signPayload(base(), { ttlSec: 60 });
        expect(freshModule().verifyPayload(signed).ok).toBe(true);
        expect(fs.readFileSync(path.join(dir, 'dash-sign-secret'), 'utf8')).toMatch(/^[0-9a-f]{64}$/);
      });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('an unusable state directory falls back to a per-process key', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dash-state-'));
    const blocker = path.join(dir, 'file');
    fs.writeFileSync(blocker, 'not a directory');
    try {
      withStateDir(blocker, () => {
        const mod = freshModule();
        const signed = mod.signPayload(base(), { ttlSec: 60 });
        expect(mod.verifyPayload(signed).ok).toBe(true);
        expect(freshModule().verifyPayload(signed)).toMatchObject({ ok: false, code: 'BAD_SIGNATURE' });
      });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
