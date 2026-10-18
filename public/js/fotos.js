/* =========================================================
   ARABESK CRM — fotos de perfil (clientes e funcionários)
   ---------------------------------------------------------
   * O cadastro guarda só o caminho (data.foto). A imagem fica no
     bucket privado "fotos" e é exibida por link assinado, pedido
     em lote e guardado na memória da aba até perto de expirar.
   * Sem foto (ou se o link falhar), o avatar mostra as iniciais.
   * Recorte e compressão no navegador: o usuário arrasta e dá zoom
     num círculo; sai um quadrado de 512 px em WebP (JPEG onde o
     navegador não gera WebP), normalmente entre 30 e 80 KB.
   * Nada é gravado até o usuário salvar o cadastro.
   ========================================================= */

const FOTO_TIPOS_ACEITOS = ['image/jpeg', 'image/png', 'image/webp'];
const FOTO_EXTENSOES = /\.(jpe?g|png|webp)$/i;
const FOTO_MAX_BYTES = 10 * 1024 * 1024;
const FOTO_SAIDA_PX = 512;
const FOTO_PALCO_PX = 132;
const FOTO_ZOOM_MAX = 3;

/* ---------- avatar ---------- */

/* tamanho: 'sm' | 'md' | 'lg' | 'xl'. O avatar é decorativo (o nome
   sempre aparece ao lado), por isso fica fora da árvore de acessibilidade. */
function htmlAvatar(nome, foto, opcoes){
  const o = opcoes || {};
  const cor = corSegura(o.cor, '');
  return `<span class="avatar-foto avatar-${o.tamanho || 'md'}"${foto ? ` data-foto="${escapeAttr(foto)}"` : ''}`
    + `${cor ? ` style="--avatar-cor:${cor}"` : ''} aria-hidden="true">`
    + `<span class="avatar-iniciais">${escapeHtml(iniciais(nome))}</span></span>`;
}

/* caminho -> {url, expira}. Some no logout (limparCacheFotos). */
const URLS_FOTO = new Map();
const MARGEM_EXPIRACAO_MS = 5 * 60 * 1000;

function urlFotoEmCache(caminho){
  const c = URLS_FOTO.get(caminho);
  return c && c.expira - MARGEM_EXPIRACAO_MS > Date.now() ? c.url : null;
}

/* Procura avatares com data-foto dentro de "raiz" e coloca a imagem.
   Uma requisição para todos os que ainda não têm link em cache. */
async function carregarFotos(raiz){
  const alvos = [...(raiz || document).querySelectorAll('[data-foto]:not([data-foto-pronta])')];
  if(!alvos.length) return;
  const faltam = [...new Set(alvos.map(el => el.dataset.foto).filter(c => c && !urlFotoEmCache(c)))];
  if(faltam.length){
    try{
      const urls = await urlsAssinadasFotos(faltam);
      const expira = Date.now() + 3600 * 1000;
      Object.entries(urls).forEach(([c, url]) => URLS_FOTO.set(c, {url, expira}));
    }catch(e){
      /* Sem link, fica a inicial: a tela continua utilizável. */
      console.error('Falha ao carregar fotos', e);
    }
  }
  alvos.forEach(el => {
    const url = urlFotoEmCache(el.dataset.foto);
    if(!url || !el.isConnected) return;
    el.dataset.fotoPronta = '1';
    const img = document.createElement('img');
    img.className = 'foto-img';
    img.alt = '';
    img.decoding = 'async';
    img.onload = () => el.classList.add('com-foto');
    img.onerror = () => { img.remove(); URLS_FOTO.delete(el.dataset.foto); };
    img.src = url;
    el.appendChild(img);
  });
}

function limparCacheFotos(){ URLS_FOTO.clear(); }

/* ---------- editor (ficha do cliente e cadastro de funcionário) ---------- */

/* Estado do editor aberto. Só um por vez (há um modal só).
   pasta: 'clientes' | 'funcionarios'; atual: caminho gravado;
   nova: imagem escolhida e ainda não gravada; removida: pediu para tirar. */
let FOTO_EDICAO = null;

