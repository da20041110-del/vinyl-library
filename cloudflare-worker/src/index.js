const APP_ORIGIN = "https://da20041110-del.github.io";
const MUSICBRAINZ_BASE = "https://musicbrainz.org/ws/2/";
const USER_AGENT = "VINYL-LIBRARY/0.1.0 (https://github.com/da20041110-del/vinyl-library)";
const MIN_INTERVAL_MS = 1100;
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const MAX_CACHE_ENTRIES = 200;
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
    if (url.pathname === "/api/health" && request.method === "GET") return jsonResponse({ ok: true, service: "vinyl-library-api", discogsSecretOnWorker: Boolean(env.DISCOGS_TOKEN) }, 200, headers);
    if (url.pathname === "/api/diagnostics" && request.method === "GET") {
      const id = env.MUSICBRAINZ_QUEUE.idFromName("musicbrainz-global-queue");
      const stub = env.MUSICBRAINZ_QUEUE.get(id);
      const response = await stub.fetch("https://queue.internal/diagnostics", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
      const body = await response.text();
      let queue = {};
      try { queue = JSON.parse(body); } catch {}
      return jsonResponse({ workerSecretConfigured: Boolean(env.DISCOGS_TOKEN), queueSecretConfigured: Boolean(queue.discogsSecretConfigured), queueDiagnostics: queue }, 200, headers);
    }
    if (request.method !== "GET") return jsonResponse({ error: "Method not allowed." }, 405, headers);

    let task;
    if (url.pathname === "/api/suggest") {
      const type = (url.searchParams.get("type") || "").trim();
      const query = (url.searchParams.get("query") || "").trim();
      if (!["artist", "recording"].includes(type)) return jsonResponse({ error: "候補の種類が正しくありません。" }, 400, headers);
      if (query.length < 2) return jsonResponse({ suggestions: [] }, 200, headers);
      if (query.length > 80) return jsonResponse({ error: "検索語は80文字以内にしてください。" }, 400, headers);
      const phrase = escapeLucenePhrase(query);
      task = {
        path: type + "/",
        suggestMode: type,
        suggestQuery: query,
        params: { query: type + ":" + phrase + "*", fmt: "json", limit: "8" },
      };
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
        searchQuery: query,
        searchArtist: artist,
        recordingParams: { query: `recording:"${phrase}"${artistPhrase} AND format:vinyl`, fmt: "json", limit: "100" },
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
      return jsonResponse({ discogsSecretConfigured: Boolean(this.env.DISCOGS_TOKEN), service: "musicbrainz-queue" });
    }
    if (request.method !== "POST") return jsonResponse({ error: "Method not allowed." }, 405);
    let payload;
    try { payload = await request.json(); } catch { return jsonResponse({ error: "Invalid request." }, 400); }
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
    const task = this.queue.then(() => this.requestMusicBrainz(payload));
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
      if (waitMs > 0) await new Promise(resolve => setTimeout(resolve, waitMs));
      await this.ctx.storage.put("lastRequestAt", Date.now());

      let response;
      try {
        response = await fetch(apiUrl, {
          headers: { accept: "application/json", "user-agent": USER_AGENT },
          signal: AbortSignal.timeout(20000),
        });
      } catch {
        return { error: jsonResponse({ error: "MusicBrainzに接続できませんでした。時間をおいて再度お試しください。" }, 502) };
      }

      if (response.status === 503) {
        if (attempt < 2) {
          const retryDelay = 2000 * (attempt + 1);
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

  async fetchDiscogs(path, params = {}) {
    if (!this.env.DISCOGS_TOKEN) return { notConfigured: true };
    const apiUrl = new URL(path, DISCOGS_BASE);
    apiUrl.search = new URLSearchParams(params).toString();
    try {
      const response = await fetch(apiUrl, {
        headers: { accept: "application/json", "user-agent": DISCOGS_USER_AGENT, authorization: `Discogs token=${this.env.DISCOGS_TOKEN}` },
        signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) return { error: true, status: response.status };
      return { data: await response.json() };
    } catch { return { error: true, status: 0 }; }
  }

  async searchDiscogsVinyl(title, artist) {
    if (!this.env.DISCOGS_TOKEN) return { status: "not_configured", results: [] };
    const search = await this.fetchDiscogs("database/search", { type: "release", artist, track: title, format: "Vinyl", per_page: "30", page: "1" });
    if (search.notConfigured) return { status: "not_configured", results: [] };
    if (search.error) return { status: "unavailable", statusCode: search.status, results: [] };
    const candidates = Array.isArray(search.data.results) ? search.data.results : [];
    const results = [];
    const normalizedTarget = String(title).toLocaleLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    const seen = new Set();
    for (const candidate of candidates.slice(0, 12)) {
      const id = Number(candidate.id);
      if (!Number.isInteger(id) || seen.has(id)) continue;
      seen.add(id);
      const detail = await this.fetchDiscogs(`releases/${id}`);
      if (detail.error || !detail.data) continue;
      const release = detail.data;
      const formats = Array.isArray(release.formats) ? release.formats : [];
      if (!formats.some(format => /vinyl/i.test(String(format.name || "")))) continue;
      const matchingTrack = (release.tracklist || []).find(track => {
        const trackTitle = String(track.title || "").toLocaleLowerCase().normalize("NFKD").replace(/[\\u0300-\\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
        return trackTitle && normalizedTarget && (trackTitle === normalizedTarget || trackTitle.includes(normalizedTarget) || normalizedTarget.includes(trackTitle));
      });
      if (!matchingTrack) continue;
      const releaseArtists = (release.artists || []).map(item => item.name || "").filter(Boolean);
      const releaseFormats = formats.flatMap(format => [format.name || "", ...(Array.isArray(format.descriptions) ? format.descriptions : [])]).filter(Boolean);
      results.push({ id: `discogs-${id}`, title: release.title || candidate.title || "", artist: releaseArtists.join(", ") || "", date: String(release.year || candidate.year || ""), country: release.country || candidate.country || "", barcode: (release.identifiers || []).find(item => /barcode/i.test(item.type || ""))?.value || "", status: "", labels: (release.labels || []).map(item => ({ label: item.name || "", catalogNumber: item.catno || "" })), formats: [...new Set(releaseFormats)], releaseGroup: { id: release.master_id ? String(release.master_id) : "", title: "", primaryType: "" }, matchedTrack: matchingTrack.title || title, matchedTrackArtist: releaseArtists.join(", "), recordingId: "", source: "Discogs", sourceUrl: release.uri || `https://www.discogs.com/release/${id}` });
    }
    return { status: "ok", results };
  }
  async requestMusicBrainz(payload) {
    const resource = payload.path.replace(/^\/+/, "");
    const isArtistFirst = payload.searchMode === "artist-first" && resource === "release-group/";
    const params = new URLSearchParams(payload.params || {});
    const cacheIdentity = isArtistFirst
      ? `search:${String(payload.searchQuery || "").toLocaleLowerCase().trim()}`
      : `${resource}?${params.toString()}`;
    const cacheKey = `cache:v20:${payload.searchMode === "track-vinyl" ? `track:${String(payload.searchQuery || "").toLocaleLowerCase().trim()}|${String(payload.searchArtist || "").toLocaleLowerCase().trim()}` : cacheIdentity}`;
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
    } else if (["artist", "recording"].includes(payload.suggestMode)) {
      const response = await this.fetchMusicBrainz(resource, params);
      if (response.error) return response.error;
      const source = payload.suggestMode === "artist" ? response.data.artists : response.data.recordings;
      const suggestions = [];
      const seen = new Set();
      for (const item of Array.isArray(source) ? source : []) {
        const name = payload.suggestMode === "artist" ? (item.name || "") : (item.title || "");
        const normalized = name.toLocaleLowerCase().trim();
        if (!name || seen.has(normalized)) continue;
        seen.add(normalized);
        suggestions.push({ name, ...(payload.suggestMode === "recording" ? { artist: artistName(item) } : {}) });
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
      let usedArtistNameFallback = false;
      const candidateIds = new Set(recordings.map(item => item.id).filter(Boolean));
      const artist = String(payload.searchArtist || "").trim();
      const title = String(payload.searchQuery || "").trim();
      if (recordings.length < 30 && artist && title) {
        const artistNameQuery = `recording:"${escapeLucenePhrase(title)}" AND artistname:"${escapeLucenePhrase(artist)}"`;
        const artistNameResponse = await this.fetchMusicBrainz("recording/", {
          query: artistNameQuery,
          fmt: "json",
          limit: "100",
        });
        if (artistNameResponse.error) return artistNameResponse.error;
        for (const item of (artistNameResponse.data.recordings || [])) {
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
          .replace(/\\s+AND\\s+format:vinyl\\s*$/i, "");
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
      const prioritizedRecordings = [...recordings].sort((a, b) =>
        recordingScore(b, payload.searchQuery, payload.searchArtist) -
        recordingScore(a, payload.searchQuery, payload.searchArtist)
      );

      const vinylRecords = [];
      const seenReleases = new Set();
      const seenEditions = new Set();
      const releaseDiagnostics = [];

      // Browse releases directly by recording MBID. MusicBrainz supports
      // /release?recording=<recording MBID>; requesting media is essential
      // so each returned edition includes its physical format.
      for (const recording of prioritizedRecordings.slice(0, 30)) {
        if (!MBID_PATTERN.test(recording.id || "")) continue;
        const releaseResponse = await this.fetchMusicBrainz("release/", {
          recording: recording.id,
          limit: "100",
          inc: "media+artist-credits+labels+release-groups",
          fmt: "json",
        });
        if (releaseResponse.error) {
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

      // If recording-to-release links did not yield a vinyl edition, search the
      // release index directly. This catches vinyl singles whose track links
      // are missing or incomplete in the recording index.
      let usedReleaseSearchFallback = false;
      if (vinylRecords.length === 0 && title && artist) {
        const releaseQuery = `release:"${escapeLucenePhrase(title)}" AND artistname:"${escapeLucenePhrase(artist)}" AND format:vinyl`;
        const releaseSearchResponse = await this.fetchMusicBrainz("release/", {
          query: releaseQuery,
          fmt: "json",
          limit: "100",
        });
        if (releaseSearchResponse.error) return releaseSearchResponse.error;
        usedReleaseSearchFallback = true;
        const releaseCandidates = Array.isArray(releaseSearchResponse.data.releases)
          ? releaseSearchResponse.data.releases
          : [];
        const normalizedTitle = title.toLocaleLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
        for (const candidate of releaseCandidates.slice(0, 25)) {
          if (!MBID_PATTERN.test(candidate.id || "") || seenReleases.has(candidate.id)) continue;
          const detailResponse = await this.fetchMusicBrainz(`release/${candidate.id}`, {
            inc: "media+recordings+artist-credits+labels+release-groups",
            fmt: "json",
          });
          if (detailResponse.error) continue;
          const release = detailResponse.data;
          const media = Array.isArray(release.media) ? release.media : [];
          const vinylMedia = media.filter(medium => /vinyl/i.test(String(medium.format || "")));
          if (!vinylMedia.length) continue;
          const matchingTracks = vinylMedia.flatMap(medium => (medium.tracks || []).filter(track => {
            const trackTitle = String(track.title || track.recording?.title || "")
              .toLocaleLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
            return trackTitle === normalizedTitle || trackTitle.includes(normalizedTitle) || normalizedTitle.includes(trackTitle);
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
            matchedTrackArtist: artistName(release),
            recordingId: matchingTracks[0].track.recording?.id || "",
          });
        }
      }

      let secondarySource = { status: "not_needed", results: [] };
      if (vinylRecords.length === 0 && title && artist) {
        secondarySource = await this.searchDiscogsVinyl(title, artist);
        if (secondarySource.results.length) vinylRecords.push(...secondarySource.results);
      }
      result = {
        count: Number(recordingResponse.data.count || recordings.length),
        recordingCount: recordings.length,
        processedRecordingCount: Math.min(prioritizedRecordings.length, 30),
        truncated: prioritizedRecordings.length > 30,
        resultCount: vinylRecords.length,
        results: vinylRecords,
        primaryResultCount: vinylRecords.filter(item => item.source !== "Discogs").length,
        secondaryResultCount: vinylRecords.filter(item => item.source === "Discogs").length,
        secondarySourceStatus: secondarySource.status,
        usedFormatFallback,
        usedArtistNameFallback,
        usedReleaseSearchFallback,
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
        note: "MusicBrainzを優先し、見つからない場合はDiscogsも確認します。",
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

    await this.ctx.storage.put(cacheKey, { savedAt: Date.now(), ttlMs: payload.searchMode === "track-vinyl" && result.secondarySourceStatus && result.secondarySourceStatus !== "not_needed" ? 30 * 60 * 1000 : CACHE_TTL_MS, data: result });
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
