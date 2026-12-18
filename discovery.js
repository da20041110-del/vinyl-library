(function(root){
'use strict';
const norm=value=>String(value??'').normalize('NFKC').trim().replace(/\s+/g,' ').toLocaleLowerCase('en');
const kana=value=>norm(value).replace(/[\u30a1-\u30f6]/g,c=>String.fromCharCode(c.charCodeAt(0)-96));
const stableKey=(title,artist)=>JSON.stringify([norm(title),norm(artist)]);
const kanaGroups=['あいうえおぁぃぅぇぉ','かきくけこがぎぐげご','さしすせそざじずぜぞ','たちつてとだぢづでどっ','なにぬねの','はひふへほばびぶべぼぱぴぷぺぽ','まみむめも','やゆよゃゅょ','らりるれろ','わをんゎ'];
function bucketOf(value){const c=kana(value).charAt(0);if(/^[a-z]$/.test(c))return c.toUpperCase();if(/^\d$/.test(c))return '数字';return kanaGroups.find(x=>x.includes(c)&&c)?.charAt(0)||'その他'}
function browseRows(rows,filters={}){
 const limit=50,offset=Math.max(0,Math.trunc(Number(filters.offset)||0));
 const input=Array.isArray(rows)?rows:[],tracks=filters.kind!=='artist',query=kana(filters.query);
 const chosen=norm(filters.artist),dedup=new Map();
 const group=tracks&&filters.groupAlternates===true;
 const scopedKeys=group?new Set(input.filter(row=>row&&row.title&&row.artist&&(!chosen||chosen===norm(row.artist))).map(row=>stableKey(row.title,row.artist))):null;
 const groupedKeys=new Set();
 if(scopedKeys)for(const [original,versions] of alternates){
  if(scopedKeys.has(original))for(const [,performer,name] of versions)groupedKeys.add(stableKey(name,performer));
 }
 for(const raw of input){
  const title=String(raw.title||'').trim(),artist=String(raw.artist||'').trim(),artistReading=String(raw.artistReading||'').trim(),reading=String(raw.reading||'').trim();
  if(!artist||tracks&&!title||tracks&&chosen&&chosen!==norm(artist))continue;
  const key=tracks?stableKey(title,artist):norm(artist),name=tracks?title:artist,phonetic=tracks?reading:artistReading;
  if(groupedKeys.has(key)||dedup.has(key)&&!dedup.get(key).sample)continue;
  const nameHead=bucketOf(name), readingHead=bucketOf(phonetic);
  const buckets=phonetic&&readingHead!=='その他'?[nameHead==='その他'?readingHead:nameHead,readingHead]:[nameHead];
  dedup.set(key,{title,artist,name,phonetic,sample:raw.sample===true,online:raw.online===true,bucket:buckets[0],buckets,alternateTerms:group?(alternates.get(key)||[]).map(([,performer,name])=>name+' '+performer):[]});
 }
 const matched=[...dedup.values()].filter(r=>(!filters.bucket||filters.bucket==='all'||r.buckets.includes(filters.bucket))&&(!query||[r.name,r.phonetic,r.artist,...r.alternateTerms].some(x=>kana(x).includes(query))));
 matched.sort((a,b)=>(a.phonetic||a.name).localeCompare(b.phonetic||b.name,'ja',{numeric:true})||a.artist.localeCompare(b.artist,'ja'));
 return {rows:matched.slice(offset,offset+limit),total:matched.length,nextOffset:offset+limit<matched.length?offset+limit:null};
}
// Official catalog/artist pages; partial by design. Never match an unknown remix to the original.
// These pairs were checked against the official studio album on both services.
const verifiedStudioTracks=[
 ['Radiohead','Creep','creep','1097862231','zFYEYRcjK2g'], // Pablo Honey
 ['Michael Jackson','Billie Jean','billie-jean','269573364','Kr4EQDVETuA'], // Thriller
 ['Soul for Real','Every Little Thing I Do','every-little-thing-i-do','1443842194','MhcF1oDBjmk'], // Candy Rain
 ['TLC','No Scrubs','no-scrubs','309066884','q3MkrF5fPew'] // FanMail
];
const appleTracks=new Map([
 ...verifiedStudioTracks,
 ['Sade','Smooth Operator','smooth-operator','1524651263'],
 ['Sade','Your Love Is King','your-love-is-king','1524651267'],
 ['Sade','Hang On to Your Love','hang-on-to-your-love','1524651273'],
 ['Sade',"Frankie's First Affair",'frankies-first-affair','1524651274'],
 ['Sade','When Am I Going to Make a Living','when-am-i-going-to-make-a-living','1524651577'],
 ['Sade','Cherry Pie','cherry-pie','1524651706'],
 ['Sade','Sally','sally','1524651779'],
 ['Sade','I Will Be Your Friend','i-will-be-your-friend','1524651780'],
 ['Sade',"Why Can't We Live Together",'why-cant-we-live-together','1524651907']
].map(([artist,title,slug,id])=>[stableKey(title,artist),{
 page:'https://music.apple.com/us/song/'+slug+'/'+id,
 embed:'https://embed.music.apple.com/us/song/'+slug+'/'+id
}]));
const youtubeTracks=new Map([
 ['Smooth Operator','OPgmQc3OkFs'],['Your Love Is King','TSXpYUPl1Hg'],
 ['Hang On to Your Love','z2t9RmOe4K0'],["Frankie's First Affair",'ZU6JhRNWj7o'],
 ['When Am I Going to Make a Living','PtDx82aOuBo'],['Cherry Pie','0kTDSRSqbio'],
 ['Sally','K8N3gfuhdZQ'],['I Will Be Your Friend','uB-IwYVLVDA'],
 ["Why Can't We Live Together",'iQI2-BJPA3I']
].map(([title,id])=>[stableKey(title,'Sade'),id]).concat(verifiedStudioTracks.map(([artist,title,,,id])=>[stableKey(title,artist),id])));
function listenLinks(artist,title,allowDirect=true){
 if(!norm(artist)||!norm(title))return [];
 const q=String(artist).trim()+' '+String(title).trim(),key=stableKey(title,artist);
 const apple=allowDirect&&appleTracks.get(key),video=allowDirect&&youtubeTracks.get(key),links=[];
 if(apple)links.push(['Apple Musicで試聴',apple.page,apple.embed]);
 links.push(video?['フルサイズ視聴','https://www.youtube.com/watch?v='+video]:
  ['YouTubeで探す','https://www.youtube.com/results?'+new URLSearchParams({search_query:q+' official audio'})]);
 return links;
}
// Explicit recording relationships only; never infer a cover from a shared title.
const alternates=new Map([
 [stableKey('Creep','Radiohead'),[
  ['カバー',"Postmodern Jukebox feat. Haley Reinhart",'Creep (feat. Haley Reinhart)','creep-feat-haley-reinhart','988683296','MGkn8cWhH3o']
 ]],
 [stableKey('Every Little Thing I Do','Soul for Real'),[
  ['リミックス','Soul for Real','Every Little Thing I Do (Puff Daddy Mix)','every-little-thing-i-do-puff-daddy-mix','1727452884','Lzq6237Ss2Y']
 ]]
]);
function trackAlternates(artist,title,allowDirect=true){
 if(!allowDirect)return [];
 return (alternates.get(stableKey(title,artist))||[]).map(([kind,performer,name,slug,id,video])=>({
  kind,performer,name,links:[
   ['Apple Musicで試聴','https://music.apple.com/us/song/'+slug+'/'+id,'https://embed.music.apple.com/us/song/'+slug+'/'+id],
   ['フルサイズ視聴','https://www.youtube.com/watch?v='+video]
  ]
 }));
}
function verifiedTracks(release){
 const result=[];
 for(const medium of Array.isArray(release?.media)?release.media:[]){
  if(!/\bvinyl\b/i.test(String(medium?.format||'')))continue;
  for(const track of Array.isArray(medium.tracks)?medium.tracks:[]){
   const p=track?.recording, credit=Array.isArray(track?.['artist-credit'])&&track['artist-credit'].length?track['artist-credit']:p?.['artist-credit'];
   const artist=(Array.isArray(credit)?credit:[]).map(c=>typeof c==='string'?c:(c?.name||c?.artist?.name||'')).join('').trim();
   const title=String(track?.title||p?.title||'').trim();
   if(artist&&title)result.push({artist,title});
  }
 }
 return result;
}
function verifiedWanted(release,wanted){
 const keys=new Set(verifiedTracks(release).map(x=>stableKey(x.title,x.artist))),seen=new Set();
 return (Array.isArray(wanted)?wanted:[]).filter(x=>{
  const id=stableKey(x?.title,x?.artist);
  if(!keys.has(id)||seen.has(id))return false;
  seen.add(id);return true;
 });
}
function touchConfirmed(history,album){
 const rows=Array.isArray(history)?history.filter(x=>x&&x.id&&x.id!==album.id):[];
 const old=Array.isArray(history)?history.find(x=>x?.id===album.id):null;
 const next=[{...album,pinned:old?.pinned===true},...rows];
 return [...next.filter(x=>x.pinned).slice(0,30),...next.filter(x=>!x.pinned).slice(0,5)];
}
const creditKey=value=>String(value||'').normalize('NFKC').trim().toLowerCase().replace(/\s+/g,' ');
function sameArtist(credit,artist){const expected=creditKey(artist);return Boolean(expected&&creditKey(credit)===expected);}
function scopedArtistTracks(rows,artist){
 return (Array.isArray(rows)?rows:[]).filter(row=>row?.title&&sameArtist(row.artist,artist)).slice(0,50).map(row=>({title:row.title,artist,online:true}));
}
root.VinylDiscovery={trackAlternates,sameArtist,scopedArtistTracks,norm,kana,stableKey,bucketOf,browseRows,listenLinks,verifiedTracks,verifiedWanted,touchConfirmed};
})(typeof globalThis==='object'?globalThis:this);
