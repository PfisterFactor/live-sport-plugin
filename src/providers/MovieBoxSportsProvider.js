const BaseProvider = require('./BaseProvider');
const MatchEntity = require('../domain/MatchEntity');
const StreamEntity = require('../domain/StreamEntity');
const { getVisitorToken, makeMovieBoxRequest } = require('./movieboxCrypto');
const { manifestProxyUrl } = require('../proxyUrl');

const REFERER = 'https://sportslive.wine/';
const LIVE_STATUS = 'MatchIng';
/** Gateway match states mapped to catalog statuses; other states fall back to the start time. */
const CATALOG_STATUS = { [LIVE_STATUS]: 'live', MatchNotStart: 'upcoming' };

/**
 * MovieBox (aoneroom) live sports. The signed gateway lists football and other
 * fixtures; only matches in `MatchIng` state carry a playable HLS URL.
 */
class MovieBoxSportsProvider extends BaseProvider {
  constructor(opts) {
    super(opts);
    this.name = 'MovieBox Sports';
    this.sourceName = 'moviebox_sports';
  }

  /** Maps the aggregate feed's `matchList` to MatchEntity objects, dropping finished or id-less rows. */
  parseAggregate(list) {
    if (!Array.isArray(list)) return [];
    const matches = [];
    for (const item of list) {
      const id = item && (item.id || item.matchId);
      if (!id) continue;
      const home = (item.team1 && item.team1.name) || '';
      const away = (item.team2 && item.team2.name) || '';
      const title = home && away ? `${home} vs ${away}` : (home || away || 'Sports Event');
      matches.push(new MatchEntity({
        id: String(id),
        title,
        team1: home || null,
        team2: away || null,
        league: item.league || '',
        category: this.normalizeCategory(item.type),
        timestamp: item.startTime ? String(Number(item.startTime)) : '',
        status: CATALOG_STATUS[item.status] || '',
        sources: [{ source: this.sourceName, id: String(id) }],
      }));
    }
    return matches;
  }

  /** Builds streams from a match detail payload; empty unless the match is live. */
  extractStreams(detail) {
    const match = detail && (detail.match || detail);
    if (!match || (match.matchStatus || match.status) !== LIVE_STATUS) return [];

    const urls = [];
    for (const s of Array.isArray(match.playSource) ? match.playSource : []) {
      const url = s && (s.url || s.playUrl);
      if (typeof url === 'string' && url) urls.push({ url, label: s.quality || 'Live' });
    }
    if (!urls.length && typeof match.playPath === 'string' && match.playPath) {
      urls.push({ url: match.playPath, label: 'Live' });
    }

    const seen = new Set();
    const streams = [];
    for (const { url, label } of urls) {
      if (seen.has(url)) continue;
      seen.add(url);
      streams.push(new StreamEntity({
        name: 'MovieBox',
        title: label,
        url: manifestProxyUrl({ url, referer: REFERER, proxySegments: true }),
        behaviorHints: { notWebReady: true },
      }));
    }
    return streams;
  }

  async getMatches() {
    try {
      const fetchFn = this.proxyFetch.bind(this);
      const token = await getVisitorToken(fetchFn);
      const data = await makeMovieBoxRequest('/wefeed-tv-bff/sport/aggregate-v1', fetchFn, { token });
      return this.parseAggregate(data && (data.matchList || data.list));
    } catch (err) {
      console.warn(`[${this.name}] getMatches failed: ${err.message}`);
      return [];
    }
  }

  async resolveStream(sourceId) {
    if (!sourceId) return [];
    try {
      const fetchFn = this.proxyFetch.bind(this);
      const token = await getVisitorToken(fetchFn);
      const data = await makeMovieBoxRequest(`/wefeed-tv-bff/sport/detail-v1?matchId=${encodeURIComponent(sourceId)}`, fetchFn, { token });
      return this.extractStreams(data);
    } catch (err) {
      console.warn(`[${this.name}] resolveStream failed for ${sourceId}: ${err.message}`);
      return [];
    }
  }
}

module.exports = MovieBoxSportsProvider;