function htmlEditorFoto({pasta, nome, foto, cor, podeEditar}){
  descartarEdicaoFoto();
  FOTO_EDICAO = {pasta, nome: nome || '', cor, atual: foto || '', nova: null, removida: false, podeEditar: !!podeEditar};
  const avatar = htmlAvatar(nome, foto, {tamanho:'xl', cor});
  if(!podeEditar){
    return `<div class="foto-editor somente-leitura"><div class="foto-palco">${avatar}</div>
      <p class="password-hint" style="margin:0">Somente quem pode editar este cadastro altera a foto.</p></div>`;
  }
  return `
    <div class="foto-editor">
      <div class="foto-palco" id="foto-palco" role="img" aria-label="Foto de perfil">${avatar}</div>
      <div class="foto-acoes">
        <div class="foto-botoes">
          <label class="btn btn-ghost btn-mini foto-escolher">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/></svg>
            <span id="foto-escolher-rotulo">${foto ? 'Trocar foto' : 'Adicionar foto'}</span>
            <input type="file" id="foto-arquivo" class="foto-input" accept="image/jpeg,image/png,image/webp"
                   onchange="lerArquivoFoto(this.files && this.files[0]); this.value=''">
          </label>
          <button type="button" class="btn btn-ghost btn-mini" id="foto-remover" onclick="alternarRemocaoFoto()"${foto ? '' : ' hidden'}>Remover foto</button>
        </div>
        <div class="foto-zoom" id="foto-zoom" hidden>
          <label for="foto-zoom-range">Zoom</label>
          <input type="range" id="foto-zoom-range" min="1" max="${FOTO_ZOOM_MAX}" step="0.01" value="1"
                 oninput="zoomFoto(this.value)">
        </div>
        <p class="password-hint" id="foto-dica" style="margin:0">JPG, PNG ou WebP de até 10 MB.
          A imagem é recortada em círculo e comprimida antes do envio.</p>
        <div id="foto-erro" class="agenda-rule-error" role="alert"></div>
      </div>
    </div>`;
}

function fotoAlterada(){
  return !!(FOTO_EDICAO && (FOTO_EDICAO.nova || FOTO_EDICAO.removida));
}

function mostrarErroFoto(msg){
  const el = document.getElementById('foto-erro');
  if(!el) return;
  el.textContent = msg || '';
  el.classList.toggle('active', !!msg);
}

function lerArquivoFoto(arquivo){
  if(!arquivo || !FOTO_EDICAO) return;
  mostrarErroFoto('');
  const tipoOk = FOTO_TIPOS_ACEITOS.includes(arquivo.type) || (!arquivo.type && FOTO_EXTENSOES.test(arquivo.name || ''));
  if(!tipoOk){ mostrarErroFoto('Formato não aceito. Envie uma imagem JPG, JPEG, PNG ou WebP.'); return; }
  if(arquivo.size > FOTO_MAX_BYTES){ mostrarErroFoto('A imagem passa de 10 MB. Escolha uma foto menor.'); return; }

  const url = URL.createObjectURL(arquivo);
  const img = new Image();
  img.onload = () => {
    if(!img.naturalWidth || !img.naturalHeight){ URL.revokeObjectURL(url); mostrarErroFoto('Não foi possível ler esta imagem.'); return; }
    iniciarEnquadramento(img, url);
  };
  img.onerror = () => { URL.revokeObjectURL(url); mostrarErroFoto('Não foi possível ler esta imagem. Ela pode estar corrompida.'); };
  img.src = url;
}

/* Começa o ajuste com a imagem cobrindo o círculo, centralizada. */
function iniciarEnquadramento(img, url){
  if(!FOTO_EDICAO) return;
  if(FOTO_EDICAO.nova && FOTO_EDICAO.nova.url && FOTO_EDICAO.nova.url !== url) URL.revokeObjectURL(FOTO_EDICAO.nova.url);
  FOTO_EDICAO.nova = {img, url, largura: img.naturalWidth, altura: img.naturalHeight, zoom: 1, x: 0, y: 0};
  FOTO_EDICAO.removida = false;
  const zoom = document.getElementById('foto-zoom-range');
  if(zoom) zoom.value = '1';
  pintarEditorFoto();
}

function geometriaFoto(){
  const n = FOTO_EDICAO.nova;
  const palco = document.getElementById('foto-palco');
  const S = (palco && palco.clientWidth) || FOTO_PALCO_PX;
  const escala = (S / Math.min(n.largura, n.altura)) * n.zoom;
  const lw = n.largura * escala, lh = n.altura * escala;
  /* A imagem nunca deixa sobra dentro do círculo. */
  const maxX = Math.max(0, (lw - S) / 2), maxY = Math.max(0, (lh - S) / 2);
  n.x = Math.max(-maxX, Math.min(maxX, n.x));
  n.y = Math.max(-maxY, Math.min(maxY, n.y));
  return {S, lw, lh, esquerda: (S - lw) / 2 + n.x, topo: (S - lh) / 2 + n.y};
}

