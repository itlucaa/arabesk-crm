/* =========================================================
   ARABESK CRM — regras de contrato (funções puras)
   ---------------------------------------------------------
   Usado no navegador (simulação, prévia) e nas funções do
   servidor (geração do contrato), para que os dois calculem
   exatamente igual. Sem acesso a DOM, rede ou relógio: tudo
   o que muda entra por parâmetro.

   Dinheiro sempre em CENTAVOS inteiros. Percentuais com até
   2 casas viram pontos-base (1% = 100) antes de multiplicar,
   e o arredondamento é "meio para cima" em aritmética inteira
   — nada de 0,1 + 0,2 de ponto flutuante.
   ========================================================= */
(function (raiz) {
  'use strict';

  /* ---------- aritmética inteira ---------- */
  function inteiro(v, nome) {
    if (!Number.isSafeInteger(v)) throw new Error((nome || 'valor') + ' precisa ser inteiro.');
    return v;
  }
  /* num/den arredondado meio-para-cima, para num ≥ 0 e den > 0 inteiros. */
  function divArred(num, den) {
    inteiro(num, 'numerador'); inteiro(den, 'denominador');
    if (den <= 0) throw new Error('denominador inválido');
    if (num < 0) return -divArred(-num, den);
    return Math.floor((2 * num + den) / (2 * den));
  }
  /* 2,5 → 250 pontos-base; recusa mais de 2 casas. */
  function pontosBase(pct) {
    const bp = Math.round(Number(pct) * 100);
    if (!Number.isFinite(bp) || Math.abs(bp / 100 - Number(pct)) > 1e-9) throw new Error('percentual inválido: ' + pct);
    return bp;
  }

  /* ---------- números por extenso (pt-BR) ---------- */
  const UNID_M = ['zero', 'um', 'dois', 'três', 'quatro', 'cinco', 'seis', 'sete', 'oito', 'nove', 'dez',
    'onze', 'doze', 'treze', 'catorze', 'quinze', 'dezesseis', 'dezessete', 'dezoito', 'dezenove'];
  const DEZENAS = ['', '', 'vinte', 'trinta', 'quarenta', 'cinquenta', 'sessenta', 'setenta', 'oitenta', 'noventa'];
  const CENTENAS_M = ['', 'cento', 'duzentos', 'trezentos', 'quatrocentos', 'quinhentos', 'seiscentos',
    'setecentos', 'oitocentos', 'novecentos'];

  function ate999(n, fem) {
    if (n === 0) return '';
    if (n === 100) return 'cem';
    const c = Math.floor(n / 100), r = n % 100;
    const partes = [];
    if (c) partes.push(fem ? CENTENAS_M[c].replace(/os$/, 'as') : CENTENAS_M[c]);
    if (r) {
      if (r < 20) partes.push(fem && r === 1 ? 'uma' : fem && r === 2 ? 'duas' : UNID_M[r]);
      else {
        const d = Math.floor(r / 10), u = r % 10;
        partes.push(DEZENAS[d] + (u ? ' e ' + (fem && u === 1 ? 'uma' : fem && u === 2 ? 'duas' : UNID_M[u]) : ''));
      }
    }
    return partes.join(' e ');
  }

  /* Inteiro de 0 a 999.999.999 por extenso. fem: "uma", "duas", "duzentas". */
  function extenso(n, fem) {
    inteiro(n, 'número');
    if (n < 0 || n > 999999999) throw new Error('fora da faixa do extenso');
    if (n === 0) return 'zero';
    const milhoes = Math.floor(n / 1e6), milhares = Math.floor((n % 1e6) / 1000), resto = n % 1000;
    const grupos = [];
    if (milhoes) grupos.push(milhoes === 1 ? 'um milhão' : ate999(milhoes, false) + ' milhões');
    if (milhares) grupos.push(milhares === 1 ? 'mil' : ate999(milhares, fem) + ' mil');
    if (resto) grupos.push(ate999(resto, fem));
    /* "mil e duzentos", "mil duzentos e trinta", "um milhão e mil": o "e"
       antes do último grupo só entra quando ele é menor que 100 ou uma
       centena redonda. */
    if (grupos.length === 1) return grupos[0];
    const ultimo = grupos.pop();
    const valorUltimo = resto || milhares;
    const ligaE = valorUltimo < 100 || valorUltimo % 100 === 0;
    return grupos.join(' ') + (ligaE ? ' e ' : ' ') + ultimo;
  }

  /* Decimal com até 2 casas: 2,5 → "dois vírgula cinco". */
  function extensoDecimal(v, fem) {
    const centesimos = Math.round(Number(v) * 100);
    const int = Math.floor(centesimos / 100), dec = centesimos % 100;
    if (!dec) return extenso(int, fem);
    const decTexto = dec % 10 === 0 ? extenso(dec / 10, false) : (dec < 10 ? 'zero ' : '') + extenso(dec, false);
    return extenso(int, fem) + ' vírgula ' + decTexto;
  }

  /* Centavos → "mil e duzentos reais e cinquenta centavos". */
  function moedaExtenso(cent) {
    inteiro(cent, 'centavos');
    if (cent < 0) throw new Error('valor negativo');
    const reais = Math.floor(cent / 100), c = cent % 100;
    const partes = [];
    if (reais) {
      const milhaoRedondo = reais >= 1e6 && reais % 1e6 === 0;
      partes.push(extenso(reais, false) + (milhaoRedondo ? ' de reais' : reais === 1 ? ' real' : ' reais'));
    }
    if (c) partes.push(extenso(c, false) + (c === 1 ? ' centavo' : ' centavos'));
    return partes.length ? partes.join(' e ') : 'zero real';
  }

  /* ---------- formatação ---------- */
  function numeroBR(v, casas) {
    const n = Number(v);
    const c = casas === undefined ? (Number.isInteger(n) ? 0 : 2) : casas;
    return n.toLocaleString('pt-BR', { minimumFractionDigits: c, maximumFractionDigits: c });
  }
  function moedaBR(cent) {
    inteiro(cent, 'centavos');
    const neg = cent < 0, a = Math.abs(cent);
    const reais = String(Math.floor(a / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
    return (neg ? '-' : '') + reais + ',' + String(a % 100).padStart(2, '0');
  }
  /* Número sem zeros à direita: 2 → "2"; 2,5 → "2,5"; 0,25 → "0,25". */
  function numeroCurto(v) {
    const c = Math.round(Number(v) * 100);
    return numeroBR(c / 100, c % 100 === 0 ? 0 : c % 10 === 0 ? 1 : 2);
  }

  /* Substantivo + gênero de cada unidade usada nos parâmetros. */
  const UNIDADES = {
    percentual:   null,
    mensalidades: ['mensalidade', 'mensalidades', true],
    dias:         ['dia', 'dias', false],
    dias_uteis:   ['dia útil', 'dias úteis', false],
    horas:        ['hora', 'horas', true],
    minutos:      ['minuto', 'minutos', false],
    alunos:       ['aluno', 'alunos', false],
    remarcacoes:  ['remarcação', 'remarcações', true]
  };

  /* Valor de um parâmetro como sai no contrato: em número e por extenso.
     20 percentual → "20% (vinte por cento)"; 4 horas → "4 (quatro) horas". */
  function formatarParametro(formato, valor) {
    const v = Number(valor);
    if (!Number.isFinite(v) || v < 0) throw new Error('valor inválido para ' + formato);
    if (formato === 'percentual') return numeroCurto(v) + '% (' + extensoDecimal(v, false) + ' por cento)';
    const u = UNIDADES[formato];
    if (!u) throw new Error('formato desconhecido: ' + formato);
    const [sing, plur, fem] = u;
    const ext = v === 0.5 && fem ? 'meia' : extensoDecimal(v, fem);
    return numeroCurto(v) + ' (' + ext + ') ' + (v > 0 && v <= 1 ? sing : plur);
  }

  /* ---------- documentos e contato ---------- */
  const digitos = v => String(v == null ? '' : v).replace(/\D/g, '');
  function validarCPF(v) {
    const d = digitos(v);
    if (d.length !== 11 || /^(\d)\1{10}$/.test(d)) return false;
    for (const n of [9, 10]) {
      let soma = 0;
      for (let i = 0; i < n; i++) soma += Number(d[i]) * (n + 1 - i);
      const dv = (soma * 10) % 11 % 10;
      if (dv !== Number(d[n])) return false;
    }
    return true;
  }
  function formatarCPF(v) {
    const d = digitos(v);
    return d.length === 11 ? d.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, '$1.$2.$3-$4') : String(v || '');
  }
  /* Interface: só os 6 dígitos do meio (padrão usado em comprovantes). */
  function mascararCPF(v) {
    const d = digitos(v);
    return d.length === 11 ? '***.' + d.slice(3, 6) + '.' + d.slice(6, 9) + '-**' : (d ? '***' : '');
  }
  function formatarTelefone(v) {
    const d = digitos(v).replace(/^55(?=\d{10,11}$)/, '');
    if (d.length === 11) return d.replace(/(\d{2})(\d{5})(\d{4})/, '($1) $2-$3');
    if (d.length === 10) return d.replace(/(\d{2})(\d{4})(\d{4})/, '($1) $2-$3');
    return String(v || '').trim();
  }
  function mascararTelefone(v) {
    const d = digitos(v);
    return d.length >= 8 ? '(**) *****-' + d.slice(-4) : '';
  }

  /* ---------- datas (texto AAAA-MM-DD, sem fuso nem relógio) ---------- */
  function partesData(iso) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
    if (!m) throw new Error('data inválida: ' + iso);
    const y = +m[1], mo = +m[2], d = +m[3];
    if (mo < 1 || mo > 12 || d < 1 || d > diasNoMes(y, mo)) throw new Error('data inválida: ' + iso);
    return [y, mo, d];
  }
  function diasNoMes(y, m) { return new Date(Date.UTC(y, m, 0)).getUTCDate(); }
  function isoDe(y, m, d) { return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`; }
  function dataValida(iso) { try { partesData(iso); return true; } catch { return false; } }
  /* Soma meses mantendo o dia; dia que não existe vira o último do mês. */
  function somarMeses(iso, n) {
    const [y, m, d] = partesData(iso);
    const t = (y * 12 + (m - 1)) + n;
    const ny = Math.floor(t / 12), nm = t % 12 + 1;
    return isoDe(ny, nm, Math.min(d, diasNoMes(ny, nm)));
  }
  function somarDias(iso, n) {
    const [y, m, d] = partesData(iso);
    const dt = new Date(Date.UTC(y, m - 1, d + n));
    return isoDe(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
  }
  /* Vigência de "meses" meses: termina na véspera do mesmo dia; se esse
     dia não existe no mês final (31/01 + 1 mês), termina no último dia dele. */
  function fimDaVigencia(inicio, meses) {
    const [, , d] = partesData(inicio);
    const alvo = somarMeses(inicio, meses);
    return partesData(alvo)[2] < d ? alvo : somarDias(alvo, -1);
  }
  /* Vencimentos mensais: o 1º é a primeira data com o dia escolhido a
     partir do início; os seguintes, mês a mês. Dia 29 a 31 em mês curto
     vira o último dia do mês. */
  function vencimentosMensais(inicio, dia, n) {
    inteiro(dia, 'dia de vencimento'); inteiro(n, 'parcelas');
    if (dia < 1 || dia > 31) throw new Error('dia de vencimento inválido');
    const [y, m, d] = partesData(inicio);
    const noMes = (yy, mm) => isoDe(yy, mm, Math.min(dia, diasNoMes(yy, mm)));
    let primeiro = noMes(y, m);
    if (Math.min(dia, diasNoMes(y, m)) < d) primeiro = noMes(...partesData(somarMeses(isoDe(y, m, 1), 1)).slice(0, 2));
    const [py, pm] = partesData(primeiro);
    return Array.from({ length: n }, (_, i) => {
      const t = (py * 12 + (pm - 1)) + i;
      return noMes(Math.floor(t / 12), t % 12 + 1);
    });
  }
  function idadeEm(nascimento, referencia) {
    const [ny, nm, nd] = partesData(nascimento), [ry, rm, rd] = partesData(referencia);
    return ry - ny - ((rm < nm || (rm === nm && rd < nd)) ? 1 : 0);
  }
  function dataBR(iso) { const [y, m, d] = partesData(iso); return `${String(d).padStart(2, '0')}/${String(m).padStart(2, '0')}/${y}`; }

  /* ---------- parcelas ---------- */
  /* Divide o total em n parcelas iguais; a diferença de centavos fica na
     PRIMEIRA parcela (regra fixa, para o cálculo ser sempre o mesmo). */
  function dividirParcelas(totalCent, n) {
    inteiro(totalCent, 'valor total'); inteiro(n, 'parcelas');
    if (totalCent < 0 || n < 1 || n > 60) throw new Error('parcelamento inválido');
    const base = Math.floor(totalCent / n);
    const lista = Array(n).fill(base);
    lista[0] += totalCent - base * n;
    return lista;
  }

  /* ---------- encargos de atraso (cláusula 7.2) ---------- */
  /* Multa uma única vez sobre a parcela; juros simples pro rata die
     (mês de 30 dias). A correção pelo IPCA depende do índice oficial do
     período e NÃO é calculada aqui: aparece como "a apurar". */
  function calcularEncargosAtraso(e) {
    const parcela = inteiro(e.parcelaCent, 'parcela');
    const dias = inteiro(e.diasAtraso, 'dias de atraso');
    if (parcela < 0 || dias < 0) throw new Error('valores negativos');
    if (dias === 0) return { multaCent: 0, jurosCent: 0, encargosCent: 0, totalCent: parcela, ipca: 'nao_aplicavel' };
    const multa = divArred(parcela * pontosBase(e.multaPct), 10000);
    const juros = divArred(parcela * pontosBase(e.jurosMensalPct) * dias, 10000 * 30);
    return { multaCent: multa, jurosCent: juros, encargosCent: multa + juros,
             totalCent: parcela + multa + juros, ipca: 'a_apurar' };
  }

  /* ---------- rescisão antecipada (cláusulas 8.2 a 8.4) ---------- */
  /* Mensalidade de referência para o teto = valor total ÷ meses do plano. */
  function mensalidadeReferencia(valorTotalCent, meses) {
    inteiro(valorTotalCent, 'valor total'); inteiro(meses, 'meses');
    if (meses < 1) throw new Error('meses do plano inválido');
    return divArred(valorTotalCent, meses);
  }

  function calcularMultaRescisao(e) {
    const base = inteiro(e.vincendasCent, 'parcelas vincendas');
    const mens = inteiro(e.mensalidadeCent, 'mensalidade');
    const bruta = divArred(base * pontosBase(e.multaPct), 10000);
    /* teto em mensalidades com até 2 casas: 1 → 100 centésimos. */
    const teto = divArred(mens * pontosBase(e.tetoMensalidades), 100);
    const multa = Math.min(bruta, teto);
    return { brutaCent: bruta, tetoCent: teto, multaCent: multa, limitadaPeloTeto: bruta > teto };
  }

  /* Demonstrativo de rescisão.
     e = { valorTotalCent, mesesPlano, aulasPrevistas, aulasDisponibilizadas,
           parcelas: [{vencimento:'AAAA-MM-DD', valorCent, pagoCent}],
           dataRescisao:'AAAA-MM-DD', politica:{multa_cancelamento_percentual,
           multa_cancelamento_teto_mensalidades}, falhaDaClinica:boolean,
           excecaoLegal:boolean }
     Retorna os componentes e o líquido: positivo = aluno paga; negativo
     = clínica restitui. Exceções vão para revisão humana. */
  function calcularRescisao(e) {
    const total = inteiro(e.valorTotalCent, 'valor total');
    const previstas = inteiro(e.aulasPrevistas, 'aulas previstas');
    const disp = inteiro(e.aulasDisponibilizadas, 'aulas disponibilizadas');
    if (previstas < 1 || disp < 0 || disp > previstas) throw new Error('quantidade de aulas inválida');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(e.dataRescisao || '')) throw new Error('data da rescisão inválida');
    const parcelas = (e.parcelas || []).map(p => ({
      vencimento: p.vencimento, valorCent: inteiro(p.valorCent, 'parcela'), pagoCent: inteiro(p.pagoCent || 0, 'pago')
    }));
    const somaParcelas = parcelas.reduce((s, p) => s + p.valorCent, 0);
    if (parcelas.length && somaParcelas !== total) throw new Error('as parcelas não somam o valor total');

    const pago = parcelas.reduce((s, p) => s + Math.min(p.pagoCent, p.valorCent), 0);
    /* Vincendas: o que ainda não venceu e não foi pago (a multa não incide
       sobre o que já foi pago — cláusula 8.2). */
    const vincendas = parcelas.filter(p => p.vencimento > e.dataRescisao)
      .reduce((s, p) => s + Math.max(0, p.valorCent - p.pagoCent), 0);
    const servicos = divArred(total * disp, previstas);
    const mensalidade = mensalidadeReferencia(total, inteiro(e.mesesPlano, 'meses'));

    const isento = !!e.falhaDaClinica || !!e.excecaoLegal;
    const multa = isento
      ? { brutaCent: 0, tetoCent: 0, multaCent: 0, limitadaPeloTeto: false }
      : calcularMultaRescisao({ vincendasCent: vincendas, mensalidadeCent: mensalidade,
          multaPct: e.politica.multa_cancelamento_percentual,
          tetoMensalidades: e.politica.multa_cancelamento_teto_mensalidades });

    /* Nunca cobrar mais do que o contrato inteiro custaria. */
    let devido = servicos + multa.multaCent;
    const limitadoAoTotal = devido > total;
    if (limitadoAoTotal) devido = total;

    return {
      valorTotalCent: total, mensalidadeCent: mensalidade,
      servicosPrestadosCent: servicos, pagoCent: pago, vincendasCent: vincendas,
      multa, devidoCent: devido, limitadoAoTotal,
      liquidoCent: devido - pago,
      resultado: devido - pago > 0 ? 'a_pagar' : devido - pago < 0 ? 'a_restituir' : 'quitado',
      revisaoHumana: isento,
      motivoRevisao: e.falhaDaClinica ? 'Rescisão por falha da clínica (cláusula 8.4): sem multa; conferir a restituição.'
        : e.excecaoLegal ? 'Exceção legal informada: conferir com o jurídico antes de cobrar.' : null
    };
  }

  const api = { divArred, pontosBase, extenso, extensoDecimal, moedaExtenso, numeroBR, numeroCurto, moedaBR,
                formatarParametro, dividirParcelas, calcularEncargosAtraso, mensalidadeReferencia, calcularMultaRescisao,
                calcularRescisao, validarCPF, formatarCPF, mascararCPF, formatarTelefone, mascararTelefone,
                dataValida, somarMeses, somarDias, fimDaVigencia, vencimentosMensais, idadeEm, dataBR };
  raiz.ContratosRegras = Object.freeze(api);
})(typeof window !== 'undefined' ? window : globalThis);
