'use strict';

/* GASES, AGENTES E INFUSÕES NA GRADE DOS SINAIS VITAIS.
   Fluxos e concentrações mudam ao longo da anestesia: fluxo alto na indução e
   na extubação, baixo na manutenção; a bomba de propofol sobe e desce. Numa
   linha única de "Medicações" (início, fim, uma velocidade) isso não cabe.
   Aqui cada gás, agente e infusão vira uma LINHA da mesma grade dos vitais,
   nas MESMAS colunas de horário:
   - célula em branco = continua o valor anterior (aparece em cinza);
   - 0 ou ⏹ = parou naquele horário;
   - os totais (litros de gás, mL de halogenado, volume e dose de cada
     infusão) são somados trecho a trecho, valor × tempo até a mudança.
   Os dados vivem aqui, chaveados pelo horário da coluna, e são salvos na ficha
   em `fluxos_grade`. */
(function () {
  var GASES = [
    { k: 'o2',   label: 'O₂',            un: 'L/min', step: '0.1' },
    { k: 'ar',   label: 'Ar comprimido', un: 'L/min', step: '0.1' },
    { k: 'n2o',  label: 'N₂O',           un: 'L/min', step: '0.1' },
    { k: 'fio2', label: 'FiO₂',          un: '%',     step: '1' }
  ];
  /* CAM aos 40 anos (corrigida pela idade: Mapleson) e mL de vapor por mL de
     líquido a 20 °C — a mesma base da calculadora de consumo de halogenado */
  var AGENTES = {
    sevo: { nome: 'Sevoflurano', cam40: 2.05, vapor: 183 },
    iso:  { nome: 'Isoflurano',  cam40: 1.17, vapor: 195 },
    des:  { nome: 'Desflurano',  cam40: 6.6,  vapor: 210 }
  };
  var AG_LINHAS = [
    { k: 'vap', label: 'Vaporizador', un: '%', step: '0.1' },
    { k: 'fi',  label: 'Fi',          un: '%', step: '0.1' },
    { k: 'et',  label: 'Et',          un: '%', step: '0.1' }
  ];
  var UNIDADES = ['mL/h', 'gtt/min', 'µgtt/min', 'mcg/kg/min', 'mcg/kg/h', 'mg/kg/h', 'mg/kg/min',
    'mcg/min', 'mg/h', 'mg/min', 'UI/h', 'UI/min', 'TCI Ce µg/mL', 'TCI Cp µg/mL', 'TCI Ce ng/mL', 'TCI Cp ng/mL'];
  var CATEGORIAS = { cristaloide: 'Hidratação — cristaloide', coloide: 'Hidratação — coloide',
    hemocomponente: 'Hemocomponente', droga: 'Droga em infusão contínua' };
  var DROGAS = ['Propofol', 'Remifentanil', 'Sufentanil', 'Dexmedetomidina', 'Cetamina', 'Lidocaína',
    'Sulfato de magnésio', 'Noradrenalina', 'Adrenalina', 'Vasopressina', 'Dobutamina', 'Fenilefrina',
    'Nitroglicerina', 'Nitroprussiato', 'Esmolol', 'Insulina', 'Heparina', 'Ocitocina', 'Rocurônio', 'Cisatracúrio'];

  function novo() { return { agente: '', gases: { o2: {}, ar: {}, n2o: {}, fio2: {}, vap: {}, fi: {}, et: {} }, infusoes: [] }; }
  var estado = novo();
  var editando = null;

  function esc(s) { return String(s == null ? '' : s).replace(/[<>&"']/g, function (c) { return { '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function num(v) { if (v === '' || v == null) return NaN; return Number(String(v).replace(',', '.')); }
  function vazio(v) { return v == null || String(v).trim() === ''; }
  function fmt(n, dec) {
    if (!isFinite(n)) return '';
    var f = Math.pow(10, dec == null ? 1 : dec);
    return String(Math.round(n * f) / f).replace('.', ',');
  }
  function minutos(h) { var m = String(h || '').match(/^(\d{1,2}):(\d{2})/); return m ? (+m[1]) * 60 + (+m[2]) : null; }
  function jsArg(v) { return (typeof utils !== 'undefined' && utils.jsArg) ? utils.jsArg(v) : JSON.stringify(v); }

  /* ---------- tempo: horários da ficha em minutos contínuos (cruza a meia-noite) ---------- */
  function relogio(ctx) {
    var base = minutos(ctx.horaIni) != null ? minutos(ctx.horaIni) : minutos((ctx.horas || [])[0]);
    return function (h) {
      var m = minutos(h);
      if (m == null) return null;
      if (base != null && m < base - 120) m += 1440;
      return m;
    };
  }
  function serie(mapa, T) {
    return Object.keys(mapa || {}).filter(function (h) { return !vazio(mapa[h]) && T(h) != null; })
      .map(function (h) { return { t: T(h), v: num(mapa[h]), hora: h }; })
      .filter(function (p) { return isFinite(p.v); })
      .sort(function (a, b) { return a.t - b.t; });
  }
  function valorEm(s, t) {
    var v = NaN;
    for (var i = 0; i < s.length && s[i].t <= t; i++) v = s[i].v;
    return v;
  }
  function tFinal(ctx, T, series) {
    var fim = T(ctx.horaFim);
    var ult = null;
    (ctx.horas || []).forEach(function (h) { var t = T(h); if (t != null && (ult == null || t > ult)) ult = t; });
    series.forEach(function (s) { if (s.length && (ult == null || s[s.length - 1].t > ult)) ult = s[s.length - 1].t; });
    if (fim != null && (ult == null || fim >= ult)) return fim;
    return ult;
  }
  /* Trechos entre mudanças: [{a, b}] usando todas as séries envolvidas */
  function trechos(series, tFim) {
    var ts = [];
    series.forEach(function (s) { s.forEach(function (p) { if (ts.indexOf(p.t) < 0) ts.push(p.t); }); });
    ts.sort(function (a, b) { return a - b; });
    var out = [];
    for (var i = 0; i < ts.length; i++) {
      var b = i + 1 < ts.length ? ts[i + 1] : tFim;
      if (b != null && b > ts[i]) out.push({ a: ts[i], b: b });
    }
    return out;
  }

  /* ---------- cálculos (puros: servem à tela e à impressão) ---------- */
  function camIdade(ag, idade) {
    var a = AGENTES[ag];
    if (!a) return NaN;
    var i = parseFloat(idade);
    if (!isFinite(i) || i < 1) i = 40;
    return a.cam40 * Math.pow(10, -0.00269 * (i - 40));
  }
  function totaisGases(st, ctx) {
    var T = relogio(ctx);
    var s = {};
    ['o2', 'ar', 'n2o', 'vap'].forEach(function (k) { s[k] = serie(st.gases[k], T); });
    var tFim = tFinal(ctx, T, [s.o2, s.ar, s.n2o, s.vap]);
    var out = { o2: 0, ar: 0, n2o: 0, halog: 0, minutosHalog: 0 };
    ['o2', 'ar', 'n2o'].forEach(function (k) {
      trechos([s[k]], tFim).forEach(function (tr) { var v = valorEm(s[k], tr.a); if (isFinite(v) && v > 0) out[k] += v * (tr.b - tr.a); });
    });
    var ag = AGENTES[st.agente];
    if (ag) {
      trechos([s.o2, s.ar, s.n2o, s.vap], tFim).forEach(function (tr) {
        var pct = valorEm(s.vap, tr.a);
        if (!isFinite(pct) || pct <= 0) return;
        var fgf = 0;
        ['o2', 'ar', 'n2o'].forEach(function (k) { var v = valorEm(s[k], tr.a); if (isFinite(v) && v > 0) fgf += v; });
        out.halog += (fgf * 1000 * (pct / 100) * (tr.b - tr.a)) / ag.vapor;
        out.minutosHalog += tr.b - tr.a;
      });
    }
    return out;
  }
  /* Conversão da concentração para a unidade da dose (mg ↔ mcg) */
  function concEm(inf, un) {
    var c = num(inf.conc);
    if (!isFinite(c) || c <= 0) return NaN;
    var base = String(inf.concUn || 'mg/mL').split('/')[0];
    if (base === un) return c;
    if (base === 'mg' && un === 'mcg') return c * 1000;
    if (base === 'mcg' && un === 'mg') return c / 1000;
    return NaN;
  }
  function totaisInfusao(inf, ctx) {
    var T = relogio(ctx);
    var s = serie(inf.valores, T);
    var tFim = tFinal(ctx, T, [s]);
    var u = inf.unidade || 'mL/h';
    var vol = 0, dose = 0, doseUn = '', calculaVol = true, calculaDose = true, minutosLig = 0;
    var md = u.match(/^(mcg|mg|UI)(\/kg)?\/(min|h)$/);
    var peso = num(ctx.peso);
    trechos([s], tFim).forEach(function (tr) {
      var r = valorEm(s, tr.a);
      if (!isFinite(r) || r <= 0) return;
      var min = tr.b - tr.a;
      minutosLig += min;
      if (u === 'mL/h' || u === 'gtt/min' || u === 'µgtt/min') {
        var ml = u === 'mL/h' ? r * min / 60 : (u === 'gtt/min' ? r * min / 20 : r * min / 60);
        vol += ml;
        var c = num(inf.conc);
        if (isFinite(c) && c > 0) { dose += ml * c; doseUn = String(inf.concUn || 'mg/mL').split('/')[0]; } else calculaDose = false;
      } else if (md) {
        var q = r * (md[2] ? peso : 1) * (md[3] === 'h' ? min / 60 : min);
        if (!isFinite(q)) { calculaDose = false; calculaVol = false; return; }
        dose += q; doseUn = md[1];
        var cc = concEm(inf, md[1]);
        if (isFinite(cc)) vol += q / cc; else calculaVol = false;
      } else { calculaVol = false; calculaDose = false; }
    });
    var manual = num(inf.volManual);
    if (isFinite(manual) && manual > 0) { vol = manual; calculaVol = true; }
    return {
      vol: calculaVol && (vol > 0 || (isFinite(manual) && manual > 0)) ? vol : null,
      dose: calculaDose && dose > 0 ? dose : null,
      doseUn: doseUn, minutos: minutosLig, manual: isFinite(manual) && manual > 0
    };
  }
  function textoTotalInfusao(t) {
    var p = [];
    if (t.vol != null) p.push(fmt(t.vol, 0) + ' mL' + (t.manual ? ' (informado)' : ''));
    if (t.dose != null) {
      var d = t.dose, u = t.doseUn;
      if (u === 'mcg' && d >= 1000) { d = d / 1000; u = 'mg'; }
      p.push(fmt(d, d >= 100 ? 0 : 1) + ' ' + u);
    }
    return p.join(' · ');
  }

  /* ---------- contexto (tela ou documento salvo) ---------- */
  function form() { return document.getElementById('form-anestesia'); }
  function campo(n) { var f = form(); var el = f && f.querySelector('[name="' + n + '"]'); return el ? el.value : ''; }
  function horasDaTela() {
    var out = [];
    document.querySelectorAll('#vitais-body [name="vit_hora[]"]').forEach(function (el) { if (el.value && out.indexOf(el.value) < 0) out.push(el.value); });
    return out;
  }
  function ctxDaTela() {
    var ctx = { peso: campo('paciente_peso'), idade: campo('paciente_idade'), horaIni: campo('hora_inicio'), horaFim: campo('hora_fim'), horas: horasDaTela() };
    var T = relogio(ctx);
    ctx.horas.sort(function (a, b) { return T(a) - T(b); });
    return ctx;
  }
  function ctxDoDoc(d) {
    d = d || {};
    var p = d.paciente || {}, an = d.procedimento || {};
    var horas = [];
    (d.sinais_vitais || []).forEach(function (v) { if (v && v.hora && horas.indexOf(v.hora) < 0) horas.push(v.hora); });
    var ctx = {
      peso: p.peso || d.paciente_peso || '', idade: p.idade || d.paciente_idade || '',
      horaIni: an.hora_inicio || d.hora_inicio || '', horaFim: an.hora_fim || d.hora_fim || '', horas: horas
    };
    var T = relogio(ctx);
    ctx.horas.sort(function (a, b) { return T(a) - T(b); });
    return ctx;
  }

  function temDados(st) {
    st = st || estado;
    if (!st) return false;
    var g = st.gases || {};
    var algum = Object.keys(g).some(function (k) { return Object.keys(g[k] || {}).some(function (h) { return !vazio(g[k][h]); }); });
    return algum || (st.infusoes || []).length > 0;
  }

  /* ---------- grade (tela) ---------- */
  function inputCelula(fx, chave, hora, mapa, carregado, step) {
    var v = mapa[hora];
    var ph = vazio(v) && isFinite(carregado) ? fmt(carregado, 2) : '';
    return '<td><input type="number" class="vg-inp vg-fx" min="0" step="' + (step || 'any') + '" inputmode="decimal" data-fx="' + fx +
      '" data-k="' + esc(chave) + '" data-hora="' + esc(hora) + '" value="' + esc(vazio(v) ? '' : v) + '" placeholder="' + esc(ph) +
      '" onchange="gradeFluxos.editar(this)"></td>';
  }
  function linhasHTML(horas, ctx) {
    var T = relogio(ctx);
    var ncol = horas.length + 1;
    var tg = totaisGases(estado, ctx);
    var html = '';
    var titulo = function (txt, extra) {
      return '<tr class="vg-bloco"><th colspan="' + ncol + '"><span class="vg-bloco-tit">' + txt + '</span>' + (extra || '') + '</th></tr>';
    };
    /* ⚗️ GASES E AGENTES */
    var optAg = '<option value="">sem halogenado</option>' + Object.keys(AGENTES).map(function (k) {
      return '<option value="' + k + '"' + (estado.agente === k ? ' selected' : '') + '>' + AGENTES[k].nome + '</option>';
    }).join('');
    html += titulo('⚗️ Gases e agentes', ' <select class="vg-ag" id="fx-agente" onchange="gradeFluxos.agente(this.value)" title="Agente inalatório">' + optAg + '</select>' +
      '<small class="vg-bloco-dica">em branco = mantém o anterior · 0 = desligou</small>');
    GASES.forEach(function (g) {
      var s = serie(estado.gases[g.k], T);
      var tot = g.un === 'L/min' && tg[g.k] > 0 ? fmt(tg[g.k], 0) + ' L' : '';
      html += '<tr class="vg-fxl"><th>' + g.label + ' <small>' + g.un + '</small>' +
        '<small class="vg-tot" data-fxt="g:' + g.k + '">' + tot + '</small></th>';
      horas.forEach(function (h) { html += inputCelula('g', g.k, h, estado.gases[g.k], valorEm(s, T(h)), g.step); });
      html += '</tr>';
    });
    html += '<tr class="vg-fxl vg-calc"><th>FGF total <small>L/min</small></th>';
    horas.forEach(function (h) { html += '<td data-fxd="fgf" data-hora="' + esc(h) + '">' + esc(fgfEm(h, ctx)) + '</td>'; });
    html += '</tr>';
    if (AGENTES[estado.agente]) {
      var ag = AGENTES[estado.agente];
      AG_LINHAS.forEach(function (l) {
        var s = serie(estado.gases[l.k], T);
        var tot = l.k === 'vap' && tg.halog > 0 ? '≈ ' + fmt(tg.halog, 1) + ' mL líquido' : '';
        html += '<tr class="vg-fxl"><th>' + esc(ag.nome.slice(0, 4)) + ' ' + l.label + ' <small>' + l.un + '</small>' +
          '<small class="vg-tot" data-fxt="g:' + l.k + '">' + tot + '</small></th>';
        horas.forEach(function (h) { html += inputCelula('g', l.k, h, estado.gases[l.k], valorEm(s, T(h)), l.step); });
        html += '</tr>';
      });
      html += '<tr class="vg-fxl vg-calc"><th>CAM <small>pelo Et, idade</small></th>';
      horas.forEach(function (h) { html += '<td data-fxd="cam" data-hora="' + esc(h) + '">' + esc(camEm(h, ctx)) + '</td>'; });
      html += '</tr>';
    }
    /* 💉 INFUSÕES E HIDRATAÇÃO */
    html += titulo('💉 Infusões e hidratação',
      ' <button type="button" class="btn btn-sm" onclick="gradeFluxos.abrirInfusao()">＋ Infusão</button>' +
      ' <button type="button" class="btn btn-sm" onclick="gradeFluxos.trazer()" title="Converte gases e infusões lançados em Medicações e Hidratação para linhas desta grade">📥 Trazer para a grade</button>');
    if (!estado.infusoes.length) {
      html += '<tr class="vg-fxl"><td colspan="' + ncol + '" class="vg-vazio">Nenhuma infusão na grade. Use <b>＋ Infusão</b> para soro, propofol, remifentanil, noradrenalina…</td></tr>';
    }
    estado.infusoes.forEach(function (inf) {
      var s = serie(inf.valores, T);
      var tot = textoTotalInfusao(totaisInfusao(inf, ctx));
      html += '<tr class="vg-fxl vg-inf"><th><span class="vg-inf-nome" title="' + esc(inf.nome + (inf.diluicao ? ' — ' + inf.diluicao : '')) + '">' + esc(inf.nome || 'Infusão') + '</span>' +
        ' <small>' + esc(inf.unidade) + (inf.modo === 'gravitacional' ? ' · grav.' : '') + '</small>' +
        '<span class="vg-inf-acoes"><button type="button" class="vg-mini" title="Editar a ficha da infusão" onclick="gradeFluxos.abrirInfusao(' + jsArg(inf.id) + ')">✎</button>' +
        '<button type="button" class="vg-mini" title="Parar no último horário" onclick="gradeFluxos.parar(' + jsArg(inf.id) + ')">⏹</button></span>' +
        '<small class="vg-tot" data-fxt="i:' + esc(inf.id) + '">' + esc(tot) + '</small></th>';
      horas.forEach(function (h) { html += inputCelula('i', inf.id, h, inf.valores, valorEm(s, T(h)), 'any'); });
      html += '</tr>';
    });
    return html;
  }
  function fgfEm(h, ctx) {
    var T = relogio(ctx), t = T(h), soma = 0, algum = false;
    ['o2', 'ar', 'n2o'].forEach(function (k) { var v = valorEm(serie(estado.gases[k], T), t); if (isFinite(v)) { soma += v; algum = true; } });
    return algum ? fmt(soma, 1) : '';
  }
  function camEm(h, ctx) {
    var T = relogio(ctx);
    var et = valorEm(serie(estado.gases.et, T), T(h));
    var ref = camIdade(estado.agente, ctx.idade);
    return isFinite(et) && isFinite(ref) && et > 0 ? fmt(et / ref, 2) : '';
  }
  /* Atualiza placeholders (valor que continua), FGF, CAM e totais sem
     re-renderizar — mantém o foco e o fluxo de digitação */
  function pintar() {
    var host = document.getElementById('vitais-grade');
    if (!host) return;
    var ctx = ctxDaTela(), T = relogio(ctx);
    host.querySelectorAll('input.vg-fx').forEach(function (el) {
      var mapa = mapaDe(el.dataset.fx, el.dataset.k);
      if (!mapa) return;
      var v = mapa[el.dataset.hora];
      var c = valorEm(serie(mapa, T), T(el.dataset.hora));
      el.placeholder = vazio(v) && isFinite(c) ? fmt(c, 2) : '';
    });
    host.querySelectorAll('[data-fxd]').forEach(function (td) {
      td.textContent = td.dataset.fxd === 'fgf' ? fgfEm(td.dataset.hora, ctx) : camEm(td.dataset.hora, ctx);
    });
    var tg = totaisGases(estado, ctx);
    host.querySelectorAll('[data-fxt]').forEach(function (el) {
      var p = el.dataset.fxt.split(':'), tipo = p[0], k = p.slice(1).join(':');
      if (tipo === 'g') {
        if (k === 'vap') el.textContent = tg.halog > 0 ? '≈ ' + fmt(tg.halog, 1) + ' mL líquido' : '';
        else if (tg[k] != null && k !== 'fio2') el.textContent = tg[k] > 0 ? fmt(tg[k], 0) + ' L' : '';
      } else {
        var inf = estado.infusoes.find(function (x) { return x.id === k; });
        el.textContent = inf ? textoTotalInfusao(totaisInfusao(inf, ctx)) : '';
      }
    });
  }
  function mapaDe(fx, k) {
    if (fx === 'g') return estado.gases[k] || null;
    var inf = estado.infusoes.find(function (x) { return x.id === k; });
    return inf ? inf.valores : null;
  }
  function aposMudar(rerender) {
    try { markDirty(); } catch (e) {}
    try { pintarMedsDaGrade(); } catch (e) {}
    try { anestesia.hidra.recalc(); } catch (e) {}
    if (rerender) { try { anestesia.vitais.atualizarGrafico(); } catch (e) {} return; }
    pintar();
    anestesia.vitais._suppressGradeRender = true;
    try { anestesia.vitais.atualizarGrafico(); } catch (e) {} finally { anestesia.vitais._suppressGradeRender = false; }
  }

  /* ---------- faixa do gráfico ---------- */
  function desenharFaixa(xOf, tMin, tMax, padL, w, cssW) {
    try { pintarMedsDaGrade(); } catch (e) {}
    var cv = document.getElementById('fluxos-chart');
    if (!cv) return;
    var faixas = faixasDe(estado, ctxDaTela());
    var largura = cssW || cv.clientWidth || 0;
    if (!faixas.length || !largura) { cv.style.display = 'none'; return; }
    var lane = 15, altura = faixas.length * lane + 4;
    cv.style.display = 'block';
    cv.style.height = altura + 'px';
    var dpr = window.devicePixelRatio || 1;
    cv.width = largura * dpr; cv.height = altura * dpr;
    var c = cv.getContext('2d');
    if (!c) return;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    pintarFaixas(c, faixas, xOf, padL, w, largura, lane, 9);
  }
  /* IMPRESSÃO (19/12): a mesma faixa, desenhada a partir do que está GRAVADO
     (ficha finalizada ou módulo oculto), no eixo de horário do gráfico */
  function faixaImagem(st, d, xOf, padL, w, largura) {
    st = normalizar(st);
    if (!temDados(st)) return '';
    var faixas = faixasDe(st, ctxDoDoc(d));
    if (!faixas.length) return '';
    var lane = 18, altura = faixas.length * lane + 4;
    var cv = document.createElement('canvas');
    cv.width = largura; cv.height = altura;
    var c = cv.getContext('2d');
    if (!c) return '';
    pintarFaixas(c, faixas, xOf, padL, w, largura, lane, 11);
    return cv.toDataURL('image/png');
  }
  function faixasDe(est, ctxT) {
    var T = relogio(ctxT);
    var faixas = [];
    var tg = { o2: serie(est.gases.o2, T), ar: serie(est.gases.ar, T), n2o: serie(est.gases.n2o, T) };
    var tFimG = tFinal(ctxT, T, [tg.o2, tg.ar, tg.n2o]);
    var segG = trechos([tg.o2, tg.ar, tg.n2o], tFimG).map(function (tr) {
      var v = 0, algum = false;
      ['o2', 'ar', 'n2o'].forEach(function (k) { var x = valorEm(tg[k], tr.a); if (isFinite(x)) { v += x; algum = true; } });
      return { a: tr.a, b: tr.b, v: algum ? v : NaN };
    });
    if (segG.length) faixas.push({ nome: 'FGF L/min', cor: '#0d9488', seg: segG });
    if (AGENTES[est.agente]) {
      var se = serie(est.gases.et, T), sv = serie(est.gases.vap, T);
      var usa = se.length ? se : sv;
      var ref = camIdade(est.agente, ctxT.idade);
      var segA = trechos([usa], tFinal(ctxT, T, [usa])).map(function (tr) { return { a: tr.a, b: tr.b, v: valorEm(usa, tr.a) }; });
      if (segA.length) faixas.push({ nome: AGENTES[est.agente].nome.slice(0, 4) + (se.length ? ' Et%' : ' vap%'), cor: '#c2410c', seg: segA,
        rot: se.length && isFinite(ref) ? function (v) { return fmt(v, 1) + ' (' + fmt(v / ref, 1) + ' CAM)'; } : null });
    }
    est.infusoes.forEach(function (inf, i) {
      var s = serie(inf.valores, T);
      var seg = trechos([s], tFinal(ctxT, T, [s])).map(function (tr) { return { a: tr.a, b: tr.b, v: valorEm(s, tr.a) }; });
      if (seg.length) faixas.push({ nome: inf.nome + ' ' + inf.unidade, cor: ['#1c64a9', '#7c3aed', '#be185d', '#047857', '#b45309'][i % 5], seg: seg });
    });
    return faixas;
  }
  function pintarFaixas(c, faixas, xOf, padL, w, largura, lane, fonte) {
    var altura = faixas.length * lane + 4;
    /* tela: fundo transparente (como antes); papel: branco */
    if (fonte <= 9) c.clearRect(0, 0, largura, altura); else { c.fillStyle = '#ffffff'; c.fillRect(0, 0, largura, altura); }
    c.font = fonte + 'px -apple-system, "Segoe UI", sans-serif';
    c.textBaseline = 'middle';
    var xMin = padL, xMax = padL + w;
    faixas.forEach(function (f, i) {
      var y = 2 + i * lane, meio = y + lane / 2;
      c.fillStyle = i % 2 ? '#f8fafc' : '#ffffff';
      c.fillRect(xMin, y, w, lane);
      var primeiro = true;
      f.seg.forEach(function (sg) {
        if (!isFinite(sg.v) || sg.v <= 0) return;
        var x1 = Math.max(xMin, xOf(sg.a)), x2 = Math.min(xMax, xOf(sg.b));
        if (x2 <= x1 && !(x1 === x2 && x1 >= xMin && x1 <= xMax)) return;
        c.fillStyle = f.cor; c.globalAlpha = 0.18;
        c.fillRect(x1, y + 2, Math.max(2, x2 - x1), lane - 4);
        c.globalAlpha = 1;
        c.fillRect(x1, y + 2, 2, lane - 4);
        c.fillStyle = '#1f2937'; c.textAlign = 'left';
        var txt = (primeiro ? f.nome + ' ' : '') + (f.rot ? f.rot(sg.v) : fmt(sg.v, 2));
        c.save(); c.beginPath(); c.rect(x1, y, Math.max(0, xMax - x1), lane); c.clip();
        c.fillText(txt, x1 + 4, meio);
        c.restore();
        primeiro = false;
      });
    });
  }

  /* ---------- MEDICAÇÕES DA GRADE (19/12) ----------
     Cada gás, agente e infusão lançado na grade aparece em Medicações (tela e
     impressão) numa linha "📊 da grade": início, fim, faixa usada e total.
     Só se edita na grade — e o consumo não conta em dobro, porque a linha
     não entra na tabela editável de Medicações. */
  function faixaTxt(s, un) {
    var pos = s.filter(function (p) { return p.v > 0; }).map(function (p) { return p.v; });
    if (!pos.length) return '';
    var a = Math.min.apply(null, pos), b = Math.max.apply(null, pos);
    return (a === b ? fmt(a, 2) : fmt(a, 2) + '–' + fmt(b, 2)) + (un ? ' ' + un : '');
  }
  function inicioFim(s, ctx) {
    var pos = s.filter(function (p) { return p.v > 0; });
    if (!pos.length) return null;
    var ult = s[s.length - 1];
    return { ini: pos[0].hora, fim: ult.v === 0 ? ult.hora : (ctx.horaFim || '') };
  }
  function linhasMedicacao(st, d) {
    st = st ? normalizar(st) : estado;
    if (!temDados(st)) return [];
    var ctx = d ? ctxDoDoc(d) : ctxDaTela(), T = relogio(ctx);
    var tg = totaisGases(st, ctx), out = [];
    var GN = { o2: 'Oxigênio (O₂)', ar: 'Ar comprimido', n2o: 'Óxido nitroso (N₂O)' };
    ['o2', 'ar', 'n2o'].forEach(function (k) {
      var s = serie(st.gases[k], T), ifm = inicioFim(s, ctx);
      if (!ifm) return;
      out.push({ hora: ifm.ini, horaFim: ifm.fim, nome: GN[k], dose: tg[k] > 0 ? fmt(tg[k], 0) : '', unidade: tg[k] > 0 ? 'L' : '',
        via: 'Inalatória', tipo: 'Gás', velocidade: faixaTxt(s, 'L/min'), observacao: '📊 da grade', _daGrade: true });
    });
    var ag = AGENTES[st.agente];
    if (ag) {
      var sv = serie(st.gases.vap, T), se = serie(st.gases.et, T);
      var base = sv.length ? sv : se, ifa = inicioFim(base, ctx);
      if (ifa) out.push({ hora: ifa.ini, horaFim: ifa.fim, nome: ag.nome, dose: tg.halog > 0 ? '≈ ' + fmt(tg.halog, 1) : '', unidade: tg.halog > 0 ? 'mL' : '',
        via: 'Inalatória', tipo: 'Inalatório', velocidade: [sv.length ? 'vap ' + faixaTxt(sv, '%') : '', se.length ? 'Et ' + faixaTxt(se, '%') : ''].filter(Boolean).join(' · '),
        observacao: '📊 da grade', _daGrade: true });
    }
    st.infusoes.forEach(function (inf) {
      var s = serie(inf.valores, T), ifi = inicioFim(s, ctx);
      if (!ifi) return;
      out.push({ hora: ifi.ini, horaFim: ifi.fim, nome: inf.nome, dose: textoTotalInfusao(totaisInfusao(inf, ctx)), unidade: '',
        via: inf.categoria === 'droga' || inf.modo === 'bomba' ? 'EV (bomba)' : 'EV', tipo: CATEGORIAS[inf.categoria] || 'Infusão contínua',
        diluicao: inf.diluicao || '', velocidade: faixaTxt(s, inf.unidade), observacao: '📊 da grade', _daGrade: true });
    });
    return out;
  }
  function pintarMedsDaGrade() {
    var host = document.getElementById('meds-da-grade');
    if (!host) return;
    var ls = linhasMedicacao();
    if (!ls.length) { host.innerHTML = ''; host.style.display = 'none'; return; }
    host.style.display = '';
    host.innerHTML = '<div style="font-size:.8rem;font-weight:700;color:var(--primary-darker);margin:8px 0 4px">📊 Da grade dos sinais vitais <small style="font-weight:400;color:var(--text-mute)">— gases, agentes e infusões; atualiza sozinho e só se edita na grade</small></div>' +
      '<div class="dyn-table-wrap"><table class="dyn meds-grade"><thead><tr><th>Início</th><th>Medicação</th><th>Total</th><th>Via</th><th>Tipo</th><th>Diluição</th><th>Faixa</th><th>Fim</th></tr></thead><tbody>' +
      ls.map(function (m) {
        return '<tr data-da-grade="1"><td>' + esc(m.hora) + '</td><td><b>' + esc(m.nome) + '</b></td><td>' + esc([m.dose, m.unidade].filter(Boolean).join(' ')) + '</td><td>' + esc(m.via) +
          '</td><td>' + esc(m.tipo) + '</td><td>' + esc(m.diluicao || '') + '</td><td>' + esc(m.velocidade) + '</td><td>' + esc(m.horaFim) + '</td></tr>';
      }).join('') + '</tbody></table></div>';
  }

  /* ---------- impressão: duas tabelas pequenas, só onde muda ---------- */
  function htmlImpressao(st, d) {
    st = normalizar(st);
    if (!temDados(st)) return '';
    var ctx = ctxDoDoc(d), T = relogio(ctx);
    var linhasG = [], linhasI = [];
    var ag = AGENTES[st.agente];
    GASES.forEach(function (g) { linhasG.push({ label: g.label + ' ' + g.un, mapa: st.gases[g.k] }); });
    if (ag) AG_LINHAS.forEach(function (l) { linhasG.push({ label: ag.nome.slice(0, 4) + ' ' + l.label + ' %', mapa: st.gases[l.k] }); });
    linhasG = linhasG.filter(function (l) { return serie(l.mapa, T).length; });
    st.infusoes.forEach(function (inf) {
      if (!serie(inf.valores, T).length) return;
      linhasI.push({ label: inf.nome + ' ' + inf.unidade + (inf.diluicao ? ' (' + inf.diluicao + ')' : ''), mapa: inf.valores, inf: inf });
    });
    function tabela(titulo, linhas, totalDe) {
      if (!linhas.length) return '';
      var hs = [];
      linhas.forEach(function (l) { serie(l.mapa, T).forEach(function (p) { if (hs.indexOf(p.hora) < 0) hs.push(p.hora); }); });
      hs.sort(function (a, b) { return T(a) - T(b); });
      var h = '<div class="pp-fx-tit">' + titulo + '</div><table class="pp-table pp-fx"><thead><tr><th></th>' +
        hs.map(function (x) { return '<th>' + esc(x) + '</th>'; }).join('') + '<th>Total</th></tr></thead><tbody>';
      linhas.forEach(function (l) {
        var s = serie(l.mapa, T), ant = NaN;
        h += '<tr><th>' + esc(l.label) + '</th>' + hs.map(function (x) {
          var v = valorEm(s, T(x));
          var mudou = isFinite(v) && v !== ant;
          if (isFinite(v)) ant = v;
          return '<td>' + (mudou ? (v === 0 ? '⏹' : esc(fmt(v, 2))) : '') + '</td>';
        }).join('') + '<td>' + esc(totalDe(l)) + '</td></tr>';
      });
      return h + '</tbody></table>';
    }
    var tg = totaisGases(st, ctx);
    var html = tabela('Gases e agentes', linhasG, function (l) {
      for (var i = 0; i < GASES.length; i++) if (GASES[i].un === 'L/min' && l.mapa === st.gases[GASES[i].k]) return tg[GASES[i].k] > 0 ? fmt(tg[GASES[i].k], 0) + ' L' : '';
      if (l.mapa === st.gases.vap && tg.halog > 0) return '≈ ' + fmt(tg.halog, 1) + ' mL';
      return '';
    });
    html += tabela('Infusões e hidratação', linhasI, function (l) { return textoTotalInfusao(totaisInfusao(l.inf, ctx)); });
    return html;
  }

  /* ---------- balanço hídrico ---------- */
  function totaisBalanco() {
    var ctx = ctxDaTela();
    var out = { cristaloide: 0, coloide: 0, hemocomponente: 0, droga: 0, itensHemo: [], total: 0 };
    estado.infusoes.forEach(function (inf) {
      var t = totaisInfusao(inf, ctx);
      if (t.vol == null || t.vol <= 0) return;
      var v = Math.round(t.vol);
      var cat = CATEGORIAS[inf.categoria] ? inf.categoria : 'droga';
      out[cat] += v; out.total += v;
      if (cat === 'hemocomponente') out.itensHemo.push(v + ' mL ' + inf.nome);
    });
    return out;
  }

  /* ---------- ficha da infusão ---------- */
  function abrirInfusao(id) {
    var inf = id ? estado.infusoes.find(function (x) { return x.id === id; }) : null;
    editando = inf ? inf.id : null;
    inf = inf || { nome: '', categoria: 'droga', diluicao: '', conc: '', concUn: 'mg/mL', unidade: 'mL/h', modo: 'bomba', volManual: '' };
    var horas = ctxDaTela().horas;
    var opt = function (arr, sel) { return arr.map(function (v) { return '<option' + (v === sel ? ' selected' : '') + '>' + esc(v) + '</option>'; }).join(''); };
    var dl = (typeof anestesia !== 'undefined' && anestesia.hidra && anestesia.hidra.TIPOS_COMUNS || []).concat(DROGAS);
    var corpo =
      '<datalist id="fx-inf-dl">' + dl.map(function (x) { return '<option value="' + esc(x) + '">'; }).join('') + '</datalist>' +
      '<div class="grid" style="gap:10px">' +
      '<div class="field col-12"><label>Droga ou solução</label><input type="text" id="fx-inf-nome" list="fx-inf-dl" value="' + esc(inf.nome) + '" placeholder="Ex.: Propofol, SF 0,9%" oninput="gradeFluxos._sugerirCategoria()"></div>' +
      '<div class="field col-6"><label>Tipo</label><select id="fx-inf-cat">' + Object.keys(CATEGORIAS).map(function (k) {
        return '<option value="' + k + '"' + (inf.categoria === k ? ' selected' : '') + '>' + CATEGORIAS[k] + '</option>'; }).join('') + '</select></div>' +
      '<div class="field col-6"><label>Administração</label><select id="fx-inf-modo"><option value="bomba"' + (inf.modo !== 'gravitacional' ? ' selected' : '') + '>Bomba de infusão</option>' +
        '<option value="gravitacional"' + (inf.modo === 'gravitacional' ? ' selected' : '') + '>Gravitacional</option></select></div>' +
      '<div class="field col-12"><label>Diluição</label><input type="text" id="fx-inf-dil" value="' + esc(inf.diluicao) + '" placeholder="Ex.: 500 mg em 50 mL" oninput="gradeFluxos._lerDiluicao()"></div>' +
      '<div class="field col-6"><label>Concentração</label><input type="number" id="fx-inf-conc" step="any" min="0" value="' + esc(inf.conc) + '" placeholder="Ex.: 10"></div>' +
      '<div class="field col-6"><label>Unidade da concentração</label><select id="fx-inf-concun">' + opt(['mg/mL', 'mcg/mL', 'UI/mL'], inf.concUn) + '</select></div>' +
      '<div class="field col-6"><label>Unidade da velocidade</label><select id="fx-inf-un">' + opt(UNIDADES, inf.unidade) + '</select></div>' +
      '<div class="field col-6"><label>Volume total informado (mL) <small style="font-weight:400;color:var(--text-mute)">opcional — p/ TCI</small></label><input type="number" id="fx-inf-vol" step="any" min="0" value="' + esc(inf.volManual) + '"></div>' +
      (editando ? '' :
        '<div class="field col-6"><label>Velocidade inicial</label><input type="number" id="fx-inf-taxa" step="any" min="0" placeholder="Ex.: 100"></div>' +
        '<div class="field col-6"><label>A partir de</label>' + (horas.length
          ? '<select id="fx-inf-hora">' + horas.map(function (h, i) { return '<option' + (i === horas.length - 1 ? ' selected' : '') + '>' + esc(h) + '</option>'; }).join('') + '</select>'
          : '<input type="time" id="fx-inf-hora">') + '</div>') +
      '</div><p style="font-size:.76rem;color:var(--text-mute);margin:8px 0 0">Volume e dose totais são calculados pela velocidade de cada horário da grade. ' +
      'Soluções de hidratação entram sozinhas no balanço hídrico; drogas entram como “drogas diluídas”.</p>';
    var rod = (editando ? '<button class="btn btn-danger" onclick="gradeFluxos.removerInfusao()">Remover da grade</button>' : '') +
      '<button class="btn" onclick="modal.close()">Cancelar</button>' +
      '<button class="btn btn-primary" onclick="gradeFluxos.salvarInfusao()">' + (editando ? 'Salvar' : 'Adicionar à grade') + '</button>';
    modal.open(editando ? '💉 Ficha da infusão' : '💉 Nova infusão na grade', corpo, rod);
  }
  function categoriaDe(nome) {
    var t = String(nome || '').toLowerCase();
    if (!t) return null;
    if (DROGAS.some(function (d) { return t.indexOf(d.toLowerCase().slice(0, 6)) >= 0; })) return 'droga';
    try { if (anestesia.hidra.TIPOS_COMUNS.some(function (x) { return x.toLowerCase() === t; }) || /sf\b|soro|ringer|glicos|sg\s?\d/.test(t)) return anestesia.hidra._inferCategoria(nome); } catch (e) {}
    return null;
  }
  function lerDiluicao(txt) {
    var m = String(txt || '').match(/(\d+(?:[.,]\d+)?)\s*(mg|mcg|µg|g|UI)\s*(?:em|\/|:|\+|diluíd[oa]s? em)\s*(\d+(?:[.,]\d+)?)\s*mL/i);
    if (!m) return null;
    var q = num(m[1]), vol = num(m[3]), u = m[2].toLowerCase();
    if (!(vol > 0)) return null;
    if (u === 'g') { q *= 1000; u = 'mg'; }
    if (u === 'µg') u = 'mcg';
    if (u === 'ui') u = 'UI';
    var c = q / vol;
    if (u === 'mg' && c < 0.1) return { conc: Math.round(c * 1000 * 1000) / 1000, concUn: 'mcg/mL' };
    return { conc: Math.round(c * 1000) / 1000, concUn: u + '/mL' };
  }
  function salvarInfusao() {
    var g = function (id) { var el = document.getElementById(id); return el ? el.value : ''; };
    var nome = g('fx-inf-nome').trim();
    if (!nome) { try { toast('Informe a droga ou solução', 'warn'); } catch (e) {} return; }
    var dados = { nome: nome, categoria: g('fx-inf-cat') || 'droga', modo: g('fx-inf-modo') || 'bomba', diluicao: g('fx-inf-dil').trim(),
      conc: g('fx-inf-conc'), concUn: g('fx-inf-concun') || 'mg/mL', unidade: g('fx-inf-un') || 'mL/h', volManual: g('fx-inf-vol') };
    if (editando) {
      var inf = estado.infusoes.find(function (x) { return x.id === editando; });
      if (inf) Object.assign(inf, dados);
    } else {
      var novaInf = Object.assign({ id: 'inf' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), valores: {} }, dados);
      var taxa = g('fx-inf-taxa'), hora = g('fx-inf-hora');
      if (!vazio(taxa)) {
        if (!hora) hora = (typeof utils !== 'undefined' && utils.horaAtual) ? utils.horaAtual() : '';
        if (hora) { garantirColuna(hora); novaInf.valores[hora] = String(taxa); }
      }
      estado.infusoes.push(novaInf);
    }
    editando = null;
    try { modal.close(); } catch (e) {}
    aposMudar(true);
  }
  function removerInfusao() {
    if (!editando) return;
    if (!confirm('Remover esta infusão da grade (com todos os horários)?')) return;
    estado.infusoes = estado.infusoes.filter(function (x) { return x.id !== editando; });
    editando = null;
    try { modal.close(); } catch (e) {}
    aposMudar(true);
  }
  function parar(id) {
    var inf = estado.infusoes.find(function (x) { return x.id === id; });
    var horas = ctxDaTela().horas;
    if (!inf || !horas.length) return;
    var h = horas[horas.length - 1];
    inf.valores[h] = '0';
    try { toast('⏹ ' + inf.nome + ' parada às ' + h + ' — ajuste a célula se foi em outro horário'); } catch (e) {}
    aposMudar(true);
  }
  function garantirColuna(hora) {
    if (!hora || horasDaTela().indexOf(hora) >= 0) return;
    try { anestesia.graficoUI._contexto = 'anestesia'; anestesia.vitais.add(false, { hora: hora }); } catch (e) {}
  }

  /* ---------- 📥 trazer de Medicações e Hidratação ---------- */
  function candidatosImportacao() {
    var out = [];
    document.querySelectorAll('#medicacoes-body tr').forEach(function (tr) {
      var q = function (n) { var el = tr.querySelector('[name="' + n + '[]"]'); return el ? String(el.value || '').trim() : ''; };
      var nome = q('med_nome'), tipo = q('med_tipo'), un = q('med_unidade'), dose = q('med_dose'), vel = q('med_velocidade');
      var hora = q('med_hora'), fim = q('med_hora_fim');
      if (!nome || !hora) return;
      var n = nome.toLowerCase();
      var gas = /oxig[êe]nio|\bo₂|\bo2\b/.test(n) ? 'o2' : (/ar comprimido/.test(n) ? 'ar' : (/[óo]xido nitroso|n₂o|n2o/.test(n) ? 'n2o' : null));
      var ag = /sevo/.test(n) ? 'sevo' : (/iso?flur/.test(n) && !/des/.test(n) ? 'iso' : (/desflur/.test(n) ? 'des' : null));
      if (gas && (tipo === 'Inalatório' || un === 'L/min')) {
        var fl = !vazio(dose) ? dose : vel;
        if (!vazio(fl)) out.push({ tr: tr, rotulo: nome + ' ' + fl + ' L/min', gas: gas, valor: fl, hora: hora, fim: fim });
      } else if (ag && (tipo === 'Inalatório' || un === '%')) {
        if (!vazio(dose)) out.push({ tr: tr, rotulo: nome + ' ' + dose + '%', agente: ag, valor: dose, hora: hora, fim: fim, fgf: vel });
      } else if (tipo.indexOf('Infusão') >= 0 && !vazio(vel)) {
        out.push({ tr: tr, rotulo: nome + ' ' + vel + ' ' + un + ' (Medicações)', infusao: { nome: nome, categoria: 'droga', diluicao: q('med_diluicao'), unidade: un || 'mL/h' }, valor: vel, hora: hora, fim: fim });
      }
    });
    document.querySelectorAll('#hidra-body tr').forEach(function (tr) {
      var q = function (n) { var el = tr.querySelector('[name="' + n + '[]"]'); return el ? String(el.value || '').trim() : ''; };
      var tipo = q('hidra_tipo'), vel = q('hidra_velocidade'), un = q('hidra_un_vel'), hora = q('hidra_hora'), cat = q('hidra_categoria');
      if (cat === 'medicacao_infusao') { out.push({ tr: tr, rotulo: tipo + ' (cópia em Hidratação)', descartar: true }); return; }
      if (!tipo || !hora || vazio(vel) || un === 'ACM') return;
      out.push({ tr: tr, rotulo: tipo + ' ' + vel + ' ' + un + ' (Hidratação)', infusao: { nome: tipo, categoria: cat || 'cristaloide', unidade: un === 'μgtt/min' ? 'µgtt/min' : un, modo: /gtt/.test(un) ? 'gravitacional' : 'bomba' }, valor: vel, hora: hora, fim: q('hidra_hora_fim') });
    });
    return out;
  }
  function trazer() {
    var c = candidatosImportacao();
    var uteis = c.filter(function (x) { return !x.descartar; });
    if (!uteis.length) { try { toast('Nada para trazer: não há gases (O₂, ar, N₂O, halogenado) nem infusões com velocidade em Medicações ou Hidratação', 'warn'); } catch (e) {} return; }
    var corpo = '<p style="font-size:.84rem;margin:0 0 8px">Estes lançamentos viram linhas da grade, com o valor no horário de início e ⏹ no horário de fim. ' +
      'Saem de Medicações/Hidratação para não contar duas vezes. Os bolus ficam onde estão.</p><ul style="font-size:.84rem;margin:0 0 0 18px">' +
      c.map(function (x) { return '<li>' + esc(x.rotulo) + (x.descartar ? ' — <i>removida (a grade passa a calcular)</i>' : '') + '</li>'; }).join('') + '</ul>';
    modal.open('📥 Trazer para a grade', corpo,
      '<button class="btn" onclick="modal.close()">Cancelar</button><button class="btn btn-primary" onclick="gradeFluxos._confirmarTrazer()">Trazer ' + uteis.length + '</button>');
  }
  function confirmarTrazer() {
    var c = candidatosImportacao();
    var levados = 0;
    c.forEach(function (x) {
      if (x.descartar) { x.tr.remove(); return; }
      garantirColuna(x.hora);
      if (x.fim) garantirColuna(x.fim);
      if (x.gas) {
        estado.gases[x.gas][x.hora] = String(x.valor);
        if (x.fim && vazio(estado.gases[x.gas][x.fim])) estado.gases[x.gas][x.fim] = '0';
      } else if (x.agente) {
        estado.agente = estado.agente || x.agente;
        estado.gases.vap[x.hora] = String(x.valor);
        if (x.fim && vazio(estado.gases.vap[x.fim])) estado.gases.vap[x.fim] = '0';
        if (!vazio(x.fgf) && !serie(estado.gases.o2, relogio(ctxDaTela())).length) estado.gases.o2[x.hora] = String(x.fgf);
      } else if (x.infusao) {
        var inf = Object.assign({ id: 'inf' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), valores: {},
          conc: '', concUn: 'mg/mL', modo: 'bomba', volManual: '', diluicao: '' }, x.infusao);
        var lida = lerDiluicao(inf.diluicao);
        if (lida) { inf.conc = String(lida.conc); inf.concUn = lida.concUn; }
        inf.valores[x.hora] = String(x.valor);
        if (x.fim) inf.valores[x.fim] = '0';
        estado.infusoes.push(inf);
      }
      x.tr.remove();
      levados++;
    });
    try { modal.close(); } catch (e) {}
    aposMudar(true);
    try { toast('📥 ' + levados + ' lançamento(s) trazido(s) para a grade'); } catch (e) {}
  }

  /* ---------- persistência ---------- */
  function normalizar(st) {
    var n = novo();
    if (!st || typeof st !== 'object') return n;
    n.agente = AGENTES[st.agente] ? st.agente : '';
    Object.keys(n.gases).forEach(function (k) {
      var m = st.gases && st.gases[k];
      if (m && typeof m === 'object') Object.keys(m).forEach(function (h) { if (minutos(h) != null && !vazio(m[h])) n.gases[k][h] = String(m[h]); });
    });
    (Array.isArray(st.infusoes) ? st.infusoes : []).forEach(function (inf) {
      if (!inf || typeof inf !== 'object') return;
      var v = {};
      Object.keys(inf.valores || {}).forEach(function (h) { if (minutos(h) != null && !vazio(inf.valores[h])) v[h] = String(inf.valores[h]); });
      n.infusoes.push({
        id: String(inf.id || ('inf' + Math.random().toString(36).slice(2, 9))), nome: String(inf.nome || ''),
        categoria: CATEGORIAS[inf.categoria] ? inf.categoria : 'droga', modo: inf.modo === 'gravitacional' ? 'gravitacional' : 'bomba',
        diluicao: String(inf.diluicao || ''), conc: inf.conc == null ? '' : String(inf.conc), concUn: String(inf.concUn || 'mg/mL'),
        unidade: UNIDADES.indexOf(inf.unidade) >= 0 ? inf.unidade : 'mL/h', volManual: inf.volManual == null ? '' : String(inf.volManual), valores: v
      });
    });
    return n;
  }
  function coletar() {
    var st = normalizar(estado);
    return temDados(st) ? st : null;
  }

  window.gradeFluxos = {
    AGENTES: AGENTES,
    UNIDADES: UNIDADES,
    linhasHTML: function () { var ctx = ctxDaTela(); return linhasHTML(ctx.horas, ctx); },
    editar: function (el) {
      var mapa = mapaDe(el.dataset.fx, el.dataset.k);
      if (!mapa) return;
      var v = String(el.value || '').trim();
      if (v === '') delete mapa[el.dataset.hora]; else mapa[el.dataset.hora] = v;
      aposMudar(false);
    },
    agente: function (v) { estado.agente = AGENTES[v] ? v : ''; aposMudar(true); },
    abrirInfusao: abrirInfusao,
    salvarInfusao: salvarInfusao,
    removerInfusao: removerInfusao,
    parar: parar,
    trazer: trazer,
    _confirmarTrazer: confirmarTrazer,
    _sugerirCategoria: function () {
      var nome = (document.getElementById('fx-inf-nome') || {}).value;
      var cat = categoriaDe(nome), sel = document.getElementById('fx-inf-cat');
      if (cat && sel) sel.value = cat;
      if (sel && sel.value !== 'droga') {
        var un = document.getElementById('fx-inf-un');
        if (un && /mcg|mg|UI|TCI/.test(un.value)) un.value = 'mL/h';
      }
    },
    _lerDiluicao: function () {
      var r = lerDiluicao((document.getElementById('fx-inf-dil') || {}).value);
      if (!r) return;
      var c = document.getElementById('fx-inf-conc'), u = document.getElementById('fx-inf-concun');
      if (c) c.value = r.conc;
      if (u) u.value = r.concUn;
    },
    /* horário da coluna mudou → as células vão junto */
    renomearHora: function (de, para) {
      if (!de || !para || de === para) return;
      var mover = function (m) { if (m && Object.prototype.hasOwnProperty.call(m, de)) { if (vazio(m[para])) m[para] = m[de]; delete m[de]; } };
      Object.keys(estado.gases).forEach(function (k) { mover(estado.gases[k]); });
      estado.infusoes.forEach(function (inf) { mover(inf.valores); });
    },
    removerHora: function (h) {
      if (!h || horasDaTela().indexOf(h) >= 0) return;
      Object.keys(estado.gases).forEach(function (k) { delete estado.gases[k][h]; });
      estado.infusoes.forEach(function (inf) { delete inf.valores[h]; });
    },
    temDados: function (st) { return temDados(st ? normalizar(st) : estado); },
    totaisBalanco: totaisBalanco,
    totaisGases: function () { return totaisGases(estado, ctxDaTela()); },
    totaisInfusao: function (id) { var inf = estado.infusoes.find(function (x) { return x.id === id; }); return inf ? totaisInfusao(inf, ctxDaTela()) : null; },
    desenharFaixa: desenharFaixa,
    faixaImagem: faixaImagem,
    linhasMedicacao: linhasMedicacao,
    pintarMedsDaGrade: pintarMedsDaGrade,
    htmlImpressao: htmlImpressao,
    coletar: coletar,
    restaurar: function (st) { estado = normalizar(st); try { pintarMedsDaGrade(); } catch (e) {} },
    limpar: function () { estado = novo(); editando = null; try { pintarMedsDaGrade(); } catch (e) {} },
    _estado: function () { return estado; },
    _lerDiluicaoTexto: lerDiluicao
  };
})();
