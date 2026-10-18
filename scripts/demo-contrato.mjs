// Demonstração com DADOS FICTÍCIOS: monta um contrato com o mesmo código
// da função do servidor e gera o PDF A4, sem banco e sem rede.
//
//   npm run demo-contrato                      (modelo parametrizado v2)
//   npm run demo-contrato -- modelos/Contrato_Pilates_Arabesk_Revisado.docx
//
// Saída: modelos/demonstracao/*.pdf (prévia e versão final).
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { lerDocx } from '../netlify/functions/_lib/modelo-docx.mjs';
import { montarContrato, valoresDoContrato, valoresFinais } from '../netlify/functions/_lib/contrato-termos.mjs';
import { gerarPdf } from '../netlify/functions/_lib/contrato-pdf.mjs';
import { lerCatalogo } from './_catalogo.mjs';

const raiz = join(dirname(fileURLToPath(import.meta.url)), '..');
const arquivo = process.argv[2] || join(raiz, 'modelos', 'Contrato_Pilates_Arabesk_v2_PROPOSTA.docx');
const saida = join(raiz, 'modelos', 'demonstracao');
mkdirSync(saida, { recursive: true });

export function contextoFicticio(corpo, catalogo, sobrescrever = {}) {
  const config = Object.fromEntries(catalogo.parametros.filter(p => 'padrao' in p).map(p => [p.chave, p.padrao]));
  return {
    hoje: '2026-10-17',
    politica: { id: 'pol-demo', version: 1, effective_from: '2026-10-17', config: { ...config, ...(sobrescrever.config || {}) } },
    modelo: { id: 'mod-demo', version: 1, arquivo_sha256: '0'.repeat(64), corpo },
    divergencias: [],
    opcoes: { assinaturaManual: true, exigirViaDigitalizada: true, gerarParcelasReceber: true, envioCopia: false,
              unidadeAtendimento: 'Arabesk Fisioterapia & Saúde — Rua Luíza Amélia, nº 960, Centro, Piracuruca/PI' },
    catalogo
  };
}

export const DADOS_FICTICIOS = {
  cliente: { id: 'cli-demo', name: 'Maria Aparecida dos Santos Albuquerque de Oliveira Fictícia', cpf: '529.982.247-25',
             birth: '1988-03-14', phone: '(86) 99999-0000', email: 'maria.ficticia@exemplo.com',
             address: 'Rua das Acácias Imaginárias', number: '123', district: 'Centro', city: 'Piracuruca', state: 'PI', cep: '64240000' },
  plano: { id: 'plano-demo', data: { nome: 'Pilates 2x por semana — Trimestral', frequencia: '2x', ciclo: 'Trimestral', valorMensal: 300.01 } },
  turmas: [
    { id: 't-seg', data: { nome: 'Manhã A', dia: 'Segunda', horario: '07:00', capacidade: 2 } },
    { id: 't-qua', data: { nome: 'Manhã B', dia: 'Quarta', horario: '07:00', capacidade: 2 } }
  ],
  ocupacao: { 't-seg': { ocupadas: 1, limite: 2 }, 't-qua': { ocupadas: 0, limite: 2 } },
  podeAjustarPreco: false
};

export const FORM_FICTICIO = {
  clientId: 'cli-demo', contratante: 'aluno', planoId: 'plano-demo', turmaIds: ['t-qua', 't-seg'],
  dataInicio: '2026-10-20', diaVencimento: 10, parcelas: 3, formaPagamento: 'PIX', duracaoMin: 50
};

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { corpo } = lerDocx(readFileSync(arquivo));
  const ctx = contextoFicticio(corpo, lerCatalogo());
  const m = montarContrato(ctx, DADOS_FICTICIOS, FORM_FICTICIO);
  if (m.erros.length) { console.error('Erros:', m.erros); process.exit(1); }
  m.avisos.forEach(a => console.log('Aviso:', a));
  const base = valoresDoContrato(ctx, m.partes, m.termos);
  const nome = basename(arquivo, '.docx');

  const previa = await gerarPdf({ corpo, valores: valoresFinais(base, 'PRÉVIA', ctx.modelo.arquivo_sha256), previa: true });
  writeFileSync(join(saida, nome + '_PREVIA_ficticia.pdf'), previa.bytes);
  const valores = valoresFinais(base, 'ARB-2026-00001', ctx.modelo.arquivo_sha256);
  const final = await gerarPdf({ corpo, valores, numero: 'ARB-2026-00001', previa: false, criadoEm: new Date('2026-10-17T12:00:00-03:00') });
  writeFileSync(join(saida, nome + '_FINAL_ficticio.pdf'), final.bytes);

  console.log(`Prévia: ${previa.paginas} página(s) · Final: ${final.paginas} página(s)`);
  console.log('SHA-256 do PDF final:', createHash('sha256').update(final.bytes).digest('hex'));
  console.log('Hash do conteúdo (impresso no documento):', valores.documento_sha256);
  console.log('Parcelas:', m.termos.parcelas.map(p => `${p.vencimento} R$ ${(p.valor_cent / 100).toFixed(2)}`).join(' | '));
  console.log('Arquivos em', saida);
}
