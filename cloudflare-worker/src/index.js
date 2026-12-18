const APP_ORIGIN = "https://da20041110-del.github.io";
const MUSICBRAINZ_BASE = "https://musicbrainz.org/ws/2/";
const USER_AGENT = "VINYL-LIBRARY/0.1.0 (https://github.com/da20041110-del/vinyl-library)";
const MIN_INTERVAL_MS = 1100;
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const MAX_CACHE_ENTRIES = 200;
const SEARCH_REVISION = "discogs-diagnostics-v29";
const VINYL_FORMAT_QUERY = '(format:vinyl OR format:"7 vinyl" OR format:"10 vinyl" OR format:"12 vinyl" OR format:"8 vinyl" OR format:"9 vinyl" OR format:"11 vinyl")';
const TRACK_BUDGET_MS = 42000;
const QUICK_MB_BROWSES = 2;
const QUICK_NAMED_DETAILS = 2;
const QUICK_DISCOGS_DETAILS = 3;
const DISCOGS_CANDIDATES = 6;
const MB_CANDIDATES = 12;
const DISCOGS_BASE = "https://api.discogs.com/";
const DISCOGS_USER_AGENT = "VINYL-LIBRARY/0.2.0 +https://github.com/da20041110-del/vinyl-library";
const MBID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function jsonResponse(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...extraHeaders },
  });
}

function corsHeaders(origin) {
  const headers = { "access-control-allow-methods": "GET, OPTIONS", "access-control-allow-headers": "Content-Type", "access-control-max-age": "86400", vary: "Origin" };
  if (origin === APP_ORIGIN) headers["access-control-allow-origin"] = APP_ORIGIN;
  return headers;
}

function escapeLucenePhrase(value) {
  return value.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replace(/[\u0000-\u001f]/g, " ").trim();
}

function artistName(item) {
  return (item["artist-credit"] || [])
    .map(part => typeof part === "string" ? part : (part.name || part.artist?.name || ""))
    .join("")
    .trim();
}

function rankReleaseGroups(items, query) {
  const normalized = query.toLocaleLowerCase().trim();
  const secondaryPenalties = {
    "compilation": 300,
    "live": 220,
    "soundtrack": 180,
    "remix": 180,
    "dj-mix": 200,
    "demo": 170,
    "mixtape/street": 160,
    "field recording": 150,
    "interview": 150,
    "spokenword": 150,
    "audiobook": 150,
    "audio drama": 150,
    "karaoke": 150,
  };

  return items.map(item => {
    const artist = artistName(item);
    const title = (item.title || "").toLocaleLowerCase();
    const artistLower = artist.toLocaleLowerCase();
    const secondaryTypes = (item["secondary-types"] || []).map(type => String(type).toLocaleLowerCase());
    let relevance = 0;

    // Match strength: exact artist > artist partial > exact title > title partial.
    if (artistLower === normalized) relevance = 1000;
    else if (artistLower.includes(normalized)) relevance = 700;
    else if (title === normalized) relevance = 600;
    else if (title.includes(normalized)) relevance = 400;

    // Prefer standard studio albums, then EPs. Penalize special release types.
    if (item["primary-type"] === "Album") relevance += 100;
    else if (item["primary-type"] === "EP") relevance += 70;
    else if (item["primary-type"] === "Single") relevance += 40;

    for (const type of secondaryTypes) relevance -= secondaryPenalties[type] || 0;
    if ((item.releases || []).some(release => release.status === "Official")) relevance += 10;

    return { ...item, artist, relevance };
  }).sort((a, b) =>
    b.relevance - a.relevance ||
    (b.score || 0) - (a.score || 0) ||
    String(a["first-release-date"] || "").localeCompare(String(b["first-release-date"] || ""))
  );
}

function recordingScore(item, query = "Creep", artist = "Radiohead") {
  const title = String(item.title || "").toLocaleLowerCase().trim();
  const artistText = artistName(item).toLocaleLowerCase().trim();
  const targetTitle = String(query || "").toLocaleLowerCase().trim();
  const targetArtist = String(artist || "").toLocaleLowerCase().trim();
  let score = 0;
  if (title === targetTitle) score += 1000;
  else if (title.includes(targetTitle)) score += 500;
  if (targetArtist && artistText === targetArtist) score += 500;
  else if (targetArtist && artistText.includes(targetArtist)) score += 250;
  return score;
}

function normalizeMatch(value) {
  return String(value || "").normalize("NFKD").replace(/\p{M}/gu, "").toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}
function trackMatches(value, target) {
  const a = normalizeMatch(value), b = normalizeMatch(target);
  return Boolean(a && b && (a === b || (b.length >= 4 && a.startsWith(b + " "))));
}
function artistMatches(value, target) {
  if (!target) return true;
  const a = normalizeMatch(value), b = normalizeMatch(target);
  return Boolean(a && b && (a === b || a.startsWith(b + " ") || a.endsWith(" " + b) || a.includes(" " + b + " ")));
}
function mergeTrackResults(primary, secondary) {
  const results = [...primary];
  // Only merge confidently identified editions; keep different pressings.
  const country = value => ({us:"us","united states":"us",gb:"gb",uk:"gb","united kingdom":"gb",jp:"jp",japan:"jp",de:"de",germany:"de",fr:"fr",france:"fr"})[normalizeMatch(value)] || normalizeMatch(value);
  for (const item of secondary) {
    const cats = (item.labels || []).map(x => normalizeMatch(x.catalogNumber)).filter(x => x && x !== "none");
    const match = results.find(x => x.source !== "Discogs" && cats.length && normalizeMatch(x.title) === normalizeMatch(item.title)
      && normalizeMatch(x.artist) === normalizeMatch(item.artist)
      && x.date && item.date && String(x.date).slice(0,4) === String(item.date).slice(0,4)
      && x.country && item.country && country(x.country) === country(item.country)
      && x.barcode && item.barcode && String(x.barcode).replace(/\D/g,"") === String(item.barcode).replace(/\D/g,"")
      && (x.labels || []).some(l => cats.includes(normalizeMatch(l.catalogNumber))));
    if (match) { match.discogsSourceUrl = item.sourceUrl; continue; }
    results.push(item);
  }
  return results;
}
async function readSource(promise) {
  try {
    const response = await promise;
    if (!response.ok) return { status: "unavailable", results: [] };
    const data = await response.json();
    return { ...data, status: data.status || "ok", results: Array.isArray(data.results) ? data.results : [] };
  } catch { return { status: "unavailable", results: [] }; }
}

