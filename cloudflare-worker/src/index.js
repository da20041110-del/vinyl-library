const APP_ORIGIN = "https://da20041110-del.github.io";
const MUSICBRAINZ_BASE = "https://musicbrainz.org/ws/2/release-group/";
const USER_AGENT = "VINYL-LIBRARY/0.1.0 (https://github.com/da20041110-del/vinyl-library)";
const MIN_INTERVAL_MS = 1100;
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const MAX_CACHE_ENTRIES = 200;

function jsonResponse(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...extraHeaders },
  });
}

function corsHeaders(origin) {
  const headers = { "access-control-allow-methods": "GET, OPTIONS", "access-control-allow-headers": "Content-Type", "access-control-max-age": "86400", "vary": "Origin" };
  if (origin === APP_ORIGIN) headers["access-control-allow-origin"] = APP_ORIGIN;
  return headers;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin");
    const headers = corsHeaders(origin);
    if (origin && origin !== APP_ORIGIN) return jsonResponse({ error: "Origin not allowed." }, 403);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
    if (url.pathname === "/api/health" && request.method === "GET") return jsonResponse({ ok: true, service: "vinyl-library-api" }, 200, headers);
    if (url.pathname !== "/api/search" || request.method !== "GET") return jsonResponse({ error: "Not found." }, 404, headers);
    const query = (url.searchParams.get("query") || "").trim();
    if (!query) return jsonResponse({ error: "検索語を入力してください。" }, 400, headers);
    if (query.length > 120) return jsonResponse({ error: "検索語は120文字以内にしてください。" }, 400, headers);
    const id = env.MUSICBRAINZ_QUEUE.idFromName("musicbrainz-global-queue");
    const stub = env.MUSICBRAINZ_QUEUE.get(id);
    try {
      const response = await stub.fetch("https://queue.internal/search", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ query }) });
      const body = await response.text();
      return new Response(body, { status: response.status, headers: { ...headers, "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
    } catch {
      return jsonResponse({ error: "検索サーバーに接続できませんでした。少し待ってから再度お試しください。" }, 502, headers);
    }
  },
};

export class MusicBrainzQueue {
  constructor(ctx, env) { this.ctx = ctx; this.env = env; this.queue = Promise.resolve(); }
  async fetch(request) {
    if (request.method !== "POST") return jsonResponse({ error: "Method not allowed." }, 405);
    let payload;
    try { payload = await request.json(); } catch { return jsonResponse({ error: "Invalid request." }, 400); }
    const query = typeof payload.query === "string" ? payload.query.trim() : "";
    if (!query || query.length > 120) return jsonResponse({ error: "Invalid query." }, 400);
    const task = this.queue.then(() => this.search(query));
    this.queue = task.catch(() => undefined);
    return task;
  }
  async search(query) {
    const cacheKey = `cache:${query.toLocaleLowerCase()}`;
    const cached = await this.ctx.storage.get(cacheKey);
    if (cached && Date.now() - cached.savedAt < CACHE_TTL_MS) return jsonResponse({ ...cached.data, cached: true });
    const lastRequestAt = (await this.ctx.storage.get("lastRequestAt")) || 0;
    const waitMs = Math.max(0, lastRequestAt + MIN_INTERVAL_MS - Date.now());
    if (waitMs > 0) await new Promise(resolve => setTimeout(resolve, waitMs));
    await this.ctx.storage.put("lastRequestAt", Date.now());
    const apiUrl = new URL(MUSICBRAINZ_BASE);
    apiUrl.search = new URLSearchParams({ query, fmt: "json", limit: "10" }).toString();
    let response;
    try {
      response = await fetch(apiUrl, { headers: { "accept": "application/json", "user-agent": USER_AGENT }, signal: AbortSignal.timeout(15000) });
    } catch { return jsonResponse({ error: "MusicBrainzに接続できませんでした。時間をおいて再度お試しください。" }, 502); }
    if (response.status === 503) return jsonResponse({ error: "MusicBrainzが混み合っています。少し待ってから再度お試しください。" }, 503);
    if (!response.ok) return jsonResponse({ error: "MusicBrainzから正常な応答がありませんでした。" }, 502);
    let data;
    try { data = await response.json(); } catch { return jsonResponse({ error: "MusicBrainzの応答を読み取れませんでした。" }, 502); }
    const result = { count: Number(data["release-group-count"] || 0), results: Array.isArray(data["release-groups"]) ? data["release-groups"] : [] };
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
