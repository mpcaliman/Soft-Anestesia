// ============================================================================
// Soft Anestesia — Edge Function do E-MAIL (confirmação e lembrete de consulta)
// ----------------------------------------------------------------------------
// Mesmo desenho da função `whatsapp`: a chave do serviço de e-mail só existe
// no servidor (Secrets do Supabase). O app pede "mande a confirmação deste
// compromisso"; a função confere quem pede e de qual clínica e envia pelo
// serviço configurado (Resend, https://resend.com — API simples por HTTPS).
//
// EXCEÇÃO ÀS REGRAS DE OURO autorizada pelo dono (04/12), como no WhatsApp:
// saem só o e-mail do paciente, o PRIMEIRO nome, a data, a hora e o local.
// Nenhum texto clínico, nenhum anexo.
//
// Rotas (via ?op=):
//   GET  ?op=health&org=…  → configurada? esta clínica pode usar?
//   POST ?op=enviar {org, tipo: 'confirmacao'|'lembrete', email, nome, data, hora, local, clinica}
//
// Segredos (Supabase → Edge Functions → Secrets), cadastrados pelo dono:
//   EMAIL_API_KEY  (chave do Resend)
//   EMAIL_FROM     (remetente verificado no Resend, ex.: "Clínica <agenda@seudominio.com.br>")
//   EMAIL_ORGS     (ids das clínicas liberadas, separados por vírgula)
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
const texto = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const esc = (s) => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@<>()",;:]{1,64}@[A-Za-z0-9.-]{1,190}\.[A-Za-z]{2,24}$/;
const TIPOS = ['confirmacao', 'lembrete'];

export function validarEnvio(c) {
  c = c || {};
  const faltam = [];
  const org = texto(c.org, 36);
  const tipo = TIPOS.includes(c.tipo) ? c.tipo : 'confirmacao';
  const email = texto(c.email, 254).toLowerCase();
  const nome = texto(String(c.nome || '').split(' ')[0], 40);
  const data = texto(c.data, 10);
  const hora = texto(c.hora, 5);
  const local = texto(c.local, 80) || 'o consultório';
  const clinica = texto(c.clinica, 80) || 'a clínica';
  if (!UUID.test(org)) faltam.push('clínica');
  if (!EMAIL.test(email)) faltam.push('e-mail válido do paciente');
  if (!nome) faltam.push('nome do paciente');
  if (!/^\d{2}\/\d{2}\/\d{4}$/.test(data)) faltam.push('data (dd/mm/aaaa)');
  if (!/^\d{2}:\d{2}$/.test(hora)) faltam.push('hora (hh:mm)');
  if (faltam.length) return { erro: 'Para enviar o e-mail faltam: ' + faltam.join(', ') + '.' };
  return { org, tipo, email, nome, data, hora, local, clinica };
}

export function montarMensagem(v) {
  const assunto = (v.tipo === 'lembrete' ? 'Lembrete: ' : 'Confirmação: ') + 'consulta em ' + v.data + ' às ' + v.hora;
  const frase = v.tipo === 'lembrete'
    ? 'lembramos que a sua consulta está marcada para ' + v.data + ' às ' + v.hora + ', em ' + v.local + '.'
    : 'a sua consulta está marcada para ' + v.data + ' às ' + v.hora + ', em ' + v.local + '. Se precisar remarcar ou cancelar, responda este e-mail ou fale com a equipe.';
  const textoPuro = 'Olá, ' + v.nome + '! ' + frase.charAt(0).toUpperCase() + frase.slice(1) + '\n\n' + v.clinica;
  const html = '<p>Olá, ' + esc(v.nome) + '!</p><p>' + esc(frase.charAt(0).toUpperCase() + frase.slice(1)) + '</p><p>' + esc(v.clinica) + '</p>';
  return { assunto, texto: textoPuro, html };
}

/* db: { ehMembro(userId, org) } */
export function createEmailHandler({ env, fetchImpl, getUser, db }) {
  const cfg = () => ({
    chave: env('EMAIL_API_KEY') || '',
    de: env('EMAIL_FROM') || '',
    orgs: new Set(String(env('EMAIL_ORGS') || '').split(',').map(s => s.trim().toLowerCase()).filter(s => UUID.test(s))),
  });
  const configurada = (c) => !!(c.chave && c.de && c.orgs.size);
  const usuarioDe = async (req) => {
    const jwt = String(req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '').trim();
    if (!jwt) return null;
    try { return await getUser(jwt); } catch (_) { return null; }
  };
  return async function handler(req) {
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: HEADERS });
    const url = new URL(req.url);
    const op = url.searchParams.get('op') || '';
    const c = cfg();
    const usuario = await usuarioDe(req);
    if (!usuario || !usuario.id) return json({ erro: 'Entre na nuvem para enviar e-mail.' }, 401);
    if (op === 'health') {
      const org = String(url.searchParams.get('org') || '').toLowerCase();
      return json({ configurada: configurada(c), clinicaLiberada: UUID.test(org) && c.orgs.has(org) });
    }
    if (op === 'enviar' && req.method === 'POST') {
      if (!configurada(c)) return json({ erro: 'O e-mail ainda não foi configurado no servidor (Secrets do Supabase).' }, 503);
      let corpo;
      try { corpo = await req.json(); } catch (_) { return json({ erro: 'Pedido inválido.' }, 400); }
      const v = validarEnvio(corpo);
      if (v.erro) return json({ erro: v.erro }, 400);
      if (!c.orgs.has(v.org.toLowerCase())) return json({ erro: 'Este ambiente não está liberado para o e-mail configurado.' }, 403);
      if (!(await db.ehMembro(usuario.id, v.org))) return json({ erro: 'Você não pertence a esta clínica.' }, 403);
      const m = montarMensagem(v);
      let r, dados = null;
      try {
        r = await fetchImpl('https://api.resend.com/emails', {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + c.chave, 'Content-Type': 'application/json' },
          body: JSON.stringify({ from: c.de, to: [v.email], subject: m.assunto, text: m.texto, html: m.html }),
        });
        try { dados = await r.json(); } catch (_) { dados = null; }
      } catch (_) { r = { ok: false, status: 0 }; }
      if (!r.ok || !dados || !dados.id) {
        const erro = texto((dados && (dados.message || dados.error)) || ('serviço respondeu ' + r.status), 300);
        return json({ erro: r.status >= 500 || r.status === 0 ? 'O serviço de e-mail está fora do ar agora. Tente de novo em alguns minutos.' : 'O serviço de e-mail recusou o envio: ' + erro }, 502);
      }
      return json({ ok: true, id: String(dados.id) });
    }
    return json({ erro: 'Operação desconhecida.' }, 404);
  };
}
