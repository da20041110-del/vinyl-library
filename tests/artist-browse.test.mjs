import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const read=path=>readFileSync(new URL(path,import.meta.url),'utf8');
const html=read('../index.html');
const ui=html.slice(html.indexOf('let artistBrowseController'),html.indexOf('const key=(title,artist)'));
test('selecting an artist opens their track picker and ignores a late response from a different artist',async()=>{
 class Element {
  constructor(){this.children=[];this.value='';this.events={};}
  get childElementCount(){return this.children.length;}
  append(...children){this.children.push(...children);}
  replaceChildren(){this.children=[];}
  addEventListener(type,fn){this.events[type]=fn;}
  dispatchEvent(){}
  focus(){}
  setAttribute(){}
  showModal(){this.open=true;}
  close(){this.open=false;this.events.close?.();}
 }
 const elements=new Map();
 const $=id=>{if(!elements.has(id))elements.set(id,new Element());return elements.get(id);};
 const checks=[];let openedVersion;
 const ctx=vm.createContext({$,document:{createElement:()=>new Element()},URLSearchParams,AbortController,Event,setTimeout,clearTimeout,
  showVariants:(artist,title,versions)=>{openedVersion={artist,title,versions};$('variantDialog').open=true;},
  browseKind:'artist',browseOffset:0,songs:['Smooth Operator'],
  data:{favorites:[{artist:'TLC',title:'No Scrubs'}],wanted:[]},localKanaHints:{artist:[['Radiohead','レディオヘッド'],['Sade','シャーデー']],recording:[]},MUSICBRAINZ_API:'https://example.test',
  fetch:(url)=>new Promise(resolve=>checks.push({url,resolve}))
 });
 vm.runInContext(read('../discovery.js'),ctx);
 ctx.discovery=ctx.VinylDiscovery;
 vm.runInContext(ui,ctx);
 $('trackQuery').value='Old song';
 $('browseArtists').onclick();
 $('browseResults').children.find(b=>b.textContent==='Radiohead').onclick();
 assert.equal($('trackQuery').value,'');
 assert.equal($('browseArtistFilter').textContent,'アーティスト：Radiohead');
 assert.ok(checks[0].url.endsWith('artist=Radiohead'));
 $('browseArtists').onclick();
 $('browseResults').children.find(b=>b.textContent==='Sade').onclick();
 checks[0].resolve({ok:true,json:async()=>({tracks:[{artist:'Radiohead',title:'Creep'}]})});
 checks[1].resolve({ok:true,json:async()=>({tracks:[{artist:'Sade',title:'Your Love Is King'},{artist:'TLC',title:'No Scrubs'}]})});
 await new Promise(setImmediate);
 assert.deepEqual($('browseResults').children.map(b=>b.textContent).sort(),['Smooth Operator','Your Love Is King']);
 $('browseResults').children.find(b=>b.textContent==='Your Love Is King').onclick();
 assert.equal($('trackArtist').value,'Sade');
 assert.equal($('trackQuery').value,'Your Love Is King');
 assert.equal($('browseDialog').open,false);
 $('browseArtists').onclick();
 $('browseResults').children.find(b=>b.textContent==='Radiohead').onclick();
 checks[2].resolve({ok:true,json:async()=>({tracks:[{artist:'Radiohead',title:'Creep'}]})});
 await new Promise(setImmediate);
 const [[original,versions]]=$('browseResults').children.map(row=>row.children);
 assert.equal(original.textContent,'Creep');
 assert.equal(versions.textContent,'Remix・カバー（1）');
 versions.onclick();
 assert.equal($('browseDialog').open,true);
 assert.equal($('trackQuery').value,'');
 assert.equal(openedVersion.title,'Creep');
 assert.match(openedVersion.versions[0].performer,/Haley Reinhart/);
 $('variantDialog').close();
 original.onclick();
 assert.equal($('trackQuery').value,'Creep');
 assert.equal($('browseDialog').open,false);
});
