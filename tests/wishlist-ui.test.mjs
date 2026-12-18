import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const html=fs.readFileSync('index.html','utf8');
const sw=fs.readFileSync('sw.js','utf8');
const script=[...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)].map(x=>x[1]).find(x=>x.includes('function wantedPurchaseLinks'));
test('all inline scripts and service worker parse',()=>{for(const m of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g))new vm.Script(m[1]);new vm.Script(sw);assert.ok(sw.includes('vinyl-library-shell-v21'))});
function node(tag='div'){return {tag,children:[],classList:{add(){}},append(...x){this.children.push(...x)},querySelector(sel){return this[sel]??=(node(sel))},textContent:'',innerHTML:''}}
test('wanted list link generation and rendering preserve saved data',()=>{
 const ctx=vm.createContext({listenGroup:()=>node(),URLSearchParams,document:{createElement:node},has:()=>true,data:{wanted:[{artist:'A & B',title:'Song (Remix)'}]},key:(a,b)=>a+b});
 const start=script.indexOf('function wantedPurchaseLinks('),end=script.indexOf('function render(){',start);
 assert.ok(start>=0&&end>start);
 vm.runInContext(script.slice(start,end),ctx);
 const links=ctx.wantedPurchaseLinks('A & B','Song (Remix)');assert.equal(new URL(links[0][1]).searchParams.get('q'),'A & B Song (Remix)');assert.equal(new URL(links[0][1]).searchParams.get('format'),'Vinyl');assert.equal(ctx.wantedPurchaseLinks('','x'),null);
 const target=node();ctx.renderList(target,ctx.data.wanted,'wanted');const row=target.children[0];assert.equal(row.children[2].children.length,2);assert.equal(row.children[2].children[0].target,'_blank');assert.match(row.children[3].textContent,/在庫/);assert.equal(ctx.data.wanted.length,1);
 const favorite=node();ctx.renderList(favorite,ctx.data.wanted,'favorite');assert.equal(favorite.children[0].children.length,2);
 const album=node();ctx.renderList(album,ctx.data.wanted,'album');assert.equal(album.children[0].children.length,2);
});
test('editorial content and demo labeling',()=>{assert.match(html,/LINER NOTES · デモ作品/);assert.match(html,/注目の収録曲・聴きどころ/);assert.match(html,/デモ作品に欲しい曲が/);assert.match(html,/acc-visit\.js\?v=3/);assert.match(html,/vinyl-library-v1/)});