function posicionarRecorte(){
  const img = document.querySelector('#foto-palco .foto-recorte');
  if(!img || !FOTO_EDICAO || !FOTO_EDICAO.nova) return;
  const g = geometriaFoto();
  img.style.width = g.lw + 'px';
  img.style.height = g.lh + 'px';
  img.style.left = g.esquerda + 'px';
  img.style.top = g.topo + 'px';
}

function pintarEditorFoto(){
  const ed = FOTO_EDICAO;
  const palco = document.getElementById('foto-palco');
  if(!ed || !palco) return;
  const remover = document.getElementById('foto-remover');
  const zoom = document.getElementById('foto-zoom');
  const dica = document.getElementById('foto-dica');
  const rotulo = document.getElementById('foto-escolher-rotulo');

  if(ed.nova){
    palco.innerHTML = `<img class="foto-recorte" src="${escapeAttr(ed.nova.url)}" alt="" draggable="false">`;
    palco.classList.add('editando');
    palco.tabIndex = 0;
    palco.setAttribute('aria-label', 'Enquadramento da foto. Arraste ou use as setas para mover; + e − para zoom.');
    posicionarRecorte();
    if(zoom) zoom.hidden = false;
    if(remover){ remover.hidden = false; remover.textContent = 'Descartar nova foto'; }
    if(dica) dica.textContent = 'Arraste a imagem para ajustar o enquadramento. A foto só é gravada ao salvar.';
  }else{
    const mostrar = ed.removida ? '' : ed.atual;
    palco.innerHTML = htmlAvatar(ed.nome, mostrar, {tamanho:'xl', cor: ed.cor});
    palco.classList.remove('editando', 'arrastando');
    palco.removeAttribute('tabindex');
    palco.setAttribute('aria-label', 'Foto de perfil');
    if(zoom) zoom.hidden = true;
    if(remover){
      remover.hidden = !ed.atual;
      remover.textContent = ed.removida ? 'Desfazer remoção' : 'Remover foto';
    }
    if(dica) dica.textContent = ed.removida
      ? 'A foto será removida ao salvar. As iniciais do nome aparecem no lugar.'
      : 'JPG, PNG ou WebP de até 10 MB. A imagem é recortada em círculo e comprimida antes do envio.';
    carregarFotos(palco);
  }
  if(rotulo) rotulo.textContent = (ed.atual || ed.nova) ? 'Trocar foto' : 'Adicionar foto';
}

function zoomFoto(valor){
  if(!FOTO_EDICAO || !FOTO_EDICAO.nova) return;
  FOTO_EDICAO.nova.zoom = Math.max(1, Math.min(FOTO_ZOOM_MAX, Number(valor) || 1));
  const r = document.getElementById('foto-zoom-range');
  if(r && Number(r.value) !== FOTO_EDICAO.nova.zoom) r.value = String(FOTO_EDICAO.nova.zoom);
  posicionarRecorte();
}

function alternarRemocaoFoto(){
  const ed = FOTO_EDICAO;
  if(!ed) return;
  mostrarErroFoto('');
  if(ed.nova){
    URL.revokeObjectURL(ed.nova.url);
    ed.nova = null;
  }else if(ed.atual){
    ed.removida = !ed.removida;
  }
  pintarEditorFoto();
}

/* Arrastar (mouse, toque ou caneta), roda do mouse e teclado. Ligado uma
   vez, por delegação: o palco é recriado a cada abertura do modal. */
