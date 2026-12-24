'use strict';

/* ============================================================================
   CONCILIAÇÃO PELO EXTRATO (PDF) + VALORES PAGOS APRENDIDOS
   Lê o PDF que a cooperativa / operadora manda (Coopanest "Movimento
   Detalhado por Cooperado", Unimed "Espelho de Pagamento Prestador") NO
   PRÓPRIO NAVEGADOR — o arquivo não sai do aparelho —, casa cada linha com os
   lançamentos do Financeiro (paciente + data + código TUSS) e mostra o que
   confere, o que veio com diferença, o que foi pago e não está lançado e o
   que está lançado e não veio. Nada é gravado sem "Aplicar".

   O que foi pago também ENSINA: cada linha vira uma observação de valor por
   convênio + código, normalizada para o valor cheio (via única / 100%). A
   tabela de valores aprendidos mostra a correlação código × porte cirúrgico ×
   porte anestésico × valor pago e, com um toque, passa o valor para o "valor
   do convênio para o código" — que é o que o Gerar financeiro usa primeiro.
============================================================================ */
const extratoConc = {
  /* Coopanest: via única 100%, via diferente 70%, mesma via 50% */
  FATOR_VIA: { U: 1, D: 0.7, M: 0.5 },

  /* ---------------------------------------------------------------- texto */
  _norm(s) {
    return String(s == null ? '' : s).normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
  },
  _num(s) {
    const t = String(s == null ? '' : s).trim();
    if (!t) return null;
    /* 1.650,99 | 721,88 | 378 | 264,6 | 122.00 (Unimed usa ponto na coluna unitária) */
    const v = /,/.test(t) ? Number(t.replace(/\./g, '').replace(',', '.')) : Number(t);
    return Number.isFinite(v) ? v : null;
  },
  _dataISO(s) {
    const m = String(s || '').match(/^(\d{2})\/(\d{2})\/(\d{4}|\d{2})(?!\d)/);
    if (!m) return '';
    const ano = m[3].length === 2 ? '20' + m[3] : m[3];
    return ano + '-' + m[2] + '-' + m[1];
  },
  _ehValor(s) { return /^\d{1,3}(\.\d{3})*(,\d{1,2})?$|^\d+(,\d{1,2})?$/.test(String(s || '').trim()); },
  _texto(row) { return row.its.map(i => i.s).join(' '); },

  /* ------------------------------------------------------- leitura do PDF */
  async _pdfjs() {
    if (extratoConc._lib) return extratoConc._lib;
    const base = new URL('vendor/pdfjs/', location.href).href;
    const lib = await import(base + 'pdf.min.mjs');
    lib.GlobalWorkerOptions.workerSrc = base + 'pdf.worker.min.mjs';
    extratoConc._lib = lib;
    return lib;
  },
  /* páginas → linhas (itens com a mesma altura), cada item com o x */
  async paginasDoArquivo(arquivo) {
    const lib = await extratoConc._pdfjs();
    const dados = new Uint8Array(await arquivo.arrayBuffer());
    const doc = await lib.getDocument({ data: dados, isEvalSupported: false, disableFontFace: true }).promise;
    const paginas = [];
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      const tc = await page.getTextContent();
      const rows = [];
      tc.items.forEach(it => {
        const s = String(it.str || '').trim();
        if (!s) return;
        const y = Math.round(it.transform[5]), x = Math.round(it.transform[4]);
        let r = rows.find(q => Math.abs(q.y - y) <= 2);
        if (!r) { r = { y, its: [] }; rows.push(r); }
        r.its.push({ x, s });
      });
      rows.sort((a, b) => b.y - a.y);
      rows.forEach(r => r.its.sort((a, b) => a.x - b.x));
      paginas.push(rows);
    }
    try { await doc.destroy(); } catch (e) {}
    return paginas;
  },
  detectar(paginas) {
    const tudo = (paginas[0] || []).map(extratoConc._texto).join(' \n ');
    if (/Movimento Detalhado Por Cooperado/i.test(tudo) || /COOPERATIVA MEDICOS ANESTESIOLOGISTAS/i.test(tudo)) return 'coopanest';
    if (/Espelho de Pagamento Prestador/i.test(tudo)) return 'unimed';
    return '';
  },

  /* ------------------------------------------------------------ Coopanest */
  parseCoopanest(paginas) {
    const regs = [];
    let convenio = '', tipo = '', competencia = '', atual = null;
    paginas.forEach(rows => {
      const head = rows.find(r => r.its.some(i => i.s === 'BOLETINS'));
      if (!head) return;
      const hx = n => { const it = head.its.find(i => i.s === n); return it ? it.x : null; };
      const valores = head.its.filter(i => i.s === 'VALOR').map(i => i.x);
      const col = {
        pac: hx('PACIENTE'), hosp: hx('HOSPITAL'), data: hx('DATA'), cod: hx('CÓDIGO') || hx('CODIGO'),
        proc: hx('PROCEDIMENTO'), porte: hx('PORTE'), via: hx('VIA'),
        vst: valores[0], valor: valores[1], glosa: hx('GLOSA'), pago: hx('PAGO')
      };
      if ([col.pac, col.hosp, col.cod, col.proc, col.porte, col.pago].some(v => v == null)) return;
      const colValor = x => {
        const alvos = [['vst', col.vst], ['valor', col.valor], ['glosa', col.glosa], ['pago', col.pago]].filter(a => a[1] != null);
        let melhor = null, d = 1e9;
        alvos.forEach(([k, cx]) => { const dd = Math.abs(cx - x); if (dd < d) { d = dd; melhor = k; } });
        return melhor;
      };
      /* SÓ O CORPO DA TABELA. O que está acima da linha de títulos (cabeçalho
         da cooperativa) e o rodapé (endereço, telefone, CEP, página) não são
         dados — e eram colados ao nome do último paciente da folha anterior:
         "REBECA … COOPERATIVA MEDICOS ANESTESIOLOGISTAS … SALVADOR/BA", e o
         próprio título "PACIENTE". */
      const iHead = rows.indexOf(head);
      const RODAPE = /COOPERATIVA\s+M[EÉ]DICOS|CEP\s*:|Tel\.?\s*:|P[ÁA]GINA\s+\d|SALVADOR\s*\/\s*BA/i;
      let fimCorpo = rows.length;
      for (let k = iHead + 1; k < rows.length; k++) { if (RODAPE.test(extratoConc._texto(rows[k]))) { fimCorpo = k; break; } }
      rows.forEach((r, idx) => {
        const txt = extratoConc._texto(r);
        const m = txt.match(/^(\d{2})-(\d{4})$/);
        if (m && !competencia) competencia = m[2] + '-' + m[1];
        if (idx === iHead || idx >= fimCorpo) return;
        /* cabeçalho de seção: CONVÊNIO (linha sozinha à esquerda, seguida de PROCEDIMENTO/CONSULTA) */
        if (r.its.length === 1 && r.its[0].x < col.pac - 20) {
          const s = r.its[0].s;
          if (/^(PROCEDIMENTO|CONSULTA|HONOR[AÁ]RIO.*|TAXA.*)$/i.test(s)) { tipo = s.toUpperCase(); return; }
          const prox = rows[idx + 1];
          if (prox && prox.its.length === 1 && /^(PROCEDIMENTO|CONSULTA)$/i.test(prox.its[0].s)) { convenio = s; return; }
        }
        /* acima dos títulos só valem competência e seção (convênio/tipo) */
        if (idx < iHead) return;
        const primeiro = r.its[0];
        const novo = primeiro && /^\d{7,11}$/.test(primeiro.s) && primeiro.x < col.pac - 5;
        if (!novo && !atual) return;
        /* os títulos das colunas são CENTRALIZADOS e o conteúdo, alinhado à
           esquerda: a fronteira entre duas colunas é o meio entre os títulos */
        const meio = (a, b) => (a + b) / 2;
        const xBol = (head.its.find(i => i.s === 'BOLETINS') || { x: 38 }).x;
        const fPac = xBol + 25, fHosp = meio(col.pac, col.hosp), fData = col.data != null ? col.data - 12 : fHosp + 60;
        const nome = r.its.filter(i => i.x >= fPac && i.x < fHosp && !/^\d{7,11}$/.test(i.s)).map(i => i.s).join(' ');
        const hosp = r.its.filter(i => i.x >= fHosp && i.x < fData).map(i => i.s).join(' ');
        const cod = r.its.find(i => /^\d{8}$/.test(i.s) && i.x >= col.cod - 20 && i.x < col.cod + 30);
        const fDesc = cod ? cod.x + 20 : col.cod + 30;
        const desc = r.its.filter(i => i.x >= fDesc && i.x < col.porte - 8).map(i => i.s).join(' ');
        const porte = r.its.find(i => /^\d{1,2}$/.test(i.s) && Math.abs(i.x - col.porte) < 25);
        const via = r.its.find(i => /^[UDM]$/.test(i.s) && col.via != null && Math.abs(i.x - col.via) < 12);
        const nums = r.its.filter(i => i.x >= (col.vst || col.valor) - 20 && extratoConc._ehValor(i.s));
        if (novo) {
          const data = r.its.find(i => /^\d{2}\/\d{2}\/\d{2,4}$/.test(i.s));
          atual = { fonte: 'Coopanest', convenio, tipo, boletim: primeiro.s, paciente: nome, hospital: hosp,
            data: data ? extratoConc._dataISO(data.s) : '', itens: [], valor: null, glosa: 0, pago: null };
          regs.push(atual);
          nums.forEach(n => {
            const k = colValor(n.x), v = extratoConc._num(n.s);
            if (k === 'valor') atual.valor = v; else if (k === 'glosa') atual.glosa = v || 0; else if (k === 'pago') atual.pago = v;
            else if (k === 'vst') atual._vst = v;
          });
        } else {
          if (nome) atual.paciente += ' ' + nome;
          if (hosp) atual.hospital += ' ' + hosp;
        }
        if (cod) {
          const vstIt = nums.find(n => colValor(n.x) === 'vst');
          atual.itens.push({ codigo: cod.s, descricao: desc, porteAn: porte ? porte.s.padStart(2, '0') : '',
            via: via ? via.s : '', valorSemTaxa: vstIt ? extratoConc._num(vstIt.s) : null });
        } else if (desc && atual.itens.length && !novo) {
          atual.itens[atual.itens.length - 1].descricao += ' ' + desc;
        }
      });
    });
    /* e, por garantia, o que ainda vier grudado ao nome sai aqui */
    const limparNome = v => String(v || '').replace(/\s+/g, ' ')
      .replace(/\s*\bCOOPERATIVA\s+M[EÉ]DICOS\b.*$/i, '').replace(/(\s+\b(PACIENTE|HOSPITAL|BOLETINS)\b)+\s*$/i, '').trim();
    regs.forEach(r => { r.paciente = limparNome(r.paciente); r.hospital = r.hospital.replace(/\s+/g, ' ').replace(/\s*\bCOOPERATIVA\s+M[EÉ]DICOS\b.*$/i, '').trim(); });
    /* um boletim pode ter vários códigos e um só "pago": divide pelo valor de cada código */
    const linhas = [];
    regs.forEach(r => {
      const soma = r.itens.reduce((s, i) => s + (i.valorSemTaxa || 0), 0);
      const pago = r.pago != null ? r.pago : (r.valor != null ? r.valor - (r.glosa || 0) : soma);
      r.itens.forEach(i => {
        const frac = soma > 0 ? (i.valorSemTaxa || 0) / soma : 1 / r.itens.length;
        const fator = extratoConc.FATOR_VIA[i.via] || 1;
        linhas.push({
          fonte: 'Coopanest', convenio: r.convenio, tipo: r.tipo, ref: 'Boletim ' + r.boletim, paciente: r.paciente,
          hospital: r.hospital, data: r.data, codigo: i.codigo, descricao: i.descricao.replace(/\s+/g, ' ').trim(),
          porteAn: i.porteAn, via: i.via, fatorVia: fator, cobrado: i.valorSemTaxa, glosa: (r.glosa || 0) * frac,
          pago: Math.round(pago * frac * 100) / 100,
          valorCheio: i.valorSemTaxa != null ? Math.round(i.valorSemTaxa / fator * 100) / 100 : null,
          base: i.via ? 'via ' + i.via + ' (' + Math.round(fator * 100) + '%)' : ''
        });
      });
    });
    return { fonte: 'Coopanest', competencia, dataPagamento: '', linhas, glosas: [] };
  },

  /* --------------------------------------------------------------- Unimed */
  parseUnimed(paginas) {
    let competencia = '', dataPagamento = '', grupo = '', benef = null, secao = '';
    const itens = [], glosas = [];
    paginas.forEach(rows => {
      rows.forEach(r => {
        const txt = extratoConc._texto(r);
        let m = txt.match(/Comp\.Pagamento:\s*(\d{2})-(\d{4})/);
        if (m && !competencia) competencia = m[2] + '-' + m[1];
        m = txt.match(/pagamento ser[aá] realizado no dia\s+(\d{2}\/\d{2}\/\d{4})/i);
        if (m) dataPagamento = extratoConc._dataISO(m[1]);
        if (/^Eventos Pagos$/.test(txt)) { secao = 'pagos'; return; }
        if (/^Eventos Regulados$|^Resumo de Pagamento$|^Impostos$|^Débitos em Aberto$/.test(txt)) { secao = ''; return; }
        if (/^Glosas$/.test(txt)) { secao = 'glosas'; return; }
        m = txt.match(/^Grupo Apropria[cç][aã]o:\s*(.+?)\s+Classe Doc/);
        if (m) { grupo = m[1]; return; }
        const t = r.its;
        if (secao === 'glosas') {
          if (t.length >= 6 && /^\d{9,12}$/.test(t[0].s) && /^\d{2}\/\d{2}\/\d{4}$/.test(t[1].s)) {
            glosas.push({ evento: t[0].s, data: extratoConc._dataISO(t[1].s), paciente: t[3] ? t[3].s : '',
              /* a coluna "Situação" anda alguns pontos entre um layout e outro
                 (dez/2025–fev/2026 em 738): vale o texto, não a posição */
              motivo: (t.find(i => i.x >= 500 && i.x < 730 && !/liberado/i.test(i.s)) || {}).s || '', situacao: (t.find(i => i.x >= 700 && /liberado/i.test(i.s)) || {}).s || '' });
          }
          return;
        }
        if (secao !== 'pagos') return;
        /* cabeçalho do beneficiário: carteirinha, nome, lote, evento, local, competência, saldo */
        if (t.length >= 4 && /^\d{12,17}$/.test(t[0].s) && t[0].x < 40 && t.some(i => /^\d{2}-\d{4}$/.test(i.s))) {
          /* o lote pode ter UM dígito ("1"): sem isso o número entrava no
             nome ("IVANETE ... ARAUJO 1 7280396001") e o nome não casava */
          const lote = t.find(i => i.x > 200 && /^\d{1,5}$/.test(i.s));
          const nomeBenef = t.filter(i => i.x > t[0].x + 30 && i.x < (lote ? lote.x - 5 : 240)).map(i => i.s).join(' ').replace(/(\s+\d+)+\s*$/, '').trim();
          benef = { carteira: t[0].s, paciente: nomeBenef, grupo };
          return;
        }
        /* item pago: seq, solicitação, tipo de serviço, código, descrição, data/hora, %pago, unit, qtde, valor, C/D */
        if (benef && t.length >= 8 && /^\d{1,3}$/.test(t[0].s) && t[0].x < 50 && /^\d{6,10}$/.test(t[1].s)) {
          const cod = t.find(i => /^\d{8}$/.test(i.s) && i.x > 280 && i.x < 360);
          const dt = t.find(i => /^\d{2}\/\d{2}\/\d{4}/.test(i.s));
          const pct = t.find(i => /^\d{1,3}%$/.test(i.s));
          if (!cod || !dt || !pct) return;
          const depois = t.filter(i => i.x > pct.x);
          /* "Vl. Unit. U": nas guias é a fração do porte (1.00, 0.02 + 0.98);
             nas consultas é o preço unitário (122.00) — só fração conta */
          const unit = depois.find(i => /^\d+\.\d+$/.test(i.s) && Number(i.s) < 10);
          const valor = depois.filter(i => /,\d{2}$/.test(i.s)).pop();
          /* "D" no fim = débito (estorno): entra negativo */
          const sinal = valor && depois.some(i => i.x > valor.x && i.s === 'D') ? -1 : 1;
          const tipoSrv = t.find(i => i.x > 250 && i.x < cod.x);
          const desc = t.filter(i => i.x > cod.x && i.x < dt.x).map(i => i.s).join(' ');
          const part = t.find(i => i.x > dt.x + 40 && i.x < pct.x && !/%$/.test(i.s));
          itens.push({ paciente: benef.paciente, carteira: benef.carteira, grupo: benef.grupo, solicitacao: t[1].s,
            tipoServico: tipoSrv ? tipoSrv.s : '', codigo: cod.s, descricao: desc, data: extratoConc._dataISO(dt.s),
            hora: (dt.s.match(/\d{2}:\d{2}/) || [''])[0],
            participacao: part ? part.s : '', pct: Number(pct.s.replace('%', '')), unit: unit ? Number(unit.s) : 1,
            valor: valor ? sinal * extratoConc._num(valor.s) : 0 });
        }
      });
    });
    /* o mesmo procedimento pode vir partido (0,02 + 0,98): soma por paciente + código + data */
    const grupos = new Map();
    itens.forEach(i => {
      const k = [i.carteira, i.codigo, i.data, i.pct].join('|');
      if (!grupos.has(k)) grupos.set(k, Object.assign({}, i, { valor: 0, unit: 0, solicitacoes: new Set() }));
      const g = grupos.get(k);
      g.valor = Math.round((g.valor + i.valor) * 100) / 100; g.unit += i.unit; g.solicitacoes.add(i.solicitacao);
    });
    const linhas = Array.from(grupos.values()).filter(g => Math.abs(g.valor) >= 0.005).map(g => {
      const unidades = g.unit >= 1.5 ? Math.round(g.unit) : 1;
      return {
        fonte: 'Unimed', convenio: 'Unimed', tipo: g.grupo, ref: 'Solicitação ' + Array.from(g.solicitacoes).join(', '),
        /* a SOLICITAÇÃO é o número da guia/senha que está no Soft: casa o
           atendimento sem depender do nome nem do código */
        guia: Array.from(g.solicitacoes)[0] || '', solicitacoes: Array.from(g.solicitacoes), carteira: g.carteira,
        paciente: g.paciente, hospital: '', data: g.data, codigo: g.codigo, descricao: g.descricao,
        porteAn: '', via: '', pct: g.pct, unidades, hora: g.hora || '', cobrado: null, glosa: 0, pago: g.valor,
        /* o TOTAL é o que conta: fracionado não quer dizer 50%, e o dobro pode
           ser apartamento ou horário — quem decide é a análise (e ele) */
        valorCheio: null,
        base: g.pct + '%' + (unidades > 1 ? ' · ' + unidades + ' unid.' : '') + (g.participacao ? ' · ' + g.participacao : '')
      };
    });
    return { fonte: 'Unimed', competencia, dataPagamento, linhas, glosas };
  },

  /* ------------------------------------------------- XML TISS (ANS 4.x) */
  /* O arquivo pode vir puro (.xml) ou embrulhado pelo Safari (.webarchive):
     nos dois casos o XML está inteiro dentro dos bytes. */
  xmlDosBytes(bytes) {
    const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const achar = (agulha, de) => {
      const a = new TextEncoder().encode(agulha);
      outer: for (let i = de || 0; i <= u8.length - a.length; i++) {
        for (let j = 0; j < a.length; j++) if (u8[i + j] !== a[j]) continue outer;
        return i;
      }
      return -1;
    };
    let ini = achar('<?xml');
    if (ini < 0) ini = achar('<ans:mensagemTISS');
    if (ini < 0) return '';
    const fimTag = '</ans:mensagemTISS>';
    const fim = achar(fimTag, ini);
    const pedaco = u8.subarray(ini, fim < 0 ? u8.length : fim + fimTag.length);
    /* a Unimed declara ISO-8859-1 mas grava em UTF-8: tenta UTF-8 primeiro */
    try { return new TextDecoder('utf-8', { fatal: true }).decode(pedaco); }
    catch (e) { return new TextDecoder('iso-8859-1').decode(pedaco); }
  },
  _ehTiss(texto) { return /<ans:mensagemTISS|padroes\/tiss/.test(String(texto || '').slice(0, 4000)); },
  /* nome do paciente: o XML só traz a carteirinha — o nome vem do Soft */
  _nomePorCarteira(cart) {
    const d = String(cart || '').replace(/\D/g, '');
    if (!d) return '';
    const igual = x => String((x && (x.carteirinha || x.paciente_carteirinha)) || '').replace(/\D/g, '') === d;
    try {
      const p = (store.list('pacientes') || []).find(igual);
      if (p && p.nome) return p.nome;
      const f = (store.list('financeiro') || []).find(igual);
      if (f && f.paciente) return f.paciente;
    } catch (e) {}
    return '';
  },
  parseTiss(texto) {
    const NS = 'http://www.ans.gov.br/padroes/tiss/schemas';
    const doc = new DOMParser().parseFromString(texto, 'application/xml');
    if (doc.getElementsByTagName('parsererror').length) throw new Error('XML inválido');
    const todos = (el, nome) => Array.from(el.getElementsByTagNameNS(NS, nome));
    const um = (el, nome) => { const x = el.getElementsByTagNameNS(NS, nome)[0]; return x ? String(x.textContent || '').trim() : ''; };
    const filho = (el, nome) => Array.from(el.children).filter(c => c.localName === nome);
    const num = v => { const n = parseFloat(String(v || '').replace(',', '.')); return Number.isFinite(n) ? n : 0; };
    const operadora = um(doc, 'nomeOperadora') || 'Unimed';
    const emissao = um(doc, 'dataEmissao');
    const linhas = [], glosas = [];
    todos(doc, 'relacaoGuias').forEach(g => {
      const v = n => { const x = filho(g, n)[0]; return x ? String(x.textContent || '').trim() : ''; };
      const carteira = v('numeroCarteira'), guia = v('numeroGuiaOperadora'), senha = v('senha');
      const motivosGuia = filho(g, 'motivoGlosaGuia').map(m => [um(m, 'codigoGlosa'), um(m, 'descricaoGlosa')].filter(Boolean).join(' '));
      const nome = extratoConc._nomePorCarteira(carteira);
      const paciente = nome || ('Carteira ' + carteira);
      /* itens do mesmo código e data na guia: soma (partido 0,02 + 0,98) */
      const grupos = new Map();
      filho(g, 'detalhesGuia').forEach(d => {
        const cod = um(d, 'codigoProcedimento'), data = um(d, 'dataRealizacao') || v('dataInicioFat');
        const k = cod + '|' + data;
        const glosaItem = todos(d, 'relacaoGlosa').reduce((t, r) => t + num(um(r, 'valorGlosa')), 0);
        const tipos = todos(d, 'relacaoGlosa').map(r => um(r, 'tipoGlosa')).filter(Boolean);
        if (!grupos.has(k)) grupos.set(k, { codigo: cod, data, descricao: um(d, 'descricaoProcedimento'), qtd: 0, informado: 0, processado: 0, liberado: 0, glosa: 0, tipos: [] });
        const x = grupos.get(k);
        x.qtd += num(um(d, 'qtdExecutada')); x.informado += num(um(d, 'valorInformado'));
        x.processado += num(um(d, 'valorProcessado')); x.liberado += num(um(d, 'valorLiberado'));
        x.glosa += glosaItem; x.tipos = x.tipos.concat(tipos);
      });
      grupos.forEach(x => {
        const r2 = n => Math.round(n * 100) / 100;
        const glosa = r2(x.glosa || Math.max(0, x.processado - x.liberado));
        /* o código que já veio no motivo da guia não se repete */
        const tiposSoltos = Array.from(new Set(x.tipos)).filter(t => !motivosGuia.some(m => m.indexOf(t) === 0));
        const motivo = motivosGuia.concat(tiposSoltos.map(t => 'código ' + t)).filter(Boolean).join('; ');
        const unidades = x.qtd >= 1.5 ? Math.round(x.qtd) : 1;
        linhas.push({
          fonte: 'Unimed', convenio: operadora, tipo: 'Guia ' + guia, ref: 'Guia ' + guia + (senha ? ' · senha ' + senha : ''),
          paciente, carteira, guia, senha, hospital: '', data: x.data, hora: v('horaInicioFat').slice(0, 5),
          codigo: x.codigo, descricao: x.descricao, porteAn: '', via: '', pct: 100, unidades,
          cobrado: r2(x.informado), processado: r2(x.processado), glosa, motivoGlosa: motivo, pago: r2(x.liberado),
          valorCheio: null, base: (unidades > 1 ? unidades + ' unid. · ' : '') + 'faturado R$ ' + r2(x.informado).toFixed(2).replace('.', ',') +
            ' · liberado R$ ' + r2(x.liberado).toFixed(2).replace('.', ',')
        });
        if (glosa > 0.005) glosas.push({ evento: guia, data: x.data, paciente, motivo: motivo || 'glosa sem motivo informado', situacao: 'R$ ' + glosa.toFixed(2).replace('.', ',') });
      });
    });
    return { fonte: 'Unimed (XML TISS)', competencia: (emissao || '').slice(0, 7), dataPagamento: '', linhas, glosas,
      totalLiberado: num(um(doc, 'valorLiberadoGeral')) };
  },

  /* ----------------------------------------------------------- casamento */
  /* números não são nome: o extrato antigo grudava lote e evento no nome ("ARAUJO 1 7280396001") */
  _tokens(s) { return extratoConc._norm(s).split(' ').filter(w => w.length >= 3 && !/^\d+$/.test(w) && ['dos', 'das', 'de', 'da', 'do'].indexOf(w) < 0); },
  /* nomes truncados pela operadora ("OLIVEIRA SANTO"): prefixo vale */
  _semelhanca(a, b) {
    const ta = extratoConc._tokens(a), tb = extratoConc._tokens(b);
    if (!ta.length || !tb.length) return 0;
    const casa = (x, y) => x === y || (x.length >= 4 && y.length >= 4 && (x.indexOf(y) === 0 || y.indexOf(x) === 0));
    const ab = ta.filter(x => tb.some(y => casa(x, y))).length / ta.length;
    const ba = tb.filter(y => ta.some(x => casa(x, y))).length / tb.length;
    const primeiro = casa(ta[0], tb[0]) ? 0.15 : 0;
    return Math.min(1, (ab + ba) / 2 + primeiro);
  },
  _codigosDe(f) {
    const set = new Set();
    const add = c => { const d = String(c || '').replace(/\D/g, ''); if (d) set.add(d); };
    add(f.cbhpm_codigo);
    (Array.isArray(f.codigos) ? f.codigos : []).forEach(c => add(c && (c.codigo || c.cbhpm_codigo)));
    return set;
  },
  _diaDif(a, b) {
    const da = Date.parse(a + 'T00:00:00'), db = Date.parse(b + 'T00:00:00');
    return Number.isFinite(da) && Number.isFinite(db) ? Math.abs(da - db) / 864e5 : 99;
  },
  _chaveConc(ext) { return ext.fonte + '|' + (ext.competencia || ''); },
  /* IMPRESSÃO DE CADA LINHA PAGA. Convênio + competência dizem de QUE extrato
     se trata, mas não distinguem o mesmo arquivo importado de novo de um
     segundo extrato da mesma competência (pagamento complementar, recurso de
     glosa). A linha — guia, código, data, valor — distingue. */
  /* números que identificam o atendimento: senha, guia e as solicitações da Unimed */
  _alvosLinha(l) {
    const dig = v => String(v || '').replace(/\D/g, '');
    return Array.from(new Set([l && l.senha, l && l.guia].concat(l && Array.isArray(l.solicitacoes) ? l.solicitacoes : []).map(dig).filter(x => x.length >= 5)));
  },
  _fpLinha(l) {
    const n = v => utils.semAcento(String(v || '')).toLowerCase().replace(/\s+/g, ' ').trim();
    return [n(l.fonte), n(l.ref), String(l.codigo || '').replace(/\D/g, ''), l.data || '', (Math.round((Number(l.pago) || 0) * 100) / 100).toFixed(2), n(l.paciente)].join('|');
  },
  /* 'mesmo' = estas linhas já foram aplicadas; 'complementar' = a competência
     já teve pagamento, mas com outras linhas; null = nunca conciliado */
  _jaConciliado(f, chave, linhas) {
    const cs = (f && f._conciliacoes || []).filter(c => c && c.chave === chave);
    if (!cs.length) return null;
    const fps = (linhas || []).map(extratoConc._fpLinha);
    const pago = Math.round((linhas || []).reduce((t, l) => t + (Number(l.pago) || 0), 0) * 100) / 100;
    const mesmo = cs.some(c => Array.isArray(c.linhas)
      ? fps.length > 0 && fps.every(x => c.linhas.indexOf(x) >= 0)
      /* conciliação antiga, sem as impressões: o mesmo valor é o mesmo extrato */
      : Math.abs((Number(c.valor) || 0) - pago) <= 0.05);
    return mesmo ? 'mesmo' : 'complementar';
  },
  /* lançamento sem data do procedimento recebe a data de realização do
     extrato; o que já tem data não é tocado */
  _completarData(f, linhas, ext) {
    if (!f || String(f.data_proc || '').trim()) return false;
    const d = (linhas || []).map(l => l && l.data).filter(Boolean).sort()[0];
    if (!d) return false;
    f.data_proc = d;
    f.observacoes = [f.observacoes, 'Data do procedimento tirada do extrato ' + (ext.fonte || '') + (ext.competencia ? ', competência ' + ext.competencia : '') + '.'].filter(Boolean).join(' · ');
    return true;
  },
  conciliar(ext) {
    const fins = (store.list('financeiro') || []).filter(f => f && f._id && f.status !== 'cancelado');
    const resultado = { confere: [], diferenca: [], jaAplicado: [], semLancamento: [], naoVeio: [] };
    const usados = new Map();   /* id do lançamento → linhas */
    const chave = extratoConc._chaveConc(ext);
    const convDe = v => extratoConc._norm(v).split(' ')[0];
    ext.linhas.forEach(l => {
      let melhor = null, nota = 0, segunda = 0;
      const convLinha = convDe(l.convenio || ext.fonte);
      fins.forEach(f => {
        /* LANÇAMENTO SEM DATA: não dá para comparar dia — só casa pela senha,
           guia ou carteirinha (identidade do atendimento), nunca só pelo nome.
           É assim que ele recebe a data do extrato ao aplicar. */
        const semData = !String(f.data_proc || '').trim();
        const dd = semData ? 99 : extratoConc._diaDif(String(f.data_proc || '').slice(0, 10), l.data);
        /* até 7 dias: é o prazo que os planos têm para trocar o código, e a
           data do extrato pode ser a da nova guia, não a da cirurgia */
        const dig = v => String(v || '').replace(/\D/g, '');
        /* senha / nº da guia identificam o atendimento sem depender do nome */
        const alvos = extratoConc._alvosLinha(l);
        const mesmaSenha = alvos.length > 0 && [f.senha, f.senha_nova, f.guia_operadora].concat(Array.isArray(f.senhas_extras) ? f.senhas_extras : []).some(x => dig(x) && alvos.indexOf(dig(x)) >= 0);
        const mesmaCarteira = !!l.carteira && dig(f.carteirinha).replace(/^0+/, '').length >= 8 && dig(f.carteirinha).replace(/^0+/, '') === dig(l.carteira).replace(/^0+/, '');
        /* com a MESMA senha/guia, a data pode ser a da guia nova: até 60 dias */
        if (!semData && dd > (mesmaSenha ? 60 : 7)) return;
        if (semData && !mesmaSenha && !mesmaCarteira) return;
        let sim = extratoConc._semelhanca(l.paciente, f.paciente);
        if (mesmaCarteira) sim = Math.max(sim, 1);
        if (sim < 0.6 && !mesmaSenha) return;
        const mesmoConv = !!convLinha && convDe(f.convenio || f.tipo_pagamento) === convLinha;
        /* mais de 1 dia de diferença: só com nome bem parecido e o mesmo
           convênio (ou a mesma senha/guia/carteirinha) */
        if (!semData && dd > 1 && !mesmaSenha && !mesmaCarteira && !(sim >= 0.85 && mesmoConv)) return;
        const cods = extratoConc._codigosDe(f);
        /* o código só SOMA quando bate: o extrato traz o código da anestesia
           ou o código trocado, e o Soft o da cirurgia — não é outro paciente */
        let n = sim + (mesmaSenha ? 1.5 : 0) + (dd === 0 ? 0.4 : dd <= 1 ? 0.25 : dd <= 3 ? 0.1 : 0) +
          (cods.has(l.codigo) ? 0.6 : 0) + (mesmoConv ? 0.1 : 0);
        if (n > nota) { segunda = nota; nota = n; melhor = f; } else if (n > segunda) segunda = n;
      });
      /* dois lançamentos quase empatados: não casa sozinho — vai para a
         lista de prováveis, para a escolha ser sua */
      if (!melhor || nota < 0.95 || (segunda >= 0.95 && nota - segunda < 0.15)) {
        /* linha já ASSOCIADA À MÃO num conciliar anterior deste extrato: é
           "já aplicado", não volta como sem par (lançaria em dobro) */
        const fpL = extratoConc._fpLinha(l);
        const dono = fins.find(f => (f._conciliacoes || []).some(c => c && c.chave === chave && Array.isArray(c.linhas) && c.linhas.indexOf(fpL) >= 0));
        if (dono) {
          const prevD = Number(dono.valor_previsto) || 0;
          resultado.jaAplicado.push({ fin: dono, linhas: [l], pago: l.pago || 0, glosa: l.glosa || 0, previsto: prevD, dif: Math.round(((l.pago || 0) - prevD) * 100) / 100, associado: true });
          (dono._conciliacoes || []).forEach(c => { if (c && c.chave === chave && c.em && (!resultado.conciliadoEm || c.em < resultado.conciliadoEm)) resultado.conciliadoEm = c.em; });
          return;
        }
        resultado.semLancamento.push({ linha: l }); return;
      }
      if (!usados.has(melhor._id)) usados.set(melhor._id, []);
      usados.get(melhor._id).push(l);
      l._finId = melhor._id;
    });
    usados.forEach((linhas, id) => {
      const f = fins.find(x => x._id === id);
      const pago = Math.round(linhas.reduce((s, l) => s + (l.pago || 0), 0) * 100) / 100;
      const glosa = Math.round(linhas.reduce((s, l) => s + (l.glosa || 0), 0) * 100) / 100;
      const previsto = Number(f.valor_previsto) || 0;
      const item = { fin: f, linhas, pago, glosa, previsto, dif: Math.round((pago - previsto) * 100) / 100 };
      const ja = extratoConc._jaConciliado(f, chave, linhas);
      if (ja === 'complementar') {
        /* segundo pagamento da mesma competência: soma ao que já entrou */
        item.complementar = true;
        item.jaRecebido = Math.round((Number(f.valor_recebido) || 0) * 100) / 100;
        item.dif = Math.round((pago + item.jaRecebido - previsto) * 100) / 100;
      }
      /* GLOSA DE MÊS ANTERIOR PAGA AGORA (recurso): o lançamento já passou por
         outro extrato, com glosa ou pagamento parcial. O que vem agora soma ao
         que já entrou — a diferença é contra o total, não contra zero. */
      const anteriores = (f._conciliacoes || []).filter(c => c && c.chave !== chave);
      if (ja === null && (anteriores.length || (Number(f.glosa) || 0) > 0.005)) {
        item.recurso = true;
        item.jaRecebido = Math.round((Number(f.valor_recebido) || 0) * 100) / 100;
        item.glosaAnterior = Math.round((Number(f.glosa) || 0) * 100) / 100;
        item.compAnterior = Array.from(new Set(anteriores.map(c => c.competencia).filter(Boolean))).join(', ');
        item.dif = Math.round((pago + item.jaRecebido - previsto) * 100) / 100;
      }
      if (ja === 'mesmo') {
        resultado.jaAplicado.push(item);
        (f._conciliacoes || []).forEach(c => { if (c && c.chave === chave && c.em && (!resultado.conciliadoEm || c.em < resultado.conciliadoEm)) resultado.conciliadoEm = c.em; });
      }
      else if (!previsto || Math.abs(item.dif) <= 0.05) resultado.confere.push(item);
      else resultado.diferenca.push(item);
    });
    /* lançado e não pago neste extrato: mesmo convênio, dentro do período do extrato */
    const datas = ext.linhas.map(l => l.data).filter(Boolean).sort();
    const convs = new Set(ext.linhas.map(l => extratoConc._norm(l.convenio).split(' ')[0]).filter(Boolean));
    if (datas.length) {
      const de = datas[0], ate = datas[datas.length - 1];
      fins.forEach(f => {
        if (usados.has(f._id)) return;
        const d = String(f.data_proc || '').slice(0, 10);
        if (!d || d < de || d > ate) return;
        if (financeiro.ehQuitado && financeiro.ehQuitado(f.status)) return;
        const c = extratoConc._norm(f.convenio || f.tipo_pagamento).split(' ')[0];
        if (!convs.has(c)) return;
        resultado.naoVeio.push({ fin: f });
      });
    }
    /* o que não casou sozinho ganha os PROVÁVEIS lançamentos do Soft, para a
       decisão ser dele — associar ou não —, na própria janela */
    resultado.semLancamento.forEach(sl => {
      sl.candidatos = extratoConc._candidatos(sl.linha, fins, chave, usados);
      /* UM SÓ EVENTO DESTE PACIENTE EM 15 DIAS = o mesmo atendimento (troca de
         senha ou de código): a associação já vem marcada, para aceitar ou não.
         Dois ou mais: nada vem marcado — a escolha é sua. */
      const doPaciente = sl.candidatos.filter(c => extratoConc._mesmoPaciente(sl.linha, c));
      /* JÁ RECEBIDO com o valor desta linha: associar somaria de novo — é
         provável duplicado do lançamento; nada vem marcado (regra de 18/12). */
      sl.sugerido = doPaciente.length === 1 && !extratoConc._jaRecebidoPor(doPaciente[0].fin, sl.linha.pago) ? doPaciente[0].fin._id : '';
    });
    return resultado;
  },
  /* PROVÁVEIS LANÇAMENTOS PARA UMA LINHA SEM PAR. Critério mais largo que o
     casamento automático (nome parecido, até 15 dias, mesma senha/guia ou
     carteirinha), mas nada é associado sozinho: só aparece para escolher.
     Inclui o lançamento já casado com OUTRA linha deste extrato — é o caso do
     código substituído, em que a linha glosada é do mesmo atendimento. */
  _candidatos(l, fins, chave, usados) {
    const dig = v => String(v || '').replace(/\D/g, '');
    const alvos = extratoConc._alvosLinha(l);
    const conv = extratoConc._norm(l.convenio).split(' ')[0];
    const out = [];
    (fins || []).forEach(f => {
      const sim = extratoConc._semelhanca(l.paciente, f.paciente);
      const mesmaSenha = alvos.length > 0 && [f.senha, f.senha_nova, f.guia_operadora].concat(Array.isArray(f.senhas_extras) ? f.senhas_extras : []).some(x => dig(x) && alvos.indexOf(dig(x)) >= 0);
      const mesmaCarteira = !!l.carteira && dig(f.carteirinha).replace(/^0+/, '').length >= 8 && dig(f.carteirinha).replace(/^0+/, '') === dig(l.carteira).replace(/^0+/, '');
      if (sim < 0.45 && !mesmaSenha && !mesmaCarteira) return;
      const semData = !String(f.data_proc || '').trim();
      const dias = semData || !l.data ? null : extratoConc._diaDif(String(f.data_proc).slice(0, 10), l.data);
      if (dias != null && dias > 15) return;
      if (extratoConc._jaConciliado(f, chave, [l]) === 'mesmo') return;
      const mesmoCodigo = extratoConc._codigosDe(f).has(dig(l.codigo));
      const mesmoConv = !!conv && extratoConc._norm(f.convenio || f.tipo_pagamento).split(' ')[0] === conv;
      const nota = sim + (mesmaSenha ? 1 : 0) + (mesmaCarteira ? 0.8 : 0) + (dias === 0 ? 0.4 : dias != null && dias <= 3 ? 0.2 : 0) +
        (mesmoCodigo ? 0.3 : 0) + (mesmoConv ? 0.1 : 0);
      /* glosado antes e pago agora (recurso) é o caso mais comum de linha sem par */
      const glosadoAntes = (Number(f.glosa) || 0) > 0.005 || f.status === 'glosado' || f.status === 'parcial';
      const comps = Array.from(new Set((f._conciliacoes || []).filter(c => c && c.chave !== chave).map(c => c.competencia).filter(Boolean)));
      out.push({ fin: f, nota: nota + (glosadoAntes && (l.pago || 0) > 0.005 ? 0.25 : 0), dias, mesmaSenha, mesmaCarteira, mesmoCodigo, glosadoAntes, comps,
        casadoNoExtrato: !!(usados && usados.has(f._id)) });
    });
    return out.sort((a, b) => b.nota - a.nota).slice(0, 3);
  },

  /* -------------------------------------------------- valores aprendidos */
  _cfg() { try { return orcamento.cfg().valoresPagos || {}; } catch (e) { return {}; } },
  _salvarCfg(v) { try { orcamento.salvarCfg({ valoresPagos: v }); } catch (e) {} },
  _convChave(c) { return extratoConc._norm(c).split(' ')[0] || ''; },
  /* ---- O QUE O VALOR PAGO QUER DIZER --------------------------------
     O valor TOTAL de um código num atendimento é a prova. Ele pode ser o
     valor cheio (enfermaria, horário normal, 100%), o dobro (apartamento),
     2× ou 3× pelo horário da Unimed, ou parte (2º procedimento, via
     diferente). Com uma referência — o que já foi aprendido ou o valor do
     Soft para o código — dá para dizer qual explicação bate. Quando não dá
     certeza, vira DÚVIDA e ele escolhe numa janela. */
  _referencia(conv, cod, nomeConv) {
    const cv = extratoConc._convChave(conv);
    const r = ((extratoConc._cfg()[cv] || {}).codigos || {})[cod];
    const vs = r ? (r.obs || []).map(o => o.v).filter(v => v > 0) : [];
    if (vs.length) return { valor: extratoConc._mediana(vs), origem: 'aprendido (' + vs.length + ' obs.)' };
    try {
      const b = precos.base(cod, cod === '10101012' ? 'medico' : 'anestesia', nomeConv || conv);
      if (b && b.valor > 0) return { valor: Number(b.valor), origem: 'tabela do Soft' };
    } catch (e) {}
    return null;
  },
  /* consulta (código 1.01.01.01-2 ou lançamento de consulta): sempre eletiva
     e ambulatorial — regra do dono, 04/12 */
  _ehConsulta(l) {
    if (!l) return false;
    if (String(l.codigo || '').replace(/\D/g, '') === '10101012') return true;
    try { const f = l._finId && store.getById('financeiro', l._finId); if (f && fin.ehConsulta(f)) return true; } catch (e) {}
    return false;
  },
  opcoes(l, ref) {
    const T = Number(l.pago) || 0;
    const ehCons = extratoConc._ehConsulta(l);
    const ehUni = !ehCons && /unimed/i.test(l.convenio || '');
    let calc = null;
    try { if (ehUni) calc = fin.majoracao.calcular(l.data, l.hora); } catch (e) {}
    const acoms = ehCons ? [[1, 'consulta ambulatorial']] : [[1, 'enfermaria'], [2, 'apartamento']];
    const hors = ehCons ? [[1, 'eletiva']] : ehUni
      ? [[1, 'horário 1×'], [2, 'horário 2×'], [3, 'horário 3×']]
      : [[1, 'horário normal'], [1.3, 'urgência +30%']];
    let vias;
    if (l.fatorVia) vias = [[l.fatorVia, 'via ' + l.via + ' (' + Math.round(l.fatorVia * 100) + '%)']];
    else if (l.pct && l.pct !== 100) vias = [[l.pct / 100, l.pct + '% pago'], [1, '100% (o % não reduziu o total)']];
    else vias = [[1, '100%'], [0.5, '2º procedimento 50%'], [0.7, 'via diferente 70%']];
    const ops = [];
    acoms.forEach(a => hors.forEach(h => vias.forEach(v => {
      const f = a[0] * h[0] * v[0];
      const cheio = Math.round(T / f * 100) / 100;
      const simples = a[0] === 1 && (calc ? h[0] === calc.fator : h[0] === 1) && v === vias[0];
      /* quantos "ajustes" a explicação pede — a com menos ajustes é a mais provável */
      const ajustes = (a[0] > 1 ? 1 : 0) + ((calc ? h[0] !== calc.fator : h[0] !== 1) ? 1 : 0) + (v !== vias[0] ? 1.5 : 0);
      ops.push({ acom: a[0], hor: h[0], via: v[0], fator: f, cheio, ajustes, horCalc: calc ? h[0] === calc.fator : h[0] === 1,
        rotulo: [a[1] + (a[0] > 1 ? ' ×' + a[0] : ''), h[1] + (calc && h[0] === calc.fator ? ' — ' + calc.motivo : ''), v[1]].join(' · '),
        simples, dev: ref && ref.valor ? Math.abs(cheio - ref.valor) / ref.valor : null });
    })));
    /* empate (o dobro pode ser apartamento OU horário 2×): vale o horário que
       a data e a hora do extrato dão */
    const dv = o => o.dev == null ? 0 : Math.round(o.dev * 1000) / 1000;
    ops.sort((x, y) => (dv(x) - dv(y)) || (x.ajustes - y.ajustes) || (y.horCalc - x.horCalc) || (x.fator - y.fator));
    /* referência que não bate com nada (tabela genérica do Soft, por ex.) não
       pode empurrar um "apartamento" inventado para o topo: vale a mais simples */
    if (!ops.length || ops[0].dev == null || ops[0].dev > 0.10) ops.sort((x, y) => (x.ajustes - y.ajustes) || (x.fator - y.fator));
    return { ops: ops.slice(0, 8), calc };
  },
  analisar(ext) {
    const certos = [], duvidas = [];
    /* referência dentro do próprio extrato: o mesmo código pago mais de uma vez */
    const doExtrato = {};
    ext.linhas.forEach(l => {
      if (!(l.pago > 0) || !l.codigo) return;
      const k = extratoConc._convChave(l.convenio) + '|' + l.codigo;
      const b = l.pago / (l.fatorVia || 1);
      if (!doExtrato[k] || b < doExtrato[k].v) doExtrato[k] = { v: b, n: (doExtrato[k] ? doExtrato[k].n : 0) + 1 };
      else doExtrato[k].n++;
    });
    ext.linhas.forEach(l => {
      if (!l.codigo || !(l.pago > 0) || (l.glosa || 0) > 0.005) return;
      /* referência: o aprendido; senão o MESMO código repetido neste extrato
         (o menor valor = o cheio); só por último a tabela genérica do Soft */
      let ref = extratoConc._referencia(l.convenio, l.codigo);
      const k = extratoConc._convChave(l.convenio) + '|' + l.codigo;
      if ((!ref || /tabela/.test(ref.origem)) && doExtrato[k] && doExtrato[k].n > 1) ref = { valor: Math.round(doExtrato[k].v * 100) / 100, origem: 'menor valor deste código no extrato' };
      const { ops, calc } = extratoConc.opcoes(l, ref);
      const melhor = ops[0];
      const caso = { linha: l, ref, ops, calc, escolha: 0 };
      if (ref && melhor && melhor.simples && melhor.dev != null && melhor.dev <= 0.02) certos.push(Object.assign(caso, { cheio: melhor.cheio, op: melhor }));
      else duvidas.push(caso);
    });
    return { certos, duvidas };
  },
  _aprenderUm(todos, ext, l, cheio, op) {
    const cv = extratoConc._convChave(l.convenio);
    if (!cv || !(cheio > 0)) return false;
    const porConv = todos[cv] = todos[cv] || { nome: l.convenio, codigos: {} };
    const reg = porConv.codigos[l.codigo] = porConv.codigos[l.codigo] || { descricao: l.descricao, obs: [] };
    const ref = (ext.fonte || l.fonte) + '|' + (ext.competencia || '') + '|' + l.ref + '|' + l.paciente;
    if (reg.obs.some(o => o.ref === ref)) return false;
    reg.obs.push({ v: cheio, pago: l.pago, base: op ? op.rotulo : (l.base || ''), porteAn: l.porteAn || '', comp: ext.competencia || '', data: l.data, ref });
    reg.obs = reg.obs.slice(-40);
    if (l.porteAn) reg.porteAn = l.porteAn;
    return true;
  },
  aprender(ext, casos) {
    const todos = JSON.parse(JSON.stringify(extratoConc._cfg()));
    let n = 0;
    (casos || extratoConc.analisar(ext).certos).forEach(c => { if (extratoConc._aprenderUm(todos, ext, c.linha, c.cheio, c.op)) n++; });
    extratoConc._salvarCfg(todos);
    return n;
  },
  /* dúvidas ficam guardadas até ele decidir */
  _duvidasGuardadas() { try { return orcamento.cfg().valoresPagosDuvidas || []; } catch (e) { return []; } },
  _guardarDuvidas(lista) { try { orcamento.salvarCfg({ valoresPagosDuvidas: lista }); } catch (e) {} },
  abrirDuvidas(ext, duvidas) {
    if (!duvidas) {
      const g = extratoConc._duvidasGuardadas();
      duvidas = g.map(d => { const ref = extratoConc._referencia(d.linha.convenio, d.linha.codigo); const o = extratoConc.opcoes(d.linha, ref);
        return { linha: d.linha, ref, ops: o.ops, calc: o.calc, ext: d.ext }; });
    }
    /* iguais ficam juntas: mesmo código, mesmo valor */
    duvidas = duvidas.slice().sort((a, b) => String(a.linha.codigo).localeCompare(String(b.linha.codigo)) || (a.linha.pago - b.linha.pago));
    extratoConc._duv = { ext, duvidas };
    if (!duvidas.length) { toast('Nenhuma dúvida pendente nos valores pagos 👍'); return; }
    const E = utils.escapeHTML, F = extratoConc._fmt;
    const linhas = duvidas.map((d, i) => {
      const l = d.linha;
      const det = [l.base, l.hora ? l.data.split('-').reverse().join('/') + ' ' + l.hora : utils.formatarData(l.data),
        d.calc && d.calc.faixa && d.calc.faixa !== '—' ? 'pelo horário: ' + d.calc.faixa + ' (' + d.calc.motivo + ')' : ''].filter(Boolean).join(' · ');
      const sel = '<select class="duv-op" data-i="' + i + '" style="max-width:100%">' + d.ops.map((o, j) =>
        '<option value="' + j + '"' + (j === 0 ? ' selected' : '') + '>R$ ' + F(o.cheio) + ' cheio — ' + E(o.rotulo) +
        (o.dev != null ? ' (' + (o.dev <= 0.02 ? '✓ bate com a referência' : Math.round(o.dev * 100) + '% da referência') + ')' : '') + '</option>').join('') +
        '<option value="outro">Outro fator…</option><option value="nao">Não aprender (caso atípico)</option></select>' +
        '<input type="number" step="0.01" min="0.01" class="duv-fator" data-i="' + i + '" placeholder="fator (ex.: 1,5)" style="display:none;width:120px;margin-top:4px">';
      const levar = l._finId ? '<label style="font-size:.76rem;display:flex;gap:4px;align-items:center;margin-top:4px"><input type="checkbox" class="duv-levar" data-i="' + i + '" checked> levar apartamento/horário ao lançamento</label>' : '';
      return '<tr><td><b>' + E(l.paciente) + '</b><br><small>' + E(det) + '</small></td><td>' + E(l.codigo) + '<br><small>' + E((l.descricao || '').slice(0, 42)) + '</small></td>' +
        '<td><b>R$ ' + F(l.pago) + '</b><br><small>' + (d.ref ? 'ref. R$ ' + F(d.ref.valor) + ' · ' + E(d.ref.origem) : 'sem referência') + '</small></td><td>' + sel + levar + '</td></tr>';
    }).join('');
    modal.open('🤔 O que aconteceu nestes pagamentos? (' + duvidas.length + ')',
      '<label style="display:flex;gap:6px;align-items:center;font-size:.8rem;margin:0 0 6px"><input type="checkbox" id="duv-iguais" checked> mudar uma escolha muda as do <b>mesmo código e mesmo valor pago</b></label>' +
      '<p style="font-size:.84rem;line-height:1.6;margin:0 0 8px">O valor <b>total</b> pago não bate com uma explicação só. Para cada um, escolha o que aconteceu — já vem marcada a mais provável. ' +
      'O Soft aprende o <b>valor cheio</b> (enfermaria, horário normal, 100%) a partir da sua escolha.</p>' +
      '<div style="overflow-x:auto"><table class="fase4-tab" style="width:100%;font-size:.78rem"><thead><tr><th>Paciente</th><th>Código</th><th>Pago (total)</th><th>O que aconteceu</th></tr></thead><tbody>' + linhas + '</tbody></table></div>',
      '<button class="btn" onclick="extratoConc.deixarDuvidas()">Deixar para depois</button>' +
      '<button class="btn btn-primary" onclick="extratoConc.confirmarDuvidas()">✅ Confirmar escolhas</button>');
    const mostrarFator = sel => {
      const f = document.querySelector('.duv-fator[data-i="' + sel.dataset.i + '"]');
      if (f) f.style.display = sel.value === 'outro' ? '' : 'none';
    };
    document.querySelectorAll('.duv-op').forEach(sel => sel.addEventListener('change', () => {
      mostrarFator(sel);
      if (!(document.getElementById('duv-iguais') || {}).checked) return;
      const a = duvidas[Number(sel.dataset.i)].linha;
      const escolhida = sel.value === 'outro' || sel.value === 'nao' ? null : (duvidas[Number(sel.dataset.i)].ops[Number(sel.value)] || {}).rotulo;
      document.querySelectorAll('.duv-op').forEach(o => {
        if (o === sel) return;
        const b = duvidas[Number(o.dataset.i)].linha;
        if (b.codigo !== a.codigo || Math.abs(b.pago - a.pago) > 0.005) return;
        if (escolhida == null) o.value = sel.value;
        else { const j = duvidas[Number(o.dataset.i)].ops.findIndex(x => x.rotulo === escolhida); if (j >= 0) o.value = String(j); }
        mostrarFator(o);
      });
    }));
  },
  deixarDuvidas() {
    const st = extratoConc._duv;
    modal.close();
    if (!st) return;
    const ja = extratoConc._duvidasGuardadas();
    const chave = d => [d.linha.fonte, d.linha.ref, d.linha.paciente, d.linha.codigo].join('|');
    const set = new Set(ja.map(chave));
    const novos = st.duvidas.filter(d => !set.has(chave(d))).map(d => ({ linha: d.linha, ext: d.ext || (st.ext ? { fonte: st.ext.fonte, competencia: st.ext.competencia } : {}) }));
    extratoConc._guardarDuvidas(ja.concat(novos));
    toast('🤔 ' + st.duvidas.length + ' dúvida(s) guardada(s) — resolva em 📈 Valores pagos', 'info');
    extratoConc._duv = null;
  },
  confirmarDuvidas() {
    const st = extratoConc._duv;
    if (!st) { modal.close(); return; }
    const todos = JSON.parse(JSON.stringify(extratoConc._cfg()));
    let aprendidos = 0, levados = 0;
    const resolvidas = new Set();
    st.duvidas.forEach((d, i) => {
      const sel = document.querySelector('.duv-op[data-i="' + i + '"]');
      const v = sel ? sel.value : '0';
      resolvidas.add(i);
      if (v === 'nao') return;
      let op;
      if (v === 'outro') {
        const fator = parseFloat(String((document.querySelector('.duv-fator[data-i="' + i + '"]') || {}).value || '').replace(',', '.'));
        if (!(fator > 0)) return;
        op = { fator, cheio: Math.round(d.linha.pago / fator * 100) / 100, rotulo: 'fator ' + fator + ' (informado)', acom: 1, hor: 1 };
      } else op = d.ops[Number(v)];
      if (!op) return;
      const ext = d.ext || st.ext || {};
      if (extratoConc._aprenderUm(todos, ext, d.linha, op.cheio, op)) aprendidos++;
      /* "levar ao lançamento": apartamento e horário viram dado da cobrança */
      const levar = document.querySelector('.duv-levar[data-i="' + i + '"]');
      if (levar && levar.checked && d.linha._finId && (op.acom > 1 || op.hor > 1)) {
        const f = store.getById('financeiro', d.linha._finId);
        /* consulta nunca recebe majoração nem apartamento */
        if (f && !fin.ehConsulta(f)) {
          if (op.acom > 1) { f.acomodacao = 'apartamento'; f.fator_acomodacao = op.acom; }
          if (op.hor > 1) { f.fator_majoracao = op.hor; f.majoracao_faixa = op.hor + '×'; f.majoracao_motivo = 'confirmado na conciliação do extrato'; }
          const salvo = store.save('financeiro', f);
          try { store.notificarNuvem(salvo, 'Conciliação: acomodação/horário', { silencioso: true }); } catch (e) {}
          levados++;
        }
      }
    });
    extratoConc._salvarCfg(todos);
    /* as guardadas que foram resolvidas saem da fila */
    const chave = l => [l.fonte, l.ref, l.paciente, l.codigo].join('|');
    const feitas = new Set(st.duvidas.filter((d, i) => resolvidas.has(i)).map(d => chave(d.linha)));
    extratoConc._guardarDuvidas(extratoConc._duvidasGuardadas().filter(g => !feitas.has(chave(g.linha))));
    const usados = extratoConc.usarNosVazios();
    modal.close();
    extratoConc._duv = null;
    toast('✅ ' + aprendidos + ' valor(es) aprendido(s)' + (levados ? ', ' + levados + ' lançamento(s) com apartamento/horário' : '') + (usados ? ' · ' + usados + ' novo(s) no Gerar financeiro' : ''), 'success');
    return { aprendidos, levados, usados };
  },
  _mediana(vs) {
    const a = vs.slice().sort((x, y) => x - y);
    if (!a.length) return null;
    const m = Math.floor(a.length / 2);
    return a.length % 2 ? a[m] : Math.round((a[m - 1] + a[m]) / 2 * 100) / 100;
  },
  tabela() {
    const out = [];
    const todos = extratoConc._cfg();
    Object.keys(todos).forEach(cv => {
      const c = todos[cv];
      Object.keys(c.codigos || {}).forEach(cod => {
        const r = c.codigos[cod];
        const vs = (r.obs || []).map(o => o.v).filter(v => v > 0);
        let info = null, an = null;
        try { info = cbhpm.info(cod); } catch (e) {}
        try { an = cbhpm.anestesiaDe(cod); } catch (e) {}
        let noSoft = null;
        try { noSoft = precos.base(cod, 'anestesia', c.nome); } catch (e) {}
        out.push({
          conv: cv, convNome: c.nome, codigo: cod, descricao: (info && info.descricao) || r.descricao || '',
          porteCir: (info && info.porte) || '', porteAn: r.porteAn || (an && an.porte_anest != null ? String(an.porte_anest) : ''),
          valor: extratoConc._mediana(vs), n: vs.length, min: vs.length ? Math.min.apply(null, vs) : null,
          max: vs.length ? Math.max.apply(null, vs) : null,
          ultima: (r.obs || []).map(o => o.comp).filter(Boolean).sort().pop() || '',
          noSoft: noSoft && noSoft.valor != null ? noSoft.valor : null, origemSoft: noSoft ? noSoft.origem : ''
        });
      });
    });
    return out.sort((a, b) => a.conv.localeCompare(b.conv) || a.codigo.localeCompare(b.codigo));
  },
  /* passa o valor aprendido para o "valor do convênio para o código" */
  usarValor(conv, codigo, opts = {}) {
    const linha = extratoConc.tabela().find(x => x.conv === conv && x.codigo === codigo);
    if (!linha || !(linha.valor > 0)) return false;
    precos.definirPorCodigoDoConvenio(conv, codigo, linha.valor);
    if (!opts.silent) { toast('✅ ' + codigo + ' no ' + linha.convNome + ': R$ ' + extratoConc._fmt(linha.valor) + ' passa a valer no Gerar financeiro'); extratoConc.abrirValores(); }
    return true;
  },
  /* só preenche o que o convênio ainda não tem — valor digitado por ele fica */
  usarNosVazios() {
    let n = 0;
    extratoConc.tabela().forEach(l => {
      if (!(l.valor > 0)) return;
      const ja = precos.porCodigoDoConvenio(l.conv)[l.codigo];
      if (ja != null && ja !== '') return;
      if (extratoConc.usarValor(l.conv, l.codigo, { silent: true })) n++;
    });
    return n;
  },
  _fmt(v) { return Number(v || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); },

  /* ------------------------------------------------------------------ tela */
  abrir() {
    const e = utils.escapeHTML;
    modal.open('📑 Conciliar extrato (PDF)',
      '<p style="font-size:.86rem;line-height:1.6;margin:0 0 10px">Escolha o arquivo de pagamento: PDF da <b>Coopanest</b> (Movimento Detalhado por Cooperado), PDF da <b>Unimed</b> (Espelho de Pagamento Prestador) ou o <b>XML TISS</b> da Unimed (Demonstrativo de Análise de Conta — também vale o .webarchive salvo pelo Safari). ' +
      'O arquivo é lido <b>neste aparelho</b> — não é enviado para lugar nenhum. Nada é gravado antes de você conferir e tocar em <b>Aplicar</b>.</p>' +
      '<input type="file" id="extrato-pdf" accept="application/pdf,.pdf,.xml,application/xml,text/xml,.webarchive">' +
      '<div id="extrato-status" style="font-size:.84rem;margin-top:10px;color:var(--text-mute)"></div>',
      '<button class="btn" onclick="modal.close()">Fechar</button>');
    const inp = document.getElementById('extrato-pdf');
    if (inp) inp.addEventListener('change', () => { if (inp.files && inp.files[0]) extratoConc._ler(inp.files[0]); });
    void e;
  },
  async _ler(arquivo) {
    const st = document.getElementById('extrato-status');
    const diz = t => { if (st) st.textContent = t; };
    try {
      const bytes = new Uint8Array(await arquivo.arrayBuffer());
      const ehPdf = bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46;   /* %PDF */
      if (!ehPdf) {
        diz('⏳ Lendo o XML…');
        const xml = extratoConc.xmlDosBytes(bytes);
        if (!xml || !extratoConc._ehTiss(xml)) { diz('Não reconheci este arquivo. Aceitos: PDF da Coopanest/Unimed e XML TISS da Unimed.'); return; }
        const ext = extratoConc.parseTiss(xml);
        ext.arquivo = arquivo.name || '';
        if (!ext.linhas.length) { diz('Li o XML, mas não encontrei guias.'); return; }
        extratoConc.revisar(ext);
        return;
      }
      diz('⏳ Lendo o PDF…');
      const paginas = await extratoConc.paginasDoArquivo(arquivo);
      const tipo = extratoConc.detectar(paginas);
      if (!tipo) { diz('Não reconheci este PDF. Por enquanto: Coopanest (Movimento Detalhado) e Unimed (Espelho de Pagamento).'); return; }
      const ext = tipo === 'coopanest' ? extratoConc.parseCoopanest(paginas) : extratoConc.parseUnimed(paginas);
      ext.arquivo = arquivo.name || '';
      if (!ext.linhas.length) { diz('Li o PDF, mas não encontrei linhas pagas.'); return; }
      extratoConc.revisar(ext);
    } catch (err) {
      console.error(err);
      diz('Não consegui ler o PDF: ' + (err && err.message ? err.message : err));
    }
  },
  _ext: null, _res: null,
  revisar(ext) {
    extratoConc._ext = ext;
    const res = extratoConc._res = extratoConc.conciliar(ext);
    const E = utils.escapeHTML, F = extratoConc._fmt;
    const total = ext.linhas.reduce((s, l) => s + (l.pago || 0), 0);
    const cab = (t, n, cor) => '<h3 style="font-size:.95rem;margin:14px 0 6px;color:' + cor + '">' + t + ' <small style="font-weight:400;color:var(--text-mute)">(' + n + ')</small></h3>';
    const linhasTxt = ls => ls.map(l => E(l.codigo) + ' ' + E((l.descricao || '').slice(0, 40)) + ' · ' + E(l.base || '') + ' · R$ ' + F(l.pago) +
      (l.glosa > 0.005 ? '<br><small style="color:#a33">glosa R$ ' + F(l.glosa) + (l.motivoGlosa ? ' — ' + E(l.motivoGlosa) : '') + '</small>' : '')).join('<br>');
    const tab = (lista, comCheck, chkPadrao) => '<table class="fase4-tab" style="width:100%;font-size:.8rem"><thead><tr>' + (comCheck ? '<th></th>' : '') +
      '<th>Paciente</th><th>Data</th><th>Extrato</th><th>Previsto</th><th>Pago</th><th>Dif.</th></tr></thead><tbody>' +
      lista.map((it, i) => '<tr>' + (comCheck ? '<td><input type="checkbox" class="extrato-aplicar" data-i="' + i + '" data-g="' + comCheck + '"' + (chkPadrao ? ' checked' : '') + '></td>' : '') +
        '<td>' + E(it.fin.paciente || '') + '</td><td>' + E(utils.formatarData(String(it.fin.data_proc || '').slice(0, 10))) + '</td>' +
        '<td>' + linhasTxt(it.linhas) + (it.complementar ? '<br><small style="color:#1c64a9;font-weight:600">complementar — já recebido R$ ' + F(it.jaRecebido) + ' nesta competência; soma ao recebido</small>' : '') +
        (it.recurso ? '<br><small style="color:#1c64a9;font-weight:600">' + (it.glosaAnterior > 0.005 ? 'provável pagamento de glosa anterior' : 'já teve pagamento em outro extrato') +
          (it.compAnterior ? ' (competência ' + E(it.compAnterior) + ')' : '') + ' — já recebido R$ ' + F(it.jaRecebido) + (it.glosaAnterior > 0.005 ? ', glosado R$ ' + F(it.glosaAnterior) : '') + '; soma ao recebido</small>' : '') + '</td><td>R$ ' + F(it.previsto) + '</td><td><b>R$ ' + F(it.pago) + '</b></td>' +
        '<td style="color:' + (Math.abs(it.dif) > 0.05 ? '#a33' : 'inherit') + '">' + (it.dif ? (it.dif > 0 ? '+' : '') + F(it.dif) : '—') + '</td></tr>').join('') + '</tbody></table>';
    const glosaDe = l => (ext.glosas || []).filter(g => extratoConc._semelhanca(g.paciente, l.paciente) >= 0.6);
    let corpo = '<div style="font-size:.84rem;line-height:1.6"><b>' + E(ext.fonte) + '</b> · competência ' + E(ext.competencia || '—') +
      ' · ' + ext.linhas.length + ' linha(s) paga(s) · total R$ ' + F(total) + (ext.arquivo ? ' · ' + E(ext.arquivo) : '') + '</div>';
    /* JÁ CONCILIADO: dito no topo, não numa frase cinza no fim da janela */
    const novos = res.confere.length + res.diferenca.length + res.semLancamento.length;
    const compl = res.confere.concat(res.diferenca).filter(it => it.complementar).length;
    if (res.jaAplicado.length) corpo += '<div class="extrato-ja-conciliado" style="margin-top:10px;padding:10px 12px;border-radius:8px;background:#fff4e5;border:1px solid #f0c48a;color:#7a4300;font-size:.86rem;line-height:1.5">' +
      '⚠️ <b>Este extrato já foi conciliado</b>' + (res.conciliadoEm ? ' em <b>' + E(utils.formatarData(String(res.conciliadoEm).slice(0, 10))) + '</b>' : '') +
      ' — ' + res.jaAplicado.length + ' lançamento(s) já aplicado(s) ficam como estão.' +
      (novos ? ' Há <b>' + novos + '</b> item(ns) novo(s) abaixo.' : ' <b>Nada novo para aplicar.</b>') + '</div>';
    if (compl) corpo += '<div style="margin-top:8px;padding:8px 12px;border-radius:8px;background:#eef4fb;border:1px solid #b7cde6;color:#174a7c;font-size:.84rem">ℹ️ <b>' + compl +
      '</b> lançamento(s) já tinham pagamento desta competência por <b>outro extrato</b> — tratado(s) como pagamento complementar: o valor soma ao já recebido.</div>';
    corpo += '<div class="field" style="margin-top:10px;max-width:260px"><label>Data do recebimento</label><input type="date" id="extrato-data" value="' +
      E(ext.dataPagamento || utils.hojeISO()) + '"></div>';
    /* marcar/desmarcar de uma vez: todos, ou só um grupo */
    const botoesMarcar = g => '<span style="display:inline-flex;gap:6px;margin-left:8px;vertical-align:middle">' +
      '<button type="button" class="btn btn-xs" data-ext-marcar="1" data-ext-grupo="' + g + '">☑ Marcar todos</button>' +
      '<button type="button" class="btn btn-xs" data-ext-marcar="0" data-ext-grupo="' + g + '">☐ Desmarcar todos</button></span>';
    corpo += '<div style="margin:8px 0 2px;font-size:.82rem">Seleção:' + botoesMarcar('todos') + '</div>';
    corpo += cab('✅ Pago e confere', res.confere.length, '#1e7a3c') + (res.confere.length ? botoesMarcar('confere') + tab(res.confere, 'confere', true) : '<p style="font-size:.8rem;color:var(--text-mute)">—</p>');
    corpo += cab('⚠️ Pago com diferença', res.diferenca.length, '#a35b00') + (res.diferenca.length ? botoesMarcar('diferenca') + tab(res.diferenca, 'diferenca', true) : '<p style="font-size:.8rem;color:var(--text-mute)">—</p>');
    corpo += cab('❓ No extrato, mas não lançado no Soft', res.semLancamento.length, '#1c64a9') + (res.semLancamento.length
      ? '<p style="font-size:.78rem;color:var(--text-soft);margin:2px 0 6px">Marcadas viram lançamentos <b>recebidos</b>. Linhas do <b>mesmo paciente, dia e hospital</b> entram num lançamento só, com todos os códigos. ' +
        'Depois de aplicar, abre uma tabela para completar de uma vez o que o extrato não traz (anestesista, cirurgião, hospital).</p>' + botoesMarcar('lancar') +
        '<table class="fase4-tab" style="width:100%;font-size:.8rem"><thead><tr><th>Lançar</th><th>Paciente</th><th>Data</th><th>Código</th><th>Pago</th></tr></thead><tbody>' +
        res.semLancamento.map((s, i) => '<tr><td><input type="checkbox" class="extrato-lancar" data-i="' + i + '"' + (extratoConc._temProvavel(s) ? ' data-tem-provavel="1"' : '') + '></td><td>' + E(s.linha.paciente) +
          (extratoConc._temProvavel(s) ? '<br><small data-extrato-tem-provavel="' + i + '" style="color:#174a7c;font-weight:600">🔎 já existe provável no Soft — associe em vez de lançar, para não duplicar</small>' : '') +
          (glosaDe(s.linha).length ? '<br><small style="color:#a33">glosa: ' + E(glosaDe(s.linha).map(g => g.motivo).join('; ')) + '</small>' +
            (glosaDe(s.linha).some(g => /substitui/i.test(g.motivo || '')) ? '<br><small data-extrato-substituido="' + i + '" style="color:#a35b00;font-weight:600">⚠️ provável código substituído — confira antes de lançar, para não contar o mesmo ato duas vezes</small>' : '') : '') + '</td><td>' + E(utils.formatarData(s.linha.data)) +
          '</td><td>' + E(s.linha.codigo) + ' ' + E((s.linha.descricao || '').slice(0, 40)) + '</td><td>R$ ' + F(s.linha.pago) + '</td></tr>' +
          extratoConc._htmlCandidatos(s, i)).join('') + '</tbody></table>'
      : '<p style="font-size:.8rem;color:var(--text-mute)">—</p>');
    corpo += cab('⏳ Lançado no Soft, mas não pago neste extrato', res.naoVeio.length, '#6b6b6b') + (res.naoVeio.length
      ? '<ul style="font-size:.8rem;margin:0;padding-left:18px">' + res.naoVeio.map(n => '<li>' + E(n.fin.paciente || '') + ' · ' + E(utils.formatarData(String(n.fin.data_proc || '').slice(0, 10))) +
          ' · ' + E(n.fin.cbhpm_codigo || '') + ' · previsto R$ ' + F(n.fin.valor_previsto) + '</li>').join('') + '</ul>'
      : '<p style="font-size:.8rem;color:var(--text-mute)">—</p>');
    if (res.jaAplicado.length) corpo += '<p style="font-size:.8rem;color:var(--text-mute);margin-top:10px">Os ' + res.jaAplicado.length + ' lançamento(s) já conciliados com este extrato ficam como estão (só a data do procedimento, se faltar, é completada pelo extrato).</p>';
    if (ext.glosas && ext.glosas.length) corpo += cab('🚫 Glosas informadas no extrato', ext.glosas.length, '#a33') +
      '<ul style="font-size:.8rem;margin:0;padding-left:18px">' + ext.glosas.map(g => '<li>' + E(g.paciente) + ' · ' + E(utils.formatarData(g.data)) + ' · ' + E(g.motivo) + (g.situacao ? ' (' + E(g.situacao) + ')' : '') + '</li>').join('') + '</ul>';
    corpo += '<label style="display:flex;gap:8px;align-items:flex-start;margin-top:14px;font-size:.84rem"><input type="checkbox" id="extrato-aprender" checked> ' +
      '<span><b>Aprender os valores pagos</b> (por convênio e código, no valor cheio) e usá-los no Gerar financeiro onde o convênio ainda não tem valor próprio para o código.</span></label>';
    modal.open('📑 Conciliação — ' + ext.fonte, corpo,
      '<button class="btn" onclick="modal.close()">Cancelar</button>' +
      '<button class="btn" onclick="extratoConc.abrirValores()">📈 Valores pagos</button>' +
      '<button class="btn btn-primary" onclick="extratoConc.aplicar()">✅ Aplicar</button>');
    /* revisão do extrato é trabalho: clique fora pergunta antes de fechar */
    try { modal.confirmarAoFechar(); } catch (e) {}
    const raiz = document.getElementById('modal-body') || document.getElementById('modal');
    if (raiz && !raiz._extMarcar) {
      raiz._extMarcar = true;
      raiz.addEventListener('click', ev => {
        const b = ev.target.closest('[data-ext-marcar]'); if (!b) return;
        ev.preventDefault();
        extratoConc.marcar(b.dataset.extGrupo, b.dataset.extMarcar === '1');
      });
      raiz.addEventListener('change', ev => {
        const t = ev.target;
        if (t.classList && t.classList.contains('extrato-assoc') && t.checked && t.value) {
          const l = document.querySelector('.extrato-lancar[data-i="' + t.dataset.i + '"]'); if (l) l.checked = false;
        } else if (t.classList && t.classList.contains('extrato-lancar') && t.checked) {
          const nao = document.querySelector('.extrato-assoc[data-i="' + t.dataset.i + '"][value=""]'); if (nao) nao.checked = true;
        }
      });
    }
  },
  /* a decisão sobre os prováveis: os dados lado a lado, escolha manual */
  _htmlCandidatos(s, i) {
    const E = utils.escapeHTML, F = extratoConc._fmt;
    const cs = s.candidatos || [];
    if (!cs.length) return '<tr class="extrato-cand-row"><td></td><td colspan="4" style="font-size:.74rem;color:var(--text-mute)">Nenhum lançamento parecido no Soft (nome, data ±15 dias, senha/guia ou carteirinha).</td></tr>';
    const STATUS = { recebido: 'recebido', parcial: 'parcial', glosado: 'glosado', pendente: 'pendente', faturado: 'faturado' };
    const linha = c => {
      const f = c.fin;
      const cods = Array.from(extratoConc._codigosDe(f)).join(', ');
      const pistas = [c.mesmaSenha ? 'mesma senha/guia' : '', c.mesmaCarteira ? 'mesma carteirinha' : '', c.mesmoCodigo ? 'mesmo código' : '',
        c.dias == null ? 'lançamento sem data' : c.dias === 0 ? 'mesmo dia' : c.dias + ' dia(s) de diferença'].filter(Boolean).join(' · ');
      return '<label class="extrato-cand" style="display:flex;gap:8px;align-items:flex-start;padding:6px 8px;border:1px solid var(--border);border-radius:6px;margin-top:4px;background:#fff;cursor:pointer">' +
        '<input type="radio" class="extrato-assoc" name="extrato-assoc-' + i + '" data-i="' + i + '" value="' + E(f._id) + '"' + (s.sugerido === f._id ? ' checked' : '') + ' style="margin-top:3px">' +
        '<span style="line-height:1.45"><b>' + E(f.paciente || '—') + '</b> · ' + E(utils.formatarData(String(f.data_proc || '').slice(0, 10)) || 'sem data') +
        ' · ' + E(f.convenio || f.tipo_pagamento || '—') + '<br>' +
        'Código ' + E(cods || '—') + (f.procedimento ? ' — ' + E(String(f.procedimento).slice(0, 50)) : '') + (f.hospital ? ' · ' + E(f.hospital) : '') + '<br>' +
        'Previsto R$ ' + F(f.valor_previsto) + ' · recebido R$ ' + F(f.valor_recebido) + ' · ' + E(STATUS[f.status] || f.status || '—') +
        (f.anestesista ? ' · ' + E(f.anestesista) : '') +
        '<br><small style="color:#1c64a9">' + E(pistas) + '</small>' +
        (s.sugerido === f._id ? '<br><small data-extrato-sugerido="' + i + '" style="color:#1e7a3c;font-weight:700">✨ Associação sugerida: é o único evento deste paciente no Soft em 15 dias — provável troca de senha ou de código. Já vem marcada; para não juntar, escolha "Não associar".</small>' : '') +
        (c.glosadoAntes && (s.linha.pago || 0) > 0.005 ? '<br><small style="color:#1e7a3c;font-weight:600">glosado antes' + (c.comps.length ? ' (competência ' + E(c.comps.join(', ')) + ')' : '') +
          ' — provável pagamento do recurso neste extrato</small>' : '') +
        (extratoConc._jaRecebidoPor(f, s.linha.pago) ? '<br><small data-extrato-jarecebido="' + i + '" style="color:#b42318;font-weight:700">⚠ já recebido — associar somaria de novo; provável duplicado, resolva em 🧹 Duplicados. Se associar mesmo assim, o Aplicar só registra a linha como conferida, sem somar.</small>' : '') +
        (c.casadoNoExtrato ? '<br><small style="color:#a35b00;font-weight:600">já casado com outra linha deste extrato — se for o mesmo atendimento (ex.: código substituído), associe para não lançar em dobro</small>' : '') +
        '</span></label>';
    };
    return '<tr class="extrato-cand-row"><td></td><td colspan="4" style="background:#f5f8fc;padding:6px 8px">' +
      '<div style="font-size:.76rem;font-weight:700;color:#174a7c">🔎 Prováveis no Soft — associar esta linha a um lançamento existente?</div>' +
      ((s.linha.pago || 0) <= 0.005 && (s.linha.glosa || 0) > 0.005 ? '<div style="font-size:.74rem;color:#7a4300">Glosada neste extrato: associar registra a glosa no lançamento; o pagamento do recurso, quando vier num extrato seguinte, soma a ele.</div>' : '') +
      '<label style="display:flex;gap:8px;align-items:center;font-size:.76rem;margin-top:4px;cursor:pointer"><input type="radio" class="extrato-assoc" name="extrato-assoc-' + i + '" data-i="' + i + '" value=""' + (s.sugerido ? '' : ' checked') + '> Não associar</label>' +
      '<div style="font-size:.76rem">' + cs.map(linha).join('') + '</div></td></tr>';
  },
  /* o lançamento já está quitado e somar o valor da linha passaria do
     previsto: a linha é provável duplicado do que já entrou */
  _jaRecebidoPor(f, pago) {
    const p = Number(pago) || 0;
    if (!f || p <= 0.005) return false;
    const rec = Number(f.valor_recebido) || 0, prev = Number(f.valor_previsto) || 0;
    return rec >= p - 0.05 && (!prev || rec + p > prev + 0.05);
  },
  _mesmoPaciente(l, c) {
    return !!c && (c.mesmaSenha || c.mesmaCarteira || extratoConc._semelhanca(l.paciente, c.fin.paciente) >= 0.6);
  },
  /* provável forte = nome parecido, ou mesma senha/carteirinha */
  _temProvavel(s) {
    if (s && s.sugerido) return true;
    return !!(s && Array.isArray(s.candidatos) && s.candidatos.some(c => c && !c.casadoNoExtrato && (c.mesmaSenha || c.mesmaCarteira || extratoConc._semelhanca(s.linha.paciente, c.fin.paciente) >= 0.6)));
  },
  /* grupo: confere | diferenca | lancar | todos */
  marcar(grupo, valor) {
    const sel = grupo === 'lancar' ? '.extrato-lancar' : grupo === 'todos' ? '.extrato-aplicar, .extrato-lancar' : '.extrato-aplicar[data-g="' + grupo + '"]';
    let n = 0;
    document.querySelectorAll(sel).forEach(c => {
      if (c.disabled) return;
      /* o "marcar todos" não lança como novo o que tem provável no Soft */
      if (valor && c.dataset && c.dataset.temProvavel) return;
      c.checked = !!valor; n++;
      /* lançar como novo e associar são escolhas excludentes */
      if (valor && c.classList.contains('extrato-lancar')) { const nao = document.querySelector('.extrato-assoc[data-i="' + c.dataset.i + '"][value=""]'); if (nao) nao.checked = true; }
    });
    return n;
  },
  aplicar() {
    const ext = extratoConc._ext, res = extratoConc._res;
    if (!ext || !res) { modal.close(); return; }
    const data = (document.getElementById('extrato-data') || {}).value || utils.hojeISO();
    const chave = extratoConc._chaveConc(ext);
    const marcados = g => Array.from(document.querySelectorAll('.extrato-aplicar[data-g="' + g + '"]:checked')).map(x => res[g][Number(x.dataset.i)]).filter(Boolean);
    const aprender = !!(document.getElementById('extrato-aprender') || {}).checked;
    /* linhas sem par que ele ASSOCIOU a um lançamento existente */
    const assoc = Array.from(document.querySelectorAll('.extrato-assoc:checked')).filter(x => x.value)
      .map(x => ({ i: Number(x.dataset.i), id: x.value })).filter(a => res.semLancamento[a.i]);
    const associadas = new Set(assoc.map(a => a.i));
    const lancar = Array.from(document.querySelectorAll('.extrato-lancar:checked')).filter(x => !associadas.has(Number(x.dataset.i)))
      .map(x => res.semLancamento[Number(x.dataset.i)]).filter(Boolean);
    let atualizados = 0, criados = 0;
    const itens = marcados('confere').concat(marcados('diferenca'));
    assoc.forEach(a => {
      const l = res.semLancamento[a.i].linha;
      let it = itens.find(x => x.fin._id === a.id);
      if (it) { it.linhas = it.linhas.concat([l]); it.pago = Math.round((it.pago + (l.pago || 0)) * 100) / 100; it.glosa = Math.round((it.glosa + (l.glosa || 0)) * 100) / 100; it.associado = true; return; }
      const f = store.getById('financeiro', a.id); if (!f) return;
      const previsto = Number(f.valor_previsto) || 0;
      itens.push({ fin: f, linhas: [l], pago: l.pago || 0, glosa: l.glosa || 0, previsto, dif: Math.round(((l.pago || 0) - previsto) * 100) / 100, associado: true,
        jaQuitado: extratoConc._jaRecebidoPor(f, l.pago || 0) });
    });
    itens.forEach(it => {
      const f = store.getById('financeiro', it.fin._id);
      if (!f || extratoConc._jaConciliado(f, chave, it.linhas) === 'mesmo') return;
      /* associada a um lançamento JÁ RECEBIDO com este valor: não soma de novo —
         só registra a linha como conferida (valor 0), para não virar dobro */
      if (it.jaQuitado) {
        f._conciliacoes = (f._conciliacoes || []).concat([{ chave, fonte: ext.fonte, competencia: ext.competencia, refs: it.linhas.map(l => l.ref), linhas: it.linhas.map(extratoConc._fpLinha),
          valor: 0, glosa: 0, valorLinha: it.pago, jaRecebido: true, data, em: new Date().toISOString(), arquivo: ext.arquivo || '' }]);
        f.observacoes = [f.observacoes, 'Extrato ' + ext.fonte + ' ' + (ext.competencia || '') + ': linha de R$ ' + extratoConc._fmt(it.pago) +
          ' associada, mas o lançamento já estava recebido — conferida sem somar (provável duplicado)'].filter(Boolean).join(' · ');
        const salvoJa = store.save('financeiro', f);
        try { store.notificarNuvem(salvoJa, 'Conciliação ' + ext.fonte, { silencioso: true }); } catch (e) {}
        atualizados++;
        return;
      }
      /* associada à mão a um lançamento glosado em outro extrato: também é recurso */
      if (it.associado && !it.recurso && !it.complementar && (Number(f.glosa) || 0) > 0.005 && (f._conciliacoes || []).some(c => c && c.chave !== chave)) {
        it.recurso = true;
        it.glosaAnterior = Math.round((Number(f.glosa) || 0) * 100) / 100;
        it.compAnterior = Array.from(new Set((f._conciliacoes || []).filter(c => c && c.chave !== chave).map(c => c.competencia).filter(Boolean))).join(', ');
      }
      const recebido = Math.round(((Number(f.valor_recebido) || 0) + it.pago) * 100) / 100;
      /* recurso: o que entra agora de um lançamento glosado antes é glosa recuperada */
      if (it.recurso && it.glosaAnterior > 0.005 && it.pago > 0.005) f.glosa_recuperada = Math.round(((Number(f.glosa_recuperada) || 0) + Math.min(it.pago, it.glosaAnterior)) * 100) / 100;
      f.valor_recebido = recebido; f.valor_pago = recebido;
      f.data_pagamento = data; f.data_recebimento = data;
      if (it.glosa > 0) f.glosa = Math.round(((Number(f.glosa) || 0) + it.glosa) * 100) / 100;
      const motivos = it.linhas.map(l => l.motivoGlosa).filter(Boolean);
      if (motivos.length) f.motivo_glosa = [f.motivo_glosa].concat(motivos).filter(Boolean).join(' | ');
      const guia = it.linhas.map(l => l.guia).find(Boolean);
      if (guia && !f.guia_operadora) f.guia_operadora = guia;
      const prev = Number(f.valor_previsto) || 0;
      f.status = (!prev || recebido >= prev - 0.05) ? 'recebido' : (recebido <= 0.005 && it.glosa > 0.005 ? 'glosado' : 'parcial');
      try { f.pago = financeiro.ehQuitado(f.status); } catch (e) { f.pago = f.status === 'recebido'; }
      extratoConc._completarData(f, it.linhas, ext);
      f._conciliacoes = (f._conciliacoes || []).concat([{ chave, fonte: ext.fonte, competencia: ext.competencia, refs: it.linhas.map(l => l.ref), linhas: it.linhas.map(extratoConc._fpLinha),
        valor: it.pago, glosa: it.glosa, data, datas: it.linhas.map(l => l.data).filter(Boolean), em: new Date().toISOString(), arquivo: ext.arquivo || '' }]);
      f.observacoes = [f.observacoes, 'Conciliado pelo extrato ' + ext.fonte + ' ' + (ext.competencia || '') + ': R$ ' + extratoConc._fmt(it.pago) +
        (Math.abs(it.dif) > 0.05 ? ' (previsto R$ ' + extratoConc._fmt(prev) + ')' : '') + (it.associado ? ' — linha associada manualmente na conciliação' : '') +
        (it.recurso && it.glosaAnterior > 0.005 && it.pago > 0.005 ? ' — pagamento de glosa anterior' + (it.compAnterior ? ' (competência ' + it.compAnterior + ')' : '') : '')].filter(Boolean).join(' · ');
      const salvo = store.save('financeiro', f);
      try { store.notificarNuvem(salvo, 'Conciliação ' + ext.fonte, { silencioso: true }); } catch (e) {}
      atualizados++;
    });
    /* MESMO PACIENTE, DIA E HOSPITAL = UM LANÇAMENTO (regra de 02/12): o
       extrato traz um código por linha; o atendimento é um só. */
    const grupos = new Map();
    lancar.forEach(s => {
      const l = s.linha;
      const k = utils.semAcento(l.paciente || '').replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim() + '|' + (l.data || '') + '|' + utils.semAcento(l.hospital || '').trim();
      if (!grupos.has(k)) grupos.set(k, []);
      grupos.get(k).push(l);
    });
    const novosIds = [];
    grupos.forEach(ls => {
      const l = ls[0];
      const soma = v => Math.round(ls.reduce((n, x) => n + (Number(x[v]) || 0), 0) * 100) / 100;
      const pagoTotal = soma('pago');
      const descs = Array.from(new Set(ls.map(x => x.descricao).filter(Boolean)));
      const novo = {
        paciente: l.paciente.toLowerCase().replace(/(^|\s)\S/g, c => c.toUpperCase()), data_proc: l.data, convenio: l.convenio,
        tipo_pagamento: 'Convênio', tipo_atendimento: /consulta/i.test(l.tipo || '') || l.codigo === '10101012' ? 'consulta_geral' : 'procedimento',
        procedimento: descs.join(' + '), cbhpm_codigo: l.codigo, cbhpm_descricao: l.descricao, hospital: l.hospital || '',
        guia_operadora: l.guia || '', carteirinha: l.carteira || '',
        codigos: ls.map(x => ({ codigo: x.codigo, descricao: x.descricao, porte: x.porteAn ? 'AN ' + Number(x.porteAn) : '', qtd: 1,
          grau: x.fatorVia ? String(Math.round(x.fatorVia * 100)) : '100', lateralidade: '',
          valor_unit: x.valorCheio || x.pago, valor_previsto: x.pago, valor_recebido: x.pago, glosa: '', status: 'recebido', observacao: '' })),
        valor_previsto: pagoTotal, valor_recebido: pagoTotal, valor_pago: pagoTotal, data_pagamento: data, data_recebimento: data,
        status: 'recebido', pago: true, _origemTipo: 'extrato',
        _conciliacoes: [{ chave, fonte: ext.fonte, competencia: ext.competencia, refs: ls.map(x => x.ref), linhas: ls.map(extratoConc._fpLinha), valor: pagoTotal, glosa: 0, data, em: new Date().toISOString(), arquivo: ext.arquivo || '' }],
        observacoes: 'Lançado pela conciliação do extrato ' + ext.fonte + ' ' + (ext.competencia || '') + ' — ' + ls.map(x => x.ref).join(', ') +
          (ls.length > 1 ? ' · ' + ls.length + ' linhas do extrato juntadas (mesmo paciente, dia e hospital)' : '')
      };
      const salvo = store.save('financeiro', novo);
      try { store.notificarNuvem(salvo, 'Lançamento do extrato ' + ext.fonte, { silencioso: true }); } catch (e) {}
      if (salvo && salvo._id) novosIds.push(salvo._id);
      criados++;
    });
    /* conciliar de novo o mesmo extrato não soma nada de novo, mas completa a
       data dos lançamentos que ficaram sem ela */
    let datas = 0;
    (res.jaAplicado || []).forEach(it => {
      const f = store.getById('financeiro', it.fin._id);
      if (!f || !extratoConc._completarData(f, it.linhas, ext)) return;
      const salvo = store.save('financeiro', f);
      try { store.notificarNuvem(salvo, 'Conciliação ' + ext.fonte, { silencioso: true }); } catch (e) {}
      datas++;
    });
    let aprendidos = 0, usados = 0, duvidas = [];
    if (aprender) {
      const an = extratoConc.analisar(ext);
      aprendidos = extratoConc.aprender(ext, an.certos);
      usados = extratoConc.usarNosVazios();
      duvidas = an.duvidas;
    }
    modal.close();
    try { if (state.currentModule === 'financeiro') financeiro.render(); } catch (e) {}
    if (!atualizados && !criados && !datas && res.jaAplicado.length) {
      toast('Nada novo para aplicar — este extrato ' + ext.fonte + (ext.competencia ? ' ' + ext.competencia : '') + ' já tinha sido conciliado', 'warn');
    } else toast('✅ Conciliação ' + ext.fonte + ': ' + atualizados + ' recebido(s), ' + criados + ' lançado(s)' + (datas ? ', ' + datas + ' data(s) completada(s)' : '') +
      (aprender ? ' · ' + aprendidos + ' valor(es) aprendido(s), ' + usados + ' novo(s) no Gerar financeiro' : '') +
      (duvidas.length ? ' · ' + duvidas.length + ' dúvida(s) para você confirmar' : ''), 'success');
    extratoConc._ext = null; extratoConc._res = null;
    const meta = { fonte: ext.fonte, competencia: ext.competencia };
    duvidas.forEach(d => { d.ext = meta; });
    /* primeiro o que ficou em branco nos lançados agora; as dúvidas de valor
       vêm depois, ao fechar a tabela */
    const depois = duvidas.length ? () => extratoConc.abrirDuvidas(meta, duvidas) : null;
    if (novosIds.length) setTimeout(() => extratoConc.abrirCompletar(novosIds, depois), 250);
    else if (depois) setTimeout(depois, 250);
    return { atualizados, criados, aprendidos, usados, duvidas: duvidas.length, novos: novosIds };
  },

  /* COMPLETAR DE UMA VEZ (pedido dele, 03/12). O extrato não traz
     anestesista, cirurgião nem hospital; os lançamentos saem com eles em
     branco. Esta tabela mostra só os lançados agora, com o que falta, e deixa
     preencher tudo de uma vez — ou nada. "Aplicar a todos" copia o valor da
     coluna para as linhas ainda vazias; nada é preenchido sozinho. */
  CAMPOS_COMPLETAR: [['anestesista', 'Anestesista', true], ['cirurgiao', 'Cirurgião', false], ['hospital', 'Hospital', false]],
  abrirCompletar(ids, depois) {
    const E = utils.escapeHTML;
    extratoConc._completarDepois = depois || null;
    const lst = (ids || []).map(id => store.getById('financeiro', id)).filter(Boolean)
      .filter(f => extratoConc.CAMPOS_COMPLETAR.some(([k]) => !String(f[k] || '').trim()));
    if (!lst.length) { if (depois) depois(); return 0; }
    extratoConc._completarIds = lst.map(f => f._id);
    let nomes = [];
    try { nomes = financeiro.anestesistaCampo.nomes(); } catch (e) {}
    const dl = '<datalist id="extrato-dl-anest">' + nomes.map(n => '<option value="' + E(n) + '">').join('') + '</datalist>';
    const cab = extratoConc.CAMPOS_COMPLETAR.map(([k, rot, obr]) =>
      '<th>' + rot + (obr ? ' <span style="color:#b42318">*</span>' : '') +
      '<br><input type="text" data-completar-todos="' + k + '"' + (k === 'anestesista' ? ' list="extrato-dl-anest"' : '') + ' placeholder="valor para todos" style="font-size:.75rem;padding:3px 5px;margin-top:3px;width:100%">' +
      '<button type="button" class="btn btn-xs" style="margin-top:3px" data-completar-aplicar="' + k + '" onclick="extratoConc.completarTodos(this.getAttribute(\'data-completar-aplicar\'))">Aplicar a todos</button></th>').join('');
    const linhas = lst.map(f => '<tr data-completar-id="' + E(f._id) + '"><td>' + E(f.paciente || '') + '<br><small style="color:var(--text-mute)">' +
      E(utils.formatarData(String(f.data_proc || '').slice(0, 10))) + ' · ' + E(String(f.procedimento || '').slice(0, 50)) + '</small></td>' +
      extratoConc.CAMPOS_COMPLETAR.map(([k]) => '<td><input type="text" data-completar="' + k + '"' + (k === 'anestesista' ? ' list="extrato-dl-anest"' : '') +
        ' value="' + E(f[k] || '') + '" style="font-size:.8rem;padding:4px 6px;width:100%"></td>').join('') + '</tr>').join('');
    modal.open('✍️ Completar os lançamentos do extrato',
      '<p style="font-size:.84rem;margin:0 0 8px"><b>' + lst.length + '</b> lançamento(s) criado(s) agora estão com campos em branco que o extrato não traz. ' +
      'Preencha o que souber — linha a linha ou com <b>Aplicar a todos</b> — e salve. O que ficar vazio continua vazio; dá para completar depois em <b>Editar</b>. ' +
      '<span style="color:#b42318">*</span> obrigatório para a produção por anestesista.</p>' + dl +
      '<div style="max-height:56vh;overflow:auto"><table class="fase4-tab" style="width:100%;font-size:.8rem"><thead><tr><th>Lançamento</th>' + cab + '</tr></thead><tbody>' + linhas + '</tbody></table></div>',
      '<button type="button" class="btn" onclick="extratoConc.fecharCompletar()">Deixar em branco</button>' +
      '<button type="button" class="btn btn-primary" onclick="extratoConc.salvarCompletar()">💾 Salvar</button>');
    return lst.length;
  },
  completarTodos(campo) {
    const v = String((document.querySelector('[data-completar-todos="' + campo + '"]') || {}).value || '').trim();
    if (!v) { toast('Escreva o valor no topo da coluna', 'warn'); return 0; }
    let n = 0;
    document.querySelectorAll('[data-completar="' + campo + '"]').forEach(el => { if (!String(el.value || '').trim()) { el.value = v; n++; } });
    return n;
  },
  salvarCompletar() {
    let n = 0;
    document.querySelectorAll('[data-completar-id]').forEach(tr => {
      const f = store.getById('financeiro', tr.getAttribute('data-completar-id'));
      if (!f) return;
      let mudou = false;
      extratoConc.CAMPOS_COMPLETAR.forEach(([k]) => {
        const el = tr.querySelector('[data-completar="' + k + '"]');
        const v = el ? String(el.value || '').trim() : '';
        if (v && v !== String(f[k] || '').trim()) { f[k] = v; mudou = true; }
      });
      if (!mudou) return;
      f._updatedAt = new Date().toISOString();
      const salvo = store.save('financeiro', f);
      try { store.notificarNuvem(salvo, 'Lançamento do extrato completado', { silencioso: true }); } catch (e) {}
      n++;
    });
    try { toast('✍️ ' + n + ' lançamento(s) completado(s)', 'success'); } catch (e) {}
    extratoConc.fecharCompletar();
    try { if (state.currentModule === 'financeiro') financeiro.render(); } catch (e) {}
    return n;
  },
  fecharCompletar() {
    const depois = extratoConc._completarDepois; extratoConc._completarDepois = null;
    try { modal.close(); } catch (e) {}
    if (depois) setTimeout(depois, 200);
  },

  /* tabela: código × porte cirúrgico × porte anestésico × valor pago */
  abrirValores() {
    const E = utils.escapeHTML, F = extratoConc._fmt;
    const t = extratoConc.tabela();
    if (!t.length) {
      const nd0 = extratoConc._duvidasGuardadas().length;
      modal.open('📈 Valores pagos aprendidos', '<p style="font-size:.86rem">Ainda não há valores aprendidos. Concilie um extrato (📑 Conciliar extrato) para o Soft aprender quanto cada convênio paga por código.</p>',
        '<button class="btn" onclick="modal.close()">Fechar</button>' + (nd0 ? '<button class="btn btn-primary" onclick="extratoConc.abrirDuvidas(null)">🤔 Resolver ' + nd0 + ' dúvida(s)</button>' : ''));
      return;
    }
    /* correlação porte anestésico → valor, por convênio */
    const porPorte = {};
    t.forEach(l => { if (!l.porteAn || !(l.valor > 0)) return; const k = l.convNome + '|' + l.porteAn; (porPorte[k] = porPorte[k] || []).push(l.valor); });
    const resumo = Object.keys(porPorte).sort().map(k => { const [c, p] = k.split('|'); return '<li>' + E(c) + ' · porte anestésico ' + E(p) + ': R$ ' + F(extratoConc._mediana(porPorte[k])) + ' <small>(' + porPorte[k].length + ' código(s))</small></li>'; }).join('');
    const corpo = '<p style="font-size:.82rem;line-height:1.6;margin:0 0 8px">Valor <b>cheio</b> (via única / 100%) que cada convênio pagou por código, aprendido dos extratos conciliados. ' +
      '"Usar" passa o valor para o <b>valor do convênio para o código</b>, que o Gerar financeiro usa primeiro.</p>' +
      (resumo ? '<details style="margin-bottom:8px"><summary style="font-size:.84rem;cursor:pointer">Porte anestésico × valor pago</summary><ul style="font-size:.8rem">' + resumo + '</ul></details>' : '') +
      '<div style="overflow-x:auto"><table class="fase4-tab" style="width:100%;font-size:.78rem"><thead><tr><th>Convênio</th><th>Código</th><th>Procedimento</th><th>Porte cir.</th><th>Porte anest.</th>' +
      '<th>Pago (cheio)</th><th>Obs.</th><th>No Soft hoje</th><th></th></tr></thead><tbody>' +
      t.map(l => '<tr><td>' + E(l.convNome) + '</td><td>' + E(l.codigo) + '</td><td>' + E(String(l.descricao).slice(0, 48)) + '</td><td>' + E(l.porteCir || '—') + '</td><td>' + E(l.porteAn || '—') +
        '</td><td><b>R$ ' + F(l.valor) + '</b>' + (l.n > 1 && l.max - l.min > 0.05 ? '<br><small>R$ ' + F(l.min) + ' – ' + F(l.max) + '</small>' : '') + '</td><td>' + l.n + (l.ultima ? '<br><small>' + E(l.ultima) + '</small>' : '') +
        '</td><td>' + (l.noSoft != null ? 'R$ ' + F(l.noSoft) + '<br><small>' + E(l.origemSoft) + '</small>' : '—') + '</td><td>' +
        (l.noSoft != null && Math.abs(l.noSoft - l.valor) <= 0.05 ? '✓' : '<button class="btn btn-xs" onclick="extratoConc.usarValor(' + utils.jsArg(l.conv) + ',' + utils.jsArg(l.codigo) + ')">Usar</button>') +
        '</td></tr>').join('') + '</tbody></table></div>';
    const nd = extratoConc._duvidasGuardadas().length;
    modal.open('📈 Valores pagos aprendidos', corpo, '<button class="btn" onclick="modal.close()">Fechar</button>' +
      (nd ? '<button class="btn btn-primary" onclick="extratoConc.abrirDuvidas(null)">🤔 Resolver ' + nd + ' dúvida(s)</button>' : ''));
  },
  /* ===================================================================
     DUPLICADOS DO EXTRATO. Antes da tolerância de 7 dias, linhas do extrato
     que não casavam viravam lançamento NOVO — e o procedimento, que já
     existia no Soft, ficava pendente ao lado. Aqui o pagamento do
     lançamento criado pelo extrato passa para o original (soma ao
     recebido, leva a conciliação) e o criado fica cancelado com "juntado
     em" — nada é apagado. Juntar é sempre escolha sua.
     =================================================================== */
  _doExtrato(f) {
    return !!f && (f._origemTipo === 'extrato' || /^Lançado pela conciliação do extrato/.test(String(f.observacoes || '')));
  },
  duplicados() {
    const fins = (store.list('financeiro') || []).filter(f => f && f._id && f.status !== 'cancelado' && !f._juntadoEm);
    const conv = f => extratoConc._norm(f.convenio || f.tipo_pagamento).split(' ')[0];
    const r2 = v => Math.round((Number(v) || 0) * 100) / 100;
    const antes = (a, b) => String(a._createdAt || '') < String(b._createdAt || '') || (String(a._createdAt || '') === String(b._createdAt || '') && String(a._id) < String(b._id));
    const out = [];
    fins.filter(extratoConc._doExtrato).forEach(x => {
      const dx = String(x.data_proc || '').slice(0, 10);
      const cands = [];
      fins.forEach(o => {
        if (o._id === x._id) return;
        if (conv(o) && conv(x) && conv(o) !== conv(x)) return;
        const sim = extratoConc._semelhanca(x.paciente, o.paciente);
        if (sim < 0.6) return;
        const d = String(o.data_proc || '').slice(0, 10);
        const dias = d && dx ? extratoConc._diaDif(d, dx) : null;
        /* MESMA LINHA DO EXTRATO LANÇADA DUAS VEZES (o mesmo extrato
           conciliado de novo antes do aviso de "já conciliado"): mesmo
           paciente, mesmo dia, mesmo valor, os dois criados pelo extrato.
           Fica o primeiro; o repetido é que aparece aqui. */
        const repeticao = extratoConc._doExtrato(o);
        if (repeticao && !(dias === 0 && sim >= 0.85 && Math.abs(r2(o.valor_recebido) - r2(x.valor_recebido)) <= 0.05 && antes(o, x))) return;
        if (dias != null && dias > 15) return;
        if (dias == null && sim < 0.85) return;
        cands.push({ fin: o, sim, dias, repeticao, nota: sim + (repeticao ? 0.5 : 0) + (dias === 0 ? 0.4 : dias != null && dias <= 1 ? 0.25 : dias != null && dias <= 3 ? 0.1 : 0) +
          (extratoConc._codigosDe(o).has(String(x.cbhpm_codigo || '').replace(/\D/g, '')) ? 0.3 : 0) });
      });
      if (!cands.length) return;
      cands.sort((a, b) => b.nota - a.nota);
      /* MESMO ATO LANÇADO MAIS DE UMA VEZ NO SOFT (18/12): mesmo dia e mesmo
         código do extrato, todos sem nada recebido — é um atendimento só.
         Fica como original o mais completo (com hospital); os outros vêm
         marcados para juntar também (cancelados, sem valor). */
      const codX = String(x.cbhpm_codigo || '').replace(/\D/g, '');
      const doAto = c => !c.repeticao && c.dias === 0 && (!codX || extratoConc._codigosDe(c.fin).has(codX)) &&
        r2(c.fin.valor_recebido) <= 0.005 && c.fin.status !== 'recebido';
      const ato = cands.filter(doAto);
      let mesmoAto = false;
      if (ato.length >= 2 && doAto(cands[0])) {
        const completo = c => (String(c.fin.hospital || '').trim() ? 2 : 0) + (String(c.fin.anestesista || '').trim() ? 1 : 0) + (String(c.fin.guia_operadora || '').trim() ? 1 : 0);
        const orig = ato.slice().sort((a, b) => completo(b) - completo(a) || b.nota - a.nota)[0];
        cands.splice(cands.indexOf(orig), 1); cands.unshift(orig);
        mesmoAto = true;
      }
      const c0 = cands[0];
      /* UM SÓ EVENTO DO PACIENTE EM 15 DIAS = o mesmo atendimento (troca de
         senha ou de código): vem agrupado e marcado, para aceitar ou não.
         Dois ou mais: nada marcado. */
      const prev0 = r2(c0.fin.valor_previsto), rec0 = r2(c0.fin.valor_recebido);
      const quitado = prev0 > 0 && rec0 >= prev0 - 0.05;
      const mesmoValor = rec0 > 0.005 && Math.abs(rec0 - r2(x.valor_recebido)) <= 0.05;
      /* o que fazer com o duplicado: SOMAR o pagamento ao original (original
         pendente) ou só CANCELAR o duplicado (o original já recebeu esse
         valor — somar contaria duas vezes) */
      const modo = (c0.repeticao || quitado || mesmoValor) ? 'cancelar' : 'somar';
      const claro = c0.repeticao || (cands.length === 1 && (!quitado || (mesmoValor && c0.dias === 0))) || (mesmoAto && ato.length === cands.length);
      const mostrar = cands.slice(0, Math.max(3, mesmoAto ? Math.min(ato.length, 8) : 0));
      out.push({ ext: x, cands: mostrar, claro, unico: cands.length === 1, quitado, mesmoValor, modo, repeticao: !!c0.repeticao,
        mesmoAto, juntos: mesmoAto ? mostrar.slice(1).filter(doAto).map(c => c.fin._id) : [] });
    });
    return out.sort((a, b) => String(b.ext.data_proc || '').localeCompare(String(a.ext.data_proc || '')));
  },
  _dups: [],
  abrirDuplicados() {
    const E = utils.escapeHTML, F = extratoConc._fmt;
    const ds = extratoConc.duplicados();
    extratoConc._dups = ds;
    if (!ds.length) {
      modal.open('🧹 Duplicados do extrato', '<p>Nenhum lançamento criado pela conciliação do extrato tem um provável original no Soft. Está tudo certo.</p>',
        '<button type="button" class="btn" onclick="modal.close()">Fechar</button>');
      return;
    }
    const desc = f => E(String(f.procedimento || f.cbhpm_descricao || '').slice(0, 60) || '(sem procedimento)');
    const corpo = '<p style="font-size:.86rem;margin:0 0 6px">Lançamentos que a conciliação do extrato <b>criou como novos</b>, mas que têm um <b>provável original</b> no Soft: ' +
      '<b>' + ds.length + '</b>. Ao juntar, o pagamento passa para o original (soma ao recebido, com a conciliação), e o criado pelo extrato fica <b>cancelado com "juntado em"</b> — nada é apagado.</p>' +
      '<p style="font-size:.8rem;color:var(--text-mute);margin:0 0 6px">Para cada um, escolha <b>Juntar (somar)</b> quando o original ainda não recebeu, ou <b>Cancelar o duplicado (não somar)</b> quando o original já recebeu o mesmo pagamento. Busca em até 15 dias. Quando o paciente tem <b>um só evento</b> no Soft nesse período, é o mesmo atendimento (troca de senha ou de código): vem <b>agrupado e marcado</b>. Com dois ou mais eventos, ou original já quitado, vem desmarcado para você escolher.</p>' +
      '<div style="display:flex;gap:6px;margin:0 0 6px"><button type="button" class="btn btn-xs" onclick="extratoConc.marcarDuplicados(true)">Marcar todos</button>' +
      '<button type="button" class="btn btn-xs" onclick="extratoConc.marcarDuplicados(false)">Desmarcar todos</button></div>' +
      '<div style="max-height:56vh;overflow:auto;border:1px solid var(--border);border-radius:8px">' +
      ds.map((d, i) => {
        const x = d.ext;
        return '<div class="extrato-dup" style="padding:8px;border-top:1px solid var(--border)' + (d.claro ? '' : ';background:rgba(245,158,11,.08)') + '">' +
          '<label style="display:flex;gap:8px;align-items:flex-start;font-size:.82rem;line-height:1.4"><input type="checkbox" data-dup="' + i + '"' + (d.claro ? ' checked' : '') + ' style="margin-top:3px">' +
          '<span><b>Criado pelo extrato:</b> ' + E(x.paciente || '') + ' · ' + E(utils.formatarData(String(x.data_proc || '').slice(0, 10))) + ' · ' + E(x.convenio || '') +
          ' · ' + E(x.cbhpm_codigo || '') + ' ' + desc(x) + ' · recebido <b>R$ ' + F(x.valor_recebido) + '</b>' + (Number(x.glosa) > 0 ? ' · glosa R$ ' + F(x.glosa) : '') + '</span></label>' +
          '<div style="margin:2px 0 0 26px;font-size:.76rem;font-weight:600;color:' + (d.repeticao ? '#1e7a3c">✨ A mesma linha do extrato foi lançada mais de uma vez (mesmo paciente, dia e valor) — o repetido sai, sem somar.'
            : d.mesmoAto ? '#1e7a3c">✨ ' + d.cands.length + ' lançamentos deste paciente no mesmo dia e com o mesmo código, sem nada recebido — é o mesmo ato: o mais completo fica como original e os outros vêm marcados para juntar também.'
            : d.claro && d.modo === 'cancelar' ? '#1e7a3c">✨ Único evento deste paciente em 15 dias, e o original já recebeu este valor — provável lançamento em dobro: cancelar sem somar.'
            : d.claro ? '#1e7a3c">✨ Único evento deste paciente no Soft em 15 dias — provável troca de senha ou de código: agrupado e marcado, para aceitar ou não.'
            : d.unico ? '#a35b00">⚠️ Único evento deste paciente em 15 dias, mas o original já está quitado com outro valor — confira antes, para não receber em dobro.'
            : '#a35b00">⚠️ ' + d.cands.length + ' eventos deste paciente em 15 dias — escolha qual é o original.') + '</div>' +
          '<div style="margin:4px 0 0 26px;font-size:.78rem;display:flex;flex-wrap:wrap;gap:4px 14px">' +
            '<label style="display:flex;gap:6px;align-items:center"><input type="radio" name="dup-modo-' + i + '" data-dup-modo="' + i + '" value="somar"' + (d.modo === 'somar' ? ' checked' : '') + '> 🔗 Juntar — somar o pagamento ao original</label>' +
            '<label style="display:flex;gap:6px;align-items:center"><input type="radio" name="dup-modo-' + i + '" data-dup-modo="' + i + '" value="cancelar"' + (d.modo === 'cancelar' ? ' checked' : '') + '> 🗑️ Cancelar o duplicado — não somar (o original já recebeu)</label>' +
          '</div>' +
          '<div style="margin:4px 0 0 26px;font-size:.8rem">' + d.cands.map((c, k) => {
            const o = c.fin;
            return '<label style="display:flex;gap:8px;align-items:flex-start;padding:3px 0"><input type="radio" name="dup-orig-' + i + '" data-dup-orig="' + i + '" value="' + E(o._id) + '"' + (k === 0 ? ' checked' : '') + ' style="margin-top:3px">' +
              '<span><b>' + (c.repeticao ? 'Lançado antes pelo extrato:' : 'No Soft:') + '</b> ' + E(o.paciente || '') + ' · ' + E(utils.formatarData(String(o.data_proc || '').slice(0, 10)) || 'sem data') +
              (c.dias != null ? ' (' + (c.dias === 0 ? 'mesmo dia' : c.dias + ' dia(s) de diferença') + ')' : '') + ' · ' + E(o.convenio || '') + ' · ' + E(o.hospital || 'sem hospital') +
              '<br>' + E(o.cbhpm_codigo || '') + ' ' + desc(o) + ' · previsto R$ ' + F(o.valor_previsto) + ' · recebido R$ ' + F(o.valor_recebido) + ' · <i>' + E(o.status || 'pendente') + '</i>' +
              (o.anestesista ? ' · ' + E(o.anestesista) : '') + '</span></label>' +
              (c.repeticao ? '' : '<label style="display:flex;gap:6px;align-items:center;margin:0 0 4px 22px;font-size:.74rem;color:#174a7c"><input type="checkbox" data-dup-junto="' + i + '" value="' + E(o._id) + '"' +
                ((d.juntos || []).includes(o._id) ? ' checked' : '') + '> ➕ juntar também este (mesmo ato) — fica cancelado com "juntado em"' +
                (Number(o.valor_recebido) > 0.005 ? '; o recebido dele (R$ ' + F(o.valor_recebido) + ') passa para o original' : ', sem valor') + '</label>');
          }).join('') + '</div></div>';
      }).join('') + '</div><div id="dup-progresso" style="font-weight:600;margin-top:6px"></div>';
    modal.open('🧹 Duplicados do extrato', corpo,
      '<button type="button" class="btn" onclick="modal.close()">Cancelar</button>' +
      '<button type="button" class="btn btn-primary" id="dup-confirmar" onclick="extratoConc.juntarDuplicados()">🔗 Juntar marcados</button>');
  },
  /* AUDITORIA DE UM LANÇAMENTO, no Detalhamento para faturamento: de onde
     veio cada pagamento, ou que nenhum extrato pagou — e os prováveis
     duplicados do mesmo paciente. Só leitura. */
  auditoriaHTML(id) {
    const E = utils.escapeHTML, F = extratoConc._fmt;
    const f = store.getById('financeiro', id);
    if (!f) return '';
    const cs = (f._conciliacoes || []).filter(Boolean);
    let h = '<h3 style="font-size:.9rem;margin:16px 0 6px">Conciliação</h3><div class="fin-auditoria" style="font-size:.8rem;line-height:1.45">';
    if (extratoConc._doExtrato(f)) h += '<div style="color:#7a4b12">Este lançamento foi <b>criado pela conciliação do extrato</b> (a linha não casou com nenhum lançamento na hora).</div>';
    if (f._juntadoEm) h += '<div style="color:#7a4b12">Juntado / cancelado em favor do lançamento ' + E(f._juntadoEm) + '.</div>';
    h += cs.length
      ? '<ul style="margin:4px 0;padding-left:18px">' + cs.map(c => '<li>' + E(c.fonte || '') + (c.competencia ? ' · competência ' + E(c.competencia) : '') +
          ' · pago <b>R$ ' + F(c.valor) + '</b>' + (Number(c.glosa) > 0 ? ' · glosa R$ ' + F(c.glosa) : '') +
          (c.data ? ' · recebido em ' + E(utils.formatarData(String(c.data).slice(0, 10))) : '') + (c.duplicadoDe ? ' · (de um duplicado cancelado, não somado)' : '') +
          (c.arquivo ? ' · <span style="color:var(--text-mute)">' + E(c.arquivo) + '</span>' : '') + '</li>').join('') + '</ul>'
      : '<div style="color:#b3261e">Nenhum extrato aplicou pagamento neste lançamento.</div>';
    let ds = [];
    try { ds = extratoConc.duplicados().filter(d => d.ext._id === id || d.cands.some(c => c.fin._id === id)); } catch (e) {}
    if (ds.length) {
      h += '<div style="margin-top:6px;padding:6px 8px;border-radius:6px;background:#fff4e5;color:#7a4b12"><b>Prováveis duplicados do mesmo paciente:</b><ul style="margin:4px 0;padding-left:18px">' +
        ds.map(d => { const o = d.ext._id === id ? d.cands[0].fin : d.ext;
          return '<li>' + E(utils.formatarData(String(o.data_proc || '').slice(0, 10)) || 'sem data') + ' · ' + E(String(o.procedimento || '').slice(0, 50) || '(sem procedimento)') +
            ' · recebido R$ ' + F(o.valor_recebido) + (extratoConc._doExtrato(o) ? ' · criado pelo extrato' : '') + '</li>'; }).join('') +
        '</ul>Resolva em Financeiro ☰ → 🧹 Duplicados do extrato.</div>';
    }
    return h + '</div>';
  },
  marcarDuplicados(v) { document.querySelectorAll('[data-dup]').forEach(c => { c.checked = !!v; }); },
  /* o pagamento do criado pelo extrato passa para o original */
  _juntarDup(o, x, modo) {
    const r2 = v => Math.round(v * 100) / 100;
    if (modo === 'cancelar') {
      /* NÃO SOMA: o original já recebeu. Leva só as impressões da
         conciliação (o mesmo extrato conciliado de novo é reconhecido) e
         a guia, se faltar. */
      o._conciliacoes = (o._conciliacoes || []).concat((x._conciliacoes || []).map(c => Object.assign({}, c, { valor: 0, glosa: 0, duplicadoDe: x._id })));
      if (!o.guia_operadora && x.guia_operadora) o.guia_operadora = x.guia_operadora;
      o.observacoes = [o.observacoes, '🗑️ Lançamento duplicado do extrato cancelado (' + x._id + ', R$ ' + extratoConc._fmt(x.valor_recebido) + ') — não somado: este já tinha o pagamento · ' +
        new Date().toLocaleString('pt-BR')].filter(Boolean).join(' · ');
      o._updatedAt = new Date().toISOString();
      return Object.assign({}, x, { status: 'cancelado', pago: false, _juntadoEm: o._id,
        observacoes: (x.observacoes ? x.observacoes + '\n' : '') + '🗑️ Duplicado cancelado sem somar: o pagamento já estava no lançamento ' + o._id + ' · ' + new Date().toLocaleString('pt-BR'),
        _updatedAt: new Date().toISOString() });
    }
    const recebido = r2((Number(o.valor_recebido) || 0) + (Number(x.valor_recebido) || 0));
    o.valor_recebido = recebido; o.valor_pago = recebido;
    if (Number(x.glosa) > 0) o.glosa = r2((Number(o.glosa) || 0) + Number(x.glosa));
    if (x.motivo_glosa) o.motivo_glosa = [o.motivo_glosa, x.motivo_glosa].filter(Boolean).join(' | ');
    ['data_recebimento', 'data_pagamento'].forEach(k => { if (x[k] && (!o[k] || String(x[k]) > String(o[k]))) o[k] = x[k]; });
    if (!String(o.data_proc || '').trim() && x.data_proc) o.data_proc = x.data_proc;
    if (!o.guia_operadora && x.guia_operadora) o.guia_operadora = x.guia_operadora;
    o._conciliacoes = (o._conciliacoes || []).concat(x._conciliacoes || []);
    const prev = Number(o.valor_previsto) || 0;
    o.status = (!prev || recebido >= prev - 0.05) ? 'recebido' : (recebido <= 0.005 && (Number(o.glosa) || 0) > 0.005 ? 'glosado' : 'parcial');
    try { o.pago = financeiro.ehQuitado(o.status); } catch (e) { o.pago = o.status === 'recebido'; }
    const cods = (Array.isArray(x.codigos) ? x.codigos.map(c => c && c.codigo) : [x.cbhpm_codigo]).filter(Boolean);
    o.observacoes = [o.observacoes, '🔗 Pagamento do extrato juntado de um lançamento duplicado (' + x._id + ')' + (cods.length ? ', código(s) do extrato ' + cods.join(', ') : '') +
      ': R$ ' + extratoConc._fmt(x.valor_recebido) + ' em ' + new Date().toLocaleString('pt-BR')].filter(Boolean).join(' · ');
    o._updatedAt = new Date().toISOString();
    return Object.assign({}, x, { status: 'cancelado', pago: false, _juntadoEm: o._id,
      observacoes: (x.observacoes ? x.observacoes + '\n' : '') + '🔗 Duplicado: pagamento juntado no lançamento original ' + o._id + ' em ' + new Date().toLocaleString('pt-BR'),
      _updatedAt: new Date().toISOString() });
  },
  /* outro lançamento do Soft do MESMO ATO: fica cancelado com "juntado em";
     se tinha algo recebido, o valor passa para o original */
  _juntarAto(o, e) {
    const r2 = v => Math.round(v * 100) / 100;
    const rec = Number(e.valor_recebido) || 0;
    if (rec > 0.005) {
      const recebido = r2((Number(o.valor_recebido) || 0) + rec);
      o.valor_recebido = recebido; o.valor_pago = recebido;
      const prev = Number(o.valor_previsto) || 0;
      o.status = (!prev || recebido >= prev - 0.05) ? 'recebido' : 'parcial';
      try { o.pago = financeiro.ehQuitado(o.status); } catch (er) { o.pago = o.status === 'recebido'; }
      ['data_recebimento', 'data_pagamento'].forEach(k => { if (e[k] && (!o[k] || String(e[k]) > String(o[k]))) o[k] = e[k]; });
    }
    if (Number(e.glosa) > 0) o.glosa = r2((Number(o.glosa) || 0) + Number(e.glosa));
    o._conciliacoes = (o._conciliacoes || []).concat(e._conciliacoes || []);
    ['hospital', 'anestesista', 'guia_operadora', 'carteirinha', 'cirurgiao'].forEach(k => { if (!String(o[k] || '').trim() && e[k]) o[k] = e[k]; });
    o.observacoes = [o.observacoes, '🧩 Lançamento do mesmo ato juntado (' + e._id + (rec > 0.005 ? ', recebido R$ ' + extratoConc._fmt(rec) + ' somado' : ', sem valor') + ') em ' +
      new Date().toLocaleString('pt-BR')].filter(Boolean).join(' · ');
    o._updatedAt = new Date().toISOString();
    return Object.assign({}, e, { status: 'cancelado', pago: false, _juntadoEm: o._id,
      observacoes: (e.observacoes ? e.observacoes + '\n' : '') + '🧩 Mesmo ato: juntado no lançamento ' + o._id + ' em ' + new Date().toLocaleString('pt-BR'),
      _updatedAt: new Date().toISOString() });
  },
  _juntandoDup: false,
  async juntarDuplicados() {
    if (extratoConc._juntandoDup) return 0;
    const sel = Array.from(document.querySelectorAll('[data-dup]')).filter(c => c.checked).map(c => +c.getAttribute('data-dup'));
    if (!sel.length) { toast('Nenhum duplicado marcado', 'warn'); return 0; }
    extratoConc._juntandoDup = true;
    const btn = document.getElementById('dup-confirmar'); if (btn) btn.disabled = true;
    const prog = m => { const el = document.getElementById('dup-progresso'); if (el) el.textContent = m; };
    let n = 0;
    try {
      for (const i of sel) {
        const d = extratoConc._dups[i]; if (!d) continue;
        const r = document.querySelector('[data-dup-orig="' + i + '"]:checked');
        const x = store.getById('financeiro', d.ext._id), o = r && store.getById('financeiro', r.value);
        if (!x || !o || x.status === 'cancelado' || x._juntadoEm || o.status === 'cancelado') continue;
        const m = document.querySelector('[data-dup-modo="' + i + '"]:checked');
        const cx = extratoConc._juntarDup(o, x, m ? m.value : d.modo);
        /* os outros lançamentos do mesmo ato marcados para juntar também */
        const extras = Array.from(document.querySelectorAll('[data-dup-junto="' + i + '"]:checked')).map(c => c.value)
          .filter(id => id && id !== o._id && id !== x._id).map(id => store.getById('financeiro', id))
          .filter(e => e && e.status !== 'cancelado' && !e._juntadoEm);
        const cextras = extras.map(e => extratoConc._juntarAto(o, e));
        const so = store.save('financeiro', o);
        try { await store.aguardarNuvem(so || o); } catch (e) {}
        const sx = store.save('financeiro', cx);
        try { await store.aguardarNuvem(sx || cx); } catch (e) {}
        for (const ce of cextras) {
          const se = store.save('financeiro', ce);
          try { await store.aguardarNuvem(se || ce); } catch (e) {}
        }
        n++;
        prog('Juntando: ' + n + ' de ' + sel.length + '…');
      }
    } finally { extratoConc._juntandoDup = false; }
    prog('✅ ' + n + ' duplicado(s) juntado(s).');
    try { toast('🔗 ' + n + ' duplicado(s) do extrato juntado(s) no lançamento original', 'success'); } catch (e) {}
    try { financeiro.render(); } catch (e) {}
    setTimeout(() => { try { modal.close(); } catch (e) {} }, 900);
    return n;
  }
};
window.extratoConc = extratoConc;

