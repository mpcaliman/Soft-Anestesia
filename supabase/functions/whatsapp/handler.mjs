// ============================================================================
// Soft Anestesia — Edge Function do WHATSAPP (Fase 1: confirmação de consulta)
// ----------------------------------------------------------------------------
// POR QUE ISTO EXISTE
// A chave da API oficial do WhatsApp (Meta Cloud API) só pode morar no
// servidor. O app pede "envie a confirmação deste compromisso"; esta função
// confere quem pede, de qual clínica, manda o modelo aprovado pela Meta e
// guarda só o necessário (referência do compromisso, token opaco do botão,
// estado). A resposta do paciente (Confirmar / Remarcar / Cancelar) chega pelo
// webhook e fica gravada para o app aplicar na Agenda.
//
// REGRAS
//   * O número da clínica serve só às clínicas listadas em WHATSAPP_ORGS: nada
//     de um ambiente usar o número de outro.
//   * Só membro ativo da clínica envia (conferido no banco, não no corpo).
//   * O webhook só aceita o que vem assinado pela Meta (X-Hub-Signature-256
//     com o App Secret). Sem assinatura válida, nada é gravado.
//   * Nenhum texto clínico sai na mensagem: primeiro nome, data, hora e local.
//
// Rotas (via ?op=):
//   GET  ?op=health                 → configurada? esta clínica pode usar?
//   POST ?op=enviar {org, agenda_ref, telefone, nome, data, hora, local}
//   GET  ?op=webhook                → verificação do webhook pela Meta
//   POST ?op=webhook                → status e respostas (assinado pela Meta)
//
// Segredos (Supabase → Edge Functions → Secrets), cadastrados pelo dono:
//   WHATSAPP_TOKEN, WHATSAPP_PHONE_NUMBER_ID, WHATSAPP_APP_SECRET,
//   WHATSAPP_VERIFY_TOKEN, WHATSAPP_ORGS (ids das clínicas, separados por vírgula)
//   WHATSAPP_TEMPLATE (padrão: confirmacao_consulta), WHATSAPP_LANG (padrão: pt_BR)
//   WHATSAPP_API_VERSION (padrão: v21.0)
// Sem dependências: o comportamento é testável em Node.
// ============================================================================

const HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Cache-Control': 'no-store',
  'Content-Type': 'application/json; charset=utf-8',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: HEADERS });
const digitos = (v) => String(v == null ? '' : v).replace(/\D+/g, '');
const texto = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TOKEN = /^[A-Za-z0-9_-]{16,64}$/;
const RESPOSTAS = { conf: 'confirmar', rem: 'remarcar', canc: 'cancelar' };
const ESTADOS = { sent: 'enviada', delivered: 'entregue', read: 'lida', failed: 'falhou' };
const AGRADECE = {
  confirmar: 'Obrigado! Sua consulta está confirmada. Até lá.',
  remarcar: 'Certo, vamos remarcar. A equipe vai entrar em contato com novos horários.',
  cancelar: 'Sua consulta foi cancelada. Se precisar, é só nos chamar para marcar de novo.',
};

/* telefone brasileiro → formato internacional (55 + DDD + número) */
export function normalizarTelefone(v) {
  let d = digitos(v);
  if (d.startsWith('00')) d = d.slice(2);
  if (d.length === 10 || d.length === 11) d = '55' + d;
  return /^55\d{10,11}$/.test(d) ? d : '';
}

export function validarEnvio(c) {
  c = c || {};
  const faltam = [];
  const org = texto(c.org, 36);
  const agendaRef = texto(c.agenda_ref, 120);
  const telefone = normalizarTelefone(c.telefone);
  const nome = texto(String(c.nome || '').split(' ')[0], 40);
  const data = texto(c.data, 10);
  const hora = texto(c.hora, 5);
  const local = texto(c.local, 80) || 'o consultório';
  if (!UUID.test(org)) faltam.push('clínica');
  if (!agendaRef) faltam.push('compromisso');
  if (!telefone) faltam.push('telefone celular com DDD');
  if (!nome) faltam.push('nome do paciente');
  if (!/^\d{2}\/\d{2}\/\d{4}$/.test(data)) faltam.push('data (dd/mm/aaaa)');
  if (!/^\d{2}:\d{2}$/.test(hora)) faltam.push('hora (hh:mm)');
  if (faltam.length) return { erro: 'Para enviar pelo WhatsApp faltam: ' + faltam.join(', ') + '.' };
  return { org, agendaRef, telefone, nome, data, hora, local };
}