let ARRASTE_FOTO = null;
document.addEventListener('pointerdown', ev => {
  const palco = ev.target.closest && ev.target.closest('#foto-palco.editando');
  if(!palco || !FOTO_EDICAO || !FOTO_EDICAO.nova) return;
  ev.preventDefault();
  ARRASTE_FOTO = {id: ev.pointerId, x: ev.clientX, y: ev.clientY, ox: FOTO_EDICAO.nova.x, oy: FOTO_EDICAO.nova.y};
  palco.classList.add('arrastando');
  try{ palco.setPointerCapture(ev.pointerId); }catch(e){ /* navegador antigo */ }
});
document.addEventListener('pointermove', ev => {
  if(!ARRASTE_FOTO || ev.pointerId !== ARRASTE_FOTO.id || !FOTO_EDICAO || !FOTO_EDICAO.nova) return;
  FOTO_EDICAO.nova.x = ARRASTE_FOTO.ox + (ev.clientX - ARRASTE_FOTO.x);
  FOTO_EDICAO.nova.y = ARRASTE_FOTO.oy + (ev.clientY - ARRASTE_FOTO.y);
  posicionarRecorte();
});
function soltarFoto(){
  ARRASTE_FOTO = null;
  document.getElementById('foto-palco')?.classList.remove('arrastando');
}
document.addEventListener('pointerup', soltarFoto);
document.addEventListener('pointercancel', soltarFoto);
document.addEventListener('wheel', ev => {
  const palco = ev.target.closest && ev.target.closest('#foto-palco.editando');
  if(!palco || !FOTO_EDICAO || !FOTO_EDICAO.nova) return;
  ev.preventDefault();
  zoomFoto(FOTO_EDICAO.nova.zoom * (ev.deltaY < 0 ? 1.08 : 1 / 1.08));
}, {passive: false});
document.addEventListener('keydown', ev => {
  if(!ev.target || ev.target.id !== 'foto-palco' || !FOTO_EDICAO || !FOTO_EDICAO.nova) return;
  const passo = ev.shiftKey ? 20 : 6;
  const n = FOTO_EDICAO.nova;
  const mov = {ArrowLeft:[-passo,0], ArrowRight:[passo,0], ArrowUp:[0,-passo], ArrowDown:[0,passo]}[ev.key];
  if(mov){ n.x += mov[0]; n.y += mov[1]; posicionarRecorte(); ev.preventDefault(); return; }
  if(ev.key === '+' || ev.key === '='){ zoomFoto(n.zoom + 0.1); ev.preventDefault(); }
  if(ev.key === '-' || ev.key === '_'){ zoomFoto(n.zoom - 0.1); ev.preventDefault(); }
});

/* Gera o arquivo final: o mesmo enquadramento do círculo, em 512 px. */
function exportarFotoRecortada(){
  return new Promise((resolve, reject) => {
    const n = FOTO_EDICAO && FOTO_EDICAO.nova;
    if(!n) return reject(new Error('Nenhuma imagem escolhida.'));
    const g = geometriaFoto();
    const k = FOTO_SAIDA_PX / g.S;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = FOTO_SAIDA_PX;
    const ctx = canvas.getContext('2d');
    if(!ctx) return reject(new Error('Navegador sem suporte a edição de imagem.'));
    /* Fundo branco: PNG transparente convertido em JPEG não fica preto. */
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, FOTO_SAIDA_PX, FOTO_SAIDA_PX);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(n.img, g.esquerda * k, g.topo * k, g.lw * k, g.lh * k);
    canvas.toBlob(webp => {
      if(webp && webp.type === 'image/webp') return resolve(webp);
      /* Safari antigo não gera WebP: devolve PNG ou nada. */
      canvas.toBlob(jpg => jpg ? resolve(jpg) : reject(new Error('Não foi possível gerar a imagem.')), 'image/jpeg', 0.88);
    }, 'image/webp', 0.86);
  });
}

/* Grava a alteração de foto depois que o cadastro já existe.
   aplicarCaminho(caminho) grava a referência no cadastro ('' = sem foto) e
   devolve {ok, erro}. Se falhar, o arquivo recém-enviado é apagado.
   A foto antiga de cliente é apagada aqui; a de funcionário, pelo servidor. */
async function gravarFotoEditada(id, aplicarCaminho){
  const ed = FOTO_EDICAO;
  if(!fotoAlterada()) return {ok: true};
  const antigo = ed.atual;
  let novo = '';
  if(ed.nova){
    let blob;
    try{ blob = await exportarFotoRecortada(); }
    catch(e){ return {ok: false, erro: e.message || 'Não foi possível preparar a imagem.'}; }
    const env = await enviarArquivoFoto(ed.pasta, id, blob);
    if(!env.ok) return env;
    novo = env.caminho;
  }
  const r = await aplicarCaminho(novo);
  if(!r || !r.ok){
    if(novo) await removerArquivoFoto(novo);
    return {ok: false, erro: (r && r.erro) || 'Não foi possível gravar a foto.'};
  }
  if(antigo && antigo !== novo && ed.pasta === 'clientes') await removerArquivoFoto(antigo);
  URLS_FOTO.delete(antigo);
  descartarEdicaoFoto();
  return {ok: true, caminho: novo};
}

function descartarEdicaoFoto(){
  if(FOTO_EDICAO && FOTO_EDICAO.nova && FOTO_EDICAO.nova.url) URL.revokeObjectURL(FOTO_EDICAO.nova.url);
  FOTO_EDICAO = null;
  ARRASTE_FOTO = null;
}
