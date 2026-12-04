'use strict';
/* ============================================================================
   PACOTE 04/12 — PACIENTE CONECTADO e CONTÁBIL (pedidos dele)

   emailConf — confirmação e lembrete de consulta por e-mail. Mesmo desenho do
     WhatsApp: a chave mora na função `email` do servidor (Secrets do
     Supabase). EXCEÇÃO ÀS REGRAS DE OURO autorizada pelo dono: saem só o
     e-mail do cadastro, o primeiro nome, a data, a hora e o local.

   pacienteConectado — módulo "Paciente conectado": WhatsApp e e-mail num lugar
     só (configuração, próximos compromissos com os botões de envio e o
     histórico de envios e respostas).

   contabil — módulo "Contábil": os lançamentos do mês com a nota fiscal de
     cada um (registrar o número da NFS-e emitida), totais e exportação para o
     contador. A EMISSÃO automática da NFS-e espera o emissor (Focus NFe /
     NFE.io) ser escolhido e configurado — o botão mostra o que falta.
============================================================================ */

window.emailConf = (() => {
  const CFG_KEY = 'medsys.v7.email_cfg';
  const PADRAO = { ativo: false, horasAntes: 24 };
  let timer = null;
  const cfg = () => {
    try { return Object.assign({}, PADRAO, JSON.parse(localStorage.getItem(CFG_KEY) || '{}') || {}); } catch (e) { return Object.assign({}, PADRAO); }
  };
  const salvarCfg = c => { try { localStorage.setItem(CFG_KEY, JSON.stringify(Object.assign({}, cfg(), c))); } catch (e) {} };
  const url = op => {
    const c = (typeof cloud !== 'undefined' && cloud.config) ? cloud.config() : {};
    return String((c && c.url) || '').replace(/\/$/, '') + '/functions/v1/email?op=' + op;
  };
  const org = () => { try { return (typeof ambiente !== 'undefined' && ambiente.id()) || ''; } catch (e) { return ''; } };
  const ehGestor = () => { try { return (auth.usuarioAtual() || {}).role === 'gestor'; } catch (e) { return false; } };
  function pacienteDe(ag) {
    const lst = (typeof store !== 'undefined' && store.list('pacientes')) || [];
    if (ag && ag._patientRef) { const p = lst.find(x => x && (x._id === ag._patientRef || x._patientRef === ag._patientRef)); if (p) return p; }
    const n = utils.semAcento(String((ag && ag.paciente) || '')).trim();
    return n ? lst.find(x => x && utils.semAcento(String(x.nome || '')).trim() === n) || null : null;
  }
  const emailDe = ag => String((pacienteDe(ag) || {}).email || '').trim();
  const dataBR = iso => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || '')); return m ? m[3] + '/' + m[2] + '/' + m[1] : ''; };
  const nomeClinica = () => { try { return (clinica && (clinica.nomeClinica || clinica.nome)) || ''; } catch (e) { return ''; } };

  async function chamar(op, corpo) {
    if (!(await cloud._garantirToken())) throw new Error(cloud.motivoSemToken());
    const s = cloud.session();
    let r, d;
    try {
      r = await fetch(url(op), {
        method: corpo ? 'POST' : 'GET',
        headers: Object.assign({}, cloud._headers(false), { Authorization: 'Bearer ' + s.access_token }, corpo ? { 'Content-Type': 'application/json' } : {}),
        body: corpo ? JSON.stringify(corpo) : undefined
      });
      d = await r.json().catch(() => ({}));
    } catch (e) { throw new Error('Não consegui falar com a função de e-mail: ' + e.message); }
    if (r.status === 404 && !(d && d.erro)) throw new Error('A função "email" ainda não foi publicada no Supabase. Veja o passo a passo do e-mail.');
    if (!r.ok) throw new Error((d && d.erro) || ('E-mail: erro ' + r.status));
    return d || {};
  }
  async function enviar(agId, opts) {
    opts = opts || {};
    const tipo = opts.tipo === 'lembrete' ? 'lembrete' : 'confirmacao';
    const ag = store.getById('agenda', agId);
    if (!ag) { if (!opts.silencioso) toast('Compromisso não encontrado', 'warn'); return null; }
    const email = emailDe(ag);
    if (!email) { if (!opts.silencioso) toast('O cadastro de ' + (ag.paciente || 'paciente') + ' não tem e-mail — complete o cadastro.', 'warn'); return null; }
    if (!opts.silencioso && !window.confirm('Enviar ' + (tipo === 'lembrete' ? 'o lembrete' : 'a confirmação') + ' da consulta por e-mail para ' + (ag.paciente || '') + ' (' + email + ')?\n\nSai só o primeiro nome, a data, a hora e o local.')) return null;
    try {
      const d = await chamar('enviar', { org: org(), tipo, email, nome: ag.paciente || '', data: dataBR(ag.data), hora: String(ag.hora || '').slice(0, 5), local: ag.local || '', clinica: nomeClinica() });
      const atual = store.getById('agenda', agId) || ag;
      atual._email = Object.assign({}, atual._email || {}, { enviadaEm: new Date().toISOString(), id: d.id || '', tipo, estado: 'enviada' });
      store.save('agenda', atual);
      if (!opts.silencioso) toast('✉️ E-mail enviado', 'success');
      return d;
    } catch (e) {
      if (!opts.silencioso) toast(e.message, 'error');
      return null;
    }
  }
  function pendentesAutomaticos(agora) {
    const c = cfg();
    if (!c.ativo) return [];
    const t0 = (agora || new Date()).getTime(), lim = t0 + (Number(c.horasAntes) || 24) * 3600e3;
    return (store.list('agenda') || []).filter(ag => {
      if (!ag || !ag._id || !ag.data || !ag.hora || (ag.status && ['cancelado', 'realizado'].indexOf(ag.status) >= 0) || (ag._email && ag._email.enviadaEm)) return false;
      const t = new Date(ag.data + 'T' + String(ag.hora).slice(0, 5) + ':00').getTime();
      return Number.isFinite(t) && t > t0 && t <= lim && !!emailDe(ag);
    });
  }
  async function enviarAutomaticos() {
    let n = 0;
    for (const ag of pendentesAutomaticos().slice(0, 50)) { if (await enviar(ag._id, { silencioso: true, tipo: 'lembrete' })) n++; }
    return n;
  }
  function pintarAjustes() {
    const c = cfg();
    const at = document.getElementById('em-ativo'), hr = document.getElementById('em-horas');
    if (at) { at.checked = !!c.ativo; at.disabled = !ehGestor(); }
    if (hr) { hr.value = String(c.horasAntes || 24); hr.disabled = !ehGestor(); }
  }
  function definir() {
    if (!ehGestor()) { toast('Só o gestor muda o e-mail da clínica', 'warn'); pintarAjustes(); return; }
    const at = document.getElementById('em-ativo'), hr = document.getElementById('em-horas');
    salvarCfg({ ativo: !!(at && at.checked), horasAntes: Number(hr && hr.value) || 24 });
    toast(cfg().ativo ? '✉️ Lembrete automático por e-mail ligado: ' + cfg().horasAntes + ' h antes' : 'Lembrete por e-mail desligado');
  }
  async function testar() {
    const el = document.getElementById('em-estado');
    try {
      const d = await chamar('health&org=' + encodeURIComponent(org()));
      if (el) el.textContent = !d.configurada ? '⚠️ Função publicada, mas sem as chaves (Secrets) no Supabase.'
        : !d.clinicaLiberada ? '⚠️ Chaves ok, mas este ambiente não está em EMAIL_ORGS.' : '✅ E-mail pronto para este ambiente.';
    } catch (e) { if (el) el.textContent = '❌ ' + e.message; }
  }
  function ciclo() {
    clearTimeout(timer);
    timer = setTimeout(async () => { try { await enviarAutomaticos(); } catch (e) {} ciclo(); }, 10 * 60e3);
  }
  if (typeof window !== 'undefined') setTimeout(ciclo, 25000);
  return { cfg, salvarCfg, enviar, pendentesAutomaticos, enviarAutomaticos, pintarAjustes, definir, testar, emailDe };
})();

