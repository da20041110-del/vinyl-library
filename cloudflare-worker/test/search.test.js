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

const recordingId="11111111-1111-4111-8111-111111111111";
const vinylId="52fa0b53-4bad-4bbe-b23b-d82233500fc7";
const cdId="22222222-2222-4222-8222-222222222222";
const radiohead=[{name:"Radiohead"}];
function mockQueue(){
  const store=new Map();
  const q=new MusicBrainzQueue({storage:{get:async k=>store.get(k),put:async(k,v)=>store.set(k,v),list:async()=>store,delete:async k=>store.delete(k)}},{});
  q.deadline=Date.now()+42000;
  return q;
}
const creepTask={path:"recording/",searchMode:"track-vinyl",searchQuery:"Creep",searchArtist:"Radiohead",recordingParams:{query:'recording:"Creep" AND artist:"Radiohead" AND format:vinyl',fmt:"json"}};
test("Radiohead Creep regression: lightweight recording browse returns a vinyl edition and excludes CD",async()=>{
  const q=mockQueue();
  let searches=0;
  q.fetchMusicBrainz=async(path,params)=>{
    if(path==="recording/"){searches++;return {data:{count:1,recordings:[{id:recordingId,title:"Creep","artist-credit":radiohead}]}};}
    assert.equal(path,"release/");assert.equal(params.recording,recordingId);
    assert.equal(params.inc,"media+artist-credits+labels+release-groups");
    return {data:{releases:[{id:vinylId,title:"Creep","artist-credit":radiohead,media:[{format:'12" Vinyl'}]},{id:cdId,title:"Creep",media:[{format:"CD"}]}]}};
  };
  const data=await (await q.requestMusicBrainz(creepTask)).json();
  assert.equal(searches,1);assert.equal(data.resultCount,1);assert.equal(data.results[0].id,vinylId);
});
test("failed recording browse uses independently verified release search",async()=>{
  const q=mockQueue();
  q.fetchMusicBrainz=async(path,params)=>{
    if(path==="recording/")return {data:{count:1,recordings:[{id:recordingId,title:"Creep","artist-credit":radiohead}]}};
    if(path==="release/"&&params.recording)return {error:Response.json({}, {status:503})};
    if(path==="release/")return {data:{releases:[{id:vinylId,title:"Creep","artist-credit":radiohead}]}};
    assert.equal(path,"release/"+vinylId);
    return {data:{id:vinylId,title:"Creep","artist-credit":radiohead,media:[{format:'12" Vinyl',tracks:[{title:"Creep",recording:{id:recordingId,title:"Creep","artist-credit":radiohead}}]}]}};
  };
  const data=await (await q.requestMusicBrainz(creepTask)).json();
  assert.equal(data.resultCount,1);assert.equal(data.usedReleaseSearchFallback,true);assert.equal(data.status,"partial");
});

test("crowded recording index: verified named vinyl releases are checked before recording browse",async()=>{
  const q=mockQueue();
  const rows=Array.from({length:15},(_,i)=>({id:"11111111-1111-4111-8111-"+String(i).padStart(12,"0"),title:"Creep","artist-credit":radiohead}));
  let named=false;
  q.fetchMusicBrainz=async(path,params)=>{
    if(path==="recording/")return {data:{count:100,recordings:rows}};
    if(path==="release/"&&!params.recording){named=true;assert.match(params.query,/format:"12 vinyl"/);return {data:{releases:[{id:vinylId,title:"Creep",media:[{format:'12" Vinyl'}]}]}};}
    if(path==="release/"+vinylId)return {data:{id:vinylId,title:"Creep","artist-credit":radiohead,media:[{format:'12" Vinyl',tracks:[{title:"Creep",recording:{id:recordingId,"artist-credit":radiohead}}]}]}};
    assert.ok(named);return {data:{releases:[]}};
  };
  const data=await (await q.requestMusicBrainz(creepTask)).json();
  assert.equal(data.resultCount,1);assert.equal(data.results[0].id,vinylId);
});

