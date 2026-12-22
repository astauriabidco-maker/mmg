import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { atelierEntry, atelierHtml, atelierPwa } from '../build/atelierPwa.js';
const manifest = JSON.parse(readFileSync(new URL('../build/atelier.webmanifest', import.meta.url)));
test('Atelier has a separate stable identity and opens the PIN entry',()=>{
 assert.equal(manifest.name,'MMG Atelier');assert.equal(manifest.id,'/atelier');assert.equal(manifest.start_url,'/atelier?source=pwa');assert.equal(manifest.scope,'/');assert.equal(manifest.display,'standalone');
 assert.ok(manifest.icons.some(i=>i.sizes==='192x192'));assert.ok(manifest.icons.some(i=>i.sizes==='512x512'));
});
test('only existing atelier and personal task entries use the atelier shell',()=>{
 for(const p of ['/atelier','/atelier/','/workshop/tasks','/workshop/tasks/'])assert.equal(atelierEntry(p),true);
 for(const p of ['/login','/','/stock','/manager','/atelier/autre'])assert.equal(atelierEntry(p),false);
});
test('dedicated shell keeps the same JS application and only replaces installation metadata',()=>{
 const html='<title>MMG Opérations</title><link rel="manifest" href="/manifest.webmanifest"/><meta name="apple-mobile-web-app-title" content="MMG"/><script src="/assets/index-test.js"></script>';
 const result=atelierHtml(html);assert.match(result,/<title>MMG Atelier<\/title>/);assert.match(result,/href="\/atelier.webmanifest"/);assert.match(result,/src="\/assets\/index-test.js"/);assert.equal(html.includes('/atelier.webmanifest'),false);assert.throws(()=>atelierHtml('<html/>'));
});
function worker(fetch){const listeners={};const assets=[];const deleted=[];const puts=[];const matches=[];const ctx={URL,Promise,Response,self:{location:{origin:'https://test.invalid'},addEventListener:(name,fn)=>listeners[name]=fn,clients:{claim:async()=>{}},skipWaiting:async()=>{}},fetch,caches:{open:async()=>({put:async(...a)=>puts.push(a),addAll:async urls=>assets.push(...urls)}),match:async key=>{matches.push(key);return new Response('shell');},keys:async()=>['mmg-pwa-shell-v6','mmg-pwa-shell-v7','pos-preparation-private'],delete:async key=>deleted.push(key)}};vm.runInNewContext(readFileSync(new URL('../public/sw.js',import.meta.url),'utf8'),ctx);return{assets,listeners,deleted,puts,matches};}
test('worker leaves API calls and all POST operations outside caching',()=>{
 const w=worker(()=>{throw Error('fetch must not run');});for(const request of [{method:'POST',url:'https://test.invalid/api/workshop-kiosk/token'},{method:'GET',url:'https://test.invalid/api/v2/workshop/tasks',mode:'navigate'}])w.listeners.fetch({request,respondWith:()=>assert.fail('business request intercepted')});
});
test('activation removes only obsolete MMG shell caches and preserves unrelated data',async()=>{const w=worker();let pending;w.listeners.activate({waitUntil:p=>pending=p});await pending;assert.deepEqual(w.deleted,['mmg-pwa-shell-v6']);});
test('offline fallback preserves each app shell and does not treat HTTP failures as a valid shell',async()=>{
 const w=worker(async()=>{throw Error('offline');});for(const [path,shell] of [['/atelier?source=pwa','/atelier.html'],['/workshop/tasks','/atelier.html'],['/parc-auto?source=pwa','/auto.html'],['/login','/index.html']]){let response;w.listeners.fetch({request:{method:'GET',url:'https://test.invalid'+path,mode:'navigate'},respondWith:p=>response=p,waitUntil:()=>{}});await response;assert.equal(w.matches.at(-1),shell);}
 const failed=worker(async()=>new Response('unavailable',{status:503}));let p;failed.listeners.fetch({request:{method:'GET',url:'https://test.invalid/atelier',mode:'navigate'},respondWith:r=>p=r,waitUntil:()=>{}});assert.equal((await p).status,503);assert.equal(failed.puts.length,0);
});

test('MMG Auto uses its own versioned icons for install, shortcut and offline startup', async () => {
    const auto = JSON.parse(readFileSync(new URL('../public/auto.webmanifest', import.meta.url)));
    assert.equal(auto.id, '/parc-auto');
    assert.equal(auto.start_url, '/parc-auto?source=pwa');
    const icon = size => auto.icons.find(i => i.sizes === size && i.purpose === 'any').src;
    assert.equal(auto.shortcuts[0].icons[0].src, icon('192x192'));
    assert.ok(auto.icons.some(i => i.purpose === 'maskable' && i.sizes === '512x512'));
    const files = {};
    const index = '<link href="/manifest.webmanifest"><link href="/icons/mmg-icon.svg"><link href="/icons/mmg-icon-192.png">';
    atelierPwa().generateBundle.handler.call({
        emitFile: ({ fileName, source }) => { files[fileName] = source; },
    }, {}, { 'index.html': { type: 'asset', source: index } });
    for (const src of [icon('any'), icon('192x192')]) {
        assert.ok(files['auto.html'].includes(`href="${src}"`));
        assert.ok(!files['atelier.html'].includes(src));
    }
    const w = worker();
    let ready;
    w.listeners.install({ waitUntil: promise => { ready = promise; } });
    await ready;
    for (const { src, sizes } of auto.icons) {
        assert.ok(src.startsWith('/icons/mmg-auto'));
        assert.ok(w.assets.includes(src), src);
        const data = readFileSync(new URL('../public' + src, import.meta.url));
        if (sizes === 'any') assert.match(data.toString(), /<title[^>]*>MMG Auto<\/title>/);
        else assert.equal(`${data.readUInt32BE(16)}x${data.readUInt32BE(20)}`, sizes);
    }
});