window.pacienteConectado = (() => {
  const esc = s => utils.escapeHTML(String(s == null ? '' : s));
  const dataBR = iso => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || '')); return m ? m[3] + '/' + m[2] : ''; };
  const WA = { enviada: '📤 enviada', entregue: '📬 entregue', lida: '👀 lida', respondida: '💬 respondeu', falhou: '⚠️ falhou' };
  function proximos(dias) {
    const hoje = utils.hojeISO();
    const lim = new Date(Date.now() + (dias || 7) * 864e5).toISOString().slice(0, 10);
    return (store.list('agenda') || []).filter(a => a && a.data && a.data >= hoje && a.data <= lim && a.status !== 'cancelado')
      .sort((a, b) => (a.data + (a.hora || '')).localeCompare(b.data + (b.hora || '')));
  }
  function historico(dias) {
    const corte = new Date(Date.now() - (dias || 60) * 864e5).toISOString();
    const quando = a => Math.max(Date.parse((a._wa || {}).enviadaEm || '') || 0, Date.parse((a._email || {}).enviadaEm || '') || 0);
    return (store.list('agenda') || []).filter(a => a && ((a._wa && a._wa.enviadaEm && a._wa.enviadaEm >= corte) || (a._email && a._email.enviadaEm && a._email.enviadaEm >= corte)))
      .sort((a, b) => quando(b) - quando(a));
  }
  function waTxt(a) {
    const w = a._wa || {};
    if (!w.enviadaEm) return '—';
    if (w.resposta) return '💬 ' + esc(w.resposta) + (w.pediuRemarcar ? ' ⚠️' : '');
    return WA[w.estado] || esc(w.estado || 'enviada');
  }
  function render() {
    const host = document.getElementById('cx-conteudo');
    if (!host) return;
    const box = document.getElementById('wa-ajustes');
    const waHost = document.getElementById('cx-wa-host');
    if (box && waHost && !waHost.contains(box)) waHost.appendChild(box);
    try { whatsappConf.pintarAjustes(); } catch (e) {}
    try { emailConf.pintarAjustes(); } catch (e) {}
    const prox = proximos(7);
    const temWa = a => { try { return !!whatsappConf.telefoneDe(a); } catch (e) { return false; } };
    const temEm = a => { try { return !!emailConf.emailDe(a); } catch (e) { return false; } };
    const linhasProx = prox.map(a => '<tr><td>' + esc(dataBR(a.data)) + ' ' + esc(String(a.hora || '').slice(0, 5)) + '</td><td>' + esc(a.paciente || '') + '</td><td>' + waTxt(a) + '</td><td>' +
      ((a._email && a._email.enviadaEm) ? '✉️ ' + esc(a._email.tipo === 'lembrete' ? 'lembrete' : 'confirmação') : '—') + '</td><td style="white-space:nowrap">' +
      (temWa(a) ? '<button type="button" class="btn btn-xs" data-cx-wa="' + esc(a._id) + '" title="Confirmação pelo WhatsApp">📲</button> ' : '<small title="Sem celular no cadastro">sem celular</small> ') +
      (temEm(a) ? '<button type="button" class="btn btn-xs" data-cx-em="' + esc(a._id) + '" title="Confirmação por e-mail">✉️</button>' : '<small title="Sem e-mail no cadastro">sem e-mail</small>') +
      '</td></tr>').join('');
    const hist = historico(60).slice(0, 80).map(a => '<tr><td>' + esc(dataBR(a.data)) + '</td><td>' + esc(a.paciente || '') + '</td><td>' + waTxt(a) + '</td><td>' +
      ((a._email && a._email.enviadaEm) ? '✉️ enviado' : '—') + '</td></tr>').join('');
    host.innerHTML =
      '<section class="card no-collapse"><div class="card-body">' +
        '<h3 class="at-tit" style="margin-top:0">📅 Próximos 7 dias</h3>' +
        (linhasProx ? '<div class="dyn-table-wrap"><table class="dash-detail-table"><thead><tr><th>Quando</th><th>Paciente</th><th>WhatsApp</th><th>E-mail</th><th>Enviar</th></tr></thead><tbody>' + linhasProx + '</tbody></table></div>'
          : '<p class="at-vazio">Nada na agenda dos próximos 7 dias.</p>') +
        '<h3 class="at-tit">🕒 Envios e respostas (60 dias)</h3>' +
        (hist ? '<div class="dyn-table-wrap"><table class="dash-detail-table"><thead><tr><th>Data</th><th>Paciente</th><th>WhatsApp</th><th>E-mail</th></tr></thead><tbody>' + hist + '</tbody></table></div>'
          : '<p class="at-vazio">Nenhum envio ainda.</p>') +
      '</div></section>';
    if (!host._cxLigado) {
      host._cxLigado = true;
      host.addEventListener('click', ev => {
        const w = ev.target.closest('[data-cx-wa]'); if (w) { whatsappConf.enviar(w.dataset.cxWa).then(() => render()); return; }
        const m = ev.target.closest('[data-cx-em]'); if (m) { emailConf.enviar(m.dataset.cxEm).then(() => render()); }
      });
    }
  }
  async function atualizarRespostas() {
    try { await whatsappConf.verificarRespostas(); } catch (e) {}
    render();
  }
  return { render, proximos, historico, atualizarRespostas };
})();

