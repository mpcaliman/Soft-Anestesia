// A função `portal` é a única porta do paciente. Estes testes fixam o
// contrato: só horários livres saem, os dados obrigatórios são exigidos, um
// horário não tem dois pedidos, CPF + nascimento só abrem o que é da própria
// pessoa (com bloqueio por tentativas), a assinatura exige ter visto o mesmo
// PDF, e as rotas da equipe exigem login e clínica.
import assert from 'node:assert/strict';
import { createPortalHandler, cpfValido, gerarHorarios, validarPaciente, tipoDoArquivo, ocupacaoDaAgenda } from '../supabase/functions/portal/handler.mjs';

const ORG = '10000000-0000-4000-8000-000000000001', OUTRA = '20000000-0000-4000-8000-000000000002';
const CPF = '52998224725', CPF2 = '11144477735', RESP = '39053344705';
const AGORA = Date.parse('2026-12-07T12:00:00-03:00');            /* segunda-feira */
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489', 'hex');
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40, 1)]);
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF');
const cfgBase = () => ({ organization_id: ORG, ativo: true, nome_exibicao: 'Clínica Teste', confirmacao: 'aprovacao', antecedencia_h: 24, janela_dias: 14,
  prazo_alteracao_h: 24, tipos: [{ k: 'pre', rot: 'Consulta pré-anestésica', duracao: 30 }],
  regras: [{ dias: [1, 2, 3, 4, 5], inicio: '08:00', fim: '10:00', local: 'Consultório' }], bloqueios: ['2026-12-09'], lgpd_texto: 'Aviso LGPD' });

function montar({ cfg = cfgBase(), membro = true, agenda = [], cadastros = {} } = {}) {
  const t = { pedidos: [], docs: [], sessoes: [], tent: [], arquivos: new Map() };
  let seq = 0;
  const db = {
    cadastro: async (org, h, n) => (org === ORG && cadastros[h + '|' + n]) || null,
    ehMembro: async (u, org) => membro && u === 'u-1' && org === ORG,
    config: async (org) => (cfg && org === ORG ? cfg : null),
    ocupados: async (org) => agenda.concat(t.pedidos.filter(p => p.organization_id === org && ['aguardando', 'confirmado'].includes(p.status)).map(p => ({ id: p.id, inicio: p.inicio, fim: p.fim }))),
    falhas: async (org, k, desde, todas) => t.tent.filter(x => x.org === org && x.k === k && x.em >= desde && (todas || x.falhou)).length,
    registrarTentativa: async (org, k, falhou) => { t.tent.push({ org, k, falhou, em: new Date(AGORA).toISOString() }); },
    inserirPedido: async (l) => {
      if (t.pedidos.some(p => p.organization_id === l.organization_id && p.inicio === l.inicio && ['aguardando', 'confirmado'].includes(p.status))) throw Object.assign(new Error('dup'), { code: '23505' });
      const id = 'p' + (++seq); t.pedidos.push({ id, created_at: new Date(AGORA).toISOString(), anexos: [], alteracoes: [], ...l }); return { id };
    },
    pedido: async (id) => t.pedidos.find(p => p.id === id) || null,
    pedidoPorProtocolo: async (org, pr) => t.pedidos.find(p => p.organization_id === org && p.protocolo === pr) || null,
    atualizarPedido: async (id, patch) => { Object.assign(t.pedidos.find(p => p.id === id), patch); },
    pedidosDaPessoa: async (org, h, n) => t.pedidos.filter(p => p.organization_id === org && p.cpf_hash === h && p.nascimento === n),
    criarSessao: async (r) => { t.sessoes.push(r); },
    sessao: async (h) => t.sessoes.find(s => s.token_hash === h) || null,
    documentosDaPessoa: async (org, h, n) => t.docs.filter(d => d.organization_id === org && d.cpf_hash === h && d.nascimento === n),
    documento: async (id) => t.docs.find(d => d.id === id) || null,
    inserirDocumento: async (r) => { t.docs.push({ ...r }); },
    atualizarDocumento: async (id, patch) => { Object.assign(t.docs.find(d => d.id === id), patch); },
    cancelarDocumentosRef: async (org, ref) => { t.docs.filter(d => d.organization_id === org && d.ref === ref && d.status === 'pendente').forEach(d => { d.status = 'cancelado'; }); },
  };
  const storage = { put: async (p, b) => { t.arquivos.set(p, Buffer.from(b)); }, get: async (p) => t.arquivos.get(p) || null };
  const pdf = { assinar: async (orig, info) => Buffer.concat([Buffer.from(orig), Buffer.from('\nASSINADO ' + info.codigo + ' ' + info.nome)]) };
  const h = createPortalHandler({ env: () => '', getUser: async jwt => (jwt === 'jwt-ok' ? { id: 'u-1' } : null), db, storage, pdf, agora: () => AGORA });
  return { h, t };
}
const req = (op, corpo, { jwt, ip = '200.1.1.1' } = {}) => new Request('https://p.supabase.co/functions/v1/portal?op=' + op, {
  method: 'POST', headers: Object.assign({ 'x-forwarded-for': ip, 'user-agent': 'teste' }, jwt ? { Authorization: 'Bearer ' + jwt } : {}), body: JSON.stringify(Object.assign({ org: ORG }, corpo)),
});
const call = async (h, op, corpo, o) => { const r = await h(req(op, corpo, o)); return { status: r.status, d: await r.json() }; };
const paciente = (extra = {}) => Object.assign({ tipo: 'pre', data: '2026-12-10', hora: '08:30', nome: 'Maria Sintética Teste', cpf: CPF, nascimento: '1980-05-01',
  celular: '(73) 99999-0000', pagamento: 'particular', lgpd: true }, extra);
let n = 0; const ok = (m) => { n++; console.log('  ✓ ' + m); };

