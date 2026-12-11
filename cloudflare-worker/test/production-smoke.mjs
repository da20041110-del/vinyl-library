// A bounded, credential-free check of the public production Worker.
import assert from "node:assert/strict";
const base = "https://vinyl-library-api.d-a20041110.workers.dev";
async function get(path, params = {}) {
  const url = new URL(path, base);
  url.search = new URLSearchParams(params).toString();
  const start = Date.now();
  const response = await fetch(url, { signal: AbortSignal.timeout(65000), headers: { accept: "application/json" }, cache: "no-store" });
  const data = await response.json();
  console.log(JSON.stringify({ path, httpStatus: response.status, elapsedMs: Date.now()-start, revision: data.revision,
    workerSecretConfigured: data.workerSecretConfigured, queueSecretConfigured: data.queueSecretConfigured,
    resultCount: data.resultCount, primaryResultCount: data.primaryResultCount, secondaryResultCount: data.secondaryResultCount,
    primarySourceStatus: data.primarySourceStatus, secondarySourceStatus: data.secondarySourceStatus,
    truncated: data.truncated, recordingCount: data.recordingCount, processedRecordingCount: data.processedRecordingCount,
    releaseDiagnostics: (data.releaseDiagnostics || []).slice(0, 12),
    results: (data.results || []).slice(0, 8).map(r => ({ title:r.title, artist:r.artist, formats:r.formats, id:r.id })) }));
  assert.ok(response.ok, "HTTP " + response.status);
  return data;
}
let diagnostic;
for(let attempt=0;attempt<10;attempt++){
  diagnostic=await get("/api/diagnostics");
  if(diagnostic.revision==="quick-search-v26")break;
  if(attempt<9)await new Promise(r=>setTimeout(r,6000));
}
assert.equal(diagnostic.revision, "quick-search-v26", "Production revision does not match the expected fix");
const result = await get("/api/track-search", { query:"Creep", artist:"Radiohead", mode:"quick" });
assert.ok(result.results?.some(r => (r.formats || []).some(f => /vinyl/i.test(f)) && /radiohead/i.test(r.matchedTrackArtist || r.artist || "") && /creep/i.test(r.matchedTrack || "")), "No verified Radiohead Creep vinyl result in production");
console.log("PASS: Creep vinyl search returns a matching result.");
if (!diagnostic.workerSecretConfigured || !diagnostic.queueSecretConfigured) console.log("WARNING: Discogs Secret is not configured in the active Worker or queue.");
