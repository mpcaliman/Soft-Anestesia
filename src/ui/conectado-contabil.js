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

/* 💬 Mensagens prontas: modelos com {nome} {data} {hora} {local} {link},
   enviados pelo WhatsApp do aparelho (wa.me) — sem a API da Meta */
window.msgProntas = (() => {
  const KEY = 'medsys.v7.msg_prontas';
  const PADRAO = [
    { t: 'Confirmação', txt: 'Olá, {nome}! Sua consulta está marcada para {data} às {hora}, em {local}. Você confirma?' },
    { t: 'Jejum', txt: 'Olá, {nome}! Lembrete do jejum para o seu procedimento em {data}: sólidos até 8 h antes e líquidos claros até 2 h antes. Qualquer dúvida, estamos à disposição.' },
    { t: 'Portal (assinar o termo)', txt: 'Olá, {nome}! Pelo link abaixo você remarca ou desmarca a consulta e assina o termo de consentimento (entre com CPF e data de nascimento): {link}' },
    { t: 'Pós-operatório', txt: 'Olá, {nome}! Como você está se sentindo depois do procedimento? Se tiver dor, náusea ou qualquer dúvida, responda esta mensagem.' }
  ];
  /* sempre à mão na Agenda, mesmo para quem já editou a própria lista */
  const FIXAS = [
    { t: 'Lembrete da consulta', txt: 'Olá, {nome}! Lembrete: sua consulta é em {data} às {hora}, em {local}. Até lá!' },
    { t: 'Remarcar', txt: 'Olá, {nome}! Precisamos remarcar a sua consulta de {data} às {hora}. Qual dia e horário ficam bons para você? Se preferir, escolha pelo link: {link}' },
    { t: 'Desmarcação', txt: 'Olá, {nome}! Sua consulta de {data} às {hora} foi desmarcada. Para marcar de novo, responda esta mensagem ou use o link: {link}' }
  ];
  const lista = () => { try { const x = JSON.parse(localStorage.getItem(KEY) || 'null'); return Array.isArray(x) && x.length ? x : PADRAO.slice(); } catch (e) { return PADRAO.slice(); } };
  const salvar = l => { try { localStorage.setItem(KEY, JSON.stringify(l)); } catch (e) {} };
  const dataBR = iso => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || '')); return m ? m[3] + '/' + m[2] + '/' + m[1] : ''; };
  function preencher(txt, ag) {
    const link = (window.portalPaciente && portalPaciente.link()) || '';
    return String(txt || '').replace(/\{nome\}/g, String((ag && ag.paciente) || '').split(' ')[0]).replace(/\{data\}/g, dataBR(ag && ag.data))
      .replace(/\{hora\}/g, String((ag && ag.hora) || '').slice(0, 5)).replace(/\{local\}/g, (ag && ag.local) || 'o consultório').replace(/\{link\}/g, link);
  }
  function escolher(agId) {
    const ag = store.getById('agenda', agId); if (!ag) return;
    const esc = s => utils.escapeHTML(String(s == null ? '' : s));
    const proprias = lista(), titulos = proprias.map(m => String(m.t || '').toLowerCase());
    const todas = proprias.concat(FIXAS.filter(f => titulos.indexOf(f.t.toLowerCase()) < 0));
    const conf = '<button type="button" class="btn btn-primary" style="text-align:left;white-space:normal" data-mp-conf><b>📲 Confirmação com botões (WhatsApp da clínica)</b><br>' +
      '<small>O paciente responde Confirmar / Remarcar / Cancelar e a Agenda se atualiza sozinha.</small></button>';
    modal.open('💬 Mensagem para ' + esc(ag.paciente || ''), '<div style="display:grid;gap:8px">' + conf +
      '<p style="font-size:.78rem;color:var(--text-mute);margin:4px 0 0">Ou uma mensagem pronta pelo WhatsApp deste aparelho:</p>' + todas.map((m, i) =>
      '<button type="button" class="btn" style="text-align:left;white-space:normal" data-mp="' + i + '"><b>' + esc(m.t) + '</b><br><small>' + esc(preencher(m.txt, ag)) + '</small></button>').join('') + '</div>',
      '<button type="button" class="btn" data-mp-ed>✏️ Editar mensagens</button><button type="button" class="btn" data-mp-x>Fechar</button>');
    const raiz = document.getElementById('modal') || document;
    raiz.querySelectorAll('[data-mp]').forEach(b => b.addEventListener('click', () => {
      const m = todas[Number(b.dataset.mp)]; modal.close(); if (!m) return;
      portalPaciente.whatsapp(agId, preencher(m.txt, ag));
      registrarContato(agId, 'whatsapp-aparelho', m.t);
    }));
    raiz.querySelector('[data-mp-conf]').addEventListener('click', () => { modal.close(); try { whatsappConf.enviar(agId); } catch (e) {} });
    raiz.querySelector('[data-mp-ed]').addEventListener('click', () => { modal.close(); editar(); });
    raiz.querySelector('[data-mp-x]').addEventListener('click', () => modal.close());
  }
  /* o contato feito fica no compromisso (aparece em Paciente conectado → 📇 Contatos) */
  function registrarContato(agId, canal, tipo) {
    try {
      const a = store.getById('agenda', agId); if (!a) return;
      let por = ''; try { por = (auth.usuarioAtual() || {}).usuario || ''; } catch (e) {}
      a._contatos = (Array.isArray(a._contatos) ? a._contatos : []).concat([{ em: new Date().toISOString(), canal, tipo: String(tipo || '').slice(0, 60), por }]).slice(-30);
      store.save('agenda', a);
    } catch (e) {}
  }
  function editar() {
    const esc = s => utils.escapeHTML(String(s == null ? '' : s));
    const linha = m => '<div class="mp-linha" style="border:1px solid var(--border);border-radius:8px;padding:8px;margin:0 0 8px"><input type="text" data-mp-t value="' + esc(m.t) + '" placeholder="Título" style="width:100%;margin-bottom:4px">' +
      '<textarea data-mp-txt rows="3" style="width:100%">' + esc(m.txt) + '</textarea><button type="button" class="btn btn-xs btn-danger" data-mp-tirar>Remover</button></div>';
    modal.open('✏️ Mensagens prontas', '<p style="font-size:.8rem;color:var(--text-mute);margin:0 0 8px">Campos automáticos: {nome} {data} {hora} {local} {link}</p><div id="mp-lista">' + lista().map(linha).join('') + '</div>' +
      '<button type="button" class="btn btn-sm" data-mp-mais>+ Mensagem</button>', '<button type="button" class="btn" data-mp-x>Cancelar</button><button type="button" class="btn btn-primary" data-mp-ok>Salvar</button>');
    const raiz = document.getElementById('modal') || document, host = raiz.querySelector('#mp-lista');
    raiz.querySelector('[data-mp-mais]').addEventListener('click', () => host.insertAdjacentHTML('beforeend', linha({ t: '', txt: '' })));
    host.addEventListener('click', ev => { const b = ev.target.closest('[data-mp-tirar]'); if (b) b.closest('.mp-linha').remove(); });
    raiz.querySelector('[data-mp-x]').addEventListener('click', () => modal.close());
    raiz.querySelector('[data-mp-ok]').addEventListener('click', () => {
      const l = Array.from(host.querySelectorAll('.mp-linha')).map(d => ({ t: d.querySelector('[data-mp-t]').value.trim(), txt: d.querySelector('[data-mp-txt]').value.trim() })).filter(m => m.t && m.txt);
      salvar(l); modal.close(); toast('💬 Mensagens prontas salvas', 'success');
    });
  }
  return { lista, preencher, escolher, editar, registrarContato };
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
  /* ===== CENTRAL DA INTERAÇÃO COM O PACIENTE (pedido dele, 10/12) =====
     🔔 Novidades — o espelho de tudo que chegou (portal, espera, cadastros,
        termos, respostas do WhatsApp), cada um com a ação;
     📇 Contatos — o que foi enviado a cada paciente e o que ele respondeu;
     ✏️ Textos — o que o paciente lê no portal e as mensagens prontas;
     ⚙️ Configurações — portal, WhatsApp, e-mail, agenda online. */
  let abaAtual = 'novidades', busca = '', tcleFiltro = 'pendentes';
  const quando = iso => { const d = Date.parse(iso || ''); return d ? new Date(d).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : ''; };
  const pp = () => window.portalPaciente || null;
  function aba(nome) {
    abaAtual = ['novidades', 'contatos', 'tcle', 'textos', 'config'].indexOf(nome) >= 0 ? nome : 'novidades';
    render();
  }
  /* contatos feitos: WhatsApp da clínica, e-mail, mensagens pelo aparelho e as respostas */
  function contatos(dias) {
    const corte = new Date(Date.now() - (dias || 90) * 864e5).toISOString();
    const ev = [];
    (store.list('agenda') || []).forEach(a => {
      if (!a) return;
      const w = a._wa || {}, m = a._email || {};
      if (w.enviadaEm) ev.push({ em: w.enviadaEm, a, canal: '📲 WhatsApp da clínica', txt: 'Confirmação com botões' + (w.estado ? ' · ' + (WA[w.estado] || w.estado) : '') });
      if (w.resposta) ev.push({ em: w.respondidaEm || w.enviadaEm, a, canal: '💬 Resposta', txt: String(w.resposta) + (w.pediuRemarcar ? ' (pediu para remarcar)' : '') });
      if (m.enviadaEm) ev.push({ em: m.enviadaEm, a, canal: '✉️ E-mail', txt: m.tipo === 'lembrete' ? 'Lembrete' : 'Confirmação' });
      (Array.isArray(a._contatos) ? a._contatos : []).forEach(c => ev.push({ em: c.em, a, canal: c.canal === 'whatsapp-aparelho' ? '💬 WhatsApp do aparelho' : (c.canal || 'contato'), txt: (c.tipo || '') + (c.por ? ' · por ' + c.por : '') }));
    });
    return ev.filter(e => String(e.em || '') >= corte).sort((x, y) => String(y.em).localeCompare(String(x.em)));
  }
  /* 💬 para o paciente que chegou pelo link: o celular do CADASTRO */
  function pacWhats(id) {
    const p = store.getById('pacientes', id); if (!p) return;
    const P = pp();
    if (!P || !P.celValido || !P.celValido(p.telefone)) { toast(p.telefone ? '📵 Celular incompleto ou inválido no cadastro — corrija em Conferir.' : 'Sem celular no cadastro.', 'warn'); return; }
    const nome = String(p.nome || '').trim().split(/\s+/)[0] || '';
    const txt = 'Olá' + (nome ? ', ' + nome : '') + '! Recebemos o seu cadastro pelo link. Qualquer dúvida, é só responder esta mensagem.';
    window.open(P.waLink(p.telefone, txt), '_blank', 'noopener');
  }
  /* ✔ tirar da lista: marca como visto, sem mudar nenhum dado do cadastro */
  function pacTirar(ids) {
    ids = (ids || []).filter(Boolean); if (!ids.length) return;
    if (!window.confirm(ids.length === 1 ? 'Tirar este paciente da lista de cadastros para conferir? O cadastro continua como está.'
      : 'Tirar os ' + ids.length + ' pacientes da lista de cadastros para conferir? Os cadastros continuam como estão.')) return;
    ids.forEach(id => { try { if (P0()) P0().atualizarCadastro(id, { _conferir: undefined, _atualizacaoSugerida: undefined }); } catch (e) {} });
    toast(ids.length === 1 ? '✔ Tirado da lista' : '✔ ' + ids.length + ' tirados da lista', 'success');
    try { render(); } catch (e) {}
    try { pp().pintarAlertas(); } catch (e) {}
  }
  const P0 = () => pp();
  function novidades() {
    const out = [];
    const P = pp();
    try { if (P) out.push(P.htmlAlertas()); } catch (e) {}
    try { if (P) out.push(P.htmlEspera()); } catch (e) {}
    try { if (P && P.htmlTclePendentes) out.push(P.htmlTclePendentes()); } catch (e) {}
    /* cadastros que chegaram pelo link ou com atualização sugerida */
    const cad = (store.list('pacientes') || []).filter(p => p && (p._conferir || p._atualizacaoSugerida));
    /* (18/12) cada linha: Conferir (ficha editável), 💬 WhatsApp e ✔ Tirar da lista */
    if (cad.length) out.push('<h3 class="at-tit">🆕 Cadastros para conferir (' + cad.length + ') <button type="button" class="btn btn-xs" data-cx-pacokall="1" title="Marca todos como vistos, sem mudar nada nos cadastros">📋 Tirar todos da lista</button></h3>' + cad.map(p => {
      const chegou = String(p._createdAt || '').slice(0, 10);
      return '<div class="cx-item"><span><b>' + esc(p.nome || '') + '</b> · ' +
        (p._conferir ? 'novo pelo link' : 'atualização sugerida pelo paciente') +
        (p.telefone ? ' · ' + esc(p.telefone) : '') + (chegou ? ' · chegou ' + esc(dataBR(chegou)) : '') + '</span>' +
        '<button type="button" class="btn btn-xs" data-cx-pac="' + esc(p._id) + '">Conferir</button>' +
        '<button type="button" class="btn btn-xs" data-cx-pacwa="' + esc(p._id) + '">💬 WhatsApp</button>' +
        '<button type="button" class="btn btn-xs" data-cx-pacok="' + esc(p._id) + '" title="Marca como visto, sem mudar nada no cadastro">✔ Tirar da lista</button></div>';
    }).join(''));
    /* respostas do WhatsApp dos últimos 7 dias */
    const corte = new Date(Date.now() - 7 * 864e5).toISOString();
    const resp = (store.list('agenda') || []).filter(a => a && a._wa && a._wa.resposta && String(a._wa.respondidaEm || a._wa.enviadaEm || '') >= corte);
    if (resp.length) out.push('<h3 class="at-tit">💬 Respostas do WhatsApp (7 dias)</h3>' + resp.map(a => '<div class="cx-item"><span><b>' + esc(a.paciente || '') + '</b> · ' + esc(dataBR(a.data)) + ' ' + esc(String(a.hora || '').slice(0, 5)) +
      ' → ' + esc(a._wa.resposta) + (a._wa.pediuRemarcar ? ' <b style="color:#b26a00">pediu para remarcar</b>' : '') + '</span><button type="button" class="btn btn-xs" data-cx-ag="' + esc(a._id) + '">Abrir</button>' +
      '<button type="button" class="btn btn-xs" data-cx-msg="' + esc(a._id) + '">💬</button></div>').join(''));
    const html = out.filter(Boolean).join('');
    return html || '<p class="at-vazio">Nada novo. Quando o paciente agendar, remarcar, desmarcar, entrar na lista de espera, assinar o termo ou responder o WhatsApp, aparece aqui.</p>';
  }
  function contarNovidades() {
    let n = 0;
    try { n += (pp() && pp().alertas().length) || 0; } catch (e) {}
    try { n += (store.list('pacientes') || []).filter(p => p && (p._conferir || p._atualizacaoSugerida)).length; } catch (e) {}
    return n;
  }
  function htmlContatos() {
    const prox = proximos(7);
    const temWa = a => { try { return !!whatsappConf.telefoneDe(a); } catch (e) { return false; } };
    const temEm = a => { try { return !!emailConf.emailDe(a); } catch (e) { return false; } };
    const linhasProx = prox.map(a => '<tr><td>' + esc(dataBR(a.data)) + ' ' + esc(String(a.hora || '').slice(0, 5)) + '</td><td>' + esc(a.paciente || '') + '</td><td>' + waTxt(a) + '</td><td>' +
      ((a._email && a._email.enviadaEm) ? '✉️ ' + esc(a._email.tipo === 'lembrete' ? 'lembrete' : 'confirmação') : '—') + '</td><td style="white-space:nowrap">' +
      (temWa(a) ? '<button type="button" class="btn btn-xs" data-cx-wa="' + esc(a._id) + '" title="Confirmação pelo WhatsApp">📲</button> ' : '<small title="Sem celular no cadastro">sem celular</small> ') +
      (temEm(a) ? '<button type="button" class="btn btn-xs" data-cx-em="' + esc(a._id) + '" title="Confirmação por e-mail">✉️</button>' : '<small title="Sem e-mail no cadastro">sem e-mail</small>') +
      ' <button type="button" class="btn btn-xs" data-cx-msg="' + esc(a._id) + '" title="Mensagem pronta pelo WhatsApp deste aparelho">💬</button>' +
      '</td></tr>').join('');
    const q = utils.semAcento(busca || '').toLowerCase().trim();
    const ev = contatos(90).filter(e => !q || utils.semAcento(String(e.a.paciente || '')).toLowerCase().indexOf(q) >= 0);
    const linhasEv = ev.slice(0, 200).map(e => '<tr><td>' + esc(quando(e.em)) + '</td><td>' + esc(e.a.paciente || '') + '<br><small>consulta ' + esc(dataBR(e.a.data)) + ' ' + esc(String(e.a.hora || '').slice(0, 5)) + '</small></td><td>' + esc(e.canal) + '</td><td>' + esc(e.txt) + '</td></tr>').join('');
    return '<section class="card no-collapse"><div class="card-body">' +
      '<h3 class="at-tit" style="margin-top:0">📅 Próximos 7 dias — enviar</h3>' +
      (linhasProx ? '<div class="dyn-table-wrap"><table class="dash-detail-table"><thead><tr><th>Quando</th><th>Paciente</th><th>WhatsApp</th><th>E-mail</th><th>Enviar</th></tr></thead><tbody>' + linhasProx + '</tbody></table></div>'
        : '<p class="at-vazio">Nada na agenda dos próximos 7 dias.</p>') +
      '<h3 class="at-tit">🕒 Contatos feitos (90 dias)</h3>' +
      '<input type="search" id="cx-busca" placeholder="Buscar paciente…" value="' + esc(busca) + '" style="width:100%;max-width:340px;margin:0 0 8px">' +
      (linhasEv ? '<div class="dyn-table-wrap"><table class="dash-detail-table"><thead><tr><th>Quando</th><th>Paciente</th><th>Canal</th><th>O quê</th></tr></thead><tbody>' + linhasEv + '</tbody></table></div>'
        : '<p class="at-vazio">' + (q ? 'Nenhum contato com esse nome.' : 'Nenhum contato registrado ainda.') + '</p>') +
      '</div></section>';
  }
  const ROT_TEXTOS = [
    ['boas_vindas_titulo', 'Título da primeira tela (CPF e nascimento)'],
    ['boas_vindas', 'Texto da primeira tela'],
    ['escolha_titulo', 'Título da escolha do dia e horário'],
    ['cadastro_intro', 'Depois de escolher o horário (antes do cadastro)'],
    ['espera_intro', 'Lista de espera (antes do cadastro)'],
    ['final_obrigado', 'Final do agendamento (agradecimento)'],
    ['aviso_whatsapp', 'Aviso depois de agendar (WhatsApp)'],
    ['duvidas', 'Dúvidas e contato'],
    ['pesquisa', 'Autorização para pesquisa científica (opcional para o paciente)']
  ];
  function htmlTextos() {
    const P = pp();
    if (!P || !P.cfg()) return '<p class="at-vazio">Entre na nuvem da clínica para editar os textos do portal.</p>';
    const t = P.textos(), pad = P.TEXTOS_PADRAO, cfgP = P.cfg() || {};
    const loc = P.locais(), end = (t.enderecos && typeof t.enderecos === 'object') ? t.enderecos : {};
    const valEnd = l => end[l] || end[String(l).toLowerCase()] || '';
    const msgs = (window.msgProntas ? msgProntas.lista() : []);
    return '<section class="card no-collapse"><div class="card-body cx-txt">' +
      '<h3 class="at-tit" style="margin-top:0">📍 Locais e contato da equipe</h3>' +
      (loc.length ? loc.map((l, i) => '<div class="field"><label>Endereço — ' + esc(l) + '</label><input type="text" data-cx-end="' + esc(l) + '" value="' + esc(valEnd(l)) + '" placeholder="Rua, nº, bairro, cidade" maxlength="200"></div>').join('')
        : '<p class="at-vazio">Cadastre os locais em ⚙️ Configurar agenda online (coluna Local) e o endereço de cada um aparece aqui.</p>') +
      '<div class="field"><label>WhatsApp / telefone da equipe (o paciente vê depois de agendar)</label><input type="tel" id="cx-contato" value="' + esc(t.contato || '') + '" placeholder="(73) 99999-9999" maxlength="40"></div>' +
      '<h3 class="at-tit">🖥️ O que o paciente lê no portal</h3><p style="font-size:.8rem;color:var(--text-mute);margin:0 0 8px">Em branco = o texto padrão (aparece em cinza dentro do campo).</p>' +
      ROT_TEXTOS.map(([k, r]) => '<div class="field"><label>' + esc(r) + '</label><textarea data-cx-t="' + k + '" rows="' + (k === 'pesquisa' ? 4 : 2) + '" placeholder="' + esc(pad[k]) + '">' + esc(t[k] || '') + '</textarea></div>').join('') +
      '<div class="field"><label>Aviso de LGPD que o paciente aceita</label><textarea id="cx-lgpd" rows="5">' + esc(cfgP.lgpd_texto || '') + '</textarea></div>' +
      '<h3 class="at-tit">📲 Mensagem do TCLE (termo enviado ao portal → WhatsApp)</h3>' +
      '<p style="font-size:.8rem;color:var(--text-mute);margin:0 0 6px">Campos automáticos: {nome} {clinica} {link}. Em branco = o texto padrão.</p>' +
      '<div class="field"><textarea data-cx-t="msg_tcle" rows="5" placeholder="' + esc(pad.msg_tcle) + '">' + esc(t.msg_tcle || '') + '</textarea></div>' +
      '<h3 class="at-tit">📋 Mensagem de vaga (lista de espera → WhatsApp)</h3>' +
      '<p style="font-size:.8rem;color:var(--text-mute);margin:0 0 6px">Campos automáticos: {nome} {clinica} {tipo} {horarios} {link} — {horarios} vira a lista dos 3 próximos horários livres (some se não houver nenhum). Em branco = o texto padrão.</p>' +
      '<div class="field"><textarea data-cx-t="msg_vaga" rows="6" placeholder="' + esc(pad.msg_vaga) + '">' + esc(t.msg_vaga || '') + '</textarea></div>' +
      '<button type="button" class="btn btn-primary" data-cx-salvar-textos>💾 Salvar textos do portal</button>' +
      '<h3 class="at-tit">💬 Mensagens prontas do WhatsApp</h3>' +
      '<p style="font-size:.8rem;color:var(--text-mute);margin:0 0 6px">Campos automáticos: {nome} {data} {hora} {local} {link}</p>' +
      msgs.map(m => '<div class="cx-item"><span><b>' + esc(m.t) + '</b><br><small>' + esc(m.txt) + '</small></span></div>').join('') +
      '<button type="button" class="btn btn-sm" data-cx-msgs>✏️ Editar mensagens prontas</button>' +
      '</div></section>';
  }
  async function salvarTextos(host) {
    const P = pp(); if (!P) return;
    const novos = {};
    host.querySelectorAll('[data-cx-t]').forEach(x => { const v = x.value.trim(); if (v) novos[x.dataset.cxT] = v.slice(0, x.dataset.cxT === 'pesquisa' ? 1500 : 600); });
    const ct = ((host.querySelector('#cx-contato') || {}).value || '').trim(); if (ct) novos.contato = ct.slice(0, 40);
    const end = {}; host.querySelectorAll('[data-cx-end]').forEach(x => { const v = x.value.trim(); if (v) end[x.dataset.cxEnd] = v.slice(0, 200); });
    novos.enderecos = end;
    try {
      await P.salvarTextos(novos);
      const lg = host.querySelector('#cx-lgpd');
      const cfgP = P.cfg() || {};
      if (lg && lg.value.trim() !== String(cfgP.lgpd_texto || '').trim()) await P.salvarConfig(Object.assign({}, cfgP, { lgpd_texto: lg.value.trim() }));
      toast('💾 Textos do portal salvos — o paciente já vê', 'success');
    } catch (e) { toast('Não consegui salvar: ' + (e.message || e), 'error'); }
  }
  function htmlConfigPortal() {
    const P = pp();
    const lk = (P && P.link()) || '';
    let qr = '';
    try { if (lk && window.SoftQR) qr = window.SoftQR.svg(lk, { px: 120, ecl: 'M' }); } catch (e) {}
    const cfgP = (P && P.cfg()) || null;
    return '<section class="card no-collapse"><div class="card-body">' +
      '<h3 class="at-tit" style="margin-top:0">🔗 Portal do paciente</h3>' +
      (lk ? '<div style="display:flex;flex-wrap:wrap;gap:12px;align-items:flex-start">' + (qr ? '<div>' + qr + '</div>' : '') +
        '<div style="flex:1;min-width:240px"><p style="font-size:.82rem;margin:0 0 6px">Link geral da clínica — o paciente agenda nos horários liberados, remarca, desmarca e assina o termo (CPF + data de nascimento). ' +
        (cfgP ? (cfgP.ativo ? '<b style="color:#2e7d52">Agendamento online ligado.</b>' : '<b style="color:#b26a00">Agendamento online desligado</b> (o termo continua funcionando).') : '') + '</p>' +
        '<input type="text" readonly value="' + esc(lk) + '" id="cx-link" style="width:100%;font-size:.78rem">' +
        '<div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:6px"><button type="button" class="btn btn-sm" data-cx-copiar>📋 Copiar link</button>' +
        '<button type="button" class="btn btn-sm" data-cx-wa-link>💬 Enviar link pelo WhatsApp</button></div></div></div>'
        : '<p class="at-vazio">Entre na nuvem da clínica para ter o link do portal.</p>') +
      '<h3 class="at-tit">🗓️ Agenda online</h3><div style="display:flex;flex-wrap:wrap;gap:6px">' +
      '<button type="button" class="btn btn-sm" data-cx-horarios>⚙️ Horários, regras, tipos e confirmação</button>' +
      '<button type="button" class="btn btn-sm" data-cx-grade>📅 Ver a agenda online (livres, marcados, bloqueados)</button>' +
      '<button type="button" class="btn btn-sm" data-cx-espera>📋 Lista de espera</button>' +
      '<button type="button" class="btn btn-sm" data-cx-sync>🔄 Buscar novidades do portal agora</button></div>' +
      '<p style="font-size:.78rem;color:var(--text-mute);margin:8px 0 0">Quem pode mudar horários e textos: Ajustes → Agendamento online (quem edita). Endereços, contato e textos: aba ✏️ Textos.</p>' +
      '</div></section>';
  }
  function render() {
    const host = document.getElementById('cx-conteudo');
    if (!host) return;
    try { whatsappConf.pintarAjustes(); } catch (e) {}
    try { emailConf.pintarAjustes(); } catch (e) {}
    document.querySelectorAll('[data-cx-aba]').forEach(b => b.classList.toggle('btn-primary', b.dataset.cxAba === abaAtual));
    const n = document.getElementById('cx-n-novidades'); if (n) { const k = contarNovidades(); n.textContent = k ? String(k) : ''; }
    const paneCfg = document.getElementById('cx-pane-config');
    if (paneCfg) paneCfg.hidden = abaAtual !== 'config';
    if (abaAtual === 'config') {
      host.innerHTML = '';
      const cp = document.getElementById('cx-config-portal'); if (cp) { cp.innerHTML = htmlConfigPortal(); ligar(cp); }
    } else {
      const P0 = pp();
      host.innerHTML = abaAtual === 'contatos' ? htmlContatos() : abaAtual === 'textos' ? htmlTextos()
        : abaAtual === 'tcle' ? (P0 && P0.htmlTclePortal ? P0.htmlTclePortal(tcleFiltro, busca) : '')
        : '<section class="card no-collapse"><div class="card-body"><div id="cx-alertas-host">' + novidades() + '</div></div></section>';
      ligar(host);
      try { const P = pp(); if (P && abaAtual === 'novidades') { P.ligarAlertas(host); P.ligarEspera(host); } if (P && P.ligarTclePendentes && (abaAtual === 'novidades' || abaAtual === 'tcle')) P.ligarTclePendentes(host); } catch (e) {}
    }
    try { if (pp() && !render._esperaLida) { render._esperaLida = true; pp().carregarEspera().then(l => { if (l && l.length) render(); }); } } catch (e) {}
    try { if (pp() && !pp().cfg() && !render._cfgPedida) { render._cfgPedida = true; pp().carregarConfig().then(c => { if (c) render(); }); } } catch (e) {}
  }
  function ligar(host) {
    if (host._cxLigado) return;
    host._cxLigado = true;
    host.addEventListener('input', ev => {
      if (ev.target && ev.target.id === 'cx-busca') { busca = ev.target.value; clearTimeout(ligar._t); ligar._t = setTimeout(() => { render(); const b = document.getElementById('cx-busca'); if (b) { b.focus(); b.setSelectionRange(b.value.length, b.value.length); } }, 250); }
    });
    host.addEventListener('click', ev => {
      const w = ev.target.closest('[data-cx-wa]'); if (w) { whatsappConf.enviar(w.dataset.cxWa).then(() => render()); return; }
      const m = ev.target.closest('[data-cx-em]'); if (m) { emailConf.enviar(m.dataset.cxEm).then(() => render()); return; }
      const mp = ev.target.closest('[data-cx-msg]'); if (mp) { msgProntas.escolher(mp.dataset.cxMsg); return; }
      const pc = ev.target.closest('[data-cx-pac]'); if (pc) { try { patientsView.conferirPortal(pc.dataset.cxPac); } catch (e) { try { ui.navegar('pacientes'); pacientes.editar(pc.dataset.cxPac); } catch (e2) {} } return; }
      const pw = ev.target.closest('[data-cx-pacwa]'); if (pw) { pacWhats(pw.dataset.cxPacwa); return; }
      const pk = ev.target.closest('[data-cx-pacok]'); if (pk) { pacTirar([pk.dataset.cxPacok]); return; }
      if (ev.target.closest('[data-cx-pacokall]')) { pacTirar((store.list('pacientes') || []).filter(p => p && (p._conferir || p._atualizacaoSugerida)).map(p => p._id)); return; }
      const ag = ev.target.closest('[data-cx-ag]'); if (ag) { try { ui.navegar('agenda'); agenda.editar(ag.dataset.cxAg); } catch (e) {} return; }
      const tf = ev.target.closest('[data-tcle-filtro]'); if (tf) { tcleFiltro = tf.dataset.tcleFiltro; render(); return; }
      if (ev.target.closest('[data-cx-salvar-textos]')) { salvarTextos(host).then(() => render()); return; }
      if (ev.target.closest('[data-cx-msgs]')) { msgProntas.editar(); return; }
      if (ev.target.closest('[data-cx-horarios]')) { portalPaciente.editarHorarios(); return; }
      if (ev.target.closest('[data-cx-grade]')) { portalPaciente.abrirGrade(); return; }
      if (ev.target.closest('[data-cx-espera]')) { portalPaciente.abrirEspera(); return; }
      if (ev.target.closest('[data-cx-sync]')) { portalPaciente.sincronizar().then(() => render()); return; }
      if (ev.target.closest('[data-cx-copiar]')) { const i = document.getElementById('cx-link'); try { navigator.clipboard.writeText(i.value); toast('📋 Link copiado', 'success'); } catch (e) { i.select(); } return; }
      if (ev.target.closest('[data-cx-wa-link]')) { window.open('https://wa.me/?text=' + encodeURIComponent(msgProntas.preencher('Olá! Pelo link abaixo você agenda sua consulta, remarca ou desmarca e assina o termo de consentimento (entre com CPF e data de nascimento): {link}', {})), '_blank', 'noopener'); }
    });
  }
  async function atualizarRespostas() {
    try { await whatsappConf.verificarRespostas(); } catch (e) {}
    render();
  }
  return { render, aba, contatos, novidades, contarNovidades, proximos, historico, atualizarRespostas };
})();