test("Discogs 429 stores cooldown and blocks repeat upstream calls",async()=>{
  const q=mockQueue();
  q.env.DISCOGS_TOKEN="mock";
  const original=globalThis.fetch;
  let calls=0;
  try{
    globalThis.fetch=async()=>{calls++;return new Response("{}",{status:429,headers:{"Retry-After":"120"}})};
    const first=await q.fetchDiscogs("database/search",{},Date.now()+20000);
    assert.equal(first.status,429);assert.equal(first.retryAfterSeconds,120);
    const second=await q.fetchDiscogs("database/search",{},Date.now()+20000);
    assert.equal(second.status,429);assert.ok(second.retryAfterSeconds>=119);assert.equal(calls,1);
  }finally{globalThis.fetch=original}
});

test("quick search stops after verified records, full search remains separate",async()=>{
  const q=mockQueue();
  const rows=Array.from({length:5},(_,i)=>({id:"11111111-1111-4111-8111-"+String(i).padStart(12,"0"),title:"Creep","artist-credit":radiohead}));
  let browses=0;
  q.fetchMusicBrainz=async(path,params)=>{
    if(path==="recording/")return {data:{count:5,recordings:rows}};
    assert.equal(path,"release/");assert.ok(params.recording);browses++;
    return {data:{releases:[{id:vinylId,title:"Creep","artist-credit":radiohead,media:[{format:'12" Vinyl'}]}]}};
  };
  const first=await (await q.requestMusicBrainz({...creepTask,quick:true})).json();
  assert.equal(first.resultCount,1);assert.equal(first.quickStopped,true);assert.equal(browses,2);
  const cached=await (await q.requestMusicBrainz({...creepTask,quick:true})).json();
  assert.equal(cached.cached,true);assert.equal(browses,2);
  const full=await (await q.requestMusicBrainz({...creepTask,quick:false})).json();
  assert.equal(full.quickStopped,false);assert.equal(browses,7);
});
test("quick search continues beyond early candidates if none verified",async()=>{
  const q=mockQueue();
  const rows=Array.from({length:4},(_,i)=>({id:"11111111-1111-4111-8111-"+String(i).padStart(12,"0"),title:"Creep","artist-credit":radiohead}));
  let browses=0;
  q.fetchMusicBrainz=async(path,params)=>{
    if(path==="recording/")return {data:{count:4,recordings:rows}};
    assert.equal(path,"release/");browses++;
    return {data:{releases:browses===3?[{id:vinylId,title:"Creep","artist-credit":radiohead,media:[{format:'12" Vinyl'}]}]:[]}};
  };
  const result=await (await q.requestMusicBrainz({...creepTask,quick:true})).json();
  assert.equal(result.resultCount,1);assert.equal(browses,3);
});
test("Discogs quick mode stops only after verified vinyl results",async()=>{
  const q=mockQueue();q.env.DISCOGS_TOKEN="mock";let details=0;
  q.fetchDiscogs=async(path)=>path==="database/search"?{data:{results:[1,2,3,4,5,6].map(id=>({id}))}}:(details++,{data:{title:"Creep",artists:radiohead,formats:[{name:"Vinyl"}],tracklist:[{title:"Creep",position:"A1"}]}});
  const result=await q.searchDiscogsVinyl("Creep","Radiohead",Date.now()+10000,true);
  assert.equal(details,3);assert.equal(result.quickStopped,true);assert.equal(result.results.length,3);
});

