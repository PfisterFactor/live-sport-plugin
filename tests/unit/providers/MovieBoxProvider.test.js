const { describe, it, expect } = require('bun:test');
const MovieBoxSportsProvider = require('../../../src/providers/MovieBoxSportsProvider');
const MovieBoxTVProvider = require('../../../src/providers/MovieBoxTVProvider');
const { buildHeaders } = require('../../../src/providers/movieboxCrypto');
const { makeCradle } = require('./fixtures/helpers');

describe('MovieBoxSportsProvider', () => {
  const p = new MovieBoxSportsProvider(makeCradle());

  it('parses fixtures into matches with epoch-millis dates', () => {
    const [m] = p.parseAggregate([
      { id: 77, team1: { name: 'Rennes' }, team2: { name: 'Lyon' }, type: 'football', league: 'Ligue 1', startTime: '1796570100000', status: 'MatchIng' },
      { team1: { name: 'no id' } },
    ]);
    expect(m.title).toBe('Rennes vs Lyon');
    expect(m.category).toBe('football');
    expect(m.date).toBe('1796570100000');
    expect(m.sources).toEqual([{ source: 'moviebox_sports', id: '77' }]);
  });

  it('maps gateway states to catalog statuses and leaves unknown states to the start time', () => {
    const statuses = p.parseAggregate([
      { id: 1, status: 'MatchIng' },
      { id: 2, status: 'MatchNotStart' },
      { id: 3, status: 'SomethingNew' },
    ]).map((m) => m.status);
    expect(statuses).toEqual(['live', 'upcoming', '']);
  });

  it('streams only live matches and falls back to playPath', () => {
    const live = p.extractStreams({ match: { status: 'MatchIng', playSource: [], playPath: 'https://x/a.m3u8' } });
    expect(live).toHaveLength(1);
    const proxied = new URL(live[0].url);
    expect(proxied.pathname).toBe('/api/manifest');
    expect(proxied.searchParams.get('url')).toBe('https://x/a.m3u8');
    expect(proxied.searchParams.get('referer')).toBe('https://sportslive.wine/');
    expect(proxied.searchParams.get('seg')).toBe('1');
    expect(p.extractStreams({ match: { status: 'MatchNotStart', playPath: 'https://x/a.m3u8' } })).toEqual([]);
    expect(p.extractStreams({ match: { status: 'MatchIng', playPath: '' } })).toEqual([]);
  });
});

describe('MovieBoxTVProvider', () => {
  const p = new MovieBoxTVProvider(makeCradle());

  it('keeps only sports channels as 24/7 networks', () => {
    expect(p.parseChannel({ channelId: 1, title: 'ESPN 2' }, 'US', 'United States').category).toBe('networks');
    expect(p.parseChannel({ channelId: 2, title: '48 Hours US' }, 'US', 'United States')).toBeNull();
    expect(p.parseChannel({ title: 'Sky Sports' }, 'GB', 'UK')).toBeNull();
  });

  it('dedupes stream URLs', () => {
    const s = p.extractStreams({ streams: [{ url: 'https://a/m.m3u8' }, { url: 'https://a/m.m3u8' }] });
    expect(s).toHaveLength(1);
  });
});

describe('movieboxCrypto.buildHeaders', () => {
  it('signs requests with timestamp-prefixed signature', () => {
    const h = buildHeaders('GET', '/x?b=2&a=1');
    expect(h['x-tr-signature']).toMatch(/^\d+\|2\|.+/);
    expect(h['x-client-token']).toMatch(/^\d+,[0-9a-f]{32}$/);
  });
});
