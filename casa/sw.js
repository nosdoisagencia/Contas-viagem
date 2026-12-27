// Contas da casa: guarda a tela do app para abrir rápido e sem internet boa.
// Dados (Supabase) nunca ficam guardados aqui.
const C='cc-v29';
const SHELL=['./','./index.html','./convite.html','./manifest.webmanifest','./icon-192.png','./icon-512.png','./icon-180.png'];
self.addEventListener('message',e=>{if(e.data==='atualizar')self.skipWaiting()});
self.addEventListener('install',e=>{e.waitUntil(caches.open(C).then(c=>c.addAll(SHELL)).then(()=>self.skipWaiting()))});
self.addEventListener('activate',e=>{e.waitUntil(caches.keys().then(ks=>Promise.all(ks.filter(k=>k!==C).map(k=>caches.delete(k)))).then(()=>self.clients.claim()))});
self.addEventListener('fetch',e=>{const u=new URL(e.request.url);
  if(e.request.method!=='GET'||u.origin!==location.origin)return;
  const fresh=e.request.mode==='navigate'||/\.(html|json|js|webmanifest)$/.test(u.pathname)||u.pathname.endsWith('/');
  e.respondWith(fetch(e.request,fresh?{cache:'no-cache'}:undefined).then(r=>{if(r.ok){const cp=r.clone();caches.open(C).then(c=>c.put(e.request,cp))}return r}).catch(()=>caches.match(e.request,{ignoreSearch:true}).then(r=>r||caches.match('./index.html'))))});
// notificações
self.addEventListener('push',e=>{let d={};try{d=e.data.json()}catch{d={title:'Contas da casa',body:e.data?e.data.text():''}}
  e.waitUntil(self.registration.showNotification(d.title||'Contas da casa',{body:d.body||'',icon:'icon-192.png',badge:'icon-192.png',tag:d.tag||undefined,data:{url:d.url||'./'}}))});
self.addEventListener('notificationclick',e=>{e.notification.close();const u=(e.notification.data&&e.notification.data.url)||'./';
  e.waitUntil(clients.matchAll({type:'window',includeUncontrolled:true}).then(cs=>{for(const c of cs){if('focus' in c){c.navigate(u).catch(()=>{});return c.focus()}}return clients.openWindow(u)}))});