window.contabil = (() => {
  const esc = s => utils.escapeHTML(String(s == null ? '' : s));
  const num = v => { const n = parseFloat(String(v == null ? '' : v).replace(',', '.')); return Number.isFinite(n) ? n : 0; };
  const rs = v => { try { return historico._fmtRS(v); } catch (e) { return 'R$ ' + num(v).toFixed(2); } };
  let mes = null;
  const mesAtual = () => mes || utils.hojeISO().slice(0, 7);
  /* ---------- EMITENTES E TEXTO PADRÃO DA NF ----------
     Quem emite a nota: pessoa física (o anestesista) ou jurídica (a
     empresa). Guardado na configuração da clínica (vai para os outros
     aparelhos). O texto padrão da descrição usa campos automáticos. */
  const CFG_KEY = 'medsys.v7.contabil_cfg';
  const DESC_PADRAO = 'Serviços médicos de anestesiologia prestados a {paciente} (CPF {cpf_paciente}) em {data} — {procedimento} ({codigo}), {convenio}, {hospital}. Anestesista: {anestesista} — CRM {crm}. Valor: {valor}.';
  const CAMPOS_DESC = ['{paciente}', '{cpf_paciente}', '{data}', '{procedimento}', '{codigo}', '{convenio}', '{hospital}', '{valor}', '{anestesista}', '{crm}'];
  function lerCfg() { try { const c = JSON.parse(localStorage.getItem(CFG_KEY) || '{}'); return c && typeof c === 'object' ? c : {}; } catch (e) { return {}; } }
  function gravarCfg(c) {
    try { localStorage.setItem(CFG_KEY, JSON.stringify(c)); } catch (e) {}
    try { if (typeof clinicaSync !== 'undefined' && clinicaSync.enviar) clinicaSync.enviar(); } catch (e) {}
  }
  const emitentes = () => (Array.isArray(lerCfg().emitentes) ? lerCfg().emitentes : []).filter(e => e && e.id);
  const descricaoPadrao = () => lerCfg().descricao || DESC_PADRAO;
  function montarDescricao(f, em) {
    const tpl = (em && em.descricao) || descricaoPadrao();
    let cpfPac = '';
    try { const p = (store.list('pacientes') || []).find(x => x && (x._id === f._patientRef || utils.semAcento(String(x.nome || '')).toLowerCase() === utils.semAcento(String(f.paciente || '')).toLowerCase())); cpfPac = (p && p.cpf) || ''; } catch (e) {}
    const val = num(f.valor_recebido) || num(f.valor_previsto);
    const mapa = { paciente: f.paciente || '', cpf_paciente: cpfPac, data: f.data_proc ? utils.formatarData(f.data_proc) : '', procedimento: f.procedimento || '',
      codigo: f.codigo || f.cbhpm || f.tuss || '', convenio: f.convenio || '', hospital: f.hospital || f.local || '', valor: rs(val),
      anestesista: (em && em.anestesista) || f.anestesista || f.anestesiologista || '', crm: (em && em.crm) || f.crm || '' };
    return tpl.replace(/\{(\w+)\}/g, (m0, k) => (k in mapa ? String(mapa[k]) : m0)).replace(/\(\s*\)/g, '').replace(/\s+,/g, ',').replace(/,\s*,/g, ',').replace(/\s{2,}/g, ' ').trim();
  }
  /* emitente sugerido: o ligado ao anestesista do lançamento; senão o padrão */
  function emitenteSugerido(f) {
    const lst = emitentes().filter(e => e.ativo !== false);
    const an = utils.semAcento(String((f && (f.anestesista || f.anestesiologista)) || '')).toLowerCase().trim();
    return (an && lst.find(e => utils.semAcento(String(e.anestesista || '')).toLowerCase().trim() === an)) || lst.find(e => e.padrao) || lst[0] || null;
  }
  function editarEmitentes() {
    const c = lerCfg();
    const lst = emitentes();
    const linha = e => '<div class="ct-em" data-id="' + esc(e.id || utils.uid()) + '" style="border:1px solid var(--border);border-radius:8px;padding:8px;margin:0 0 8px">' +
      '<div class="form-grid">' +
      '<div class="field col-3"><label>Tipo</label><select data-k="tipo"><option value="PJ"' + (e.tipo !== 'PF' ? ' selected' : '') + '>Pessoa jurídica</option><option value="PF"' + (e.tipo === 'PF' ? ' selected' : '') + '>Pessoa física</option></select></div>' +
      '<div class="field col-5"><label>Razão social / nome</label><input type="text" data-k="nome" value="' + esc(e.nome || '') + '"></div>' +
      '<div class="field col-4"><label>Nome fantasia</label><input type="text" data-k="fantasia" value="' + esc(e.fantasia || '') + '"></div>' +
      '<div class="field col-4"><label>CNPJ / CPF</label><input type="text" data-k="documento" value="' + esc(e.documento || '') + '"></div>' +
      '<div class="field col-4"><label>Inscrição municipal</label><input type="text" data-k="im" value="' + esc(e.im || '') + '"></div>' +
      '<div class="field col-4"><label>Cidade</label><input type="text" data-k="cidade" value="' + esc(e.cidade || '') + '"></div>' +
      '<div class="field col-4"><label>Regime tributário</label><input type="text" data-k="regime" placeholder="Simples, Lucro presumido, Autônomo…" value="' + esc(e.regime || '') + '"></div>' +
      '<div class="field col-5"><label>Anestesista ligado</label><input type="text" data-k="anestesista" value="' + esc(e.anestesista || '') + '"></div>' +
      '<div class="field col-3"><label>CRM</label><input type="text" data-k="crm" value="' + esc(e.crm || '') + '"></div>' +
      '<div class="field col-12"><label>Descrição própria da NF (opcional — vazio usa o texto padrão)</label><textarea data-k="descricao" rows="2">' + esc(e.descricao || '') + '</textarea></div>' +
      '</div><label class="check" style="display:inline-flex;margin-right:12px"><input type="checkbox" data-k="ativo"' + (e.ativo !== false ? ' checked' : '') + '> <span>Ativo</span></label>' +
      '<label class="check" style="display:inline-flex;margin-right:12px"><input type="radio" name="ct-em-padrao" data-k="padrao"' + (e.padrao ? ' checked' : '') + '> <span>Padrão</span></label>' +
      '<button type="button" class="btn btn-xs btn-danger" data-em-tirar>Remover</button></div>';
    modal.open('👤 Emitentes da nota fiscal',
      '<p style="font-size:.82rem;color:var(--text-soft);margin:0 0 8px">Quem emite as notas — pessoa física ou jurídica. Ao registrar uma nota, o Soft sugere o emitente ligado ao anestesista do atendimento (ou o padrão).</p>' +
      '<div id="ct-em-lista">' + (lst.length ? lst.map(linha).join('') : linha({ tipo: 'PJ', ativo: true, padrao: true })) + '</div>' +
      '<button type="button" class="btn btn-sm" data-em-mais>+ Emitente</button>' +
      '<h4 style="margin:14px 0 4px">📝 Texto padrão da descrição da NF</h4>' +
      '<p style="font-size:.78rem;color:var(--text-mute);margin:0 0 4px">Campos automáticos: ' + CAMPOS_DESC.join(' ') + '</p>' +
      '<textarea id="ct-desc-padrao" rows="4" style="width:100%">' + esc(c.descricao || DESC_PADRAO) + '</textarea>',
      '<button type="button" class="btn" data-em-x>Cancelar</button><button type="button" class="btn btn-primary" data-em-ok>Salvar</button>');
    const raiz = document.getElementById('modal') || document, host = raiz.querySelector('#ct-em-lista');
    raiz.querySelector('[data-em-mais]').addEventListener('click', () => host.insertAdjacentHTML('beforeend', linha({ tipo: 'PJ', ativo: true })));
    host.addEventListener('click', ev => { const b = ev.target.closest('[data-em-tirar]'); if (b) b.closest('.ct-em').remove(); });
    raiz.querySelector('[data-em-x]').addEventListener('click', () => modal.close());
    raiz.querySelector('[data-em-ok]').addEventListener('click', () => {
      const novos = Array.from(host.querySelectorAll('.ct-em')).map(d => {
        const o = { id: d.dataset.id };
        d.querySelectorAll('[data-k]').forEach(i => { o[i.dataset.k] = (i.type === 'checkbox' || i.type === 'radio') ? i.checked : String(i.value || '').trim(); });
        return o;
      }).filter(o => o.nome);
      if (novos.length && !novos.some(o => o.padrao)) novos[0].padrao = true;
      const desc = String((raiz.querySelector('#ct-desc-padrao') || {}).value || '').trim();
      gravarCfg(Object.assign({}, c, { emitentes: novos, descricao: desc && desc !== DESC_PADRAO ? desc : '' }));
      modal.close(); toast('👤 Emitentes e texto da NF salvos', 'success'); render();
    });
  }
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
    /* por emitente: quantas notas e quanto cada um emitiu no mês */
    t.porEmitente = {};
    l.forEach(f => {
      if (!(f.nfse && f.nfse.numero && f.nfse.situacao !== 'cancelada')) return;
      const k = (f.nfse.emitente && f.nfse.emitente.nome) || 'Sem emitente';
      const e = t.porEmitente[k] || (t.porEmitente[k] = { notas: 0, valor: 0 });
      e.notas++; e.valor = Number((e.valor + num(f.nfse.valor || f.valor_recebido || f.valor_previsto)).toFixed(2));
    });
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
    const em = (dados.emitenteId && emitentes().find(e => e.id === dados.emitenteId)) || emitenteSugerido(f);
    const novo = Object.assign({}, f, { nfse: { numero, data: dados.data || utils.hojeISO(), valor: num(dados.valor) || num(f.valor_recebido) || num(f.valor_previsto),
      situacao: 'registrada', registradaEm: new Date().toISOString(), por,
      emitente: em ? { id: em.id, nome: em.fantasia || em.nome, tipo: em.tipo || 'PJ', documento: em.documento || '' } : null,
      descricao: String(dados.descricao != null ? dados.descricao : montarDescricao(f, em)).slice(0, 2000) } });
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
    const ems = emitentes().filter(e => e.ativo !== false), sug = emitenteSugerido(f);
    modal.open('🧾 Registrar nota fiscal — ' + esc(f.paciente || ''),
      '<p style="font-size:.84rem;color:var(--text-soft);margin:0 0 10px">Para a nota emitida fora do Soft (portal da prefeitura, emissor do contador). Fica gravada no lançamento.</p>' +
      '<div class="form-grid"><div class="field col-4"><label>Número</label><input type="text" id="ct-num"></div>' +
      '<div class="field col-4"><label>Data de emissão</label><input type="date" id="ct-data" value="' + esc(utils.hojeISO()) + '"></div>' +
      '<div class="field col-4"><label>Valor (R$)</label><input type="number" step="0.01" id="ct-valor" value="' + esc(num(f.valor_recebido) || num(f.valor_previsto) || '') + '"></div>' +
      '<div class="field col-12"><label>Emitente</label><select id="ct-emit">' + (ems.length ? ems.map(e => '<option value="' + esc(e.id) + '"' + (sug && sug.id === e.id ? ' selected' : '') + '>' + esc((e.fantasia || e.nome) + ' (' + (e.tipo === 'PF' ? 'PF' : 'PJ') + (e.documento ? ' ' + e.documento : '') + ')') + '</option>').join('')
        : '<option value="">— cadastre em 👤 Emitentes —</option>') + '</select></div>' +
      '<div class="field col-12"><label>Descrição da NF</label><textarea id="ct-desc-nota" rows="3">' + esc(montarDescricao(f, sug)) + '</textarea></div></div>',
      '<button type="button" class="btn btn-primary" data-ct-ok="1">Registrar</button><button type="button" class="btn" data-ct-x="1">Cancelar</button>');
    const raiz = document.getElementById('modal') || document;
    const ok = raiz.querySelector('[data-ct-ok]'), x = raiz.querySelector('[data-ct-x]');
    const selEm = raiz.querySelector('#ct-emit'), desc = raiz.querySelector('#ct-desc-nota');
    if (selEm && desc) selEm.addEventListener('change', () => { desc.value = montarDescricao(f, emitentes().find(e => e.id === selEm.value)); });
    if (ok) ok.addEventListener('click', () => {
      const r = registrarNota(id, { numero: (document.getElementById('ct-num') || {}).value, data: (document.getElementById('ct-data') || {}).value, valor: (document.getElementById('ct-valor') || {}).value,
        emitenteId: selEm ? selEm.value : '', descricao: desc ? desc.value : undefined });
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
    const linhas = [['Data atendimento', 'Paciente', 'Convênio/Tomador', 'Procedimento', 'Previsto', 'Recebido', 'Data recebimento', 'NFS-e', 'Data NFS-e', 'Situação NFS-e', 'Emitente', 'CNPJ/CPF emitente', 'Descrição NF']];
    doMes(m).forEach(f => linhas.push([f.data_proc || '', f.paciente || '', f.convenio || '', f.procedimento || '', num(f.valor_previsto).toFixed(2).replace('.', ','),
      num(f.valor_recebido).toFixed(2).replace('.', ','), f.data_recebimento || '', (f.nfse && f.nfse.numero) || '', (f.nfse && f.nfse.data) || '', (f.nfse && f.nfse.situacao) || '',
      (f.nfse && f.nfse.emitente && f.nfse.emitente.nome) || '', (f.nfse && f.nfse.emitente && f.nfse.emitente.documento) || '', (f.nfse && f.nfse.descricao) || '']));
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
      : f.nfse.situacao === 'cancelada' ? '<s>' + esc(f.nfse.numero) + '</s> cancelada' : '🧾 ' + esc(f.nfse.numero) + ' <small>' + esc(utils.formatarData ? utils.formatarData(f.nfse.data) : f.nfse.data) + '</small>' +
        (f.nfse.emitente ? '<br><small>👤 ' + esc(f.nfse.emitente.nome) + '</small>' : '');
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
          '<button type="button" class="btn btn-sm" data-ct-emitentes="1">👤 Emitentes e texto da NF</button>' +
          '<button type="button" class="btn btn-sm btn-primary" data-ct-emitir="1">🧾 Emitir NFS-e</button>' +
        '</div>' +
        '<div class="mp-cab-dados" style="margin-bottom:10px;font-size:.9rem">' +
          '<span><small>Lançamentos</small> <b>' + t.lancamentos + '</b></span><span><small>Previsto</small> <b>' + rs(t.previsto) + '</b></span>' +
          '<span><small>Recebido</small> <b>' + rs(t.recebido) + '</b></span><span><small>Com nota</small> <b>' + t.comNota + '</b> (' + rs(t.valorComNota) + ')</span>' +
          '<span><small>Recebidos sem nota</small> <b>' + t.semNota + '</b></span></div>' +
        (Object.keys(t.porEmitente).length ? '<div class="mp-cab-dados" style="margin-bottom:10px;font-size:.84rem">' + Object.keys(t.porEmitente).sort().map(k =>
          '<span><small>👤 ' + esc(k) + '</small> <b>' + t.porEmitente[k].notas + '</b> nota(s) · ' + rs(t.porEmitente[k].valor) + '</span>').join('') + '</div>' : '') +
        (linhas ? '<div class="dyn-table-wrap"><table class="dash-detail-table"><thead><tr><th>Atendimento</th><th>Paciente</th><th>Convênio / tomador</th><th style="text-align:right">Previsto</th><th style="text-align:right">Recebido</th><th>NFS-e</th><th></th></tr></thead><tbody>' + linhas + '</tbody></table></div>'
          : '<p class="at-vazio">Nenhum lançamento neste mês.</p>') +
      '</div></section>';
    if (!host._ctLigado) {
      host._ctLigado = true;
      host.addEventListener('click', ev => {
        const r = ev.target.closest('[data-ct-registrar]'); if (r) { abrirRegistrar(r.dataset.ctRegistrar); return; }
        const c = ev.target.closest('[data-ct-cancelar]'); if (c) { cancelarNota(c.dataset.ctCancelar); return; }
        if (ev.target.closest('[data-ct-exportar]')) { exportar(); return; }
        if (ev.target.closest('[data-ct-emitentes]')) { editarEmitentes(); return; }
        if (ev.target.closest('[data-ct-emitir]')) emitir();
      });
      host.addEventListener('change', ev => { if (ev.target && ev.target.id === 'ct-mes') mudarMes(ev.target.value); });
    }
  }
  return { render, doMes, totais, registrarNota, cancelarNota, csv, exportar, emitir, mudarMes, competencia,
    emitentes, editarEmitentes, montarDescricao, emitenteSugerido, descricaoPadrao, lerCfg, gravarCfg };
})();