window.contabil = (() => {
  const esc = s => utils.escapeHTML(String(s == null ? '' : s));
  const num = v => { const n = parseFloat(String(v == null ? '' : v).replace(',', '.')); return Number.isFinite(n) ? n : 0; };
  const rs = v => { try { return historico._fmtRS(v); } catch (e) { return 'R$ ' + num(v).toFixed(2); } };
  let mes = null;
  const mesAtual = () => mes || utils.hojeISO().slice(0, 7);
  /* competência: recebido conta no mês do recebimento; não recebido, no do atendimento */
  const competencia = f => String(f.data_recebimento || f.data_pagamento || f.data_proc || '').slice(0, 7);
  const recebido = f => !!f.pago || ['recebido', 'parcial', 'finalizado'].indexOf(String(f.status || '')) >= 0 || num(f.valor_recebido) > 0;
  function doMes(m) {
    m = m || mesAtual();
    return (store.list('financeiro') || []).filter(f => f && competencia(f) === m && f.status !== 'cortesia')
      .sort((a, b) => String(a.data_proc || '').localeCompare(String(b.data_proc || '')));
  }
  function totais(m) {
    const l = doMes(m);
    const t = { lancamentos: l.length, previsto: 0, recebido: 0, comNota: 0, semNota: 0, valorComNota: 0 };
    l.forEach(f => {
      t.previsto += num(f.valor_previsto);
      if (recebido(f)) t.recebido += num(f.valor_recebido);
      if (f.nfse && f.nfse.numero && f.nfse.situacao !== 'cancelada') { t.comNota++; t.valorComNota += num(f.nfse.valor || f.valor_recebido || f.valor_previsto); }
      else if (recebido(f)) t.semNota++;
    });
    ['previsto', 'recebido', 'valorComNota'].forEach(k => { t[k] = Number(t[k].toFixed(2)); });
    return t;
  }
  function registrarNota(id, dados) {
    const f = store.getById('financeiro', id);
    if (!f) return null;
    dados = dados || {};
    const numero = String(dados.numero || '').trim().slice(0, 40);
    if (!numero) { toast('Informe o número da nota', 'warn'); return null; }
    let por = '';
    try { por = (auth.usuarioAtual() || {}).usuario || ''; } catch (e) {}
    const novo = Object.assign({}, f, { nfse: { numero, data: dados.data || utils.hojeISO(), valor: num(dados.valor) || num(f.valor_recebido) || num(f.valor_previsto),
      situacao: 'registrada', registradaEm: new Date().toISOString(), por } });
    const salvo = store.save('financeiro', novo);
    try { store.notificarNuvem(salvo, 'Nota fiscal registrada', { silencioso: true }); } catch (e) {}
    return salvo;
  }
  function cancelarNota(id) {
    const f = store.getById('financeiro', id);
    if (!f || !f.nfse) return null;
    if (!window.confirm('Marcar a nota ' + f.nfse.numero + ' como cancelada?')) return null;
    const salvo = store.save('financeiro', Object.assign({}, f, { nfse: Object.assign({}, f.nfse, { situacao: 'cancelada', canceladaEm: new Date().toISOString() }) }));
    render();
    return salvo;
  }
  function abrirRegistrar(id) {
    const f = store.getById('financeiro', id);
    if (!f) return;
    modal.open('🧾 Registrar nota fiscal — ' + esc(f.paciente || ''),
      '<p style="font-size:.84rem;color:var(--text-soft);margin:0 0 10px">Para a nota emitida fora do Soft (portal da prefeitura, emissor do contador). Fica gravada no lançamento.</p>' +
      '<div class="form-grid"><div class="field col-4"><label>Número</label><input type="text" id="ct-num"></div>' +
      '<div class="field col-4"><label>Data de emissão</label><input type="date" id="ct-data" value="' + esc(utils.hojeISO()) + '"></div>' +
      '<div class="field col-4"><label>Valor (R$)</label><input type="number" step="0.01" id="ct-valor" value="' + esc(num(f.valor_recebido) || num(f.valor_previsto) || '') + '"></div></div>',
      '<button type="button" class="btn btn-primary" data-ct-ok="1">Registrar</button><button type="button" class="btn" data-ct-x="1">Cancelar</button>');
    const raiz = document.getElementById('modal') || document;
    const ok = raiz.querySelector('[data-ct-ok]'), x = raiz.querySelector('[data-ct-x]');
    if (ok) ok.addEventListener('click', () => {
      const r = registrarNota(id, { numero: (document.getElementById('ct-num') || {}).value, data: (document.getElementById('ct-data') || {}).value, valor: (document.getElementById('ct-valor') || {}).value });
      if (r) { modal.close(); toast('🧾 Nota registrada', 'success'); render(); }
    });
    if (x) x.addEventListener('click', () => modal.close());
  }
  /* EMISSÃO AUTOMÁTICA: espera o emissor. Diz o que falta, passo a passo. */
  function emitir() {
    modal.open('🧾 Emitir NFS-e pelo Soft',
      '<p style="font-size:.88rem;margin:0 0 8px">A emissão automática ainda não está ligada. Falta:</p>' +
      '<ol style="font-size:.84rem;margin:0 0 8px 18px;line-height:1.55">' +
        '<li>Confirmar com o contador <b>como você recebe</b> (cooperativa, pessoa física ou CNPJ) e a <b>cidade</b> da empresa.</li>' +
        '<li>Inscrição municipal e emissão de NFS-e liberada na prefeitura (ou Emissor Nacional).</li>' +
        '<li>Certificado digital <b>A1</b> da empresa (e-CNPJ).</li>' +
        '<li>Conta no emissor (Focus NFe ou NFE.io), com o certificado enviado no painel dele, e a chave da API nos <b>Secrets do Supabase</b>.</li>' +
        '<li>Teste no ambiente de homologação, depois produção.</li>' +
      '</ol><p style="font-size:.8rem;color:var(--text-mute);margin:0">Enquanto isso, registre aqui o número das notas emitidas fora (🧾 Registrar) — os totais e a exportação para o contador já funcionam.</p>',
      '<button type="button" class="btn" data-ct-x="1">Entendi</button>');
    const x = (document.getElementById('modal') || document).querySelector('[data-ct-x]');
    if (x) x.addEventListener('click', () => modal.close());
  }
  function csv(m) {
    const cel = v => { const t = String(v == null ? '' : v); return /[";\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; };
    const linhas = [['Data atendimento', 'Paciente', 'Convênio/Tomador', 'Procedimento', 'Previsto', 'Recebido', 'Data recebimento', 'NFS-e', 'Data NFS-e', 'Situação NFS-e']];
    doMes(m).forEach(f => linhas.push([f.data_proc || '', f.paciente || '', f.convenio || '', f.procedimento || '', num(f.valor_previsto).toFixed(2).replace('.', ','),
      num(f.valor_recebido).toFixed(2).replace('.', ','), f.data_recebimento || '', (f.nfse && f.nfse.numero) || '', (f.nfse && f.nfse.data) || '', (f.nfse && f.nfse.situacao) || '']));
    return '﻿' + linhas.map(l => l.map(cel).join(';')).join('\r\n');
  }
  function exportar() {
    const m = mesAtual();
    const blob = new Blob([csv(m)], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = 'contabil-' + m + '.csv';
    document.body.appendChild(a); a.click();
    setTimeout(() => { try { document.body.removeChild(a); URL.revokeObjectURL(a.href); } catch (e) {} }, 1500);
    toast('⬇️ Planilha do mês para o contador', 'success');
  }
  function mudarMes(v) { if (/^\d{4}-\d{2}$/.test(String(v || ''))) { mes = v; render(); } }
  function render() {
    const host = document.getElementById('ct-conteudo');
    if (!host) return;
    const m = mesAtual(), t = totais(m), l = doMes(m);
    const sit = f => !f.nfse ? (recebido(f) ? '<span style="color:#b26a00">sem nota</span>' : '—')
      : f.nfse.situacao === 'cancelada' ? '<s>' + esc(f.nfse.numero) + '</s> cancelada' : '🧾 ' + esc(f.nfse.numero) + ' <small>' + esc(utils.formatarData ? utils.formatarData(f.nfse.data) : f.nfse.data) + '</small>';
    const linhas = l.map(f => '<tr><td>' + esc(f.data_proc ? utils.formatarData(f.data_proc) : '') + '</td><td>' + esc(f.paciente || '') + '</td><td>' + esc(f.convenio || '') + '</td>' +
      '<td style="text-align:right">' + rs(num(f.valor_previsto)) + '</td><td style="text-align:right">' + (recebido(f) ? rs(num(f.valor_recebido)) : '—') + '</td><td>' + sit(f) + '</td>' +
      '<td style="white-space:nowrap">' + (f.nfse && f.nfse.situacao !== 'cancelada'
        ? '<button type="button" class="btn btn-xs" data-ct-cancelar="' + esc(f._id) + '">Cancelar nota</button>'
        : '<button type="button" class="btn btn-xs" data-ct-registrar="' + esc(f._id) + '">🧾 Registrar</button>') + '</td></tr>').join('');
    host.innerHTML =
      '<section class="card no-collapse"><div class="card-body">' +
        '<div style="display:flex;flex-wrap:wrap;gap:10px;align-items:center;margin-bottom:10px">' +
          '<label style="font-size:.84rem;font-weight:600">Mês <input type="month" id="ct-mes" value="' + esc(m) + '"></label>' +
          '<button type="button" class="btn btn-sm" data-ct-exportar="1">⬇️ Exportar para o contador</button>' +
          '<button type="button" class="btn btn-sm btn-primary" data-ct-emitir="1">🧾 Emitir NFS-e</button>' +
        '</div>' +
        '<div class="mp-cab-dados" style="margin-bottom:10px;font-size:.9rem">' +
          '<span><small>Lançamentos</small> <b>' + t.lancamentos + '</b></span><span><small>Previsto</small> <b>' + rs(t.previsto) + '</b></span>' +
          '<span><small>Recebido</small> <b>' + rs(t.recebido) + '</b></span><span><small>Com nota</small> <b>' + t.comNota + '</b> (' + rs(t.valorComNota) + ')</span>' +
          '<span><small>Recebidos sem nota</small> <b>' + t.semNota + '</b></span></div>' +
        (linhas ? '<div class="dyn-table-wrap"><table class="dash-detail-table"><thead><tr><th>Atendimento</th><th>Paciente</th><th>Convênio / tomador</th><th style="text-align:right">Previsto</th><th style="text-align:right">Recebido</th><th>NFS-e</th><th></th></tr></thead><tbody>' + linhas + '</tbody></table></div>'
          : '<p class="at-vazio">Nenhum lançamento neste mês.</p>') +
      '</div></section>';
    if (!host._ctLigado) {
      host._ctLigado = true;
      host.addEventListener('click', ev => {
        const r = ev.target.closest('[data-ct-registrar]'); if (r) { abrirRegistrar(r.dataset.ctRegistrar); return; }
        const c = ev.target.closest('[data-ct-cancelar]'); if (c) { cancelarNota(c.dataset.ctCancelar); return; }
        if (ev.target.closest('[data-ct-exportar]')) { exportar(); return; }
        if (ev.target.closest('[data-ct-emitir]')) emitir();
      });
      host.addEventListener('change', ev => { if (ev.target && ev.target.id === 'ct-mes') mudarMes(ev.target.value); });
    }
  }
  return { render, doMes, totais, registrarNota, cancelarNota, csv, exportar, emitir, mudarMes, competencia };
})();
