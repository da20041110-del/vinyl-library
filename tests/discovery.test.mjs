import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const js=fs.readFileSync(new URL('../discovery.js',import.meta.url),'utf8');
const ctx=vm.createContext({URLSearchParams});vm.runInContext(js,ctx);
const d=ctx.VinylDiscovery;
const plain=x=>JSON.parse(JSON.stringify(x));
const tracks=[{title:'曲',artist:'青木',artistReading:'あおき',reading:'きょく'},{title:'曲 (Remix)',artist:'青木',artistReading:'あおき',reading:'きょく'},{title:'曲',artist:'別人',artistReading:'べつじん'}];
test('kana, Latin and numeric heading, no guessed reading for kanji',()=>{
 for(const [name,b] of [['シャーデー','さ'],['ガラス','か'],['RADIOHEAD','R'],['７','数字'],['山下達郎','その他']])assert.equal(d.bucketOf(name),b);
});
test('artist filters tracks; exact duplicate wins over sample; variants remain separate',()=>{
 const rows=d.browseRows([...tracks,{...tracks[0],sample:true}],{kind:'track',artist:'青木',bucket:'か',query:'キョク'});
 assert.equal(rows.total,2);assert.ok(rows.rows.every(x=>!x.sample));
 assert.equal(d.browseRows(tracks,{kind:'artist',bucket:'あ'}).total,1);
});
test('Roman spelling and kana reading both find the same artist',()=>{const row={artist:'Sade',artistReading:'シャーデー'};for(const bucket of ['S','さ'])assert.equal(d.browseRows([row],{kind:'artist',bucket}).total,1);});
test('50 rows per view without duplication',()=>{
 const rows=Array.from({length:103},(_,i)=>({artist:'A',title:'T'+i}));
 const result=d.browseRows(rows,{kind:'track'});
 const next=d.browseRows(rows,{kind:'track',offset:result.nextOffset});
 const last=d.browseRows(rows,{kind:'track',offset:next.nextOffset});
 assert.deepEqual([result.rows.length,next.rows.length,last.rows.length,last.nextOffset],[50,50,3,null]);
 assert.equal(new Set([...result.rows,...next.rows,...last.rows].map(r=>r.title)).size,103);
});
const item=(title,artist)=>({title,recording:{'artist-credit':[{name:artist}]}});
test('popup only for exact artist and track version on a vinyl medium with explicit track credit',()=>{
 const release={media:[[item('曲','青木'),item('曲 (Remix)','別人'),{title:'信用未確認'}],[item('CD-only','青木')]].map((tracks,i)=>({format:i?'CD':'12" Vinyl',tracks}))};
 const wanted=[...tracks,{title:'CD-only',artist:'青木'},{title:'信用未確認',artist:'青木'}];
 assert.deepEqual(plain(d.verifiedWanted(release,wanted)),[tracks[0]]);
 assert.equal(d.verifiedWanted({title:'偽の盤',media:[]},wanted).length,0);
});
test('known Sade tracks expose a single official Apple player and exact YouTube release',()=>{
 const links=d.listenLinks('Sade','Smooth Operator');
 assert.equal(new URL(links[0][1]).hostname,'music.apple.com');
 assert.equal(new URL(links[0][2]).hostname,'embed.music.apple.com');
 assert.equal(new URL(links[0][2]).pathname,'/us/song/smooth-operator/1524651263');
 assert.equal(links[1][0],'フルサイズ視聴');
 assert.equal(new URL(links[1][1]).searchParams.get('v'),'OPgmQc3OkFs');
 for(const title of ['Smooth Operator','Your Love Is King','Hang On to Your Love',"Frankie’s First Affair",'When Am I Going to Make a Living','Cherry Pie','Sally','I Will Be Your Friend',"Why Can't We Live Together"]){
  const canonical=title.replace('’',"'"), ls=d.listenLinks('Sade',canonical);
  assert.equal(ls.length,2);assert.ok(/^https:\/\/embed\.music\.apple\.com\/us\/song\//.test(ls[0][2]));
  assert.match(ls[1][1],/^https:\/\/www\.youtube\.com\/watch\?v=[A-Za-z0-9_-]{11}$/);
 }
});
test('unknown version remains an honest YouTube search, no substitution or audio fetch',()=>{
 const links=d.listenLinks('Sade','Smooth Operator (Puff Daddy Mix)');
 assert.equal(links.length,1);
 assert.equal(links[0][0],'YouTubeで探す');
 assert.equal(new URL(links[0][1]).searchParams.get('search_query'),'Sade Smooth Operator (Puff Daddy Mix) official audio');
 assert.equal(d.listenLinks('','曲').length,0);
 assert.doesNotMatch(js,/fetch\(|new Audio|XMLHttpRequest/);
});
test('confirmed record history keeps five unpinned, pinned tracked separately, repeat not duplicated',()=>{
 let h=[];
 for(let i=1;i<=7;i++){
  h=d.touchConfirmed(h,{id:String(i),title:'Album '+i,at:i});
  if(i===1)h[0].pinned=true;
 }
 assert.deepEqual(plain(h.map(x=>x.id)),['1','7','6','5','4','3']);
 h=d.touchConfirmed(h,{id:'1',title:'Album 1',at:100});
 assert.equal(h[0].pinned,true);assert.equal(h.filter(x=>x.id==='1').length,1);
});

test('scoped online candidates reject a different artist, a cover, and missing credit',()=>{
 const online=d.scopedArtistTracks([
  {title:'Creep',artist:' RADIOHEAD '},{title:'Creep',artist:'Scala & Kolacny Brothers'},
  {title:'Fake Plastic Trees',artist:'Radiohead'},{title:'Unknown'},
  {title:'Different artist',artist:'Radiohead Tribute'}
 ],'Radiohead');
 const result=d.browseRows([{title:'No Scrubs',artist:'TLC'},...online],{kind:'track',artist:'Radiohead'});
 assert.deepEqual(plain(result.rows.map(x=>[x.name,x.artist,x.online])),[['Creep','Radiohead',true],['Fake Plastic Trees','Radiohead',true]]);
 assert.equal(d.sameArtist('TLC','Radiohead'),false);
 assert.equal(d.sameArtist('あ','か'),false);
});

test('verified search songs offer preview and full-size playback only for the exact artist and title',()=>{
 for(const [artist,title,apple,video] of [
  ['Radiohead','Creep','1097862231','zFYEYRcjK2g'],['Michael Jackson','Billie Jean','269573364','Kr4EQDVETuA'],
  ['Soul for Real','Every Little Thing I Do','1443842194','MhcF1oDBjmk'],['TLC','No Scrubs','309066884','q3MkrF5fPew']
 ]){
  const rows=d.listenLinks(artist,title);
  assert.equal(rows[0][0],'Apple Musicで試聴');
  assert.equal(new URL(rows[0][2]).host,'embed.music.apple.com');
  assert.ok(rows[0][2].endsWith('/'+apple));
  assert.equal(rows[1][0],'フルサイズ視聴');
  assert.equal(rows[1][1],'https://www.youtube.com/watch?v='+video);
  for(const list of [d.listenLinks(artist,title+' (Live)'),d.listenLinks('Cover Artist',title),d.listenLinks(artist,title,false)]){
   assert.equal(list.length,1);assert.equal(list[0][0],'YouTubeで探す');
  }
 }
});

test('cover and remix links only attach to verified originals and keep their own credits',()=>{
 const [cover]=d.trackAlternates('Radiohead','Creep');
 assert.equal(cover.kind,'カバー');assert.match(cover.performer,/Haley Reinhart/);assert.match(cover.links[0][2],/988683296$/);
 assert.equal(cover.links[1][1],'https://www.youtube.com/watch?v=MGkn8cWhH3o');
 const [remix]=d.trackAlternates('Soul For Real','Every Little Thing I Do');
 assert.equal(remix.kind,'リミックス');assert.match(remix.name,/Puff Daddy Mix/);assert.match(remix.links[0][2],/1727452884$/);
 assert.equal(remix.links[1][1],'https://www.youtube.com/watch?v=Lzq6237Ss2Y');
 for(const opts of [['TLC','Creep'],['Radiohead','Creep (Acoustic)'],['Radiohead','Creep',false],['Haley Reinhart','Creep']]){
  assert.equal(d.trackAlternates(...opts).length,0);
 }
 assert.match(d.listenLinks('Radiohead','Creep')[1][1],/zFYEYRcjK2g$/);
});

test('picker groups only verified versions when their original is in the same candidate scope',()=>{
 const artist='Soul for Real',title='Every Little Thing I Do',known=title+' (Puff Daddy Mix)',unknown=title+' (Unknown Mix)';
 const data=[{artist,title},{artist,title:known},{artist,title:unknown},{artist:'Other',title:known}];
 const pick=opts=>d.browseRows(data,{kind:'track',groupAlternates:true,...opts});
 const rows=plain(pick({artist}).rows.map(x=>x.title));
 assert.deepEqual(rows,[title,unknown]);
 assert.equal(pick({artist,query:'Puff Daddy'}).rows[0].title,title);
 assert.equal(pick({artist:'Other'}).rows[0].title,known);
 assert.equal(d.browseRows([data[1]],{kind:'track',groupAlternates:true,artist}).rows[0].title,known);
 assert.equal(d.browseRows(data,{kind:'track',artist}).total,3);
});
