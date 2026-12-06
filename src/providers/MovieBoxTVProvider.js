const BaseProvider = require('./BaseProvider');
const MatchEntity = require('../domain/MatchEntity');
const StreamEntity = require('../domain/StreamEntity');
const { getVisitorToken, makeMovieBoxRequest } = require('./movieboxCrypto');

const PRIORITY_CODES = ['US', 'IN', 'CA', 'ES', 'MX', 'DE', 'FR', 'IT', 'NL', 'BR', 'AR', 'PT', 'TR', 'RU'];
const COUNTRY_LIMIT = 20;
const MAX_PAGES = 8;
const CONCURRENCY = 4;

/** The gateway lists every TV channel; only sports ones belong in this addon. */
const SPORT_CHANNEL_RE = /sport|espn|\bfox\s*sports|\bfs[12]\b|\bnfl\b|\bnba\b|\bnhl\b|\bmlb\b|\bufc\b|\bwwe\b|\bdazn\b|\btnt\b|\bbein\b|\bsky\s*sports|\bbt\s*sport|\bsuper\s*sport|\beurosport|\bgolf|\btennis|\bracing|\bmotor|\bf1\b|\bcricket|\bstar\s*sports|\bsony\s*ten|\bwillow|\bmovistar\s*(deportes|liga)|\bdeportes|\bfutbol|\bfootball|\bsoccer|\bboxing|\bfight/i;

/**
 * MovieBox (aoneroom) live TV channels, restricted to 24/7 sports channels.
 */
class MovieBoxTVProvider extends BaseProvider {
  constructor(opts) {
    super(opts);
    this.name = 'MovieBox TV';
    this.sourceName = 'moviebox_tv';
  }

  /** Maps one channel row to a 24/7 MatchEntity, or null when it is not a sports channel. */
  parseChannel(item, countryCode, countryName) {
    const channelId = item && (item.channelId || item.id);
    if (!channelId) return null;
    const idStr = String(channelId);
    const title = item.title || item.name || item.channelName || idStr;
    if (!SPORT_CHANNEL_RE.test(title)) return null;
    return new MatchEntity({
      id: `moviebox_tv_${idStr}`,
      title,
      category: 'networks',
      date: '',
      popular: countryCode === 'US' ? '1' : '0',
      league: countryName || countryCode || '',
      sources: [{ source: this.sourceName, id: idStr }],
    });
  }

  /** Builds streams from a channel detail payload. */
  extractStreams(detail) {
    const ch = detail && (detail.channel || detail);
    if (!ch) return [];
    const candidates = [];
    for (const s of Array.isArray(ch.streams) ? ch.streams : []) {
      const url = s && (s.url || s.playUrl || s.liveUrl);
      if (typeof url === 'string' && url) candidates.push({ url, label: s.name || 'Live TV' });
    }
    if (!candidates.length) {
      const url = ch.liveUrl || ch.url || ch.playUrl;
      if (typeof url === 'string' && url) candidates.push({ url, label: 'Live TV' });
    }
    const seen = new Set();
    const streams = [];
    for (const { url, label } of candidates) {
      if (seen.has(url)) continue;
      seen.add(url);
      streams.push(new StreamEntity({ name: 'MovieBox TV', title: label, url, behaviorHints: { notWebReady: true } }));
    }
    return streams;
  }

  /** Fetches every channel page for one country and returns its sports channels. */
  async fetchCountryChannels(country, fetchFn, token) {
    const code = country && (country.countryCode || country.code);
    if (!code) return [];
    const name = country.countryName || code;
    const out = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      try {
        const data = await makeMovieBoxRequest(
          `/wefeed-tv-bff/live/tv-channel-list-by-country?countryCode=${encodeURIComponent(code)}&page=${page}&perPage=100`,
          fetchFn,
          { token },
        );
        const list = data && (data.items || data.list);
        if (!Array.isArray(list)) break;
        for (const ch of list) {
          const entity = this.parseChannel(ch, code, name);
          if (entity) out.push(entity);
        }
        if (!(data.pager && data.pager.hasMore)) break;
      } catch (err) {
        console.warn(`[${this.name}] channels for ${code} page ${page} failed: ${err.message}`);
        break;
      }
    }
    return out;
  }

  async getMatches() {
    try {
      const fetchFn = this.proxyFetch.bind(this);
      const token = await getVisitorToken(fetchFn);
      const data = await makeMovieBoxRequest('/wefeed-tv-bff/live/tv-country-list', fetchFn, { token });
      const countries = data && (data.items || data.list);
      if (!Array.isArray(countries)) return [];

      const rank = (c) => { const i = PRIORITY_CODES.indexOf(c.countryCode || c.code || ''); return i === -1 ? Infinity : i; };
      const selected = [...countries]
        .sort((a, b) => (rank(a) - rank(b)) || ((b.channelCount || 0) - (a.channelCount || 0)))
        .slice(0, COUNTRY_LIMIT);

      const all = [];
      for (let i = 0; i < selected.length; i += CONCURRENCY) {
        const chunks = await Promise.all(selected.slice(i, i + CONCURRENCY).map((c) => this.fetchCountryChannels(c, fetchFn, token)));
        for (const c of chunks) all.push(...c);
      }
      return all;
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
      const data = await makeMovieBoxRequest(`/wefeed-tv-bff/live/tv-channel?channelId=${encodeURIComponent(sourceId)}`, fetchFn, { token });
      return this.extractStreams(data);
    } catch (err) {
      console.warn(`[${this.name}] resolveStream failed for ${sourceId}: ${err.message}`);
      return [];
    }
  }
}

module.exports = MovieBoxTVProvider;
