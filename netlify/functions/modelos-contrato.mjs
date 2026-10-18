// Modelos de contrato (.docx), só para o Administrador.
//   acao "enviar":  lê o DOCX, guarda o original no bucket privado e
//                   registra uma versão em rascunho (o banco faz a análise).
//   acao "baixar":  link temporário (2 min) para o DOCX original.
// Age como o usuário logado (RLS e funções do banco conferem o perfil);
// não usa a chave secreta.
import { createHash } from 'node:crypto';
import { handler, chamador, ErroHttp } from './_lib/comum.mjs';
import { lerDocx, ErroModelo } from './_lib/modelo-docx.mjs';

const LIMITE_DOCX = 4 * 1024 * 1024;
const BUCKET = 'contratos';
const TIPO_DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

function nomeLimpo(nome) {
  const n = String(nome || '').normalize('NFC').replace(/[\u0000-\u001f<>]/g, '').trim();
  return n.slice(-200) || 'modelo.docx';
}

async function enviar(eu, corpo) {
  const arquivoNome = nomeLimpo(corpo.arquivoNome);
  if (!/\.docx$/i.test(arquivoNome)) throw new ErroHttp(400, 'Envie um arquivo .docx.');
  const b64 = String(corpo.conteudoBase64 || '');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) throw new ErroHttp(400, 'Arquivo inválido.');
  const bytes = Buffer.from(b64, 'base64');
  if (!bytes.length) throw new ErroHttp(400, 'Arquivo vazio.');
  if (bytes.length > LIMITE_DOCX) throw new ErroHttp(413, 'O .docx passa de 4 MB.');

  let lido;
  try { lido = lerDocx(bytes); }
  catch (e) { if (e instanceof ErroModelo) throw new ErroHttp(400, e.message); throw e; }

  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const caminho = `modelos/${sha256}.docx`;
  const { error: eUp } = await eu.comoUsuario.storage.from(BUCKET)
    .upload(caminho, bytes, { contentType: TIPO_DOCX, upsert: false });
  /* Mesmo arquivo enviado de novo: o original já está lá, idêntico (o nome é o hash). */
  if (eUp && !/exists|duplicate/i.test(eUp.message || '')) {
    console.error('upload do modelo', eUp.message);
    throw new ErroHttp(400, 'Não foi possível guardar o arquivo original.');
  }

  const { data, error } = await eu.comoUsuario.rpc('modelo_registrar', {
    p_nome: String(corpo.nome || '').slice(0, 200),
    p_arquivo_nome: arquivoNome,
    p_sha256: sha256,
    p_path: caminho,
    p_corpo: lido.corpo,
    p_alertas: lido.alertas
  });
  if (error) throw new ErroHttp(error.code === '42501' ? 403 : 400, error.message);
  const { corpo: _omitido, ...modelo } = data;
  return { sucesso: true, modelo };
}

async function baixar(eu, corpo) {
  const { data: mod, error } = await eu.comoUsuario.from('contract_templates')
    .select('arquivo_path, arquivo_nome').eq('id', String(corpo.id || '')).maybeSingle();
  if (error || !mod?.arquivo_path) throw new ErroHttp(404, 'Modelo não encontrado.');
  const { data, error: e2 } = await eu.comoUsuario.storage.from(BUCKET)
    .createSignedUrl(mod.arquivo_path, 120, { download: mod.arquivo_nome });
  if (e2) throw new ErroHttp(400, 'Não foi possível gerar o link.');
  return { sucesso: true, url: data.signedUrl };
}

export default handler(async (req, corpo) => {
  const eu = await chamador(req);
  eu.exigeAdmin();
  if (corpo.acao === 'enviar') return enviar(eu, corpo);
  if (corpo.acao === 'baixar') return baixar(eu, corpo);
  throw new ErroHttp(400, 'Ação desconhecida.');
}, { limite: 6 * 1024 * 1024 });

export const config = { path: '/api/modelos-contrato' };
