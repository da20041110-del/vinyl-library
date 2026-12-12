// Pure, local-first discovery helpers. Never store photographs or raw OCR.
const normalize=s=>String(s??'').normalize('NFKC').trim().toLowerCase().replace(/\s+/g,' ').replace(/[‘’]/g,"'");
const idOf=r=>{const source=String(r?.source??'').toLowerCase(), id=String(r?.id??'');return ['discogs','musicbrainz'].includes(source)&&id&&id.length<=100?source+':'+id:null};
function summary(r){
 const id=idOf(r);
 if(!id||r.confirmed!==true||!r.title||!r.artist)return null;
 return {key:id,source:String(r.source).toLowerCase(),id:String(r.id),title:String(r.title).slice(0,300),artist:String(r.artist).slice(0,300)};
}
export function addScannedRecord(state,record,now=Date.now()){
 const row=summary(record);
 if(!row||record.origin!=='scan')return state;
 const recent=[{...row,seenAt:now},...(state.recent||[]).filter(x=>x.key!==row.key)].slice(0,5);
 const pinned=(state.pinned||[]).map(x=>x.key===row.key?{...row,seenAt:now}:x);
 return {recent,pinned};
}
export function togglePin(state,key){
 const pinned=state.pinned||[];
 if(pinned.some(x=>x.key===key))return {...state,pinned:pinned.filter(x=>x.key!==key)};
 const row=(state.recent||[]).find(x=>x.key===key);
 if(!row)return state;
 return {...state,pinned:[row,...pinned]};
}
export function wantedMatches(record,wanted){
 if(!summary(record)||record.origin!=='scan'||record.vinylVerified!==true||!Array.isArray(record.verifiedTracks))return [];
 const matchKey=(artist,title)=>JSON.stringify([normalize(artist),normalize(title)]);
 const tracks=new Set(record.verifiedTracks.filter(t=>normalize(t.artist)&&normalize(t.title)).map(t=>matchKey(t.artist,t.title)));
 const seen=new Set();
 return (wanted||[]).filter(t=>{
   const k=matchKey(t.artist,t.title);
   if(!normalize(t.artist)||!normalize(t.title)||seen.has(k)||!tracks.has(k))return false;
   seen.add(k);return true;
 }).map(t=>({artist:String(t.artist),title:String(t.title)}));
}
export function purchaseSearch(artist,title){
 if(!normalize(artist)||!normalize(title))return null;
 // Search links only: no assertion of stock, exact pressing or price.
 const q=String(artist)+' '+String(title);
 return {discogs:'https://www.discogs.com/sell/list?'+new URLSearchParams({q,format:'Vinyl'}),domestic:'https://www.google.com/search?'+new URLSearchParams({q:q+' レコード 中古 販売'})};
}
