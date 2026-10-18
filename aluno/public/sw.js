/* Service worker do portal do aluno.
   Guarda SÓ os arquivos estáticos do app (tela, estilos, scripts, ícones),
   para abrir rápido e mostrar a tela mesmo sem internet. Nunca guarda
   respostas do banco (Supabase) nem das funções (/api): dados de saúde e
   financeiros não ficam no aparelho. Troque VERSAO a cada mudança de
   arquivos estáticos para os aparelhos baixarem a versão nova. */
const VERSAO = 'arabesk-aluno-v2';
const ESTATICOS = [
  '/', '/index.html', '/manifest.webmanifest', '/env.js',
  '/css/app.css', '/css/aluno.css', '/js/fotos.js', '/js/portal.js', '/vendor/supabase.js',
  '/img/icon-192.png', '/img/icon-512.png', '/img/favicon-32.png', '/img/apple-touch-icon.png', '/img/logo-arabesk.png'
];

self.addEventListener('install', ev => {
  ev.waitUntil(caches.open(VERSAO).then(c => c.addAll(ESTATICOS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', ev => {
  ev.waitUntil(caches.keys()
    .then(nomes => Promise.all(nomes.filter(n => n !== VERSAO).map(n => caches.delete(n))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', ev => {
  const req = ev.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  // Outra origem (Supabase, fontes) e funções do servidor: direto à rede.
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;

  // Navegação: rede primeiro; sem internet, a tela guardada.
  if (req.mode === 'navigate') {
    ev.respondWith(fetch(req).catch(() => caches.match('/index.html')));
    return;
  }
  // Estáticos: responde do cache e atualiza em segundo plano.
  ev.respondWith(caches.open(VERSAO).then(async cache => {
    const guardado = await cache.match(req);
    const rede = fetch(req).then(resp => {
      if (resp.ok && ESTATICOS.includes(url.pathname)) cache.put(req, resp.clone());
      return resp;
    }).catch(() => guardado);
    return guardado || rede;
  }));
});
