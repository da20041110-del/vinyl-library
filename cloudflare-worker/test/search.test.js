import test from "node:test";
import assert from "node:assert/strict";
import worker,{MusicBrainzQueue,buildSuggestionQuery} from "../src/index.js";
const request=()=>new Request("https://example.test/api/track-search?query=Every%20Little%20Thing%20I%20Do&artist=Soul%20For%20Real");
const response=(data,status=200)=>Response.json(data,{status});
function envWith(primary,secondary,token="mock-token"){
  const calls=[];
  const env={DISCOGS_TOKEN:token,MUSICBRAINZ_QUEUE:{idFromName:n=>n,get:n=>({fetch:async(url,init)=>{calls.push(n);return n==="discogs-global-queue"?secondary():primary();}})}};
  return {env,calls};
}
test("both sources searched and a MusicBrainz failure does not hide Discogs",async()=>{
  const {env,calls}=envWith(()=>response({},503),()=>response({status:"ok",results:[{id:"discogs-1",source:"Discogs"}]}));
  const data=await (await worker.fetch(request(),env)).json();
  assert.equal(data.resultCount,1);assert.equal(data.primarySourceStatus,"unavailable");assert.equal(data.secondarySourceStatus,"ok");assert.equal(calls.length,2);
});
test("missing Secret does not prevent MusicBrainz results",async()=>{
  const {env,calls}=envWith(()=>response({status:"ok",results:[{id:"mb-1"}]}),()=>{throw Error("must not call");},"");
  const data=await (await worker.fetch(request(),env)).json();
  assert.equal(data.resultCount,1);assert.equal(data.secondarySourceStatus,"not_configured");assert.equal(calls.length,1);
});
test("both sources contribute even when MusicBrainz finds results",async()=>{
  const {env}=envWith(()=>response({status:"ok",results:[{id:"mb-1"}]}),()=>response({status:"ok",results:[{id:"discogs-1",source:"Discogs"}]}));
  const data=await (await worker.fetch(request(),env)).json();assert.equal(data.resultCount,2);
});
test("failed Discogs searches are never cached; a later success works",async()=>{
  const store=new Map();
  const ctx={storage:{get:async k=>store.get(k),put:async(k,v)=>store.set(k,v),list:async()=>store,delete:async k=>store.delete(k)}};
  const queue=new MusicBrainzQueue(ctx,{DISCOGS_TOKEN:"mock"});
  let calls=0;
  queue.searchDiscogsVinyl=async()=>++calls===1?{status:"auth_error",results:[]}:{status:"ok",results:[{id:"discogs-1"}]};
  const payload={title:"test",artist:"artist"};
  assert.equal((await (await queue.requestDiscogs(payload)).json()).status,"auth_error");
  assert.equal(store.size,0);
  assert.equal((await (await queue.requestDiscogs(payload)).json()).results.length,1);
  assert.equal((await (await queue.requestDiscogs(payload)).json()).cached,true);
  assert.equal(calls,2);
});
test("missing token never returns old successful Discogs cache",async()=>{
  const queue=new MusicBrainzQueue({storage:{get:async()=>{throw Error("cache must not be read");}}},{});
  assert.equal((await (await queue.requestDiscogs({title:"test"})).json()).status,"not_configured");
});
test("Discogs validates actual vinyl and artist/track including Unicode",async()=>{
  const queue=new MusicBrainzQueue({}, {DISCOGS_TOKEN:"mock"});
  queue.fetchDiscogs=async(path)=>path==="database/search"?{data:{results:[{id:1},{id:2},{id:3}]}}:{data:{title:"作品",artists:[{name:"歌手"}],formats:[{name:path==="releases/2"?"CD":"Vinyl"}],tracklist:[{title:path==="releases/3"?"別の曲":"曲名",position:"A1",type_:"track"}]}};
  const result=await queue.searchDiscogsVinyl("曲名","歌手",Date.now()+10000);
  assert.deepEqual(result.results.map(x=>x.id),["discogs-1"]);
});

test("kana suggestions query both scripts and aliases",()=>{
  const q=buildSuggestionQuery("artist","びーとる");
  assert.ok(q.includes('artist:"ビートル"'));
  assert.ok(q.includes('alias:"びーとる"'));
  assert.ok(q.includes('artist:"The Beatles"'));
});
test("katakana title expands known phonetic title and uses selected artist",()=>{
  const q=buildSuggestionQuery("recording","エブリリトル", "Soul For Real");
  assert.ok(q.includes('recording:"Every Little Thing I Do"'));
  assert.ok(q.includes('alias:"えぶりりとる"'));
  assert.ok(q.includes('artistname:"Soul For Real"'));
});
test("half-width kana normalize to full width",()=>{
  assert.equal(buildSuggestionQuery("artist","ﾋﾞｰﾄﾙ"),buildSuggestionQuery("artist","ビートル"));
});
