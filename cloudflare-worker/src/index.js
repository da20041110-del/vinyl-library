const APP_ORIGIN = "https://da20041110-del.github.io";
const MUSICBRAINZ_BASE = "https://musicbrainz.org/ws/2/";
const USER_AGENT = "VINYL-LIBRARY/0.1.0 (https://github.com/da20041110-del/vinyl-library)";
const MIN_INTERVAL_MS = 1100;
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const MAX_CACHE_ENTRIES = 200;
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
    if (url.pathname === "/api/health" && request.method === "GET") return jsonResponse({ ok: true, service: "vinyl-library-api" }, 200, headers);
    if (request.method !== "GET") return jsonResponse({ error: "Method not allowed." }, 405, headers);

    let task;
    if (url.pathname === "/api/search") {
      const query = (url.searchParams.get("query") || "").trim();
      if (!query) return jsonResponse({ error: "検索語を入力してください。" }, 400, headers);
      if (query.length > 120) return jsonResponse({ error: "検索語は120文字以内にしてください。" }, 400, headers);
      const phrase = escapeLucenePhrase(query);
      const luceneQuery = `artist:"${phrase}" OR releasegroup:"${phrase}"`;
      task = { path: "release-group/", params: { query: luceneQuery, fmt: "json", limit: "25" }, searchQuery: query };
    } else {
      const lookup = allowedLookup(url.pathname.replace(/^\/api/, ""));
      if (!lookup) return jsonResponse({ error: "Not found." }, 404, headers);
      const inc = lookup.entity === "release-group" ? "releases+artist-credits" : "recordings+labels";
      task = { path: `${lookup.entity}/${lookup.mbid}`, params: { inc, fmt: "json" } };
    }

    const id = env.MUSICBRAINZ_QUEUE.idFromName("musicbrainz-global-queue");
    const stub = env.MUSICBRAINZ_QUEUE.get(id);
    try {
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
    if (request.method !== "POST") return jsonResponse({ error: "Method not allowed." }, 405);
    let payload;
    try { payload = await request.json(); } catch { return jsonResponse({ error: "Invalid request." }, 400); }
    if (!payload || typeof payload.path !== "string" || !payload.params || typeof payload.params !== "object") {
      return jsonResponse({ error: "Invalid request." }, 400);
    }
    if (!/^(release-group\/|release-group\/[0-9a-f-]{36}$|release\/[0-9a-f-]{36}$)/i.test(payload.path)) {
      return jsonResponse({ error: "Invalid MusicBrainz resource." }, 400);
    }
    const task = this.queue.then(() => this.requestMusicBrainz(payload));
    this.queue = task.catch(() => undefined);
    return task;
  }

  async requestMusicBrainz(payload) {
    const params = new URLSearchParams(payload.params);
    const resource = payload.path.replace(/^\/+/, "");
    const cacheKey = `cache:v2:${resource}?${params.toString()}`;
    const cached = await this.ctx.storage.get(cacheKey);
    if (cached && Date.now() - cached.savedAt < CACHE_TTL_MS) {
      return jsonResponse({ ...cached.data, cached: true });
    }

    const lastRequestAt = (await this.ctx.storage.get("lastRequestAt")) || 0;
    const waitMs = Math.max(0, lastRequestAt + MIN_INTERVAL_MS - Date.now());
    if (waitMs > 0) await new Promise(resolve => setTimeout(resolve, waitMs));
    await this.ctx.storage.put("lastRequestAt", Date.now());

    const apiUrl = new URL(resource, MUSICBRAINZ_BASE);
    apiUrl.search = params.toString();
    let response;
    try {
      response = await fetch(apiUrl, {
        headers: { accept: "application/json", "user-agent": USER_AGENT },
        signal: AbortSignal.timeout(20000),
      });
    } catch {
      return jsonResponse({ error: "MusicBrainzに接続できませんでした。時間をおいて再度お試しください。" }, 502);
    }
    if (response.status === 503) return jsonResponse({ error: "MusicBrainzが混み合っています。少し待ってから再度お試しください。" }, 503);
    if (!response.ok) return jsonResponse({ error: "MusicBrainzから正常な応答がありませんでした。", status: response.status }, 502);

    let data;
    try { data = await response.json(); } catch { return jsonResponse({ error: "MusicBrainzの応答を読み取れませんでした。" }, 502); }

    let result = data;
    if (resource === "release-group/") {
      const results = rankReleaseGroups(Array.isArray(data["release-groups"]) ? data["release-groups"] : [], payload.searchQuery || "");
      result = { count: Number(data.count ?? data["release-group-count"] ?? results.length), results };
    }
    await this.ctx.storage.put(cacheKey, { savedAt: Date.now(), data: result });
    await this.pruneCache();
    return jsonResponse({ ...result, cached: false });
  }

  async pruneCache() {
    const entries = await this.ctx.storage.list({ prefix: "cache:", limit: MAX_CACHE_ENTRIES + 1 });
    if (entries.size <= MAX_CACHE_ENTRIES) return;
    const oldest = [...entries.entries()].sort((a, b) => (a[1]?.savedAt || 0) - (b[1]?.savedAt || 0));
    for (const [key] of oldest.slice(0, entries.size - MAX_CACHE_ENTRIES)) await this.ctx.storage.delete(key);
  }
}
