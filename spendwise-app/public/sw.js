const C='spendwise-v1';
self.addEventListener('install',e=>{e.waitUntil(caches.open(C).then(c=>c.addAll(['/','/manifest.webmanifest','/icon-192.png'])));self.skipWaiting()});
self.addEventListener('activate',e=>{e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(x=>x!=C).map(x=>caches.delete(x)))));self.clients.claim()});
self.addEventListener('fetch',e=>{const r=e.request;if(r.method!='GET'||new URL(r.url).origin!=location.origin)return;
 e.respondWith(caches.match(r).then(h=>h||fetch(r).then(n=>{const k=n.clone();caches.open(C).then(c=>c.put(r,k));return n}).catch(()=>caches.match('/'))));
 e.waitUntil(fetch(r).then(n=>caches.open(C).then(c=>c.put(r,n))).catch(()=>{}))});