/* ==========================================================================
   ⚖️ DIVERGÊNCIAS DA FATURA — o que o plano pagou diferente do cobrado.
   Quatro tipos, calculados a partir dos lançamentos e do que os extratos já
   aplicaram (nada é lido de fora):
     • glosa — o extrato trouxe o procedimento e nada (ou só parte, com glosa)
       foi pago;
     • sem extrato — lançamento de convênio que nenhum extrato trouxe depois do
       prazo do plano (escolhido na hora: cada plano tem o seu);
     • valor a menor, majoração (urgência / horário) e acomodação — o pago bate
       com o cobrado sem o adicional;
     • código — o extrato pagou outro código, ou deixou de pagar um.
   ACOMODAÇÃO vem do CADASTRO do paciente, e só vale se a caixa apartamento ou
   enfermaria estiver marcada. Sem marca, a análise fica COM RESSALVA: não
   entra na cobrança sozinha.
   Cada divergência recebe Aceitar / Não aceitar; a decisão fica no próprio
   lançamento (`_divergencias`), então janeiro, julho e o último mês saem
   juntos no relatório de cobrança. Quando um extrato seguinte paga o que
   faltava, a divergência deixa de existir sozinha.
   Só o PRAZO por plano fica no aparelho — configuração, sem dado de paciente.
   ========================================================================== */
