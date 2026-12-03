// A função `whatsapp` guarda a chave da Meta no servidor. Estes testes fixam o
// contrato: só quem é da clínica envia, só clínica liberada usa o número, o
// webhook só aceita o que vem assinado pela Meta e a mensagem não leva texto
// clínico.
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { createWhatsappHandler, normalizarTelefone, assinaturaValida } from '../supabase/functions/whatsapp/handler.mjs';

const ORG = '10000000-0000-4000-8000-000000000001', OUTRA = '20000000-0000-4000-8000-000000000002';
const SECRET = 'segredo-app-teste', VERIFY = 'verificar-teste';
function montar({ env = {}, membro = true, respostas = [] } = {}) {
  const chamadas = [], linhas = new Map();
  const fila = respostas.slice();
  const fetchImpl = async (url, init) => {
    chamadas.push({ url, corpo: JSON.parse(init.body) });
    const r = fila.shift() || { status: 200, body: { messages: [{ id: 'wamid.T' + chamadas.length }] } };
    return new Response(JSON.stringify(r.body), { status: r.status });
  };
  let seq = 0;
  const db = {
    ehMembro: async (u, org) => membro && u === 'u-1' && org === ORG,
    inserir: async (l) => { const id = 'm' + (++seq); linhas.set(id, { id, ...l }); return { id }; },
    atualizar: async (id, p) => { Object.assign(linhas.get(id), p); },
    porToken: async (t) => Array.from(linhas.values()).find(l => l.token === t) || null,
    atualizarPorWamid: async (w, p) => { Array.from(linhas.values()).filter(l => l.wa_message_id === w && l.estado !== 'respondida').forEach(l => Object.assign(l, p)); },
  };
  const h = createWhatsappHandler({
    env: k => ({ WHATSAPP_TOKEN: 'tk', WHATSAPP_PHONE_NUMBER_ID: '123', WHATSAPP_APP_SECRET: SECRET, WHATSAPP_VERIFY_TOKEN: VERIFY, WHATSAPP_ORGS: ORG, ...env })[k] || '',
    fetchImpl, getUser: async jwt => (jwt === 'jwt-ok' ? { id: 'u-1' } : null), db,
  });
  return { h, chamadas, linhas };
}
const req = (op, { metodo = 'POST', jwt = 'jwt-ok', corpo, qs = '', headers = {}, bruto } = {}) => new Request('https://p.supabase.co/functions/v1/whatsapp?op=' + op + qs, {
  method: metodo, headers: { ...(jwt ? { Authorization: 'Bearer ' + jwt } : {}), ...headers },
  body: metodo === 'POST' ? (bruto != null ? bruto : JSON.stringify(corpo || {})) : undefined,
});
const envio = { org: ORG, agenda_ref: 'ag-1', telefone: '(73) 99999-0000', nome: 'Maria Sintética Teste', data: '10/12/2026', hora: '08:30', local: 'Consultório', diagnostico: 'NÃO PODE SAIR' };
const assinar = (corpo) => 'sha256=' + createHmac('sha256', SECRET).update(corpo).digest('hex');
let n = 0; const ok = (m) => { n++; console.log('  ✓ ' + m); };

assert.equal(normalizarTelefone('(73) 99999-0000'), '5573999990000');
assert.equal(normalizarTelefone('123'), '');
ok('telefone brasileiro vira 55 + DDD + número; inválido é recusado');

{ const { h, chamadas } = montar({ env: { WHATSAPP_TOKEN: '' } });
  const r = await h(req('enviar', { corpo: envio })); assert.equal(r.status, 503); assert.equal(chamadas.length, 0);
  ok('sem configuração no servidor não envia nada'); }

{ const { h, chamadas } = montar();
  assert.equal((await h(req('enviar', { jwt: 'jwt-ruim', corpo: envio }))).status, 401);
  assert.equal((await h(req('enviar', { jwt: '', corpo: envio }))).status, 401);
  assert.equal(chamadas.length, 0);
  ok('sem sessão válida não envia'); }

