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
    workerSecretConfigured: data.workerSecretConfigured, queueSecretConfigured: data.queueSecretConfigured, queueDiagnostics: data.queueDiagnostics,
    resultCount: data.resultCount, primaryResultCount: data.primaryResultCount, secondaryResultCount: data.secondaryResultCount,
    primarySourceStatus: data.primarySourceStatus, secondarySourceStatus: data.secondarySourceStatus,
    truncated: data.truncated, usedAlbumFallback:data.usedAlbumFallback, usedGroupLookup:data.usedGroupLookup, albumHints:data.albumHints, recordingCount: data.recordingCount, processedRecordingCount: data.processedRecordingCount,
    releaseDiagnostics: (data.releaseDiagnostics || []).slice(0, 12),
    results: (data.results || []).slice(0, 8).map(r => ({ title:r.title, artist:r.artist, formats:r.formats, id:r.id })) }));
  assert.ok(response.ok, "HTTP " + response.status);
  return data;
}
let diagnostic;
for(let attempt=0;attempt<10;attempt++){
  diagnostic=await get("/api/diagnostics");
  if(diagnostic.revision==="discogs-diagnostics-v29")break;
  if(attempt<9)await new Promise(r=>setTimeout(r,6000));
}
assert.equal(diagnostic.revision, "discogs-diagnostics-v29", "Production revision does not match the expected fix");
const cases=[["Radiohead","Creep"],["Soul For Real","Every Little Thing I Do"]];
const failed=[];
for(const [artist,query] of cases){
  const result=await get("/api/track-search",{query,artist,mode:"quick"});
  const match=result.revision==="discogs-diagnostics-v29"&&result.results?.some(r=>(r.formats||[]).some(f=>/vinyl/i.test(f))&&String(r.matchedTrackArtist||r.artist||"").toLowerCase().includes(artist.toLowerCase())&&String(r.matchedTrack||"").toLowerCase().includes(query.toLowerCase()));
  if(match)console.log("PASS: "+artist+" / "+query);
  else{failed.push(artist+" / "+query);console.log("FAIL: "+artist+" / "+query+"; revision="+result.revision+"; MusicBrainz="+result.primarySourceStatus+"; Discogs="+result.secondarySourceStatus);}
}
await get("/api/diagnostics");
assert.equal(failed.length,0,"Unverified production search: "+failed.join(", "));