const hex = (buf) => Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
async function hmacSha256Hex(secret, body) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, enc.encode(body)));
}
function igualConstante(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
export async function assinaturaValida(secret, corpo, cabecalho) {
  if (!secret) return false;
  const m = /^sha256=([0-9a-f]{64})$/i.exec(String(cabecalho || ''));
  if (!m) return false;
  return igualConstante((await hmacSha256Hex(secret, corpo)).toLowerCase(), m[1].toLowerCase());
}
function novoToken() {
  const b = new Uint8Array(18);
  crypto.getRandomValues(b);
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/* db: { ehMembro(userId, org), inserir(linha) → {id}, atualizar(id, patch),
         porToken(token) → linha, atualizarPorWamid(wamid, patch) } */
export function createWhatsappHandler({ env, fetchImpl, getUser, db }) {
  const cfg = () => ({
    token: env('WHATSAPP_TOKEN') || '',
    phoneId: env('WHATSAPP_PHONE_NUMBER_ID') || '',
    appSecret: env('WHATSAPP_APP_SECRET') || '',
    verifyToken: env('WHATSAPP_VERIFY_TOKEN') || '',
    orgs: new Set(String(env('WHATSAPP_ORGS') || '').split(',').map(s => s.trim().toLowerCase()).filter(s => UUID.test(s))),
    template: env('WHATSAPP_TEMPLATE') || 'confirmacao_consulta',
    lang: env('WHATSAPP_LANG') || 'pt_BR',
    versao: env('WHATSAPP_API_VERSION') || 'v21.0',
  });
  const configurada = (c) => !!(c.token && c.phoneId && c.appSecret && c.verifyToken && c.orgs.size);
  const graph = async (c, corpo) => {
    const r = await fetchImpl('https://graph.facebook.com/' + c.versao + '/' + encodeURIComponent(c.phoneId) + '/messages', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + c.token, 'Content-Type': 'application/json' },
      body: JSON.stringify(corpo),
    });
    let dados = null;
    try { dados = await r.json(); } catch (_) { dados = null; }
    return { ok: r.ok, status: r.status, dados };
  };

  const usuarioDe = async (req) => {
    const jwt = String(req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '').trim();
    if (!jwt) return null;
    try { return await getUser(jwt); } catch (_) { return null; }
  };

  async function webhookPost(req, c) {
    const corpo = await req.text();
    if (corpo.length > 1_000_000) return json({ erro: 'grande demais' }, 413);
    if (!(await assinaturaValida(c.appSecret, corpo, req.headers.get('X-Hub-Signature-256')))) return json({ erro: 'assinatura inválida' }, 401);
    let ev;
    try { ev = JSON.parse(corpo); } catch (_) { return json({ ok: true }); }
    const valores = [];
    (Array.isArray(ev && ev.entry) ? ev.entry : []).forEach(e => (Array.isArray(e && e.changes) ? e.changes : []).forEach(ch => { if (ch && ch.value) valores.push(ch.value); }));
    let processados = 0;
    for (const v of valores) {
      for (const s of (Array.isArray(v.statuses) ? v.statuses : [])) {
        const estado = ESTADOS[s && s.status];
        if (!estado || !s.id) continue;
        try { await db.atualizarPorWamid(String(s.id), estado === 'falhou' ? { estado, erro: texto(((s.errors || [])[0] || {}).title, 300) || 'falha na entrega' } : { estado }); processados++; } catch (_) {}
      }
      for (const m of (Array.isArray(v.messages) ? v.messages : [])) {
        const payload = String((m && m.button && m.button.payload) || (m && m.interactive && m.interactive.button_reply && m.interactive.button_reply.id) || '');
        const mm = /^(conf|rem|canc)_([A-Za-z0-9_-]{16,64})$/.exec(payload);
        if (!mm) continue;
        const linha = await db.porToken(mm[2]);
        if (!linha || linha.resposta) continue;
        const resposta = RESPOSTAS[mm[1]];
        await db.atualizar(linha.id, { resposta, estado: 'respondida', respondida_em: new Date().toISOString() });
        processados++;
        /* resposta dentro da janela de atendimento: texto simples de retorno */
        if (m.from && configurada(c)) {
          try { await graph(c, { messaging_product: 'whatsapp', to: digitos(m.from), type: 'text', text: { body: AGRADECE[resposta] } }); } catch (_) {}
        }
      }
    }
    return json({ ok: true, processados });
  }

  return async function handler(req) {
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: HEADERS });
    const url = new URL(req.url);
    const op = url.searchParams.get('op') || '';
    const c = cfg();

    if (op === 'webhook' && req.method === 'GET') {
      const ok = url.searchParams.get('hub.mode') === 'subscribe' && !!c.verifyToken &&
        igualConstante(String(url.searchParams.get('hub.verify_token') || ''), c.verifyToken);
      if (!ok) return new Response('proibido', { status: 403, headers: { 'Content-Type': 'text/plain' } });
      return new Response(String(url.searchParams.get('hub.challenge') || ''), { status: 200, headers: { 'Content-Type': 'text/plain' } });
    }
    if (op === 'webhook' && req.method === 'POST') return webhookPost(req, c);

    const usuario = await usuarioDe(req);
    if (!usuario || !usuario.id) return json({ erro: 'Entre na nuvem para usar o WhatsApp.' }, 401);

    if (op === 'health') {
      const org = String(url.searchParams.get('org') || '').toLowerCase();
      return json({ configurada: configurada(c), clinicaLiberada: UUID.test(org) && c.orgs.has(org) });
    }
    if (op === 'enviar' && req.method === 'POST') {
      if (!configurada(c)) return json({ erro: 'O WhatsApp ainda não foi configurado no servidor (Secrets do Supabase).' }, 503);
      let corpo;
      try { corpo = await req.json(); } catch (_) { return json({ erro: 'Pedido inválido.' }, 400); }
      const v = validarEnvio(corpo);
      if (v.erro) return json({ erro: v.erro }, 400);
      if (!c.orgs.has(v.org.toLowerCase())) return json({ erro: 'Este ambiente não está liberado para o número de WhatsApp configurado.' }, 403);
      if (!(await db.ehMembro(usuario.id, v.org))) return json({ erro: 'Você não pertence a esta clínica.' }, 403);
      const token = novoToken();
      if (!TOKEN.test(token)) return json({ erro: 'Falha ao gerar o identificador.' }, 500);
      const linha = await db.inserir({ organization_id: v.org, agenda_ref: v.agendaRef, token, tipo: 'confirmacao',
        telefone_final: v.telefone.slice(-4), estado: 'enviada', enviada_por: usuario.id });
      const corpoMeta = {
        messaging_product: 'whatsapp', to: v.telefone, type: 'template',
        template: {
          name: c.template, language: { code: c.lang },
          components: [
            { type: 'body', parameters: [v.nome, v.data, v.hora, v.local].map(t => ({ type: 'text', text: t })) },
            ...['conf', 'rem', 'canc'].map((p, i) => ({ type: 'button', sub_type: 'quick_reply', index: String(i), parameters: [{ type: 'payload', payload: p + '_' + token }] })),
          ],
        },
      };
      let r;
      try { r = await graph(c, corpoMeta); } catch (_) { r = { ok: false, status: 0, dados: null }; }
      const wamid = r.ok && r.dados && Array.isArray(r.dados.messages) && r.dados.messages[0] ? String(r.dados.messages[0].id || '') : '';
      if (!r.ok || !wamid) {
        const erro = texto((r.dados && r.dados.error && r.dados.error.message) || ('WhatsApp respondeu ' + r.status), 300);
        try { await db.atualizar(linha.id, { estado: 'falhou', erro }); } catch (_) {}
        return json({ erro: r.status >= 500 || r.status === 0 ? 'O WhatsApp está fora do ar agora. Tente de novo em alguns minutos.' : 'O WhatsApp recusou o envio: ' + erro, id: linha.id }, 502);
      }
      await db.atualizar(linha.id, { wa_message_id: wamid });
      return json({ ok: true, id: linha.id });
    }
    return json({ erro: 'Operação desconhecida.' }, 404);
  };
}