// Small search-hint dictionary for familiar transliterations. Results must
// still be returned by MusicBrainz, rather than fabricated from these hints.
const KANA_SEARCH_HINTS = {
  artist: [
    ["Soul For Real", "ソウルフォーリアル", "ソウルフォーリール"],
    ["Radiohead", "レディオヘッド", "レディオヘッド"],
    ["Sade", "シャーデー", "シャーデイ"],
    ["The Beatles", "ビートルズ", "ザビートルズ"],
    ["Michael Jackson", "マイケルジャクソン"],
    ["Stevie Wonder", "スティーヴィーワンダー", "スティービーワンダー"],
    ["Marvin Gaye", "マーヴィンゲイ", "マービンゲイ"],
    ["Earth, Wind & Fire", "アースウィンドアンドファイアー", "アースウインドアンドファイアー"],
    ["Boyz II Men", "ボーイズツーメン", "ボーイズトゥメン"],
    ["Mary J. Blige", "メアリージェイブライジ"],
    ["Aaliyah", "アリーヤ"], ["TLC", "ティーエルシー"],
    ["Usher", "アッシャー"], ["Beyoncé", "ビヨンセ"], ["Prince", "プリンス"],
    ["Whitney Houston", "ホイットニーヒューストン"],
    ["Janet Jackson", "ジャネットジャクソン"]
  ],
  recording: [
    ["Every Little Thing I Do", "エヴリリトルシングアイドゥ", "エブリリトルシングアイドゥ", "エヴリーリトルシングアイドゥ", "エブリーリトルシングアイドゥ"],
    ["Creep", "クリープ"], ["Smooth Operator", "スムースオペレーター", "スムーズオペレーター"],
    ["Billie Jean", "ビリージーン"], ["September", "セプテンバー"],
    ["Let It Be", "レットイットビー"], ["No Scrubs", "ノースクラブス"]
  ]
};
function toKatakana(value) {
  return String(value || "").normalize("NFKC").replace(/[\u3041-\u3096]/g, c => String.fromCharCode(c.charCodeAt(0) + 0x60));
}
function kanaKey(value) {
  return toKatakana(value).toLocaleLowerCase().replace(/[^\p{L}\p{N}ー]+/gu, "");
}
function hintMatches(type, query) {
  const key = kanaKey(query);
  if (key.length < 2 || !/[\u30a1-\u30fa]/.test(key)) return [];
  return (KANA_SEARCH_HINTS[type] || []).filter(([, ...aliases]) => aliases.some(alias => kanaKey(alias).startsWith(key))).map(([name]) => name).slice(0,4);
}
export function buildSuggestionQuery(type, rawQuery, rawArtist = "") {
  const query = String(rawQuery).normalize("NFKC").trim();
  const kata = toKatakana(query);
  const hira = kata.replace(/[\u30a1-\u30f6]/g, c => String.fromCharCode(c.charCodeAt(0) - 0x60));
  const variants = [...new Set([query,kata,hira,...hintMatches(type,query)])];
  const terms = [];
  for (const variant of variants) {
    const phrase = escapeLucenePhrase(variant);
    terms.push(type + ':"' + phrase + '"', 'alias:"' + phrase + '"');
    // Escape punctuation before constructing a trailing wildcard search.
    const prefix = variant.replace(/([+\-!(){}\[\]^"~*?:\\/&|])/g, "\\$1").trim().split(/\s+/).filter(Boolean);
    if (prefix.length) {
      const last = prefix.pop();
      const expression = [...prefix, last + "*"].join(" AND ");
      // Apply the field to all prefix tokens rather than the default index.
      const clause = field => "(" + expression.split(" AND ").map(term=>field+":"+term).join(" AND ") + ")";
      terms.push(clause(type), clause("alias"));
    }
  }
  let result = "(" + [...new Set(terms)].join(" OR ") + ")";
  if (type === "recording" && rawArtist.trim()) {
    const selected = rawArtist.normalize("NFKC").trim();
    const mapped = hintMatches("artist",selected);
    const artistNames = [...new Set([selected,...mapped])];
    if (!/[\u3040-\u30ff]/.test(selected) || mapped.length) {
      result += " AND (" + artistNames.map(a=>'artistname:"'+escapeLucenePhrase(a)+'"').join(" OR ") + ")";
    }
  }
  return result;
}

function allowedLookup(path) {
  const match = path.match(/^\/(release-group|release)\/([0-9a-f-]{36})$/i);
  if (!match || !MBID_PATTERN.test(match[2])) return null;
  return { entity: match[1].toLowerCase(), mbid: match[2] };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin");
    const headers = corsHeaders(origin);
    if (origin && origin !== APP_ORIGIN) return jsonResponse({ error: "Origin not allowed." }, 403, headers);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
    if (url.pathname === "/api/health" && request.method === "GET") return jsonResponse({ ok: true, service: "vinyl-library-api", discogsSecretOnWorker: Boolean(env.DISCOGS_TOKEN), revision: SEARCH_REVISION }, 200, headers);
    if (url.pathname === "/api/diagnostics" && request.method === "GET") {
      const id = env.MUSICBRAINZ_QUEUE.idFromName("discogs-global-queue");
      const stub = env.MUSICBRAINZ_QUEUE.get(id);
      const response = await stub.fetch("https://queue.internal/diagnostics", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
      const body = await response.text();
      let queue = {};
      try { queue = JSON.parse(body); } catch {}
      return jsonResponse({ workerSecretConfigured: Boolean(env.DISCOGS_TOKEN), queueSecretConfigured: Boolean(queue.discogsSecretConfigured), queueDiagnostics: queue, revision: SEARCH_REVISION }, 200, headers);
    }
    if (request.method !== "GET") return jsonResponse({ error: "Method not allowed." }, 405, headers);

    let task;
    if (url.pathname === "/api/suggest") {
      const type = (url.searchParams.get("type") || "").trim();
      const query = (url.searchParams.get("query") || "").trim();
      if (!["artist", "recording"].includes(type)) return jsonResponse({ error: "候補の種類が正しくありません。" }, 400, headers);
      if (query.length < 2) return jsonResponse({ suggestions: [] }, 200, headers);
      if (query.length > 80) return jsonResponse({ error: "検索語は80文字以内にしてください。" }, 400, headers);
      const artist = (url.searchParams.get("artist") || "").trim().slice(0,120);
      task = {
        path: type + "/",
        suggestMode: type,
        suggestQuery: query,
        params: { query: buildSuggestionQuery(type, query, artist), fmt: "json", limit: "25" },
      };
    } else if (url.pathname === "/api/artist-tracks") {
      const artist = (url.searchParams.get("artist") || "").normalize("NFKC").trim();
      if (!artist || artist.length > 120 || !/[\p{L}\p{N}]/u.test(artist)) {
        return jsonResponse({ error: "アーティスト名を確認してください。" }, 400, headers);
      }
      task = { path: "recording/", searchMode: "artist-tracks", searchArtist: artist, deadline: Date.now() + 9000,
        params: { query: `artistname:"${escapeLucenePhrase(artist)}"`, fmt: "json", limit: "100" } };
    } else if (url.pathname === "/api/track-search") {
      const query = (url.searchParams.get("query") || "").trim();
      const artist = (url.searchParams.get("artist") || "").trim();
      if (!query) return jsonResponse({ error: "曲名を入力してください。" }, 400, headers);
      if (query.length > 120 || artist.length > 120) return jsonResponse({ error: "検索語は120文字以内にしてください。" }, 400, headers);
      const phrase = escapeLucenePhrase(query);
      const artistPhrase = artist ? ` AND artist:"${escapeLucenePhrase(artist)}"` : "";
      task = {
        path: "recording/",
        searchMode: "track-vinyl",
        quick: url.searchParams.get("mode") === "quick",
        searchQuery: query,
        searchArtist: artist,
        recordingParams: { query: `recording:"${phrase}"${artistPhrase} AND ${VINYL_FORMAT_QUERY}`, fmt: "json", limit: "100" },
      };
    } else if (url.pathname === "/api/search") {
      const query = (url.searchParams.get("query") || "").trim();
      if (!query) return jsonResponse({ error: "検索語を入力してください。" }, 400, headers);
      if (query.length > 120) return jsonResponse({ error: "検索語は120文字以内にしてください。" }, 400, headers);
      const phrase = escapeLucenePhrase(query);
      task = {
        path: "release-group/",
        searchMode: "artist-first",
        searchQuery: query,
        artistParams: { query: `artist:"${phrase}"`, fmt: "json", limit: "5" },
        titleParams: { query: `releasegroup:"${phrase}"`, fmt: "json", limit: "25" },
      };
    } else {
      const lookup = allowedLookup(url.pathname.replace(/^\/api/, ""));
      if (!lookup) return jsonResponse({ error: "Not found." }, 404, headers);
      const inc = lookup.entity === "release-group" ? "releases+artist-credits" : "recordings+labels";
      task = { path: `${lookup.entity}/${lookup.mbid}`, params: { inc, fmt: "json" } };
    }

    const id = env.MUSICBRAINZ_QUEUE.idFromName("musicbrainz-global-queue");
    const stub = env.MUSICBRAINZ_QUEUE.get(id);
    try {
      if (task.searchMode === "track-vinyl") {
        const deadline = Date.now() + TRACK_BUDGET_MS;
        const send = (target, path, body) => target.fetch("https://queue.internal/" + path, {
          method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
        });
        const discogsStub = env.MUSICBRAINZ_QUEUE.get(env.MUSICBRAINZ_QUEUE.idFromName("discogs-global-queue"));
        const [primary, secondary] = await Promise.all([
          readSource(send(stub, "request", { ...task, deadline })),
          env.DISCOGS_TOKEN
            ? readSource(send(discogsStub, "discogs", { title: task.searchQuery, artist: task.searchArtist, quick: task.quick, deadline }))
            : Promise.resolve({ status: "not_configured", results: [] }),
        ]);
        const results = mergeTrackResults(primary.results, secondary.results);
        return jsonResponse({ ...primary, results, resultCount: results.length,
          primaryResultCount: primary.results.length, secondaryResultCount: secondary.results.length,
          primarySourceStatus: primary.status, secondarySourceStatus: secondary.status,
          discogsRetryAfterSeconds: secondary.retryAfterSeconds || null,
          mergedDuplicateCount: primary.results.length + secondary.results.length - results.length,
          quick: task.quick,
          quickStopped: Boolean(primary.quickStopped || secondary.quickStopped),
          truncated: Boolean(primary.truncated || secondary.truncated || primary.status === "partial" || secondary.status === "partial"),
          cached: Boolean(primary.cached && secondary.cached), revision: SEARCH_REVISION,
          note: "MusicBrainzとDiscogsを独立して検索します。",
        }, 200, headers);
      }
      const response = await stub.fetch("https://queue.internal/request", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(task),
      });
      const body = await response.text();
      return new Response(body, { status: response.status, headers: { ...headers, "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
    } catch {
      return jsonResponse({ error: "検索サーバーに接続できませんでした。少し待ってから再度お試しください。" }, 502, headers);
    }
  },
};

export class MusicBrainzQueue {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.queue = Promise.resolve();
  }

  async fetch(request) {
    if (request.method === "POST" && new URL(request.url).pathname === "/diagnostics") {
      const cooldown = Number(await this.ctx.storage.get("discogsCooldownUntil") || 0);
      const lastResponse = await this.ctx.storage.get("discogsLastResponse") || null;
      return jsonResponse({ discogsSecretConfigured: Boolean(this.env.DISCOGS_TOKEN), service: "search-queue", discogsRetryAfterSeconds: Math.max(0, Math.ceil((cooldown - Date.now()) / 1000)), lastResponse });
    }
    if (request.method !== "POST") return jsonResponse({ error: "Method not allowed." }, 405);
    let payload;
    try { payload = await request.json(); } catch { return jsonResponse({ error: "Invalid request." }, 400); }
    if (new URL(request.url).pathname === "/discogs") {
      const job = this.queue.then(() => this.requestDiscogs(payload));
      this.queue = job.catch(() => undefined);
      return job;
    }
    const isSearchTask = payload?.searchMode === "artist-first"
      && payload.artistParams && typeof payload.artistParams === "object"
      && payload.titleParams && typeof payload.titleParams === "object";
    const isTrackTask = payload?.searchMode === "track-vinyl"
      && payload.recordingParams && typeof payload.recordingParams === "object";
    const isSuggestTask = ["artist", "recording"].includes(payload?.suggestMode)
      && payload.params && typeof payload.params === "object";
    const isLookupTask = payload?.params && typeof payload.params === "object";
    if (!payload || typeof payload.path !== "string" || (!isSearchTask && !isTrackTask && !isSuggestTask && !isLookupTask)) {
      return jsonResponse({ error: "Invalid request." }, 400);
    }
    if (!/^(artist\/|recording\/|recording\/[0-9a-f-]{36}$|release-group\/|release-group\/[0-9a-f-]{36}$|release\/|release\/[0-9a-f-]{36}$)/i.test(payload.path)) {
      return jsonResponse({ error: "Invalid MusicBrainz resource." }, 400);
    }
    const task = this.queue.then(async () => {
      this.deadline = payload.searchMode === "artist-tracks" ? Number(payload.deadline) || Date.now() + 9000
        : payload.searchMode === "track-vinyl" ? Number(payload.deadline) || Date.now() + TRACK_BUDGET_MS : Infinity;
      try { return await this.requestMusicBrainz(payload); } finally { this.deadline = Infinity; }
    });
    this.queue = task.catch(() => undefined);
    return task;
  }

  async fetchMusicBrainz(resource, params) {
    const apiUrl = new URL(resource, MUSICBRAINZ_BASE);
    apiUrl.search = new URLSearchParams(params).toString();

    // MusicBrainz may temporarily return 503 even when requests are spaced
    // at the documented minimum interval. Retry a small number of times with
    // backoff, while still enforcing the shared global request throttle.
    for (let attempt = 0; attempt < 3; attempt++) {
      const lastRequestAt = (await this.ctx.storage.get("lastRequestAt")) || 0;
      const waitMs = Math.max(0, lastRequestAt + MIN_INTERVAL_MS - Date.now());
      if (Date.now() + waitMs >= (this.deadline ?? Infinity)) return { error: jsonResponse({ error: "Search budget exhausted." }, 504) };
      if (waitMs > 0) await new Promise(resolve => setTimeout(resolve, waitMs));
      await this.ctx.storage.put("lastRequestAt", Date.now());

      let response;
      try {
        response = await fetch(apiUrl, {
          headers: { accept: "application/json", "user-agent": USER_AGENT },
          signal: AbortSignal.timeout(Math.max(1, Math.min(8000, (this.deadline ?? Infinity) - Date.now()))),
        });
      } catch {
        return { error: jsonResponse({ error: "MusicBrainzに接続できませんでした。時間をおいて再度お試しください。" }, 502) };
      }

      if (response.status === 503) {
        if (attempt < 2) {
          const retryDelay = 2000 * (attempt + 1);
          if (Date.now() + retryDelay >= (this.deadline ?? Infinity)) return { error: jsonResponse({ error: "Search budget exhausted." }, 504) };
          await new Promise(resolve => setTimeout(resolve, retryDelay));
          continue;
        }
        return { error: jsonResponse({ error: "MusicBrainzが混み合っています。少し待ってから再度お試しください。" }, 503) };
      }
      if (!response.ok) return { error: jsonResponse({ error: "MusicBrainzから正常な応答がありませんでした。", status: response.status }, 502) };
      try {
        return { data: await response.json() };
      } catch {
        return { error: jsonResponse({ error: "MusicBrainzの応答を読み取れませんでした。" }, 502) };
      }
    }
    return { error: jsonResponse({ error: "MusicBrainzが混み合っています。少し待ってから再度お試しください。" }, 503) };
  }

  async fetchDiscogs(path, params = {}, deadline = Date.now() + TRACK_BUDGET_MS) {
    if (!this.env.DISCOGS_TOKEN) return { notConfigured: true };
    const cooldown = Number(await this.ctx.storage.get("discogsCooldownUntil") || 0);
    if (cooldown > Date.now()) return { error: true, status: 429, retryAfterSeconds: Math.ceil((cooldown - Date.now()) / 1000) };
    const last = (await this.ctx.storage.get("discogsLastRequestAt")) || 0;
    const wait = Math.max(0, last + 2000 - Date.now());
    if (Date.now() + wait >= deadline) return { error: true, status: 504 };
    if (wait) await new Promise(resolve => setTimeout(resolve, wait));
    await this.ctx.storage.put("discogsLastRequestAt", Date.now());
    const apiUrl = new URL(path, DISCOGS_BASE);
    apiUrl.search = new URLSearchParams(params).toString();
    try {
      const response = await fetch(apiUrl, {
        headers: { accept: "application/json", "user-agent": DISCOGS_USER_AGENT, authorization: `Discogs token=${this.env.DISCOGS_TOKEN}` },
        signal: AbortSignal.timeout(Math.max(1, Math.min(6000, deadline - Date.now()))),
      });
      // Record only allowlisted numeric rate-limit information. No URL, query,
      // token, raw headers, response body, user identity or IP is retained.
      const numericHeader = name => {
        const value = response.headers.get(name);
        return value !== null && /^\d+$/.test(value.trim()) && Number.isSafeInteger(Number(value)) ? Number(value) : null;
      };
      const remaining = numericHeader("X-Discogs-Ratelimit-Remaining");
      const previous = await this.ctx.storage.get("discogsLastResponse") || {};
      const observed = {
        observedAt: new Date().toISOString(),
        httpStatus: response.status,
        limit: numericHeader("X-Discogs-Ratelimit"),
        used: numericHeader("X-Discogs-Ratelimit-Used"),
        remaining,
        consecutive429: response.status === 429 ? Math.min(1000,(Number(previous.consecutive429)||0)+1) : 0,
        retryAfterSeconds: null
      };
      if (response.status === 429 || (remaining !== null && Number.isFinite(remaining) && remaining <= 0)) {
        const raw = response.headers.get("Retry-After");
        const seconds = raw !== null && /^\d+$/.test(raw.trim()) ? Number(raw) : raw ? Math.ceil((Date.parse(raw) - Date.now()) / 1000) : 60;
        const backoff = response.status === 429 ? Math.min(900,60 * 2 ** Math.min(4,observed.consecutive429-1)) : 60;
        const pause = Number.isFinite(seconds) ? Math.max(backoff, seconds) : backoff;
        observed.retryAfterSeconds = pause;
        await this.ctx.storage.put("discogsCooldownUntil", Date.now() + pause * 1000);
        await this.ctx.storage.put("discogsLastResponse", observed);
        if (response.status === 429) return { error: true, status: 429, retryAfterSeconds: pause };
      } else {
        await this.ctx.storage.put("discogsLastResponse", observed);
      }
      if (!response.ok) return { error: true, status: response.status };
      return { data: await response.json() };
    } catch { return { error: true, status: 0 }; }
  }

  async requestDiscogs(payload) {
    const title = String(payload.title || "").trim(), artist = String(payload.artist || "").trim();
    if (!title || title.length > 120 || artist.length > 120) return jsonResponse({ status: "unavailable", results: [] }, 400);
    if (!this.env.DISCOGS_TOKEN) return jsonResponse({ status: "not_configured", results: [], cached: false });
    const key = "cache:discogs:v26:" + JSON.stringify([normalizeMatch(title), normalizeMatch(artist), Boolean(payload.quick)]);
    const cached = await this.ctx.storage.get(key);
    if (cached && cached.data?.status === "ok" && Date.now() - cached.savedAt < cached.ttlMs) return jsonResponse({ ...cached.data, cached: true });
    const result = await this.searchDiscogsVinyl(title, artist, Number(payload.deadline) || Date.now() + TRACK_BUDGET_MS, Boolean(payload.quick));
    if (result.status === "ok") {
      await this.ctx.storage.put(key, { savedAt: Date.now(), ttlMs: 30 * 60 * 1000, data: result });
      await this.pruneCache();
    }
    return jsonResponse({ ...result, cached: false });
  }

  async searchDiscogsVinyl(title, artist, deadline, quick = false) {
    if (!this.env.DISCOGS_TOKEN) return { status: "not_configured", results: [] };
    const params = { type: "release", track: title, format: "Vinyl", per_page: "30", page: "1" };
    if (artist) params.artist = artist;
    const search = await this.fetchDiscogs("database/search", params, deadline);
    const errorStatus = code => code === 401 || code === 403 ? "auth_error" : code === 429 ? "rate_limited" : "unavailable";
    if (search.notConfigured) return { status: "not_configured", results: [] };
    if (search.error) return { status: errorStatus(search.status), results: [], retryAfterSeconds: search.retryAfterSeconds || null };
    const candidates = Array.isArray(search.data.results) ? search.data.results : [];
    const results = [];
    const seen = new Set();
    let incomplete = false, quickStopped = false, checked = 0;
    for (const candidate of candidates.slice(0, DISCOGS_CANDIDATES)) {
      if (quick && checked >= QUICK_DISCOGS_DETAILS && results.length) { quickStopped = true; break; }
      if (Date.now() >= deadline) { incomplete = true; break; }
      const id = Number(candidate.id);
      if (!Number.isInteger(id) || seen.has(id)) continue;
      seen.add(id);
      checked++;
      const detail = await this.fetchDiscogs("releases/" + id, {}, deadline);
      if (detail.error || !detail.data) {
        incomplete = true;
        if (detail.status === 429 || detail.status === 401 || detail.status === 403) return { status: results.length ? "partial" : errorStatus(detail.status), results, truncated: true, retryAfterSeconds: detail.retryAfterSeconds || null };
        continue;
      }
      const release = detail.data;
      const formats = Array.isArray(release.formats) ? release.formats : [];
      const vinylFormats = formats.filter(format => /vinyl/i.test(String(format.name || "")));
      if (!vinylFormats.length) continue;
      const releaseArtists = (release.artists || []).map(item => item.name || "").filter(Boolean);
      const tracks = (release.tracklist || []).flatMap(t => t.sub_tracks?.length ? t.sub_tracks : [t]);
      const matchingTrack = tracks.find(track => {
        if (track.type_ && track.type_ !== "track") return false;
        // For mixed-media editions only accept a vinyl-side track position.
        if (formats.some(f => /^(CD|DVD|Blu-ray|Cassette|File)$/i.test(f.name || "")) && !/^(?:[0-9]+)?[A-Z]\d*/i.test(String(track.position || ""))) return false;
        const credited = (track.artists || []).map(a => a.name || "").filter(Boolean);
        return trackMatches(track.title, title) && artistMatches((credited.length ? credited : releaseArtists).join(", "), artist);
      });
      if (!matchingTrack) continue;
      const releaseFormats = vinylFormats.flatMap(format => [format.name || "", ...(Array.isArray(format.descriptions) ? format.descriptions : [])]).filter(Boolean);
      results.push({ id: "discogs-" + id, title: release.title || candidate.title || "", artist: releaseArtists.join(", "), date: String(release.year || candidate.year || ""), country: release.country || candidate.country || "", barcode: (release.identifiers || []).find(item => /barcode/i.test(item.type || ""))?.value || "", status: "", labels: (release.labels || []).map(item => ({ label: item.name || "", catalogNumber: item.catno || "" })), formats: [...new Set(releaseFormats)], releaseGroup: { id: release.master_id ? String(release.master_id) : "", title: "", primaryType: "" }, matchedTrack: matchingTrack.title || title, matchedTrackArtist: (matchingTrack.artists || []).map(a => a.name || "").filter(Boolean).join(", ") || releaseArtists.join(", "), recordingId: "", source: "Discogs", sourceUrl: "https://www.discogs.com/release/" + id });
    }
    return { status: incomplete ? "partial" : "ok", results, quickStopped, truncated: quickStopped || incomplete || candidates.length > DISCOGS_CANDIDATES || Number(search.data.pagination?.items || 0) > candidates.length };
  }
  async requestMusicBrainz(payload) {
    const resource = payload.path.replace(/^\/+/, "");
    const isArtistFirst = payload.searchMode === "artist-first" && resource === "release-group/";
    const params = new URLSearchParams(payload.params || {});
    const cacheIdentity = isArtistFirst
      ? `search:${String(payload.searchQuery || "").toLocaleLowerCase().trim()}`
      : payload.searchMode === "artist-tracks" ? `artist-tracks:${payload.searchArtist}`
      : `${resource}?${params.toString()}`;
    const cacheKey = `cache:v28:${payload.searchMode === "track-vinyl" ? `track:${JSON.stringify([String(payload.searchQuery || "").toLocaleLowerCase().trim(), String(payload.searchArtist || "").toLocaleLowerCase().trim(), Boolean(payload.quick)])}` : cacheIdentity}`;
    const cached = await this.ctx.storage.get(cacheKey);
    if (cached && Date.now() - cached.savedAt < (cached.ttlMs || CACHE_TTL_MS)) {
      return jsonResponse({ ...cached.data, cached: true });
    }

    let result;
    if (isArtistFirst) {
      // Resolve an exact artist name first. This prevents same-titled releases
      // by unrelated artists from crowding the result list.
      const artistResponse = await this.fetchMusicBrainz("artist/", payload.artistParams || {});
      if (artistResponse.error) return artistResponse.error;
      const artists = Array.isArray(artistResponse.data.artists) ? artistResponse.data.artists : [];
      const normalizedQuery = String(payload.searchQuery || "").toLocaleLowerCase().trim();
      const exactArtist = artists.find(artist =>
        String(artist.name || "").toLocaleLowerCase().trim() === normalizedQuery
      );

      let releaseParams;
      let matchedArtist = null;
      let searchType = "title";
      if (exactArtist && MBID_PATTERN.test(exactArtist.id || "")) {
        releaseParams = { query: `arid:${exactArtist.id}`, fmt: "json", limit: "25" };
        matchedArtist = { id: exactArtist.id, name: exactArtist.name };
        searchType = "artist";
      } else {
        releaseParams = payload.titleParams || {};
      }

      const releaseResponse = await this.fetchMusicBrainz("release-group/", releaseParams);
      if (releaseResponse.error) return releaseResponse.error;
      const groups = Array.isArray(releaseResponse.data["release-groups"])
        ? releaseResponse.data["release-groups"]
        : [];
      const ranked = rankReleaseGroups(groups, searchType === "artist" ? matchedArtist.name : payload.searchQuery || "");
      result = {
        count: Number(releaseResponse.data.count ?? releaseResponse.data["release-group-count"] ?? ranked.length),
        results: ranked,
        searchType,
        matchedArtist,
      };
    } else if (payload.searchMode === "artist-tracks" && resource === "recording/") {
      const response = await this.fetchMusicBrainz(resource, params);
      if (response.error) return response.error;
      const creditKey = value => String(value || "").normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");
      const artist = creditKey(payload.searchArtist);
      const seen = new Set();
      const tracks = [];
      for (const item of (Array.isArray(response.data.recordings) ? response.data.recordings : [])) {
        const title = String(item.title || "").trim(), id = creditKey(title);
        if (!artist || creditKey(artistName(item)) !== artist || !id || seen.has(id)) continue;
        seen.add(id);
        tracks.push({ title, artist: payload.searchArtist });
        if (tracks.length >= 50) break;
      }
      result = { tracks };
    } else if (["artist", "recording"].includes(payload.suggestMode)) {
      const response = await this.fetchMusicBrainz(resource, params);
      if (response.error) return response.error;
      const source = payload.suggestMode === "artist" ? response.data.artists : response.data.recordings;
      const suggestions = [];
      const seen = new Set();
      for (const item of Array.isArray(source) ? source : []) {
        const name = payload.suggestMode === "artist" ? (item.name || "") : (item.title || "");
        const creditedArtist = payload.suggestMode === "recording" ? artistName(item) : "";
        const normalized = JSON.stringify([normalizeMatch(name), normalizeMatch(creditedArtist)]);
        if (!name || seen.has(normalized)) continue;
        seen.add(normalized);
        suggestions.push({ name, ...(creditedArtist ? { artist: creditedArtist } : {}) });
        if (suggestions.length >= 8) break;
      }
      result = { suggestions, count: Number(response.data.count || suggestions.length) };
    } else if (payload.searchMode === "track-vinyl" && resource === "recording/") {
      let recordingResponse = await this.fetchMusicBrainz("recording/", payload.recordingParams || {});
      if (recordingResponse.error) return recordingResponse.error;
      let recordings = Array.isArray(recordingResponse.data.recordings) ? recordingResponse.data.recordings : [];

      // Broaden sparse results using the underlying artist-name field as well
      // as the combined credited-artist field used by the primary query.
      let usedFormatFallback = false;
      let incomplete = false;
      let upstreamFailed = false;
      let quickStopped = false;
      const quick = Boolean(payload.quick);
      let usedArtistNameFallback = false;
      const candidateIds = new Set(recordings.map(item => item.id).filter(Boolean));
      const artist = String(payload.searchArtist || "").trim();
      const title = String(payload.searchQuery || "").trim();
      if (!recordings.length && artist && title) {
        const artistNameQuery = `recording:"${escapeLucenePhrase(title)}" AND artistname:"${escapeLucenePhrase(artist)}"`;
        const artistNameResponse = await this.fetchMusicBrainz("recording/", {
          query: artistNameQuery,
          fmt: "json",
          limit: "100",
        });
        if (artistNameResponse.error) { incomplete = true; upstreamFailed = true; }
        for (const item of (artistNameResponse.data?.recordings || [])) {
          if (!item.id || candidateIds.has(item.id)) continue;
          candidateIds.add(item.id);
          recordings.push(item);
        }
        usedArtistNameFallback = true;
      }

      // If no candidate was found, retry without the vinyl constraint. Every
      // returned release is still checked for a physical vinyl medium below.
      if (!recordings.length) {
        const fallbackQuery = String(payload.recordingParams?.query || "")
          .replace(" AND " + VINYL_FORMAT_QUERY, "").replace(/\s+AND\s+format:vinyl\s*$/i, "");
        if (fallbackQuery && fallbackQuery !== payload.recordingParams?.query) {
          recordingResponse = await this.fetchMusicBrainz("recording/", {
            ...payload.recordingParams,
            query: fallbackQuery,
          });
          if (recordingResponse.error) return recordingResponse.error;
          recordings = Array.isArray(recordingResponse.data.recordings) ? recordingResponse.data.recordings : [];
          usedFormatFallback = true;
        }
      }
      // Rank exact title/artist matches before browsing release groups.
      // This list was previously referenced without being initialized, which
      // caused every uncached track search to fail with a Worker exception.
      const vinylEvidence = recording => (recording.releases || []).some(r => (r.media || []).some(m => /vinyl/i.test(String(m.format || ""))));
      const prioritizedRecordings = recordings.filter(r => trackMatches(r.title, title) && artistMatches(artistName(r), artist)).sort((a, b) =>
        Number(vinylEvidence(b)) - Number(vinylEvidence(a)) ||
        recordingScore(b, payload.searchQuery, payload.searchArtist) -
        recordingScore(a, payload.searchQuery, payload.searchArtist) ||
        Number(b.score || 0) - Number(a.score || 0) ||
        String(a["first-release-date"] || "9999").localeCompare(String(b["first-release-date"] || "9999"))
      );

      const vinylRecords = [];
      const seenReleases = new Set();
      const seenEditions = new Set();
      const releaseDiagnostics = [];
      const albumHints = new Map();
      const checkedReleaseDetails = new Set();
      let usedAlbumFallback = false;
      let usedGroupLookup = false;
      const addAlbumHint = release => {
        const name = String(release.title || "").trim();
        const group = release["release-group"] || {};
        const groupId = MBID_PATTERN.test(group.id || "") ? group.id : "";
        const credited = artistName(release) || artist;
        if (!name || trackMatches(name, title) || !credited) return;
        const key = JSON.stringify([normalizeMatch(name),normalizeMatch(credited)]);
        const previous = albumHints.get(key);
        const score = (artistMatches(credited,artist)?100:0) + (group["primary-type"] === "Album"?20:0);
        if (!previous) albumHints.set(key,{name,groupId,artist:credited,score});
        else {
          if (!previous.groupId && groupId) previous.groupId=groupId;
          previous.score=Math.max(previous.score,score);
        }
      };
      for (const recording of prioritizedRecordings.slice(0,MB_CANDIDATES)) {
        for (const release of recording.releases || []) addAlbumHint(release);
      }

      // If recording-to-release links did not yield a vinyl edition, search the
      // release index directly. This catches vinyl singles whose track links
      // are missing or incomplete in the recording index.
      let usedReleaseSearchFallback = false;
      const searchNamedReleases = async (albumQuery = null) => {
        if (!title || (!artist && !albumQuery) || Date.now() >= this.deadline) return;
        const releaseQuery = albumQuery || `release:"${escapeLucenePhrase(title)}" AND artistname:"${escapeLucenePhrase(artist)}" AND ${VINYL_FORMAT_QUERY}`;
        const releaseSearchResponse = await this.fetchMusicBrainz("release/", {
          query: releaseQuery,
          fmt: "json",
          limit: "100",
        });
        if (releaseSearchResponse.error) { incomplete = true; upstreamFailed = true; }
        if (!albumQuery) usedReleaseSearchFallback = true;
        await verifyReleaseCandidates(releaseSearchResponse.data?.releases);
      };
      const verifyReleaseCandidates = async (items) => {
        const releaseCandidates = (Array.isArray(items) ? [...items] : []).sort((a,b) => {
          const rank = x => ((x.media || []).some(m => /vinyl/i.test(String(m.format || "")))?1000:0)+(trackMatches(x.title,title)?100:0)+(artistMatches(artistName(x),artist)?50:0)+Number(x.score||0)/100;
          return rank(b)-rank(a);
        });
        if (releaseCandidates.length > 5) incomplete = true;
        let namedChecked = 0;
        for (const candidate of releaseCandidates.filter(c => !(c.media || []).length || (c.media || []).some(m => !m.format || /vinyl/i.test(m.format))).slice(0, 5)) {
          if (quick && namedChecked >= QUICK_NAMED_DETAILS && vinylRecords.length) { quickStopped = true; break; }
          if (Date.now() >= this.deadline) { incomplete = true; break; }
          if (!MBID_PATTERN.test(candidate.id || "") || seenReleases.has(candidate.id) || checkedReleaseDetails.has(candidate.id)) continue;
          namedChecked++;
          checkedReleaseDetails.add(candidate.id);
          const detailResponse = await this.fetchMusicBrainz(`release/${candidate.id}`, {
            inc: "media+recordings+artist-credits+labels+release-groups",
            fmt: "json",
          });
          if (detailResponse.error) { incomplete = true; upstreamFailed = true; continue; }
          const release = detailResponse.data;
          const media = Array.isArray(release.media) ? release.media : [];
          const vinylMedia = media.filter(medium => /vinyl/i.test(String(medium.format || "")));
          if (!vinylMedia.length) continue;
          const matchingTracks = vinylMedia.flatMap(medium => (medium.tracks || []).filter(track => {
            return trackMatches(track.title || track.recording?.title, title) && artistMatches(artistName(track.recording || track) || artistName(release), artist);
          }).map(track => ({ track, medium })));
          if (!matchingTracks.length) continue;
          seenReleases.add(release.id);
          const group = release["release-group"] || {};
          vinylRecords.push({
            id: release.id,
            title: release.title || "",
            artist: artistName(release),
            date: release.date || "",
            country: release.country || "",
            barcode: release.barcode || "",
            status: release.status || "",
            labels: (release["label-info"] || []).map(info => ({ label: info.label?.name || "", catalogNumber: info["catalog-number"] || "" })),
            formats: [...new Set(vinylMedia.map(medium => medium.format || "Vinyl"))],
            releaseGroup: { id: group.id || "", title: group.title || "", primaryType: group["primary-type"] || "" },
            matchedTrack: matchingTracks[0].track.title || matchingTracks[0].track.recording?.title || title,
            matchedTrackArtist: artistName(matchingTracks[0].track.recording || matchingTracks[0].track) || artistName(release),
            recordingId: matchingTracks[0].track.recording?.id || "",
          });
        }
      };
      const searchAlbumEditions = async () => {
        if (usedAlbumFallback || !albumHints.size || Date.now() + 2500 >= this.deadline) return;
        usedAlbumFallback = true;
        const hints = [...albumHints.values()].sort((a,b)=>b.score-a.score).slice(0,quick?3:5);
        // The CD or digital recording can identify an album whose vinyl uses a different recording ID.
        const clauses = hints.map(h => h.groupId ? `rgid:${h.groupId}` : `(release:"${escapeLucenePhrase(h.name)}" AND artistname:"${escapeLucenePhrase(h.artist)}")`);
        await searchNamedReleases(`(${clauses.join(" OR ")}) AND ${VINYL_FORMAT_QUERY}`);
      };
      // Use the canonical release-group relationship as an independent lookup.
      // This bypasses the search index, not the upstream API's rate limit.
      const lookupRelatedGroup = async () => {
        if (usedGroupLookup || vinylRecords.length || Date.now()+4000 >= this.deadline) return;
        const hint = [...albumHints.values()].filter(h=>h.groupId && artistMatches(h.artist,artist)).sort((a,b)=>b.score-a.score)[0];
        if (!hint) return;
        usedGroupLookup = true;
        const group = await this.fetchMusicBrainz("release-group/" + hint.groupId,{inc:"releases+media+url-rels",fmt:"json"});
        if (group.error) {incomplete=true;upstreamFailed=true;return;}
        const links = (group.data?.relations || []).filter(r=>r.type==="discogs").map(r=>r.url?.resource || "");
        // Only allow a Discogs master URL provided by MusicBrainz itself.
        const link = links.find(url=>/^https?:\/\/(?:www\.)?discogs\.com\/master\/[0-9]+(?:[-/][^?#]*)?$/i.test(url));
        if(link)hint.discogsMasterUrl=link.replace(/^http:/i,"https:");
        const editions = Array.isArray(group.data?.releases)?group.data.releases:[];
        hint.editionsListed=editions.length;
        hint.vinylEditionsListed=editions.filter(r=>(r.media||[]).some(m=>/vinyl/i.test(m.format||""))).length;
        if(editions.length>=25)incomplete=true;
        await verifyReleaseCandidates(editions);
      };
      // A crowded recording index can bury the original single behind live/CD entries.
      if (prioritizedRecordings.length > MB_CANDIDATES) await searchNamedReleases();

      // Browse releases directly by recording MBID. MusicBrainz supports
      // /release?recording=<recording MBID>; requesting media is essential
      // so each returned edition includes its physical format.
      let browsed = 0;
      for (const recording of prioritizedRecordings.slice(0, MB_CANDIDATES)) {
        if (browsed === 2 && !vinylRecords.length && albumHints.size) {
          if (!usedReleaseSearchFallback && artist) await searchNamedReleases();
          if (!vinylRecords.length) await searchAlbumEditions();
          if (!vinylRecords.length) await lookupRelatedGroup();
        }
        if (quick && browsed >= QUICK_MB_BROWSES && vinylRecords.length) { quickStopped = true; break; }
        if (Date.now() >= this.deadline - (vinylRecords.length ? 0 : 12000)) { incomplete = true; break; }
        if (!MBID_PATTERN.test(recording.id || "")) continue;
        browsed++;
        const releaseResponse = await this.fetchMusicBrainz("release/", {
          recording: recording.id,
          limit: "100",
          inc: "media+artist-credits+labels+release-groups",
          fmt: "json",
        });
        if (releaseResponse.error) {
          incomplete = true;
          upstreamFailed = true;
          let errorMessage = "Unknown MusicBrainz error";
          try {
            const errorBody = await releaseResponse.error.clone().json();
            errorMessage = errorBody.error || errorBody.message || JSON.stringify(errorBody);
          } catch {
            try { errorMessage = (await releaseResponse.error.clone().text()).slice(0, 300); } catch {}
          }
          releaseDiagnostics.push({
            recordingId: recording.id,
            error: true,
            errorStatus: releaseResponse.error.status,
            errorMessage,
          });
          continue;
        }
        const releases = Array.isArray(releaseResponse.data.releases) ? releaseResponse.data.releases : [];
        for (const release of releases) addAlbumHint(release);
        if (Number(releaseResponse.data["release-count"] || 0) > releases.length) incomplete = true;
        const formats = releases.flatMap(release => (release.media || []).map(medium => medium.format || "(format missing)"));
        releaseDiagnostics.push({
          recordingId: recording.id,
          releaseCount: releases.length,
          sampleFormats: formats.slice(0, 10),
        });
        for (const release of releases) {
          const media = Array.isArray(release.media) ? release.media : [];
          const vinylMedia = media.filter(medium => /vinyl/i.test(String(medium.format || "")));
          if (!vinylMedia.length || seenReleases.has(release.id)) continue;
          if (media.some(m => !/vinyl/i.test(String(m.format || "")))) {
            if (Date.now() >= this.deadline) { incomplete = true; break; }
            const detail = await this.fetchMusicBrainz("release/" + release.id, {inc:"recordings+media",fmt:"json"});
            if (detail.error) { incomplete = true; upstreamFailed = true; continue; }
            if (!(detail.data.media || []).some(m => /vinyl/i.test(String(m.format || "")) && (m.tracks || []).some(t => t.recording?.id === recording.id))) continue;
          }
          seenReleases.add(release.id);
          const group = release["release-group"] || {};
          const editionSignature = [
            String(release.barcode || "").trim(),
            String(release.title || "").toLocaleLowerCase().trim(),
            String(release.country || "").toUpperCase().trim(),
            String(release.date || "").trim(),
            vinylMedia.map(medium => String(medium.format || "Vinyl").toLocaleLowerCase().trim()).sort().join("|"),
            (release["label-info"] || []).map(info => [
              info.label?.name || "",
              info["catalog-number"] || "",
            ].join(":")).sort().join("|"),
          ].join("::");
          if (release.barcode && seenEditions.has(editionSignature)) continue;
          if (release.barcode) seenEditions.add(editionSignature);
          vinylRecords.push({
            id: release.id,
            title: release.title || "",
            artist: artistName(release),
            date: release.date || "",
            country: release.country || "",
            barcode: release.barcode || "",
            status: release.status || "",
            labels: (release["label-info"] || []).map(info => ({
              label: info.label?.name || "",
              catalogNumber: info["catalog-number"] || "",
            })),
            formats: vinylMedia.map(medium => medium.format || "Vinyl"),
            releaseGroup: {
              id: group.id || "",
              title: group.title || "",
              primaryType: group["primary-type"] || "",
            },
            matchedTrack: recording.title || "",
            matchedTrackArtist: artistName(recording),
            recordingId: recording.id,
          });
        }
      }

      if (!usedReleaseSearchFallback && vinylRecords.length === 0) await searchNamedReleases();
      if (vinylRecords.length === 0) await searchAlbumEditions();
      if (vinylRecords.length === 0) await lookupRelatedGroup();

      result = {
        count: Number(recordingResponse.data.count || recordings.length),
        recordingCount: recordings.length,
        status: incomplete || prioritizedRecordings.length > MB_CANDIDATES ? "partial" : "ok",
        quickStopped,
        quickCacheable: quick && vinylRecords.length > 0 && !upstreamFailed,
        processedRecordingCount: releaseDiagnostics.length,
        truncated: quickStopped || incomplete || prioritizedRecordings.length > MB_CANDIDATES,
        resultCount: vinylRecords.length,
        results: vinylRecords,
        primaryResultCount: vinylRecords.filter(item => item.source !== "Discogs").length,
        secondaryResultCount: 0,
        usedFormatFallback,
        usedArtistNameFallback,
        usedReleaseSearchFallback,
        usedAlbumFallback,
        usedGroupLookup,
        albumHints: [...albumHints.values()].sort((a,b)=>b.score-a.score).slice(0,8).map(h=>({title:h.name,artist:h.artist,discogsMasterUrl:h.discogsMasterUrl||null,editionsListed:h.editionsListed??null,vinylEditionsListed:h.vinylEditionsListed??null})),
        candidatePreview: prioritizedRecordings.slice(0, 30).map(item => ({
          id: item.id || "",
          title: item.title || "",
          artist: artistName(item),
          score: recordingScore(item),
        })),
        releaseDiagnostics,
        searchType: "track-vinyl",
        query: payload.searchQuery || "",
        artist: payload.searchArtist || "",
        note: "MusicBrainzのレコード盤検索結果",
      };
    } else {
      const response = await this.fetchMusicBrainz(resource, params);
      if (response.error) return response.error;
      result = response.data;
      if (resource === "release-group/") {
        const results = rankReleaseGroups(Array.isArray(result["release-groups"]) ? result["release-groups"] : [], payload.searchQuery || "");
        result = { count: Number(result.count ?? result["release-group-count"] ?? results.length), results };
      }
    }

    if (payload.searchMode !== "track-vinyl" || result.status === "ok" || result.quickCacheable) {
      const ttlMs = payload.quick ? 15 * 60 * 1000 : CACHE_TTL_MS;
      await this.ctx.storage.put(cacheKey, { savedAt: Date.now(), ttlMs, data: result });
      await this.pruneCache();
    }
    return jsonResponse({ ...result, cached: false });
  }

  async pruneCache() {
    const entries = await this.ctx.storage.list({ prefix: "cache:", limit: MAX_CACHE_ENTRIES + 1 });
    if (entries.size <= MAX_CACHE_ENTRIES) return;
    const oldest = [...entries.entries()].sort((a, b) => (a[1]?.savedAt || 0) - (b[1]?.savedAt || 0));
    for (const [key] of oldest.slice(0, entries.size - MAX_CACHE_ENTRIES)) await this.ctx.storage.delete(key);
  }
}
