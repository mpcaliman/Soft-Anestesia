// A função `email` guarda a chave do serviço de e-mail no servidor. Estes
// testes fixam o contrato: só quem é da clínica envia, só clínica liberada usa
// o remetente, o e-mail não leva texto clínico e o HTML é escapado.
import assert from 'node:assert/strict';
import { createEmailHandler, validarEnvio, montarMensagem } from '../supabase/functions/email/handler.mjs';

const ORG = '10000000-0000-4000-8000-000000000001', OUTRA = '20000000-0000-4000-8000-000000000002';
function montar({ env = {}, membro = true, resposta } = {}) {
  const chamadas = [];
  const fetchImpl = async (url, init) => {
    chamadas.push({ url, init, corpo: JSON.parse(init.body) });
    const r = resposta || { status: 200, body: { id: 'em_1' } };
    return new Response(JSON.stringify(r.body), { status: r.status });
  };
  const h = createEmailHandler({
    env: k => ({ EMAIL_API_KEY: 're_teste', EMAIL_FROM: 'Clinica <agenda@exemplo.test>', EMAIL_ORGS: ORG, ...env })[k] || '',
    fetchImpl, getUser: async jwt => (jwt === 'jwt-ok' ? { id: 'u-1' } : null),
    db: { ehMembro: async (u, org) => membro && u === 'u-1' && org === ORG },
  });
  return { h, chamadas };
}
const req = (op, { metodo = 'POST', jwt = 'jwt-ok', corpo, qs = '' } = {}) => new Request('https://p.supabase.co/functions/v1/email?op=' + op + qs, {
  method: metodo, headers: jwt ? { Authorization: 'Bearer ' + jwt } : {}, body: metodo === 'POST' ? JSON.stringify(corpo || {}) : undefined,
});
const envio = { org: ORG, tipo: 'confirmacao', email: 'Paciente@Exemplo.test', nome: 'Maria Sintética Teste', data: '10/12/2026', hora: '08:30', local: 'Consultório', clinica: 'Clínica Teste', diagnostico: 'NÃO PODE SAIR' };
let n = 0; const ok = (m) => { n++; console.log('  ✓ ' + m); };

{ const { h } = montar(); const r = await h(req('enviar', { jwt: '', corpo: envio })); assert.equal(r.status, 401); ok('sem login não envia'); }
{ const { h, chamadas } = montar({ membro: false }); const r = await h(req('enviar', { corpo: envio })); assert.equal(r.status, 403); assert.equal(chamadas.length, 0); ok('quem não é da clínica não envia'); }
{ const { h, chamadas } = montar(); const r = await h(req('enviar', { corpo: { ...envio, org: OUTRA } })); assert.equal(r.status, 403); assert.equal(chamadas.length, 0); ok('clínica fora de EMAIL_ORGS não usa o remetente'); }
{ const { h, chamadas } = montar({ env: { EMAIL_API_KEY: '' } }); const r = await h(req('enviar', { corpo: envio })); assert.equal(r.status, 503); assert.equal(chamadas.length, 0); ok('sem chave no servidor: 503, nada sai'); }
{
  const { h, chamadas } = montar();
  const r = await h(req('enviar', { corpo: envio }));
  assert.equal(r.status, 200);
  const c = chamadas[0];
  assert.equal(c.url, 'https://api.resend.com/emails');
  assert.equal(c.init.headers.Authorization, 'Bearer re_teste');
  assert.deepEqual(c.corpo.to, ['paciente@exemplo.test']);
  const tudo = JSON.stringify(c.corpo);
  assert.ok(!/NÃO PODE SAIR|Sintética/.test(tudo), 'só o primeiro nome e nada clínico');
  assert.ok(/Maria/.test(tudo) && /10\/12\/2026/.test(tudo) && /08:30/.test(tudo));
  ok('envia só primeiro nome, data, hora e local');
}
{ const v = validarEnvio({ ...envio, email: 'sem-arroba' }); assert.ok(v.erro && /e-mail/.test(v.erro)); ok('e-mail inválido é recusado'); }
{ const m = montarMensagem(validarEnvio({ ...envio, nome: '<b>X</b>', local: '<script>' })); assert.ok(!/<script>|<b>/.test(m.html)); ok('HTML escapado'); }
{ const { h } = montar({ resposta: { status: 500, body: {} } }); const r = await h(req('enviar', { corpo: envio })); assert.equal(r.status, 502); ok('serviço fora do ar: 502 com mensagem clara'); }
{ const { h } = montar(); const r = await h(req('health', { metodo: 'GET', qs: '&org=' + ORG })); const d = await r.json(); assert.equal(d.configurada, true); assert.equal(d.clinicaLiberada, true); ok('health'); }
console.log('\n' + n + ' verificações da função de e-mail passaram.');