{ const { h, chamadas } = montar();
  assert.equal((await h(req('enviar', { corpo: { ...envio, org: OUTRA } }))).status, 403);
  const { h: h2, chamadas: c2 } = montar({ membro: false });
  assert.equal((await h2(req('enviar', { corpo: envio }))).status, 403);
  assert.equal(chamadas.length + c2.length, 0);
  ok('clínica não liberada para o número, ou usuário de fora da clínica: recusado'); }

{ const { h, chamadas, linhas } = montar();
  const r = await h(req('enviar', { corpo: envio })); const d = await r.json();
  assert.equal(r.status, 200); assert.ok(d.ok);
  const c = chamadas[0]; const txt = JSON.stringify(c.corpo);
  assert.ok(!/NÃO PODE SAIR|Sintética/.test(txt), 'só o primeiro nome e nada além dos campos previstos');
  assert.equal(c.corpo.to, '5573999990000'); assert.equal(c.corpo.template.name, 'confirmacao_consulta');
  const l = linhas.get(d.id); assert.equal(l.telefone_final, '0000'); assert.ok(!('telefone' in l));
  assert.match(l.token, /^[A-Za-z0-9_-]{16,64}$/); assert.equal(l.wa_message_id, 'wamid.T1');
  ok('envio: modelo aprovado, primeiro nome, só 4 dígitos do telefone guardados, token opaco'); }

{ const { h } = montar();
  assert.equal((await h(req('webhook', { metodo: 'GET', jwt: '', qs: '&hub.mode=subscribe&hub.verify_token=errado&hub.challenge=abc' }))).status, 403);
  const r = await h(req('webhook', { metodo: 'GET', jwt: '', qs: '&hub.mode=subscribe&hub.verify_token=' + VERIFY + '&hub.challenge=abc' }));
  assert.equal(r.status, 200); assert.equal(await r.text(), 'abc');
  ok('verificação do webhook só com o token certo'); }

{ const { h, linhas, chamadas } = montar();
  const d = await (await h(req('enviar', { corpo: envio }))).json();
  const token = linhas.get(d.id).token;
  const evento = JSON.stringify({ entry: [{ changes: [{ value: { messages: [{ from: '5573999990000', type: 'button', button: { payload: 'conf_' + token } }] } }] }] });
  const semAss = await h(req('webhook', { jwt: '', bruto: evento }));
  assert.equal(semAss.status, 401); assert.equal(linhas.get(d.id).resposta, undefined);
  const falsa = await h(req('webhook', { jwt: '', bruto: evento, headers: { 'X-Hub-Signature-256': 'sha256=' + '0'.repeat(64) } }));
  assert.equal(falsa.status, 401);
  ok('webhook sem assinatura da Meta (ou com assinatura falsa) não grava nada');
  const r = await h(req('webhook', { jwt: '', bruto: evento, headers: { 'X-Hub-Signature-256': assinar(evento) } }));
  assert.equal(r.status, 200);
  assert.equal(linhas.get(d.id).resposta, 'confirmar'); assert.equal(linhas.get(d.id).estado, 'respondida');
  assert.equal(chamadas.at(-1).corpo.type, 'text');
  const lida = JSON.stringify({ entry: [{ changes: [{ value: { statuses: [{ id: 'wamid.T1', status: 'read' }] } }] }] });
  await h(req('webhook', { jwt: '', bruto: lida, headers: { 'X-Hub-Signature-256': assinar(lida) } }));
  assert.equal(linhas.get(d.id).estado, 'respondida');
  ok('resposta assinada grava Confirmar, agradece, e status de leitura não rebaixa a resposta'); }

assert.equal(await assinaturaValida('', 'x', 'sha256=' + '0'.repeat(64)), false);
ok('sem App Secret configurado, nenhuma assinatura é aceita');

console.log('  ✓ whatsapp: ' + n + ' contratos');
