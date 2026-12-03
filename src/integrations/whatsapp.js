'use strict';

/* ============================================================================
   WHATSAPP — Fase 1: confirmação de consulta (pedido dele, 03/12)
   ----------------------------------------------------------------------------
   EXCEÇÃO ÀS REGRAS DE OURO, autorizada pelo Marcelo (como a Memed): para
   confirmar a consulta, saem do Soft para o WhatsApp (Meta) o celular do
   paciente, o PRIMEIRO nome, a data, a hora e o local. Nada clínico.
     • Manual: botão 📲 em cada compromisso da Agenda.
     • Automático: só se o gestor ligar em Ajustes → WhatsApp; envia X horas
       antes, uma única vez por compromisso, enquanto o Soft estiver aberto em
       algum aparelho da clínica.
   A chave da Meta NÃO está aqui: mora na função `whatsapp` do servidor. A
   resposta do paciente (Confirmar / Remarcar / Cancelar) volta pela função e
   este módulo a aplica na Agenda: Confirmar → confirmado; Cancelar →
   cancelado; Remarcar → aviso "pediu para remarcar" para a equipe.
============================================================================ */
window.whatsappConf = (() => {
  const CFG_KEY = 'medsys.v7.whatsapp_cfg';
  const PADRAO = { ativo: false, horasAntes: 24 };
  let verificando = null, timer = null;

  const cfg = () => {
    try { return Object.assign({}, PADRAO, JSON.parse(localStorage.getItem(CFG_KEY) || '{}') || {}); } catch (e) { return Object.assign({}, PADRAO); }
  };
  const salvarCfg = c => { try { localStorage.setItem(CFG_KEY, JSON.stringify(Object.assign({}, cfg(), c))); } catch (e) {} };
  const url = op => {
    const c = (typeof cloud !== 'undefined' && cloud.config) ? cloud.config() : {};
    return String((c && c.url) || '').replace(/\/$/, '') + '/functions/v1/whatsapp?op=' + op;
  };
  const org = () => { try { return (typeof ambiente !== 'undefined' && ambiente.id()) || ''; } catch (e) { return ''; } };
  const ehGestor = () => { try { return !!(auth.usuarioAtual() || {}).role && auth.usuarioAtual().role === 'gestor'; } catch (e) { return false; } };

  /* o celular vem do cadastro do paciente */
  function pacienteDe(ag) {
    const lst = (typeof store !== 'undefined' && store.list('pacientes')) || [];
    if (ag && ag._patientRef) { const p = lst.find(x => x && (x._id === ag._patientRef || x._patientRef === ag._patientRef)); if (p) return p; }
    const n = utils.semAcento(String((ag && ag.paciente) || '')).trim();
    return n ? lst.find(x => x && utils.semAcento(String(x.nome || '')).trim() === n) || null : null;
  }
  function telefoneDe(ag) {
    const p = pacienteDe(ag) || {};
    return String(p.celular || p.telefone || p.whatsapp || '').trim();
  }
  const dataBR = iso => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || '')); return m ? m[3] + '/' + m[2] + '/' + m[1] : ''; };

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
    } catch (e) { throw new Error('Não consegui falar com a função do WhatsApp: ' + e.message); }
    if (r.status === 404 && !(d && d.erro)) throw new Error('A função "whatsapp" ainda não foi publicada no Supabase. Veja o passo a passo da Fase 0.');
    if (!r.ok) throw new Error((d && d.erro) || ('WhatsApp: erro ' + r.status));
    return d || {};
  }

  async function enviar(agId, opts) {
    opts = opts || {};
    const ag = store.getById('agenda', agId);
    if (!ag) { if (!opts.silencioso) toast('Compromisso não encontrado', 'warn'); return null; }
    const telefone = telefoneDe(ag);
    if (!telefone) { if (!opts.silencioso) toast('O cadastro de ' + (ag.paciente || 'paciente') + ' não tem celular — complete o cadastro.', 'warn'); return null; }
    if (!opts.silencioso && !window.confirm('Enviar a confirmação da consulta pelo WhatsApp para ' + (ag.paciente || '') + ' (' + telefone + ')?\n\nSai só o primeiro nome, a data, a hora e o local.')) return null;
    try {
      const d = await chamar('enviar', { org: org(), agenda_ref: ag._id, telefone, nome: ag.paciente || '', data: dataBR(ag.data), hora: String(ag.hora || '').slice(0, 5), local: ag.local || '' });
      const atual = store.getById('agenda', agId) || ag;
      atual._wa = Object.assign({}, atual._wa || {}, { enviadaEm: new Date().toISOString(), id: d.id || '', estado: 'enviada' });
      store.save('agenda', atual);
      if (!opts.silencioso) toast('📲 Confirmação enviada pelo WhatsApp', 'success');
      try { if (state.currentModule === 'agenda') agenda.render(); } catch (e) {}
      return d;
    } catch (e) {
      if (!opts.silencioso) toast(e.message, 'error');
      return null;
    }
  }

  /* respostas que chegaram e ainda não foram aplicadas */
  async function verificarRespostas() {
    if (verificando) return verificando;
    verificando = (async () => {
      let n = 0;
      try {
        if (!org() || !(typeof cloudRel !== 'undefined' && cloudRel.disponivel())) return 0;
        const rows = await programador._req('whatsapp_mensagens?select=id,agenda_ref,resposta,estado,respondida_em&organization_id=eq.' +
          encodeURIComponent(org()) + '&aplicada_em=is.null&resposta=not.is.null&order=respondida_em.asc&limit=200');
        for (const m of (Array.isArray(rows) ? rows : [])) {
          const ag = store.getById('agenda', m.agenda_ref);
          if (ag) {
            ag._wa = Object.assign({}, ag._wa || {}, { resposta: m.resposta, respondidaEm: m.respondida_em, estado: 'respondida' });
            if (m.resposta === 'confirmar' && (!ag.status || ag.status === 'agendado')) ag.status = 'confirmado';
            if (m.resposta === 'cancelar' && ag.status !== 'realizado') ag.status = 'cancelado';
            if (m.resposta === 'remarcar') ag._wa.pediuRemarcar = true;
            ag.observacoes = [ag.observacoes, '📲 WhatsApp: paciente respondeu "' + m.resposta + '" em ' + new Date(m.respondida_em || Date.now()).toLocaleString('pt-BR')].filter(Boolean).join('\n');
            store.save('agenda', ag);
            n++;
          }
          try { await programador._rpc('app_whatsapp_resposta_aplicada', { p_id: m.id }); } catch (e) {}
        }
        if (n) { try { toast('📲 ' + n + ' resposta(s) do WhatsApp aplicada(s) na Agenda', 'success'); } catch (e) {} try { if (state.currentModule === 'agenda') agenda.render(); } catch (e) {} }
      } catch (e) {}
      return n;
    })();
    try { return await verificando; } finally { verificando = null; }
  }

  /* envio automático X horas antes (ligado pelo gestor) */
  function pendentesAutomaticos(agora) {
    const c = cfg();
    if (!c.ativo) return [];
    const t0 = (agora || new Date()).getTime(), lim = t0 + (Number(c.horasAntes) || 24) * 3600e3;
    return (store.list('agenda') || []).filter(ag => {
      if (!ag || !ag._id || !ag.data || !ag.hora || (ag.status && ag.status !== 'agendado') || (ag._wa && ag._wa.enviadaEm)) return false;
      const t = new Date(ag.data + 'T' + String(ag.hora).slice(0, 5) + ':00').getTime();
      return Number.isFinite(t) && t > t0 && t <= lim && !!telefoneDe(ag);
    });
  }
  async function enviarAutomaticos() {
    const lst = pendentesAutomaticos();
    let n = 0;
    for (const ag of lst.slice(0, 50)) { if (await enviar(ag._id, { silencioso: true })) n++; }
    return n;
  }
  function ciclo() {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      try { await verificarRespostas(); } catch (e) {}
      try { await enviarAutomaticos(); } catch (e) {}
      ciclo();
    }, 10 * 60e3);
  }

  /* ---- Ajustes ---- */
  function pintarAjustes() {
    const box = document.getElementById('wa-ajustes'); if (!box) return;
    const c = cfg();
    const at = document.getElementById('wa-ativo'), hr = document.getElementById('wa-horas');
    if (at) { at.checked = !!c.ativo; at.disabled = !ehGestor(); }
    if (hr) { hr.value = String(c.horasAntes || 24); hr.disabled = !ehGestor(); }
  }
  function definir() {
    if (!ehGestor()) { toast('Só o gestor muda o WhatsApp da clínica', 'warn'); pintarAjustes(); return; }
    const at = document.getElementById('wa-ativo'), hr = document.getElementById('wa-horas');
    salvarCfg({ ativo: !!(at && at.checked), horasAntes: Number(hr && hr.value) || 24 });
    toast(cfg().ativo ? '📲 Confirmação automática ligada: ' + cfg().horasAntes + ' h antes' : 'Confirmação automática desligada');
  }
  async function testar() {
    const el = document.getElementById('wa-estado');
    try {
      const d = await chamar('health&org=' + encodeURIComponent(org()));
      if (el) el.textContent = !d.configurada ? '⚠️ Função publicada, mas sem as chaves (Secrets) no Supabase.'
        : !d.clinicaLiberada ? '⚠️ Chaves ok, mas este ambiente não está em WHATSAPP_ORGS.' : '✅ WhatsApp pronto para este ambiente.';
    } catch (e) { if (el) el.textContent = '❌ ' + e.message; }
  }

  if (typeof window !== 'undefined') {
    setTimeout(() => { try { verificarRespostas(); } catch (e) {} ciclo(); }, 20000);
  }
  return { cfg, salvarCfg, enviar, verificarRespostas, pendentesAutomaticos, enviarAutomaticos, pintarAjustes, definir, testar, telefoneDe };
})();