const divFatura = {
  KEY_PRAZOS: 'soft_div_prazos_v1',
  PRAZO_PADRAO: 60,
  TIPOS: {
    glosa: '🚫 Glosa',
    sem_extrato: '❓ Não apareceu no extrato',
    valor: '💲 Valor a menor',
    majoracao: '⏰ Majoração não paga',
    acomodacao: '🛏️ Acomodação',
    codigo: '🔢 Código divergente'
  },
  _r2(v) { return Math.round((Number(v) || 0) * 100) / 100; },
  _n(v) { const k = parseFloat(v); return Number.isFinite(k) ? k : 0; },
  _plano(x) {
    try { return financeiro.rel._plano(x) || '(sem plano)'; } catch (e) { return String(x.convenio || x.plano || '').trim() || '(sem plano)'; }
  },
  _prazos() {
    try { const v = JSON.parse(localStorage.getItem(divFatura.KEY_PRAZOS) || '{}'); return v && typeof v === 'object' ? v : {}; } catch (e) { return {}; }
  },
  prazo(plano) {
    const p = divFatura._prazos();
    const v = Number(p[plano]) || Number(p['*']) || divFatura.PRAZO_PADRAO;
    return Math.max(1, Math.min(720, Math.round(v)));
  },
  definirPrazo(plano, dias) {
    const d = Math.round(Number(dias));
    if (!(d >= 1 && d <= 720)) return;
    const p = divFatura._prazos();
    p[plano || '*'] = d;
    try { localStorage.setItem(divFatura.KEY_PRAZOS, JSON.stringify(p)); } catch (e) {}
  },
  /* 'apartamento' | 'enfermaria' | '' — SÓ pelas caixas do cadastro */
  _cachePac: null,
  /* índice do cadastro, montado uma vez por varredura (são milhares de lançamentos) */
  _indicePac() {
    if (divFatura._cachePac) return divFatura._cachePac;
    const porId = new Map(), porNome = new Map();
    (store.list('pacientes') || []).forEach(p => {
      if (!p) return;
      if (p._id) porId.set(p._id, p);
      if (p._patientRef) porId.set(p._patientRef, p);
      let k = ''; try { k = linker._normNome(p.nome || ''); } catch (e) {}
      if (k) { if (!porNome.has(k)) porNome.set(k, []); porNome.get(k).push(p); }
    });
    return { porId, porNome };
  },
  _acomCadastro(x) {
    const ix = divFatura._indicePac();
    const ref = x._patientRef || x._paciente_id || '';
    let pac = ref ? ix.porId.get(ref) || null : null;
    if (!pac) {
      let k = ''; try { k = linker._normNome(x.paciente || ''); } catch (e) {}
      const cs = k ? ix.porNome.get(k) || [] : [];
      if (cs.length === 1) pac = cs[0];
    }
    if (!pac) return { acom: '', cadastro: false };
    const marcado = v => v === true || v === '1' || v === 1 || v === 'true';
    return { acom: marcado(pac.apartamento) ? 'apartamento' : marcado(pac.enfermaria) ? 'enfermaria' : '', cadastro: true };
  },
  _particular(x) { return /particular/i.test(String(x.tipo_pagamento || '') + ' ' + String(x.convenio || '')); },
  _conciliado(x) { return (Array.isArray(x._conciliacoes) && x._conciliacoes.length > 0) || !!x._conciliacaoUnimed; },
  _codigosCobrados(x) {
    const cs = Array.isArray(x.codigos) && x.codigos.length ? x.codigos.map(c => c && c.codigo) : [x.cbhpm_codigo];
    return Array.from(new Set(cs.map(c => String(c || '').replace(/\D/g, '')).filter(c => c.length >= 6)));
  },
  _codigosPagos(x) {
    const out = new Set();
    let temImpressao = false;
    (x._conciliacoes || []).forEach(c => {
      if (!c || !Array.isArray(c.linhas)) return;
      c.linhas.forEach(fp => { const cod = String(fp || '').split('|')[2] || ''; if (cod.length >= 6) { out.add(cod); temImpressao = true; } });
    });
    return temImpressao ? Array.from(out) : null;
  },
  _competencia(x) {
    const cs = (x._conciliacoes || []).map(c => c && c.competencia).filter(Boolean);
    if (cs.length) return String(cs[cs.length - 1]);
    const d = String(x.data_proc || '').slice(0, 7);
    return /^\d{4}-\d{2}$/.test(d) ? d.slice(5, 7) + '/' + d.slice(0, 4) : '';
  },
  /* chave ordenável da competência ("07/2026" → "2026-07") */
  _compOrd(c) { const m = /^(\d{2})\/(\d{4})$/.exec(c || ''); return m ? m[2] + '-' + m[1] : String(c || ''); },
  _diasDesde(iso) {
    const s = String(iso || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
    return Math.floor((Date.now() - new Date(s + 'T12:00:00').getTime()) / 86400000);
  },
  /* AS DIVERGÊNCIAS DE UM LANÇAMENTO */
  doLancamento(x, opts) {
    const D = divFatura, r2 = D._r2, n = D._n;
    if (!x || x.status === 'cancelado' || x.status === 'cortesia' || x._juntadoEm || D._particular(x)) return [];
    if (!String(x.convenio || x.plano || '').trim()) return [];
    const plano = D._plano(x);
    const prazo = (opts && opts.prazos && opts.prazos[plano]) || D.prazo(plano);
    const prev = n(x.valor_previsto);
    let rec = n(x.valor_recebido); if (!(rec > 0)) rec = n(x.valor_pago);
    const base = { fid: x._id, plano, paciente: x.paciente || '', carteirinha: x.carteirinha || '', guia: [x.senha, x.guia_operadora].filter(Boolean).join(' / '),
      data: String(x.data_proc || '').slice(0, 10), codigos: D._codigosCobrados(x), competencia: D._competencia(x), procedimento: String(x.procedimento || x.cbhpm_descricao || '') };
    const out = [];
    const decs = x._divergencias && typeof x._divergencias === 'object' ? x._divergencias : {};
    const mk = (tipo, o) => { const dec = decs[tipo] && typeof decs[tipo] === 'object' ? decs[tipo] : null;
      out.push(Object.assign({ id: x._id + '|' + tipo, tipo, ressalva: '', decisao: dec ? dec.d || '' : '', cobradoEm: dec && Array.isArray(dec.cobrado) ? dec.cobrado : [] }, base, o)); };
    if (!D._conciliado(x)) {
      if (rec > 0.005) return [];
      const dias = D._diasDesde(x.data_proc);
      if (dias == null || dias < prazo) return [];
      mk('sem_extrato', { esperado: prev, pago: 0, diferenca: prev,
        motivo: 'Nenhum extrato trouxe este atendimento em ' + dias + ' dias (prazo do plano: ' + prazo + ' dias)' + (prev > 0.005 ? '' : ' · sem valor previsto: falta o código cobrado') });
      return out;
    }
    /* fatores, na ordem do recálculo: Σ códigos × acomodação × horário × (1 + urgência) */
    const fA = n(x.fator_acomodacao) || (x.acomodacao === 'apartamento' ? 2 : 1);
    const fM = n(x.fator_majoracao) || 1;
    const fU = x.urgencia ? 1 + (n(x.perc_urgencia) || 0) / 100 : 1;
    const soma = Math.max(1, fA) * Math.max(1, fM) * fU;
    const semFatores = prev / soma;
    const cad = D._acomCadastro(x);
    let fAexp = Math.max(1, fA), ressalvaAcom = '';
    if (cad.acom === 'apartamento') fAexp = fA > 1 ? fA : 2;
    else if (cad.acom === 'enfermaria') fAexp = 1;
    else if (fA > 1) ressalvaAcom = cad.cadastro ? 'Acomodação não marcada no cadastro do paciente: o lançamento foi cobrado como apartamento, mas não dá para afirmar a divergência — confira antes de cobrar.'
      : 'Paciente sem cadastro: o lançamento foi cobrado como apartamento, mas não dá para afirmar a divergência — confira antes de cobrar.';
    const esperado = r2(semFatores * fAexp * Math.max(1, fM) * fU);
    const tol = Math.max(0.5, esperado * 0.01);
    const perto = (v, alvo) => Math.abs(v - alvo) <= Math.max(0.5, alvo * 0.03);
    const glosaAberta = r2(n(x.glosa) - n(x.glosa_recuperada));
    const motivoGlosa = String(x.motivo_glosa || '').trim();
    /* código: o extrato pagou outro código, ou deixou de pagar um */
    const cobrados = base.codigos, pagos = D._codigosPagos(x);
    if (pagos && cobrados.length) {
      const faltam = cobrados.filter(c => pagos.indexOf(c) < 0), extras = pagos.filter(c => cobrados.indexOf(c) < 0);
      if (faltam.length) mk('codigo', { esperado: null, pago: null, diferenca: null,
        motivo: 'Cobrado ' + cobrados.join(', ') + ' · o extrato pagou ' + (pagos.length ? pagos.join(', ') : 'nenhum código') +
          ' · sem pagamento: ' + faltam.join(', ') + (extras.length ? ' (veio no lugar: ' + extras.join(', ') + ')' : '') });
    }
    if (rec <= 0.005) {
      if (esperado > 0.005 || glosaAberta > 0.005) mk('glosa', { esperado, pago: 0, diferenca: esperado || glosaAberta,
        motivo: 'O extrato trouxe o atendimento com valor final R$ 0,00' + (motivoGlosa ? ' · motivo: ' + motivoGlosa : '') });
      return out;
    }
    if (rec >= esperado - tol) return out;
    const falta = r2(esperado - rec);
    const semAcom = semFatores * Math.max(1, fM) * fU, semMaj = semFatores * fAexp;
    const temAcom = fAexp > 1, temMaj = fM > 1 || fU > 1;
    const acomDif = (v, extra) => mk('acomodacao', { esperado, pago: rec, diferenca: r2(v), ressalva: ressalvaAcom,
      motivo: (ressalvaAcom ? 'Cobrado como apartamento' : 'Cadastro: apartamento') + ' · o plano pagou como enfermaria (sem o fator ×' + fAexp + ')' + (extra || '') });
    if (temAcom && temMaj && perto(rec, semFatores)) {
      acomDif(semFatores * (fAexp - 1));
      mk('majoracao', { esperado, pago: rec, diferenca: r2(esperado - semFatores * fAexp), motivo: 'Majoração (' + D._rotuloMaj(fM, fU) + ') não paga' });
    } else if (temAcom && perto(rec, semAcom)) acomDif(falta);
    else if (temMaj && perto(rec, semMaj)) mk('majoracao', { esperado, pago: rec, diferenca: falta, motivo: 'Majoração (' + D._rotuloMaj(fM, fU) + ') não paga' });
    else if (glosaAberta > 0.005) mk('glosa', { esperado, pago: rec, diferenca: falta, motivo: 'Glosa parcial de R$ ' + extratoConc._fmt(glosaAberta) + (motivoGlosa ? ' · motivo: ' + motivoGlosa : '') });
    else mk('valor', { esperado, pago: rec, diferenca: falta, motivo: 'O plano pagou R$ ' + extratoConc._fmt(rec) + ' de R$ ' + extratoConc._fmt(esperado) + ' esperados' });
    return out;
  },
  _rotuloMaj(fM, fU) {
    return [fM > 1 ? 'horário ×' + fM : '', fU > 1 ? 'urgência +' + Math.round((fU - 1) * 100) + '%' : ''].filter(Boolean).join(', ');
  },
  todas() {
    const out = [];
    divFatura._cachePac = null;
    divFatura._cachePac = divFatura._indicePac();
    try { (store.list('financeiro') || []).forEach(x => { try { divFatura.doLancamento(x).forEach(d => out.push(d)); } catch (e) {} }); }
    finally { divFatura._cachePac = null; }
    return out.sort((a, b) => a.plano.localeCompare(b.plano) || divFatura._compOrd(a.competencia).localeCompare(divFatura._compOrd(b.competencia)) ||
      a.paciente.localeCompare(b.paciente) || a.data.localeCompare(b.data));
  },
  _lista: [],
  _filtro() {
    const v = id => (document.getElementById(id) || {}).value || '';
    return { plano: v('div-plano'), tipo: v('div-tipo'), situacao: v('div-situacao') || 'pendentes' };
  },
  abrir() {
    const todas = divFatura.todas();
    const planos = Array.from(new Set(todas.map(d => d.plano))).sort((a, b) => a.localeCompare(b));
    const E = utils.escapeHTML;
    const corpo =
      '<p style="font-size:.84rem;margin:0 0 8px">O que o plano pagou diferente do cobrado — glosa, atendimento que não veio no extrato, valor a menor, majoração, acomodação e código. ' +
      'Para cada um: <b>✓ Aceitar</b> (fica como o plano pagou) ou <b>✗ Não aceitar</b> (vai para o relatório de cobrança). A decisão fica guardada mês a mês, até o plano pagar.</p>' +
      '<div style="display:flex;flex-wrap:wrap;gap:8px;align-items:flex-end;margin:0 0 8px;font-size:.8rem">' +
        '<label>Plano<br><select id="div-plano" onchange="divFatura.aoTrocarPlano()"><option value="">Todos</option>' + planos.map(p => '<option value="' + E(p) + '">' + E(p) + '</option>').join('') + '</select></label>' +
        '<label>Tipo<br><select id="div-tipo" onchange="divFatura.render()"><option value="">Todos</option>' + Object.keys(divFatura.TIPOS).map(k => '<option value="' + k + '">' + E(divFatura.TIPOS[k]) + '</option>').join('') + '</select></label>' +
        '<label>Situação<br><select id="div-situacao" onchange="divFatura.render()"><option value="pendentes">A decidir</option><option value="nao_aceita">Não aceitas (a cobrar)</option><option value="aceita">Aceitas</option><option value="todas">Todas</option></select></label>' +
        '<label title="Depois de quantos dias do procedimento, sem nenhum extrato, vira divergência. Cada plano guarda o seu.">Sem extrato após<br><input type="number" id="div-prazo" min="1" max="720" style="width:70px" value="' + divFatura.prazo('') + '" onchange="divFatura.aoTrocarPrazo()"> dias</label>' +
      '</div>' +
      '<div id="div-prazo-nota" style="font-size:.74rem;color:var(--text-mute);margin:-4px 0 6px"></div>' +
      '<div id="div-lista" style="max-height:54vh;overflow:auto;border:1px solid var(--border);border-radius:8px"></div>' +
      '<div id="div-progresso" style="font-weight:600;margin-top:6px"></div>';
    modal.open('⚖️ Divergências da fatura', corpo,
      '<button type="button" class="btn" onclick="modal.close()">Fechar</button>' +
      '<button type="button" class="btn" onclick="divFatura.relatorio()">📄 Relatório de cobrança</button>' +
      '<button type="button" class="btn btn-primary" id="div-salvar" onclick="divFatura.salvar()">💾 Salvar decisões</button>');
    divFatura.aoTrocarPlano();
  },
  aoTrocarPlano() {
    const f = divFatura._filtro();
    const el = document.getElementById('div-prazo');
    if (el) el.value = divFatura.prazo(f.plano || '*');
    const nota = document.getElementById('div-prazo-nota');
    if (nota) nota.textContent = f.plano ? 'Prazo de ' + f.plano + ': fica lembrado para a próxima vez.'
      : 'Com "Todos", o prazo vale para os planos que ainda não têm um prazo próprio — filtre por plano para definir o dele.';
    divFatura.render();
  },
  aoTrocarPrazo() {
    const f = divFatura._filtro();
    const el = document.getElementById('div-prazo');
    divFatura.definirPrazo(f.plano || '*', el && el.value);
    divFatura.render();
  },
  render() {
    const E = utils.escapeHTML, F = extratoConc._fmt, f = divFatura._filtro();
    const lista = divFatura.todas().filter(d => (!f.plano || d.plano === f.plano) && (!f.tipo || d.tipo === f.tipo) &&
      (f.situacao === 'todas' || (f.situacao === 'pendentes' ? !d.decisao : d.decisao === f.situacao)));
    divFatura._lista = lista;
    const el = document.getElementById('div-lista');
    if (!el) return lista;
    if (!lista.length) { el.innerHTML = '<p style="padding:10px;margin:0;font-size:.84rem">Nenhuma divergência nesta seleção.</p>'; return lista; }
    const item = (d, i) => {
      const v = x => x == null ? '—' : 'R$ ' + F(x);
      return '<div class="div-item" data-div-id="' + E(d.id) + '" style="padding:8px;border-top:1px solid var(--border)' + (d.ressalva ? ';background:rgba(245,158,11,.08)' : '') + '">' +
        '<div style="font-size:.82rem;line-height:1.4"><b>' + E(divFatura.TIPOS[d.tipo] || d.tipo) + '</b> · ' + E(d.paciente) + ' · ' + E(utils.formatarData(d.data) || 'sem data') + ' · ' + E(d.plano) +
          (d.competencia ? ' · competência ' + E(d.competencia) : '') +
          '<br><span style="color:var(--text-soft)">' + E(d.codigos.join(', ') || 'sem código') + ' ' + E(d.procedimento.slice(0, 60)) + (d.guia ? ' · guia/senha ' + E(d.guia) : '') + '</span>' +
          '<br>' + E(d.motivo) +
          (d.diferenca != null ? '<br>Cobrado <b>' + v(d.esperado) + '</b> · pago <b>' + v(d.pago) + '</b> · diferença <b style="color:#b3261e">' + (Number(d.diferenca) > 0.005 ? '−' : '') + v(d.diferenca) + '</b>' : '') +
          (d.ressalva ? '<div style="color:#a35b00;font-weight:600">⚠️ Com ressalva: ' + E(d.ressalva) + '</div>' : '') +
          (d.cobradoEm.length ? '<div style="color:#1c64a9">📨 Cobrado em ' + d.cobradoEm.map(c => E(utils.formatarData(String(c).slice(0, 10)))).join(', ') + '</div>' : '') +
        '</div>' +
        '<div style="display:flex;flex-wrap:wrap;gap:4px 14px;margin-top:4px;font-size:.8rem">' +
          '<label style="display:flex;gap:5px;align-items:center"><input type="radio" name="div-dec-' + i + '" data-div-dec="' + i + '" value=""' + (!d.decisao ? ' checked' : '') + '> ⏳ Decidir depois</label>' +
          '<label style="display:flex;gap:5px;align-items:center"><input type="radio" name="div-dec-' + i + '" data-div-dec="' + i + '" value="aceita"' + (d.decisao === 'aceita' ? ' checked' : '') + '> ✓ Aceitar</label>' +
          '<label style="display:flex;gap:5px;align-items:center"><input type="radio" name="div-dec-' + i + '" data-div-dec="' + i + '" value="nao_aceita"' + (d.decisao === 'nao_aceita' ? ' checked' : '') + '> ✗ Não aceitar (cobrar)</label>' +
        '</div></div>';
    };
    const conf = [], ress = [];
    lista.forEach((d, i) => (d.ressalva ? ress : conf).push(item(d, i)));
    const tot = lista.reduce((t, d) => t + (Number(d.diferenca) || 0), 0);
    el.innerHTML = '<div style="padding:6px 8px;font-size:.8rem;font-weight:600">' + lista.length + ' divergência(s) · diferença total R$ ' + F(tot) + '</div>' +
      conf.join('') +
      (ress.length ? '<div style="padding:8px;border-top:2px solid #f59e0b;font-size:.8rem;font-weight:700;color:#a35b00">⚠️ Com ressalva — ' + ress.length +
        ' (acomodação sem marca no cadastro: marque apartamento ou enfermaria no cadastro do paciente para a análise ficar segura)</div>' + ress.join('') : '');
    return lista;
  },
  _salvando: false,
  async salvar(silencioso) {
    if (divFatura._salvando) return 0;
    divFatura._salvando = true;
    const btn = document.getElementById('div-salvar'); if (btn) btn.disabled = true;
    let n = 0;
    try {
      const porLanc = new Map();
      document.querySelectorAll('[data-div-dec]:checked').forEach(r => {
        const d = divFatura._lista[Number(r.getAttribute('data-div-dec'))];
        if (!d || (d.decisao || '') === r.value) return;
        if (!porLanc.has(d.fid)) porLanc.set(d.fid, []);
        porLanc.get(d.fid).push({ d, valor: r.value });
      });
      for (const [fid, mud] of porLanc) {
        const f = store.getById('financeiro', fid); if (!f) continue;
        const divs = Object.assign({}, f._divergencias || {});
        mud.forEach(({ d, valor }) => {
          if (!valor) { delete divs[d.tipo]; return; }
          const ant = divs[d.tipo] && typeof divs[d.tipo] === 'object' ? divs[d.tipo] : {};
          divs[d.tipo] = { d: valor, em: new Date().toISOString(), diferenca: d.diferenca, cobrado: Array.isArray(ant.cobrado) ? ant.cobrado : [] };
          n++;
        });
        f._divergencias = divs;
        f._updatedAt = new Date().toISOString();
        const s = store.save('financeiro', f);
        try { await store.aguardarNuvem(s || f); } catch (e) {}
      }
    } finally { divFatura._salvando = false; if (btn) btn.disabled = false; }
    if (!silencioso) { try { toast('⚖️ ' + n + ' decisão(ões) guardada(s)', 'success'); } catch (e) {} }
    divFatura.render();
    return n;
  },
  /* RELATÓRIO DE COBRANÇA: as não aceitas, de todos os meses, por plano */
  aCobrar(plano) {
    return divFatura.todas().filter(d => d.decisao === 'nao_aceita' && (!plano || d.plano === plano));
  },
  async relatorio() {
    await divFatura.salvar(true);
    const f = divFatura._filtro();
    const itens = divFatura.aCobrar(f.plano);
    if (!itens.length) { toast('Nenhuma divergência marcada como "Não aceitar"' + (f.plano ? ' em ' + f.plano : '') + '.', 'warn'); return; }
    const planos = Array.from(new Set(itens.map(d => d.plano)));
    if (planos.length === 1) return divFatura.pdf(planos[0]);
    const E = utils.escapeHTML, F = extratoConc._fmt;
    modal.open('📄 Relatório de cobrança — escolha o plano',
      '<p style="font-size:.84rem;margin:0 0 8px">Um relatório por plano, com todas as divergências não aceitas de todos os meses.</p>' +
      planos.map(p => { const ds = itens.filter(d => d.plano === p), t = ds.reduce((s, d) => s + (Number(d.diferenca) || 0), 0);
        return `<button type="button" class="btn" style="display:block;width:100%;text-align:left;margin:0 0 6px" onclick="divFatura.pdf(${utils.jsArg(p)})">📄 <b>${E(p)}</b> — ${ds.length} item(ns) · R$ ${E(F(t))}</button>`; }).join(''),
      '<button type="button" class="btn" onclick="divFatura.abrir()">Voltar</button>');
  },
  async pdf(plano) {
    const J = (window.jspdf && window.jspdf.jsPDF) || window.jsPDF;
    if (!J) { toast('Biblioteca de PDF não carregada', 'error'); return null; }
    const itens = divFatura.aCobrar(plano);
    if (!itens.length) { toast('Nada a cobrar de ' + plano, 'warn'); return null; }
    const F = extratoConc._fmt;
    const doc = new J({ unit: 'mm', format: 'a4', orientation: 'landscape' });
    const W = 297, H = 210, M = 10, cw = W - M * 2;
    const cab = (typeof clinica !== 'undefined' && clinica) ? clinica : {};
    let y = 14;
    doc.setFont('helvetica', 'bold'); doc.setFontSize(12);
    doc.text(cab.nomeProfissional || 'Relatório de cobrança', M, y); y += 5;
    doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); doc.setTextColor(90);
    const reg = [];
    if (cab.especialidade) reg.push(cab.especialidade);
    try { if (cab.crm) reg.push(utils.rotuloCrm(cab.crm)); } catch (e) {}
    if (cab.rqe) reg.push('RQE ' + cab.rqe);
    if (reg.length) { doc.text(reg.join('   ·   '), M, y); y += 4; }
    doc.setTextColor(0); doc.setDrawColor(180); doc.line(M, y, W - M, y); y += 6;
    doc.setFont('helvetica', 'bold'); doc.setFontSize(11);
    doc.text('RELATÓRIO DE DIVERGÊNCIAS DE PAGAMENTO — ' + String(plano).toUpperCase(), W / 2, y, { align: 'center' }); y += 5;
    doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); doc.setTextColor(90);
    doc.text('Solicitação de revisão e pagamento dos itens abaixo · emitido em ' + new Date().toLocaleDateString('pt-BR'), W / 2, y, { align: 'center' }); y += 6;
    doc.setTextColor(0);
    const cols = [['Data', 17], ['Paciente', 42], ['Carteirinha', 30], ['Guia / senha', 26], ['Código', 22], ['Divergência', 78], ['Cobrado', 20, 1], ['Pago', 20, 1], ['A cobrar', 22, 1]];
    const soma = cols.reduce((s, c) => s + c[1], 0);
    let x0 = M;
    const cs = cols.map(c => { const w = cw * c[1] / soma; const o = { t: c[0], x: x0, w, dir: !!c[2] }; x0 += w; return o; });
    const FS = 7.2, LH = FS * 0.42;
    const cabecalho = () => {
      doc.setDrawColor(200); doc.line(M, y, W - M, y); y += 3.4;
      doc.setFont('helvetica', 'bold'); doc.setFontSize(FS);
      cs.forEach(c => c.dir ? doc.text(c.t, c.x + c.w - 0.6, y, { align: 'right' }) : doc.text(c.t, c.x + 0.3, y));
      y += 1.6; doc.line(M, y, W - M, y); y += 3.2; doc.setFont('helvetica', 'normal');
    };
    const linha = (vals, negrito) => {
      doc.setFont('helvetica', negrito ? 'bold' : 'normal'); doc.setFontSize(FS);
      const partes = cs.map((c, i) => doc.splitTextToSize(String(vals[i] == null ? '' : vals[i]), c.w - 1.2));
      const nl = Math.max(1, Math.max.apply(null, partes.map(p => p.length)));
      if (y + nl * LH > H - 14) { doc.addPage(); y = 14; cabecalho(); }
      cs.forEach((c, i) => partes[i].forEach((l, j) => c.dir ? doc.text(l, c.x + c.w - 0.6, y + j * LH, { align: 'right' }) : doc.text(l, c.x + 0.3, y + j * LH)));
      y += nl * LH + 1.4;
    };
    const din = v => v == null ? '—' : 'R$ ' + F(v);
    cabecalho();
    const porComp = new Map();
    itens.forEach(d => { const k = d.competencia || 'sem competência'; if (!porComp.has(k)) porComp.set(k, []); porComp.get(k).push(d); });
    let total = 0;
    Array.from(porComp.keys()).sort((a, b) => divFatura._compOrd(a).localeCompare(divFatura._compOrd(b))).forEach(k => {
      const ds = porComp.get(k);
      if (y + 10 > H - 14) { doc.addPage(); y = 14; cabecalho(); }
      doc.setFont('helvetica', 'bold'); doc.setFontSize(FS + 0.8); doc.setTextColor(40, 70, 110);
      doc.text('Competência ' + k + ' — ' + ds.length + ' item(ns)', M, y); doc.setTextColor(0); y += LH + 2;
      let sub = 0;
      ds.forEach(d => {
        sub += Number(d.diferenca) || 0;
        const tipo = (divFatura.TIPOS[d.tipo] || d.tipo).replace(/^[^A-Za-zÀ-ú]+/, '');
        linha([utils.formatarData(d.data) || '', d.paciente, d.carteirinha, d.guia, d.codigos.join(', '),
          tipo + ': ' + d.motivo + (d.ressalva ? ' (acomodação a confirmar)' : ''), din(d.esperado), din(d.pago), din(d.diferenca)]);
      });
      total += sub;
      linha(['', 'Subtotal ' + k, '', '', '', '', '', '', 'R$ ' + F(sub)], true);
      y += 1.5;
    });
    doc.setDrawColor(150); doc.line(M, y - 1.5, W - M, y - 1.5);
    linha(['', 'TOTAL A REVISAR', '', '', '', itens.length + ' item(ns)', '', '', 'R$ ' + F(total)], true);
    y += 6;
    if (y + 20 > H - 14) { doc.addPage(); y = 20; }
    doc.setFontSize(8.5); doc.setFont('helvetica', 'normal');
    doc.text('Observações: ________________________________________________________________________________________________', M, y); y += 12;
    doc.text('_______________________________________', M, y); y += 4;
    doc.text(cab.nomeProfissional || 'Responsável', M, y);
    const pags = doc.getNumberOfPages();
    for (let i = 1; i <= pags; i++) {
      doc.setPage(i); doc.setFont('helvetica', 'italic'); doc.setFontSize(6.8); doc.setTextColor(130);
      doc.text('Relatório de divergências — ' + plano, M, H - 7);
      doc.text('Página ' + i + ' de ' + pags, W - M, H - 7, { align: 'right' }); doc.setTextColor(0);
    }
    const hoje = new Date().toISOString().slice(0, 10);
    const nome = 'Cobranca_' + String(plano).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '') + '_' + hoje.split('-').reverse().join('-') + '.pdf';
    /* marca "cobrado em" — o que já foi enviado fica visível na lista */
    const porLanc = new Map();
    itens.forEach(d => { if (!porLanc.has(d.fid)) porLanc.set(d.fid, []); porLanc.get(d.fid).push(d.tipo); });
    for (const [fid, tipos] of porLanc) {
      const f = store.getById('financeiro', fid); if (!f || !f._divergencias) continue;
      const divs = Object.assign({}, f._divergencias);
      tipos.forEach(t => { const v = Object.assign({}, divs[t] || { d: 'nao_aceita' }); const c = Array.isArray(v.cobrado) ? v.cobrado.slice() : []; if (c.indexOf(hoje) < 0) c.push(hoje); v.cobrado = c; divs[t] = v; });
      f._divergencias = divs; f._updatedAt = new Date().toISOString();
      const s = store.save('financeiro', f);
      try { await store.aguardarNuvem(s || f); } catch (e) {}
    }
    divFatura._ultimoPDF = { nome, itens: itens.length };
    let compartilhado = false;
    try {
      const blob = doc.output('blob');
      const file = new File([blob], nome, { type: 'application/pdf' });
      const celular = (() => { try { return printPreview.emCelular(); } catch (e) { return false; } })();
      if (celular && navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file] }); compartilhado = true; }
    } catch (e) { if (e && e.name === 'AbortError') compartilhado = true; }
    if (!compartilhado) doc.save(nome);
    try { toast('📄 Relatório de cobrança de ' + plano + ': ' + itens.length + ' item(ns) — marcados como cobrados hoje', 'success'); } catch (e) {}
    return nome;
  },
  /* no Detalhamento para faturamento: as divergências deste lançamento */
  doLancamentoHTML(id) {
    const f = store.getById('financeiro', id);
    if (!f) return '';
    const ds = divFatura.doLancamento(f);
    if (!ds.length) return '';
    const E = utils.escapeHTML, F = extratoConc._fmt;
    const dec = t => { const v = f._divergencias && f._divergencias[t]; return v ? (v.d === 'aceita' ? 'aceita' : 'não aceita — a cobrar' + (Array.isArray(v.cobrado) && v.cobrado.length ? ', cobrada em ' + v.cobrado.map(c => utils.formatarData(c)).join(', ') : '')) : 'a decidir'; };
    return '<div style="margin-top:6px;padding:6px 8px;border-radius:6px;background:#fdecea;color:#7a1f17;font-size:.8rem"><b>⚖️ Divergências da fatura:</b><ul style="margin:4px 0;padding-left:18px">' +
      ds.map(d => '<li>' + E(divFatura.TIPOS[d.tipo]) + ' — ' + E(d.motivo) + (d.diferenca != null ? ' · diferença R$ ' + E(F(d.diferenca)) : '') + (d.ressalva ? ' · ⚠️ com ressalva' : '') + ' · <i>' + E(dec(d.tipo)) + '</i></li>').join('') +
      '</ul>Decida em Financeiro ☰ → ⚖️ Divergências da fatura.</div>';
  }
};
window.divFatura = divFatura;