assert.ok(cpfValido(CPF) && cpfValido(CPF2) && !cpfValido('11111111111') && !cpfValido('52998224724')); ok('CPF com dígito verificador');
assert.equal(tipoDoArquivo(PDF), 'application/pdf'); assert.equal(tipoDoArquivo(PNG), 'image/png'); assert.equal(tipoDoArquivo(Buffer.from('MZ' + 'x'.repeat(20))), ''); ok('tipo pelo conteúdo do arquivo');

{ /* só horários livres, sem nada de quem ocupa */
  const dias = gerarHorarios(cfgBase(), [{ inicio: '2026-12-10T08:00:00-03:00', fim: '2026-12-10T08:30:00-03:00' }], AGORA, 'pre');
  assert.ok(!dias.some(d => d.data === '2026-12-07'), 'antecedência de 24 h');
  assert.ok(!dias.some(d => d.data === '2026-12-09'), 'dia bloqueado');
  assert.ok(!dias.some(d => d.data === '2026-12-12' || d.data === '2026-12-13'), 'fim de semana fora das regras');
  const d10 = dias.find(d => d.data === '2026-12-10');
  assert.deepEqual(d10.horarios.map(x => x.hora), ['08:30', '09:00', '09:30']);
  ok('horários respeitam regras, antecedência, bloqueio e ocupados');
}
{ /* regra geral + liberação extra só numa data (sábado fora da regra; dia bloqueado liberado só no extra) */
  const c = cfgBase(); c.regras = c.regras.concat([{ datas: ['2026-12-12'], inicio: '14:00', fim: '15:00', local: 'Extra' }]);
  const dias = gerarHorarios(c, [], AGORA, 'pre');
  const d12 = dias.find(d => d.data === '2026-12-12');
  assert.ok(d12, 'sábado liberado só pela data');
  assert.deepEqual(d12.horarios.map(x => x.hora), ['14:00', '14:30']);
  assert.ok(!dias.some(d => d.data === '2026-12-19'), 'extra não vira regra da semana');
  assert.ok(!(dias.find(d => d.data === '2026-12-11') || { horarios: [] }).horarios.some(x => x.hora === '14:00'), 'extra só na data');
  const c2 = cfgBase(); c2.bloqueios = ['2026-12-12 14:30']; c2.regras = [{ datas: ['2026-12-12'], inicio: '14:00', fim: '15:00' }];
  assert.deepEqual(gerarHorarios(c2, [], AGORA, 'pre').find(d => d.data === '2026-12-12').horarios.map(x => x.hora), ['14:00'], 'horário bloqueado vale também na liberação extra');
  ok('liberação extra por data soma à regra geral, sem virar regra semanal');
}
{ const { h } = montar({ agenda: [{ inicio: '2026-12-10T08:00:00-03:00', fim: '2026-12-10T08:30:00-03:00' }] });
  const r = await call(h, 'horarios', { tipo: 'pre', cpf: CPF2, nascimento: '1990-01-01' });
  assert.equal(r.status, 200);
  assert.ok(!/paciente|nome|cpf/i.test(JSON.stringify(r.d)), 'nenhum dado de pessoa');
  ok('horarios devolve só datas, horas e local');
}
{ const { h } = montar({ cfg: Object.assign(cfgBase(), { ativo: false }) });
  assert.equal((await call(h, 'config', {})).d.ativo, false);
  assert.equal((await call(h, 'agendar', paciente())).status, 404); ok('portal desligado não agenda');
}
{ const { h } = montar();
  assert.equal((await call(h, 'agendar', paciente({ lgpd: false }))).status, 400);
  assert.match((await call(h, 'agendar', paciente({ cpf: '11111111111' }))).d.erro, /CPF válido/);
  assert.match((await call(h, 'agendar', paciente({ pagamento: 'plano' }))).d.erro, /plano.*carteirinha/);
  assert.match((await call(h, 'agendar', paciente({ nascimento: '2015-01-01' }))).d.erro, /responsável/);
  assert.match((await call(h, 'agendar', paciente({ especial: true }))).d.erro, /responsável/);
  assert.equal((await call(h, 'agendar', paciente({ nascimento: '2015-01-01', responsavel_nome: 'João Responsável', responsavel_cpf: RESP }))).status, 200);
  ok('obrigatórios: LGPD, CPF, plano + carteirinha, responsável de menor/necessidades especiais');
}
{ /* pesquisa científica: opcional, só grava quando o paciente marca (true de verdade) */
  const { h, t } = montar();
  assert.equal((await call(h, 'agendar', paciente())).status, 200);
  assert.equal(t.pedidos[0].paciente.pesquisa, false); assert.equal(t.pedidos[0].paciente.pesquisa_em, null);
  assert.equal((await call(h, 'agendar', paciente({ cpf: CPF2, nome: 'Outra Pessoa Teste', hora: '09:00', pesquisa: 'true' }))).status, 200);
  assert.equal(t.pedidos[1].paciente.pesquisa, false, 'só o booleano true vale');
  const { h: h2, t: t2 } = montar();
  assert.equal((await call(h2, 'agendar', paciente({ pesquisa: true }))).status, 200);
  assert.equal(t2.pedidos[0].paciente.pesquisa, true); assert.ok(t2.pedidos[0].paciente.pesquisa_em);
  ok('autorização de pesquisa é opcional, separada da LGPD e gravada com data só quando marcada');
  /* endereço do local e contato da equipe chegam ao paciente */
  const c3 = cfgBase(); c3.regras = c3.regras.map(r => Object.assign({}, r, { endereco: 'Rua Sintética, 100 — Centro', contato: '(73) 99999-0000' }));
  const { h: h3 } = montar({ cfg: c3 });
  assert.equal((await call(h3, 'config', {})).d.contato, '(73) 99999-0000');
  const ag3 = await call(h3, 'agendar', paciente());
  assert.equal(ag3.d.endereco, 'Rua Sintética, 100 — Centro');
  assert.ok((await call(h3, 'horarios', { tipo: 'pre', cpf: CPF2, nascimento: '1990-01-01' })).d.dias[0].horarios[0].endereco === 'Rua Sintética, 100 — Centro');
  ok('endereço do local e contato da equipe vão para o paciente');
  /* textos editáveis (0041): só as chaves conhecidas, só texto; endereço por local */
  const c4 = cfgBase(); c4.textos = { aviso_whatsapp: 'Aviso da clínica', duvidas: 'Fale conosco', contato: '(73) 98888-0000', hack: '<script>', pesquisa: 123,
    enderecos: { 'Consultório': 'Av. Sintética, 50' } };
  const { h: h4 } = montar({ cfg: c4 });
  const cf4 = (await call(h4, 'config', {})).d;
  assert.equal(cf4.textos.aviso_whatsapp, 'Aviso da clínica'); assert.equal(cf4.contato, '(73) 98888-0000');
  assert.ok(!('hack' in cf4.textos) && !('pesquisa' in cf4.textos) && !('enderecos' in cf4.textos), 'só chaves conhecidas e só texto');
  assert.equal((await call(h4, 'agendar', paciente())).d.endereco, 'Av. Sintética, 50');
  ok('textos do portal editáveis: só chaves conhecidas; endereço pelo nome do local');
  /* carteirinha por foto: dispensa o número só quando o paciente manda a foto (true de verdade) */
  const { h: h5, t: t5 } = montar();
  assert.match((await call(h5, 'agendar', paciente({ pagamento: 'plano', plano: 'Unimed', carteirinha: '' }))).d.erro, /carteirinha/);
  assert.match((await call(h5, 'agendar', paciente({ pagamento: 'plano', plano: 'Unimed', carteirinha: '', carteirinha_foto: 'true' }))).d.erro, /carteirinha/);
  assert.equal((await call(h5, 'agendar', paciente({ pagamento: 'plano', plano: 'Unimed', carteirinha: '', carteirinha_foto: true }))).status, 200);
  assert.equal(t5.pedidos[0].paciente.carteirinha_por_foto, true);
  ok('carteirinha por foto dispensa digitar o número e fica marcada para a equipe conferir');
  /* PACIENTE JÁ CONHECIDO (0042): devolve parcialmente oculto; usa o inteiro só se confirmado sem corrigir */
  const { createHash } = await import('node:crypto');
  const hCpf = createHash('sha256').update(ORG.toLowerCase() + ':' + CPF).digest('hex');
  const cad = { [hCpf + '|1980-05-01']: { dados: { nome: 'Maria Conhecida Teste', celular: '73999991234', pagamento: 'plano', plano: 'Unimed', carteirinha: '0286250100120600' }, updated_at: '2026-12-01T00:00:00Z' } };
  const { h: h6, t: t6 } = montar({ cadastros: cad });
  const li = (await call(h6, 'liberar', { cpf: CPF, nascimento: '1980-05-01' })).d;
  assert.equal(li.cadastro.nome, 'Maria Conhecida Teste'); assert.equal(li.cadastro.plano, 'Unimed');
  assert.equal(li.cadastro.celular, '(73) •••••-1234'); assert.equal(li.cadastro.carteirinha, '••••0600');
  assert.ok(!JSON.stringify(li).includes('73999991234') && !JSON.stringify(li).includes('0286250100120600'), 'nada inteiro sai');
  assert.equal((await call(h6, 'liberar', { cpf: CPF, nascimento: '1980-05-02' })).d.cadastro, undefined, 'nascimento errado: nada');
  const agC = await call(h6, 'agendar', paciente({ nome: 'Maria Conhecida Teste', celular: '', usar_celular_salvo: true, pagamento: 'plano', plano: 'Unimed', carteirinha: '', usar_carteirinha_salva: true }));
  assert.equal(agC.status, 200);
  assert.equal(t6.pedidos[0].paciente.celular, '73999991234'); assert.equal(t6.pedidos[0].paciente.carteirinha, '0286250100120600');
  /* quem testa muitos CPFs pelo mesmo aparelho para de receber dados */
  const { h: h7 } = montar({ cadastros: cad });
  for (let i = 0; i < 20; i++) await call(h7, 'liberar', { cpf: CPF, nascimento: '1980-05-01' });
  assert.equal((await call(h7, 'liberar', { cpf: CPF, nascimento: '1980-05-01' })).d.cadastro, undefined);
  ok('paciente já conhecido: dados parcialmente ocultos, completados só ao confirmar, com limite por aparelho');
}
{ const { h, t } = montar();
  const a = await call(h, 'agendar', paciente());
  assert.equal(a.status, 200); assert.equal(a.d.status, 'aguardando'); assert.match(a.d.protocolo, /^[A-Z0-9]{8}$/);
  assert.equal((await call(h, 'agendar', paciente({ cpf: CPF2, nome: 'Outra Pessoa Teste' }))).status, 409);
  const hs = (await call(h, 'horarios', { tipo: 'pre', cpf: CPF2, nascimento: '1990-01-01' })).d.dias.find(d => d.data === '2026-12-10').horarios.map(x => x.hora);
  assert.ok(!hs.includes('08:30'), 'o horário some para os próximos');
  assert.ok(t.pedidos[0].cpf_hash.length === 64 && t.pedidos[0].lgpd_aceite_em, 'CPF em hash + aceite gravado');
  /* armadilha para robôs */
  const antes = t.pedidos.length; await call(h, 'agendar', paciente({ hora: '09:00', site: 'http://x' })); assert.equal(t.pedidos.length, antes);
  ok('agendar: um pedido por horário, horário some, armadilha para robôs');
  /* anexos: só com o token do agendamento, só tipos aceitos */
  assert.equal((await call(h, 'anexo', { protocolo: a.d.protocolo, token: 'errado-errado-errado', arquivo: PDF.toString('base64') })).status, 403);
  assert.equal((await call(h, 'anexo', { protocolo: a.d.protocolo, token: a.d.anexoToken, arquivo: Buffer.from('MZexecutavel-falso-xxxxxx').toString('base64') })).status, 400);
  assert.equal((await call(h, 'anexo', { protocolo: a.d.protocolo, token: a.d.anexoToken, arquivo: JPG.toString('base64'), nome: 'RG' })).status, 200);
  assert.equal(t.pedidos[0].anexos.length, 1); assert.ok(t.pedidos[0].anexos[0].path.startsWith(ORG + '/pedidos/'));
  ok('anexos: token do agendamento e tipo pelo conteúdo');
}
{ const { h, t } = montar();
  await call(h, 'agendar', paciente());
  assert.equal((await call(h, 'entrar', { cpf: CPF, nascimento: '1980-05-02' })).status, 404);
  for (let i = 0; i < 4; i++) await call(h, 'entrar', { cpf: CPF, nascimento: '1980-05-02' }, { ip: '10.0.0.' + i });
  assert.equal((await call(h, 'entrar', { cpf: CPF, nascimento: '1980-05-01' }, { ip: '10.9.9.9' })).status, 429, 'bloqueia o CPF após 5 erros');
  ok('entrar: CPF + nascimento, bloqueio após 5 erros');
  t.tent.length = 0;
  const e = await call(h, 'entrar', { cpf: CPF, nascimento: '1980-05-01' });
  assert.equal(e.status, 200); assert.equal(e.d.primeiroNome, 'Maria');
  assert.ok(!/Sintética|52998224725|99999/.test(JSON.stringify(e.d)), 'só o primeiro nome, sem CPF nem celular');
  assert.equal(e.d.agendamentos.length, 1); assert.equal(e.d.agendamentos[0].podeAlterar, true);
  /* remarcar e desmarcar */
  const id = e.d.agendamentos[0].id;
  assert.equal((await call(h, 'remarcar', { sessao: e.d.sessao, id, data: '2026-12-11', hora: '09:00' })).status, 200);
  assert.equal(t.pedidos[0].inicio, new Date('2026-12-11T09:00:00-03:00').toISOString()); assert.equal(t.pedidos[0].processado_em, null);
  assert.equal((await call(h, 'remarcar', { sessao: 'x'.repeat(30), id, data: '2026-12-11', hora: '09:30' })).status, 401);
  assert.equal((await call(h, 'desmarcar', { sessao: e.d.sessao, id, motivo: 'viagem' })).status, 200);
  assert.equal(t.pedidos[0].status, 'cancelado_paciente');
  ok('remarcar e desmarcar só com a sessão do próprio paciente');
}
{ /* já tem consulta marcada (mesmo CPF + nascimento): manter a anterior ou ficar com a nova */
  const { h, t } = montar();
  const a1 = await call(h, 'agendar', paciente());
  assert.equal(a1.status, 200);
  const m = await call(h, 'marcadas', { cpf: CPF, nascimento: '1980-05-01' });
  assert.equal(m.status, 200); assert.equal(m.d.marcadas.length, 1);
  assert.equal(m.d.marcadas[0].data, '2026-12-10'); assert.equal(m.d.marcadas[0].hora, '08:30'); assert.equal(m.d.marcadas[0].podeAlterar, true);
  assert.ok(!/Sintética|52998224725|99999/.test(JSON.stringify(m.d)), 'sem nome, CPF ou celular');
  assert.equal((await call(h, 'marcadas', { cpf: CPF, nascimento: '1980-05-02' })).d.marcadas.length, 0, 'outra data de nascimento não vê');
  /* sem escolher: não marca nada e devolve as datas */
  const c1 = await call(h, 'agendar', paciente({ data: '2026-12-11', hora: '09:00' }));
  assert.equal(c1.status, 409); assert.equal(c1.d.conflito, true); assert.equal(c1.d.marcadas[0].hora, '08:30');
  assert.equal(t.pedidos.length, 1, 'nada marcado sem a escolha');
  /* ids de outra pessoa não servem */
  assert.equal((await call(h, 'agendar', paciente({ data: '2026-12-11', hora: '09:00', decisao: 'nova', substituir: ['p999'] }))).status, 409);
  /* fica com a nova: a anterior é desmarcada e o horário volta a ficar livre */
  const c2 = await call(h, 'agendar', paciente({ data: '2026-12-11', hora: '09:00', decisao: 'nova', substituir: [a1.d.id] }));
  assert.equal(c2.status, 200); assert.equal(c2.d.trocadas.length, 1);
  const ant = t.pedidos.find(p => p.id === a1.d.id), nova = t.pedidos.find(p => p.id === c2.d.id);
  assert.equal(ant.status, 'cancelado_paciente'); assert.equal(ant.processado_em, null);
  assert.equal(ant.alteracoes.slice(-1)[0].acao, 'trocou'); assert.match(ant.alteracoes.slice(-1)[0].motivo, /11\/12\/2026 às 09:00/);
  assert.match(nova.paciente.substitui, /10\/12\/2026 às 08:30/);
  const hs = (await call(h, 'horarios', { tipo: 'pre', cpf: CPF2, nascimento: '1990-01-01' })).d.dias.find(d => d.data === '2026-12-10').horarios.map(x => x.hora);
  assert.ok(hs.includes('08:30'), 'o horário da anterior ficou livre');
  /* outra pessoa (outro CPF) não é afetada */
  assert.equal((await call(h, 'agendar', paciente({ cpf: CPF2, nome: 'Outra Pessoa Teste', hora: '09:30' }))).status, 200);
  ok('consulta já marcada: avisa as duas datas; manter não marca nada; ficar com a nova desmarca a anterior e libera o horário');
  /* dentro do prazo de alteração: não troca pelo site */
  const cfgP = Object.assign(cfgBase(), { antecedencia_h: 0, prazo_alteracao_h: 48 });
  const z = montar({ cfg: cfgP });
  const z1 = await call(z.h, 'agendar', paciente({ data: '2026-12-08', hora: '09:00' }));
  assert.equal((await call(z.h, 'marcadas', { cpf: CPF, nascimento: '1980-05-01' })).d.marcadas[0].podeAlterar, false);
  const z2 = await call(z.h, 'agendar', paciente({ data: '2026-12-11', hora: '09:00', decisao: 'nova', substituir: [z1.d.id] }));
  assert.equal(z2.status, 409); assert.match(z2.d.erro, /Fale com a clínica/); assert.equal(z.t.pedidos.length, 1);
  ok('consulta anterior dentro do prazo: não troca pelo site');
}
{ /* prazo de alteração */
  const cfg = Object.assign(cfgBase(), { antecedencia_h: 0, prazo_alteracao_h: 48 });
  const { h } = montar({ cfg });
  await call(h, 'agendar', paciente({ data: '2026-12-08', hora: '09:00' }));
  const e = await call(h, 'entrar', { cpf: CPF, nascimento: '1980-05-01' });
  assert.equal(e.d.agendamentos[0].podeAlterar, false);
  assert.equal((await call(h, 'desmarcar', { sessao: e.d.sessao, id: e.d.agendamentos[0].id })).status, 409);
  ok('dentro do prazo mínimo não altera pelo site');
}
{ /* TCLE: equipe envia, paciente vê só o PDF e assina */
  const { h, t } = montar();
  assert.equal((await call(h, 'staff_documento', { tipo: 'tcle', nome: 'Maria Sintética', cpf: CPF, nascimento: '1980-05-01', pdf: PDF.toString('base64') })).status, 401);
  const { h: h2 } = montar({ membro: false });
  assert.equal((await call(h2, 'staff_documento', { tipo: 'tcle', cpf: CPF, nascimento: '1980-05-01', pdf: PDF.toString('base64') }, { jwt: 'jwt-ok' })).status, 403);
  const env = await call(h, 'staff_documento', { tipo: 'tcle', ref: 'termo-1', nome: 'Maria Sintética', cpf: CPF, nascimento: '1980-05-01', pdf: PDF.toString('base64') }, { jwt: 'jwt-ok' });
  assert.equal(env.status, 200);
  const e = await call(h, 'entrar', { cpf: CPF, nascimento: '1980-05-01' });
  assert.equal(e.status, 200, 'documento também abre o acesso'); assert.equal(e.d.documentos.length, 1);
  const doc = await call(h, 'documento', { sessao: e.d.sessao, id: env.d.id });
  assert.equal(Buffer.from(doc.d.pdf, 'base64').toString(), PDF.toString());
  const outro = await call(h, 'entrar', { cpf: CPF2, nascimento: '1990-01-01' });
  assert.equal(outro.status, 404, 'outra pessoa não entra');
  const base = { sessao: e.d.sessao, id: env.d.id, hash_visto: doc.d.hash, nome: 'Maria Sintética Teste', concordo: true, assinatura: PNG.toString('base64'), selfie: JPG.toString('base64') };
  assert.equal((await call(h, 'assinar', Object.assign({}, base, { concordo: false }))).status, 400);
  assert.equal((await call(h, 'assinar', Object.assign({}, base, { hash_visto: 'a'.repeat(64) }))).status, 409);
  assert.equal((await call(h, 'assinar', Object.assign({}, base, { selfie: '' }))).status, 400);
  const as = await call(h, 'assinar', base);
  assert.equal(as.status, 200); assert.match(Buffer.from(as.d.pdf, 'base64').toString(), /ASSINADO [0-9A-F]{10} Maria Sintética Teste/);
  const d0 = t.docs[0];
  assert.equal(d0.status, 'assinado'); assert.ok(t.arquivos.has(d0.evidencias.selfie_path) && t.arquivos.has(d0.evidencias.assinatura_path));
  assert.equal(d0.evidencias.pdf_hash_visto, d0.pdf_hash);
  assert.equal((await call(h, 'assinar', base)).status, 409, 'não assina duas vezes');
  const copia = await call(h, 'documento', { sessao: e.d.sessao, id: env.d.id });
  assert.equal(copia.d.assinado, true, 'a cópia baixada é a assinada');
  ok('TCLE: só o PDF; assinatura exige concordo, mesmo hash, desenho e selfie; cópia assinada');
  /* reenviar o mesmo termo cancela o pendente anterior */
  const e2 = await call(h, 'staff_documento', { tipo: 'tcle', ref: 'termo-2', nome: 'Maria', cpf: CPF, nascimento: '1980-05-01', pdf: PDF.toString('base64') }, { jwt: 'jwt-ok' });
  await call(h, 'staff_documento', { tipo: 'tcle', ref: 'termo-2', nome: 'Maria', cpf: CPF, nascimento: '1980-05-01', pdf: PDF.toString('base64') }, { jwt: 'jwt-ok' });
  assert.equal(t.docs.find(d => d.id === e2.d.id).status, 'cancelado');
  /* gov.br: precisa de assinatura digital no PDF */
  const ult = t.docs[t.docs.length - 1];
  assert.equal((await call(h, 'govbr', { sessao: e.d.sessao, id: ult.id, pdf: PDF.toString('base64') })).status, 400);
  const pdfAssinado = Buffer.from('%PDF-1.7\n<< /Type /Sig /ByteRange [0 10 20 30] >>\n%%EOF');
  assert.equal((await call(h, 'govbr', { sessao: e.d.sessao, id: ult.id, pdf: pdfAssinado.toString('base64') })).status, 200);
  assert.equal(ult.status, 'assinado_govbr');
  ok('gov.br: só PDF com assinatura digital; reenvio cancela o termo pendente anterior');
  /* terceiro / responsável: identifica-se no portal (nome, CPF, nascimento, vínculo) */
  {
    const { h: h3, t: t3 } = montar();
        const env3 = await call(h3, 'staff_documento', { tipo: 'tcle', ref: 'termo-3', nome: 'Joao Sintetico', cpf: CPF, nascimento: '1980-05-01', pdf: PDF.toString('base64'),
      responsavel: { nome: 'Ana Responsavel Teste', vinculo: 'filha' } }, { jwt: 'jwt-ok' });
    const e3 = await call(h3, 'entrar', { cpf: CPF, nascimento: '1980-05-01' });
    assert.deepEqual(e3.d.documentos[0].responsavel, { nome: 'Ana Responsavel Teste', vinculo: 'filha' }, 'o portal recebe só nome e vínculo sugeridos');
    const d3 = await call(h3, 'documento', { sessao: e3.d.sessao, id: env3.d.id });
    const b3 = { sessao: e3.d.sessao, id: env3.d.id, hash_visto: d3.d.hash, nome: 'Ana Responsavel Teste 😀', concordo: true, assinatura: PNG.toString('base64'), selfie: JPG.toString('base64'),
      quem: 'terceiro', responsavel: true, responsavel_cpf: CPF2, terceiro_nascimento: '1975-03-02', vinculo: 'filha' };
    assert.equal((await call(h3, 'assinar', Object.assign({}, b3, { responsavel_cpf: '11111111111' }))).status, 400, 'CPF de quem assina válido');
    assert.equal((await call(h3, 'assinar', Object.assign({}, b3, { terceiro_nascimento: '2099-01-01' }))).status, 400, 'nascimento válido');
    assert.equal((await call(h3, 'assinar', Object.assign({}, b3, { vinculo: ' ' }))).status, 400, 'vínculo escrito');
    const a3 = await call(h3, 'assinar', b3);
    assert.equal(a3.status, 200);
    const x3 = t3.docs.find(d => d.id === env3.d.id);
    assert.equal(x3.evidencias.papel, 'terceiro'); assert.equal(x3.evidencias.vinculo, 'filha'); assert.equal(x3.evidencias.terceiro_nascimento, '1975-03-02');
    assert.equal(x3.evidencias.nome, 'Ana Responsavel Teste', 'emoji sai do nome (fonte do PDF)');
    assert.ok(!JSON.stringify(x3.evidencias).includes(CPF2), 'CPF de quem assina só como hash');
    ok('TCLE por terceiro / responsável: CPF, nascimento e vínculo obrigatórios; evidência com papel e vínculo; CPF só como hash');
  }
  /* arquivos só da própria clínica */
  assert.equal((await call(h, 'staff_arquivo', { path: OUTRA + '/docs/x.pdf' }, { jwt: 'jwt-ok' })).status, 403);
  assert.equal((await call(h, 'staff_arquivo', { path: d0.assinado_path }, { jwt: 'jwt-ok' })).status, 200);
  ok('staff_arquivo: login, clínica e pasta da clínica');
}
{ const { h } = montar();
  assert.equal((await h(new Request('https://p/functions/v1/portal?op=config', { method: 'POST', body: JSON.stringify({ org: 'x' }) }))).status, 400);
  assert.equal((await h(new Request('https://p/functions/v1/portal?op=config', { method: 'GET' }))).status, 405);
  ok('link inválido e método errado');
}
{ /* lista de espera: mesmos obrigatórios, sem horário, uma por pessoa e tipo */
  const { h, t } = montar();
  const semData = paciente({ data: undefined, hora: undefined });
  assert.equal((await call(h, 'espera', Object.assign({}, semData, { lgpd: false }))).status, 400, 'LGPD obrigatória');
  assert.equal((await call(h, 'espera', Object.assign({}, semData, { cpf: '11111111111' }))).status, 400, 'CPF válido obrigatório');
  const r = await call(h, 'espera', Object.assign({}, semData, { cirurgia_proxima_semana: true }));
  assert.equal(r.status, 200); assert.equal(r.d.status, 'espera');
  assert.equal(t.pedidos[0].inicio, null); assert.equal(t.pedidos[0].status, 'espera'); assert.equal(t.pedidos[0].paciente.cirurgia_proxima_semana, true);
  assert.equal((await call(h, 'espera', semData)).status, 409, 'não entra duas vezes');
  const hs = (await call(h, 'horarios', { tipo: 'pre', cpf: CPF2, nascimento: '1990-01-01' })).d.dias.find(d => d.data === '2026-12-10').horarios.map(x => x.hora);
  assert.ok(hs.includes('08:00'), 'lista de espera não ocupa horário');
  const e = await call(h, 'entrar', { cpf: CPF, nascimento: '1980-05-01' });
  assert.equal(e.status, 200);
  const it = e.d.agendamentos.find(a => a.espera);
  assert.ok(it && it.cirurgiaProximaSemana && it.podeSair && !it.podeAlterar);
  assert.equal((await call(h, 'remarcar', { sessao: e.d.sessao, id: it.id, data: '2026-12-10', hora: '08:00' })).status, 409);
  assert.equal((await call(h, 'desmarcar', { sessao: e.d.sessao, id: it.id })).status, 200);
  assert.equal(t.pedidos[0].status, 'cancelado_paciente');
  ok('lista de espera: obrigatórios, sem horário, uma por pessoa, sair com CPF + nascimento');
}
{ /* bloqueio da clínica: CPF (ou nome + nascimento) restrito não vê horário nem agenda */
  const { createHash } = await import('node:crypto');
  const hx = v => createHash('sha256').update(v).digest('hex');
  const cfg = Object.assign(cfgBase(), { restritos: [hx(ORG + ':' + CPF), hx(ORG + ':n:' + 'joana sintetica teste' + '|' + '1975-02-02')] });
  const { h, t } = montar({ cfg });
  assert.equal((await call(h, 'horarios', { tipo: 'pre' })).status, 400, 'horários exigem CPF + nascimento');
  const l = await call(h, 'liberar', { cpf: CPF, nascimento: '1980-05-01' });
  assert.equal(l.status, 403); assert.ok(l.d.restrito && /secretaria/.test(l.d.erro));
  const hr = await call(h, 'horarios', { tipo: 'pre', cpf: CPF, nascimento: '1980-05-01' });
  assert.equal(hr.status, 403); assert.ok(!hr.d.dias, 'nenhum horário para quem está bloqueado');
  assert.equal((await call(h, 'agendar', paciente())).status, 403);
  assert.equal((await call(h, 'espera', paciente({ data: undefined, hora: undefined }))).status, 403);
  assert.equal((await call(h, 'agendar', paciente({ cpf: CPF2, nome: 'Joana Sintética Teste', nascimento: '1975-02-02' }))).status, 403, 'nome + nascimento também');
  assert.equal(t.pedidos.length, 0);
  assert.equal((await call(h, 'liberar', { cpf: CPF2, nascimento: '1990-01-01' })).status, 200, 'quem não está bloqueado segue');
  ok('bloqueio da clínica: recado para a secretaria, sem horários e sem agendar');
}
{ /* compromisso da Agenda ocupa a hora da PAREDE (o app grava scheduled_at sem fuso) */
  const o = ocupacaoDaAgenda({ scheduled_at: '2026-12-10T08:00:00+00:00', status: 'agendado', data: { data: '2026-12-10', hora: '08:00', duracao: 30 } });
  assert.equal(Date.parse(o.inicio), Date.parse('2026-12-10T08:00:00-03:00'));
  const so = ocupacaoDaAgenda({ scheduled_at: '2026-12-10T09:30:00+00:00', status: 'confirmado', data: {} });
  assert.equal(Date.parse(so.inicio), Date.parse('2026-12-10T09:30:00-03:00'), 'sem data/hora: relê scheduled_at como hora da parede');
  assert.equal(ocupacaoDaAgenda({ scheduled_at: '2026-12-10T08:00:00+00:00', status: 'cancelado', data: {} }), null);
  const dias = gerarHorarios(cfgBase(), [o], AGORA, 'pre');
  assert.ok(!dias.find(d => d.data === '2026-12-10').horarios.some(h => h.hora === '08:00'), 'consulta já marcada às 08:00 some do portal');
  ok('consultas já marcadas na Agenda tiram o horário do portal (fuso certo)');
}
{ /* nome e logo da clínica aparecem mesmo pausado; logo inválido não passa */
  const LOGO = 'data:image/png;base64,iVBORw0KGgo=';
  let r = await call(montar({ cfg: Object.assign(cfgBase(), { ativo: false, logo: LOGO }) }).h, 'config', {});
  assert.equal(r.d.ativo, false); assert.equal(r.d.clinica, 'Clínica Teste'); assert.equal(r.d.logo, LOGO);
  r = await call(montar({ cfg: Object.assign(cfgBase(), { logo: 'javascript:alert(1)' }) }).h, 'config', {});
  assert.equal(r.d.ativo, true); assert.equal(r.d.logo, '');
  ok('portal mostra nome e logo da clínica (também pausado); logo só imagem');
}
{ /* horário bloqueado pela equipe (dia + hora) some do portal; o resto do dia segue */
  const cfg = Object.assign(cfgBase(), { bloqueios: ['2026-12-09', '2026-12-10 08:30'] });
  const d10 = gerarHorarios(cfg, [], AGORA, 'pre').find(d => d.data === '2026-12-10').horarios.map(h => h.hora);
  assert.ok(!d10.includes('08:30') && d10.includes('08:00') && d10.includes('09:00'));
  ok('bloqueio de um horário só (Agenda online) tira só ele do portal');
}
{ /* SLOT POR TIPO NA FAIXA: tempos diferentes no mesmo turno; a consulta ocupa o slot */
  const cfg = Object.assign(cfgBase(), { tipos: [{ k: 'pre', rot: 'Pré', duracao: 30 }, { k: 'dor', rot: 'Dor', duracao: 60 }],
    regras: [{ dias: [4], inicio: '08:00', fim: '09:00', local: 'A', slots: { pre: 20 } }, { dias: [4], inicio: '09:00', fim: '10:00', local: 'A' }] });
  const pre = gerarHorarios(cfg, [], AGORA, 'pre').find(d => d.data === '2026-12-10').horarios;
  assert.deepEqual(pre.map(h => h.hora), ['08:00', '08:20', '08:40', '09:00', '09:30'], 'pré: 20 min até as 9h, depois o padrão de 30');
  assert.deepEqual(pre.map(h => h.dur), [20, 20, 20, 30, 30]);
  const dor = gerarHorarios(cfg, [], AGORA, 'dor').find(d => d.data === '2026-12-10').horarios;
  assert.deepEqual(dor.map(h => h.hora), ['08:00', '09:00'], 'dor: o padrão do tipo (60) nas duas faixas');
  const { h, t } = montar({ cfg });
  assert.equal((await call(h, 'agendar', paciente({ data: '2026-12-10', hora: '08:20' }))).status, 200);
  const p0 = t.pedidos[0];
  assert.equal((Date.parse(p0.fim) - Date.parse(p0.inicio)) / 60000, 20, 'o pedido ocupa os 20 min do slot');
  const extra = Object.assign(cfgBase(), { regras: [{ datas: ['2026-12-12'], inicio: '08:00', fim: '09:00', slot: 15 }] });
  assert.deepEqual(gerarHorarios(extra, [], AGORA, 'pre').find(d => d.data === '2026-12-12').horarios.map(x => x.hora), ['08:00', '08:15', '08:30', '08:45'], 'liberação extra com slot próprio');
  ok('slot por tipo em cada faixa (tempos diferentes no mesmo turno) e a consulta ocupa o slot');
}
{ /* BLOQUEIO EM GRUPO: período do dia tira todo slot que ele toca */
  const cfg = Object.assign(cfgBase(), { bloqueios: ['2026-12-10 08:15-09:00'] });
  const d10 = gerarHorarios(cfg, [], AGORA, 'pre').find(d => d.data === '2026-12-10').horarios.map(x => x.hora);
  assert.deepEqual(d10, ['09:00', '09:30'], 'período 08:15–09:00 tira 08:00 (toca) e 08:30');
  const lixo = Object.assign(cfgBase(), { bloqueios: ['2026-12-10 10:00-08:00', 'x 08:00-09:00'] });
  assert.equal(gerarHorarios(lixo, [], AGORA, 'pre').find(d => d.data === '2026-12-10').horarios.length, 4, 'período inválido é ignorado');
  ok('bloqueio de um período do dia (vários horários de uma vez)');
}
{ /* SÓ O TERMO: a equipe não publica pré/consulta/receita no portal, e um
     documento antigo de outro tipo não aparece nem abre para o paciente */
  const { h, t } = montar();
  const r = await call(h, 'staff_documento', { tipo: 'documento', titulo: 'Avaliação pré-anestésica', nome: 'Maria', cpf: CPF, nascimento: '1980-05-01', pdf: PDF.toString('base64') }, { jwt: 'jwt-ok' });
  assert.equal(r.status, 400); assert.match(r.d.erro, /só o termo/); assert.equal(t.docs.length, 0, 'nada gravado');
  const env = await call(h, 'staff_documento', { tipo: 'tcle', ref: 'termo-9', nome: 'Maria', cpf: CPF, nascimento: '1980-05-01', pdf: PDF.toString('base64') }, { jwt: 'jwt-ok' });
  assert.equal(env.status, 200);
  /* um documento de outro tipo, de antes desta versão, continua guardado mas invisível */
  t.docs.push(Object.assign({}, t.docs[0], { id: 'antigo-pre', tipo: 'documento', titulo: 'Avaliação pré-anestésica', status: 'disponivel' }));
  const e = await call(h, 'entrar', { cpf: CPF, nascimento: '1980-05-01' });
  assert.equal(e.status, 200);
  assert.deepEqual(e.d.documentos.map(d => d.tipo), ['tcle'], 'o paciente vê só o termo');
  assert.equal((await call(h, 'documento', { sessao: e.d.sessao, id: 'antigo-pre' })).status, 404, 'a pré não abre pelo portal');
  const { h: h2, t: t2 } = montar();
  t2.docs.push({ id: 'so-pre', organization_id: ORG, tipo: 'documento', titulo: 'Pré', status: 'disponivel', cpf_hash: t.docs[0].cpf_hash, nascimento: '1980-05-01' });
  assert.equal((await call(h2, 'entrar', { cpf: CPF, nascimento: '1980-05-01' })).status, 404, 'documento que não é o termo não abre acesso');
  ok('portal só com o termo: recusa publicar outro documento, esconde e não abre o que não é TCLE');
}
assert.ok(validarPaciente(paciente(), AGORA).celular === '73999990000');
console.log('\n' + n + ' verificações da função do portal passaram.');
{
  /* 18/12: acomodação, validade e produto lidos da foto da carteirinha (opcionais) */
  const v = validarPaciente(Object.assign({}, paciente(), { pagamento: 'plano', plano: 'Unimed', carteirinha: '123456789',
    acomodacao: 'apartamento', carteirinha_validade: '12/2027', carteirinha_produto: 'Unifacil' }), AGORA);
  assert.equal(v.acomodacao, 'apartamento'); assert.equal(v.carteirinhaValidade, '12/2027'); assert.equal(v.carteirinhaProduto, 'Unifacil');
  const lixo = validarPaciente(Object.assign({}, paciente(), { pagamento: 'plano', plano: 'Unimed', carteirinha: '123456789',
    acomodacao: '<script>', carteirinha_validade: 'amanhã' }), AGORA);
  assert.equal(lixo.acomodacao, ''); assert.equal(lixo.carteirinhaValidade, '');
  const part = validarPaciente(Object.assign({}, paciente(), { pagamento: 'particular', acomodacao: 'apartamento' }), AGORA);
  assert.equal(part.acomodacao, '', 'particular não leva acomodação de plano');
  console.log('✓ acomodação/validade/produto da carteirinha: só valores válidos e só com plano');
}
{
  /* 18/12: celular digitado com +55 não perde as últimas casas; cortado é recusado */
  assert.equal(validarPaciente(Object.assign({}, paciente(), { celular: '+55 73 99822-2612' }), AGORA).celular, '73998222612');
  assert.equal(validarPaciente(Object.assign({}, paciente(), { celular: '0 73 99822-2612' }), AGORA).celular, '73998222612');
  assert.equal(validarPaciente(Object.assign({}, paciente(), { celular: '(73) 3211-2233' }), AGORA).celular, '7332112233');
  assert.match(validarPaciente(Object.assign({}, paciente(), { celular: '55739982226' }), AGORA).erro || '', /celular/, 'número cortado (+55 sem as últimas casas) é recusado');
  assert.equal(validarPaciente(Object.assign({}, paciente(), { celular: '55 99999-0000' }), AGORA).celular, '55999990000', 'DDD 55 (RS) continua valendo');
  console.log('✓ celular com +55/0 na frente fica inteiro; número cortado é recusado');
}
{
  /* 18/12: agendou e também entrou na espera — a espera guarda a consulta que ele quer antecipar */
  const { h, t } = montar();
  const ag = await call(h, 'agendar', paciente({ pagamento: 'plano', plano: 'Unimed', carteirinha: '123456789', acomodacao: 'enfermaria' }));
  assert.equal(ag.status, 200);
  assert.equal(t.pedidos[0].paciente.acomodacao, 'enfermaria', 'acomodação escolhida no portal (sem foto) vale para plano');
  const esp = await call(h, 'espera', paciente({ data: undefined, hora: undefined, pagamento: 'plano', plano: 'Unimed', carteirinha: '123456789', acomodacao: 'apartamento' }));
  assert.equal(esp.status, 200);
  const pe = t.pedidos.find(p => p.status === 'espera');
  assert.ok(pe.paciente.antecipar && pe.paciente.antecipar.data === ag.d.data && pe.paciente.antecipar.hora === ag.d.hora && pe.paciente.antecipar.id === t.pedidos[0].id, 'espera guarda a consulta marcada');
  assert.equal(pe.paciente.acomodacao, 'apartamento');
  console.log('✓ agendar + lista de espera: guarda a consulta a antecipar e a acomodação');
}
