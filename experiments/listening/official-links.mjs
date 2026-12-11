// Match official store song metadata, not audio files.
// Conservative: preserve version descriptors and reject ambiguous matches.
export const normalize = value => String(value??'').normalize('NFKC').toLowerCase().replace(/[‘’]/g,"'").replace(/[‐‑–—]/g,'-').replace(/\s+/g,' ').trim();
function titleKey(value){
  return normalize(value).replace(/\s*[\[(]\s*/g,' ').replace(/\s*[\])]\s*/g,' ').replace(/\s+/g,' ').trim();
}
export function searchUrl(artist,title){
  if(!normalize(artist)||!normalize(title)) throw new Error('Artist and title required');
  const url=new URL('https://itunes.apple.com/search');
  url.search=new URLSearchParams({term:artist+' '+title,country:'JP',media:'music',entity:'song',limit:'25'}).toString();
  return url.href;
}
export function matchOfficialLinks(artist,title,results){
  if(!normalize(artist)||!normalize(title)||!Array.isArray(results))return [];
  const matches=new Map();
  for(const item of results){
    if(item?.kind!=='song'||normalize(item.artistName)!==normalize(artist)||titleKey(item.trackName)!==titleKey(title)||!Number.isSafeInteger(item.trackId)||item.trackId<=0)continue;
    let url;
    try{url=new URL(item.trackViewUrl)}catch{continue}
    if(url.protocol!=='https:'||!['music.apple.com','itunes.apple.com'].includes(url.hostname)||url.username||url.password||url.port||!url.pathname.startsWith('/jp/'))continue;
    const id=url.searchParams.get('i')||url.pathname.split('/').at(-1);
    if(id!==String(item.trackId))continue;
    // Do not expose previewUrl; official service handles playback.
    matches.set(item.trackId,{id:item.trackId,artist:item.artistName,title:item.trackName,album:item.collectionName||'',url:url.href});
  }
  return [...matches.values()];
}
export function fallbackLinks(artist,title){
  const term=[artist,title].filter(Boolean).join(' ');
  return {apple:'https://music.apple.com/jp/search?term='+encodeURIComponent(term),youtube:'https://www.youtube.com/results?search_query='+encodeURIComponent(term+' official audio')};
}
