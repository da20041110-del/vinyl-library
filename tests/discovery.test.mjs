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
test('Apple link goes first; all links are user-click destinations retaining remix text',()=>{
 const links=d.listenLinks('A & B','Song (Puff Daddy Mix)');
 assert.equal(new URL(links[0][1]).hostname,'music.apple.com');
 assert.equal(new URL(links[0][1]).searchParams.get('term'),'A & B Song (Puff Daddy Mix)');
 assert.equal(new URL(links[1][1]).hostname,'www.youtube.com');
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