test("album fallback finds a verified vinyl track despite CD-only recording association", async()=>{
  const q=mockQueue();
  const albumId="33333333-3333-4333-8333-333333333333";
  const groupId="44444444-4444-4444-8444-444444444444";
  const soul=[{name:"Soul for Real"}], title="Every Little Thing I Do";
  const task={...creepTask,searchQuery:title,searchArtist:"Soul For Real",quick:true};
  let albumLookup=false;
  q.fetchMusicBrainz=async(path,params)=>{
    if(path==="recording/")return {data:{count:1,recordings:[{id:recordingId,title,"artist-credit":soul,releases:[{id:cdId,title:"Candy Rain","artist-credit":soul,"release-group":{id:groupId,"primary-type":"Album"},media:[{format:"CD"}]}]}]}};
    if(path==="release/"&&params.recording)return {data:{releases:[{id:cdId,title:"Candy Rain","artist-credit":soul,media:[{format:"CD"}]}]}};
    if(path==="release/"&&!params.recording){
      if(!params.query.includes("rgid:"+groupId))return {data:{releases:[]}};
      albumLookup=true;return {data:{releases:[{id:albumId,title:"Candy Rain",media:[{format:'12" Vinyl'}]}]}};
    }
    assert.equal(path,"release/"+albumId);
    return {data:{id:albumId,title:"Candy Rain","artist-credit":soul,media:[{format:'12" Vinyl',tracks:[{title,recording:{id:vinylId,"artist-credit":soul}}]}]}};
  };
  const data=await (await q.requestMusicBrainz(task)).json();
  assert.ok(albumLookup);assert.equal(data.usedAlbumFallback,true);assert.equal(data.resultCount,1);assert.equal(data.results[0].id,albumId);
});
test("album fallback rejects a vinyl pressing that does not contain the requested track",async()=>{
  const q=mockQueue();
  const soul=[{name:"Soul for Real"}], title="Every Little Thing I Do";
  const task={...creepTask,searchQuery:title,searchArtist:"Soul For Real",quick:true};
  q.fetchMusicBrainz=async(path,params)=>{
    if(path==="recording/")return {data:{count:1,recordings:[{id:recordingId,title,"artist-credit":soul,releases:[{title:"Candy Rain","artist-credit":soul}]}]}};
    if(path==="release/"&&params.recording)return {data:{releases:[]}};
    if(path==="release/")return {data:{releases:params.query.includes('release:"Candy Rain"')?[{id:vinylId,title:"Candy Rain",media:[{format:"Vinyl"}]}]:[]}};
    return {data:{id:vinylId,title:"Candy Rain","artist-credit":soul,media:[{format:"Vinyl",tracks:[{title:"Candy Rain"}]}]}};
  };
  const data=await (await q.requestMusicBrainz(task)).json();
  assert.equal(data.usedAlbumFallback,true);assert.equal(data.resultCount,0);
});

test("canonical group lookup recovers a vinyl pressing missed by release search",async()=>{
  const q=mockQueue();
  const groupId="44444444-4444-4444-8444-444444444444";
  const soul=[{name:"Soul for Real"}],title="Every Little Thing I Do";
  const task={...creepTask,searchQuery:title,searchArtist:"Soul For Real",quick:true};
  q.fetchMusicBrainz=async(path,params)=>{
    if(path==="recording/")return {data:{count:1,recordings:[{id:recordingId,title,"artist-credit":soul,releases:[{title:"Candy Rain","artist-credit":soul,"release-group":{id:groupId}}]}]}};
    if(path==="release/")return {data:{releases:[]}};
    if(path==="release-group/"+groupId)return {data:{relations:[{type:"discogs",url:{resource:"https://www.discogs.com/master/204494"}}],releases:[{id:vinylId,media:[{format:"Vinyl"}]}]}};
    assert.equal(path,"release/"+vinylId);
    return {data:{id:vinylId,title:"Candy Rain","artist-credit":soul,media:[{format:"Vinyl",tracks:[{title}]}]}};
  };
  const result=await (await q.requestMusicBrainz(task)).json();
  assert.equal(result.usedGroupLookup,true);
  assert.equal(result.resultCount,1);
  assert.equal(result.albumHints[0].discogsMasterUrl,"https://www.discogs.com/master/204494");
});
test("external Discogs master link is an unverified clue, not a vinyl match",async()=>{
  const q=mockQueue();
  const groupId="44444444-4444-4444-8444-444444444444";
  const soul=[{name:"Soul for Real"}],title="Every Little Thing I Do";
  const task={...creepTask,searchQuery:title,searchArtist:"Soul For Real",quick:true};
  q.fetchMusicBrainz=async(path,params)=>{
    if(path==="recording/")return {data:{count:1,recordings:[{id:recordingId,title,"artist-credit":soul,releases:[{title:"Candy Rain","artist-credit":soul,"release-group":{id:groupId}}]}]}};
    if(path==="release/")return {data:{releases:[]}};
    assert.equal(path,"release-group/"+groupId);
    return {data:{relations:[{type:"discogs",url:{resource:"https://www.discogs.com/master/204494"}}],releases:[{id:cdId,media:[{format:"CD"}]}]}};
  };
  const result=await (await q.requestMusicBrainz(task)).json();
  assert.equal(result.resultCount,0);assert.equal(result.albumHints[0].vinylEditionsListed,0);assert.ok(result.albumHints[0].discogsMasterUrl);
});

