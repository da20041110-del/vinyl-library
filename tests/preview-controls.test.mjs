import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const read=path=>readFileSync(new URL(path,import.meta.url),'utf8');
test('playback shows full-size YouTube first and an accessible Apple preview icon second',()=>{
 const html=read('../index.html');
 const part=html.slice(html.indexOf('function playbackButtons('),html.indexOf('function showVariants('));
 function createElement(){return {children:[],append(...nodes){this.children.push(...nodes)},setAttribute(key,value){this[key]=value}}}
 let preview;
 const ctx=vm.createContext({URLSearchParams,document:{createElement},showApplePreview:(...args)=>{preview=args}});
 vm.runInContext(read('../discovery.js'),ctx);
 vm.runInContext(part,ctx);
 const [youtube,apple]=ctx.playbackButtons(ctx.VinylDiscovery.listenLinks('Sade','Smooth Operator'),'Smooth Operator · Sade').children;
 assert.equal(youtube.textContent,'フルサイズ視聴');
 assert.match(youtube.href,/OPgmQc3OkFs$/);
 assert.equal(apple.textContent,'▶');
 assert.match(apple['aria-label'],/Apple Musicで試聴.*Smooth Operator/);
 assert.equal(preview,undefined);
 apple.onclick();
 assert.match(preview[1],/embed.music.apple.com.*1524651263$/);
 const [unverified]=ctx.playbackButtons(ctx.VinylDiscovery.listenLinks('Sade','Unknown song'),'Unknown song · Sade').children;
 assert.equal(unverified.textContent,'YouTubeで探す');
});
