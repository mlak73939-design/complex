const C="complex-v43";
self.addEventListener("install",e=>{e.waitUntil(caches.open(C).then(c=>c.addAll(["./","./index.html","./manifest.json","./icon-192.png","./icon-512.png","./icon-maskable-512.png","./intro-full.mp3","./intro-short.mp3","./logo-secretary.png"])));self.skipWaiting();});
self.addEventListener("activate",e=>{e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(x=>x!==C).map(x=>caches.delete(x)))));self.clients.claim();});
self.addEventListener("fetch",e=>{
  const u=new URL(e.request.url);
  if(e.request.method!=="GET"||u.origin!==location.origin) return;
  if(/\.(mp3|png|jpe?g|webp)$/i.test(u.pathname)){ e.respondWith(caches.match(e.request).then(c=>c||fetch(e.request).then(r=>{ if(r.ok){ const cp=r.clone(); caches.open(C).then(x=>x.put(e.request,cp)); } return r; }))); return; }
  const nav=e.request.mode==="navigate"||/\.html$|\/$/.test(u.pathname);
  e.respondWith((nav?fetch(e.request.url,{cache:"no-cache"}):fetch(e.request)).then(r=>{const cp=r.clone();caches.open(C).then(c=>c.put(e.request,cp));return r;}).catch(()=>caches.match(e.request).then(r=>r||caches.match("./index.html"))));
});