test("Discogs diagnostics expose only safe rate limit fields and do not send API requests",async()=>{
  const q=mockQueue();q.env.DISCOGS_TOKEN="secret-not-for-output";
  const original=globalThis.fetch;let calls=0;
  try{
    globalThis.fetch=async()=>{calls++;return new Response("private body",{status:429,headers:{"X-Discogs-Ratelimit":"60","X-Discogs-Ratelimit-Used":"60","X-Discogs-Ratelimit-Remaining":"0","Retry-After":"60","X-Private":"private header"}})};
    await q.fetchDiscogs("database/search",{track:"private search"},Date.now()+10000);
    const result=await (await q.fetch(new Request("https://queue.internal/diagnostics",{method:"POST"}))).json();
    assert.equal(calls,1);assert.equal(result.lastResponse.httpStatus,429);
    assert.equal(result.lastResponse.limit,60);assert.equal(result.lastResponse.used,60);assert.equal(result.lastResponse.remaining,0);
    assert.equal(result.lastResponse.consecutive429,1);
    const serialized=JSON.stringify(result);
    for(const value of ["secret-not-for-output","private body","private header","private search"])assert.ok(!serialized.includes(value));
  }finally{globalThis.fetch=original}
});
test("repeated Discogs 429 increases backoff without a probe during cooldown",async()=>{
  const q=mockQueue();q.env.DISCOGS_TOKEN="mock";
  const original=globalThis.fetch;let calls=0;
  try{
    globalThis.fetch=async()=>{calls++;return new Response("{}",{status:429})};
    const first=await q.fetchDiscogs("database/search",{},Date.now()+10000);
    assert.equal(first.retryAfterSeconds,60);
    const held=await q.fetchDiscogs("database/search",{},Date.now()+10000);
    assert.equal(held.status,429);assert.equal(calls,1);
    await q.ctx.storage.put("discogsCooldownUntil",0);
    await q.ctx.storage.put("discogsLastRequestAt",0);
    const second=await q.fetchDiscogs("database/search",{},Date.now()+10000);
    assert.equal(second.retryAfterSeconds,120);assert.equal(calls,2);
  }finally{globalThis.fetch=original}
});

test('artist song list queries only MusicBrainz and validates the artist parameter',async()=>{
 let sent=null;
 const env={MUSICBRAINZ_QUEUE:{idFromName:n=>{assert.equal(n,'musicbrainz-global-queue');return n;},get:()=>({fetch:async(url,init)=>{sent=JSON.parse(init.body);return response({tracks:[]});}})}};
 assert.equal((await worker.fetch(new Request('https://example.test/api/artist-tracks'),env)).status,400);
 assert.equal(sent,null);
 assert.equal((await worker.fetch(new Request('https://example.test/api/artist-tracks?artist=Radiohead'),env)).status,200);
 assert.equal(sent.searchMode,'artist-tracks');
 assert.equal(sent.params.query,'artistname:"Radiohead"');
});
test('artist song list returns only exact credits, deduplicates tracks and caches separately',async()=>{
 const q=mockQueue();
 let upstreamCalls=0;
 q.fetchMusicBrainz=async()=>{upstreamCalls++;return {data:{recordings:[
  {title:'Creep','artist-credit':[{name:'Radiohead'}]},
  {title:'creep','artist-credit':[{name:'Radiohead'}]},
  {title:'Creep','artist-credit':[{name:'Scala & Kolacny Brothers'}]},
  {title:'Fake Plastic Trees','artist-credit':[{artist:{name:'Radiohead'}}]},
  {title:'Unknown'},{title:'Wrong','artist-credit':[{name:'Radiohead Tribute'}]}
 ]}};};
 const payload={searchMode:'artist-tracks',path:'recording/',searchArtist:'Radiohead',params:{}};
 const data=await (await q.requestMusicBrainz(payload)).json();
 assert.deepEqual(data.tracks,[{title:'Creep',artist:'Radiohead'},{title:'Fake Plastic Trees',artist:'Radiohead'}]);
 assert.equal((await (await q.requestMusicBrainz(payload)).json()).cached,true);
 assert.equal(upstreamCalls,1);
});
