'use strict';
/* ============================================================================
   PORTAL DO PACIENTE — lado da clínica (pedido dele, 07/12)
   ----------------------------------------------------------------------------
   nuvemReq — leitura/RPC do banco para QUALQUER membro da clínica (a do
     Programador exige a conta do programador; o WhatsApp e a contagem de
     botões usavam ela por engano e só funcionavam para ele).
   portalPaciente —
     • horários e regras do agendamento online (gestor, ou quem ele autorizou
       em Ajustes);
     • o link geral da clínica (portal.html), com QR e envio pelo WhatsApp;
     • traz os pedidos do portal para a Agenda ("agendado pelo paciente"),
       liga ou cria o cadastro do paciente (novo fica "a conferir") e acende o
       alerta para a secretária; remarcações e desmarcações também;
     • envia o TCLE (o PDF final) para assinatura no portal, e documentos para
       o paciente baixar; quando o termo volta assinado, o TCLE é finalizado e
       o PDF assinado fica a um clique.
   Exceção às Regras de Ouro autorizada pelo dono: o PDF do TCLE (e os
   documentos que a equipe escolher disponibilizar) vai ao celular do paciente.
============================================================================ */
window.nuvemReq = (() => {
  async function req(path, opts) {
    opts = opts || {};
    if (!(typeof cloud !== 'undefined' && (await cloud._garantirToken()))) throw new Error('Entre na nuvem primeiro.');
    const ctx = (() => { try { return contextoAba.capturar(); } catch (e) { return null; } })();
    const mesma = () => { try { return !ctx || contextoAba.mesmaGeracao(ctx); } catch (e) { return true; } };
    const c = cloud.config();
    const headers = Object.assign({}, cloud._headers(true));
    if (opts.body) { headers['Content-Type'] = 'application/json'; headers['Prefer'] = opts.prefer || 'return=minimal'; }
    const r = await fetch(c.url + '/rest/v1/' + path, { method: opts.method || 'GET', headers, body: opts.body ? JSON.stringify(opts.body) : undefined });
    const texto = await r.text();
    if (!mesma()) { const e = new Error('A conta ativa mudou durante a operação.'); e.code = 'contexto_trocado'; throw e; }
    let dados = null;
    if (texto) { try { dados = JSON.parse(texto); } catch (e) {} }
    if (!r.ok) throw new Error((dados && (dados.message || dados.hint)) || ('HTTP ' + r.status));
    return dados;
  }
  return { req, rpc: (nome, body) => req('rpc/' + nome, { method: 'POST', body, prefer: 'return=representation' }) };
})();

window.portalPaciente = (() => {
  const TIPOS = [
    { k: 'pre', rot: 'Consulta pré-anestésica', modalidade: 'pre' },
    { k: 'consulta', rot: 'Consulta', modalidade: 'consulta_geral' },
    { k: 'dor', rot: 'Consulta de dor', modalidade: 'consulta_dor' }
  ];
  const DIAS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
  const LGPD_PADRAO = 'Ao agendar, você informa nome, CPF, data de nascimento, celular, plano de saúde e, se enviar, fotos ou PDF de documentos. ' +
    'Esses dados são usados exclusivamente pela clínica para agendar e realizar o seu atendimento, faturar com o seu plano quando for o caso e cumprir obrigações legais. ' +
    'Ficam guardados com segurança, acessíveis só à equipe da clínica, e não são compartilhados com terceiros, exceto quando exigido por lei ou pelo seu plano de saúde. ' +
    'Você pode pedir acesso, correção ou exclusão dos seus dados à clínica a qualquer momento (Lei 13.709/2018 — LGPD).';
  let cfg = null, timer = null, sincronizando = null;
  const esc = s => utils.escapeHTML(String(s == null ? '' : s));
  const org = () => { try { return (typeof ambiente !== 'undefined' && ambiente.id()) || ''; } catch (e) { return ''; } };
  const meuUid = () => { try { const s = cloud.session(); return (s && s.user && s.user.id) || ''; } catch (e) { return ''; } };
  const ehGestor = () => { try { return (auth.usuarioAtual() || {}).role === 'gestor'; } catch (e) { return false; } };
  const projeto = () => { try { const m = /^https:\/\/([a-z0-9]{20})\.supabase\.co/i.exec(String((cloud.config() || {}).url || '')); return m ? m[1].toLowerCase() : ''; } catch (e) { return ''; } };
  function link() {
    const o = org(), p = projeto();
    if (!o || !p) return '';
    try { return new URL('portal.html', location.href.split('#')[0]).href + '#o=' + o + '&p=' + p; } catch (e) { return ''; }
  }
  const disponivel = () => { try { return !!(typeof cloudRel !== 'undefined' && cloudRel.disponivel() && org()); } catch (e) { return false; } };
  const podeEditar = () => ehGestor() || (!!cfg && Array.isArray(cfg.editores) && cfg.editores.indexOf(meuUid()) >= 0);
  const dataLocal = (iso) => { const d = new Date(Date.parse(iso) - 3 * 3600e3); return d.toISOString().slice(0, 10); };
  const horaLocal = (iso) => new Date(Date.parse(iso) - 3 * 3600e3).toISOString().slice(11, 16);
  const digitos = v => String(v || '').replace(/\D+/g, '');
  /* CELULAR (18/12): quem digita +55 (ou o aparelho preenche assim) não
     pode perder as últimas casas. Tira 00/+55/0 da frente e só aceita
     DDD + número: 11 dígitos com o 9 depois do DDD, ou fixo de 10. */
  const normCel = v => { let d = digitos(v); if (d.length > 11 && d.slice(0, 2) === '00') d = d.slice(2); if (d.length >= 12 && d.slice(0, 2) === '55') d = d.slice(2); if ((d.length === 11 || d.length === 12) && d[0] === '0') d = d.slice(1); return d; };
  const celValido = v => { const d = normCel(v); return d[0] !== '0' && ((d.length === 11 && d[2] === '9') || (d.length === 10 && /[2-8]/.test(d[2]))); };
  /* o número para o WhatsApp: o do CADASTRO primeiro (a clínica conferiu);
     o digitado no pedido do portal só se o cadastro não tiver um válido */
  function celularPara(cad, outro) {
    const c = cad && (cad.telefone || cad.celular || cad.whatsapp);
    if (celValido(c)) return normCel(c);
    if (celValido(outro)) return normCel(outro);
    return '';
  }
  const AVISO_CEL = '📵 Celular incompleto ou inválido (o paciente pode ter digitado com +55 no portal). Confira o número no cadastro do paciente.';

  async function carregarConfig() {
    if (!disponivel()) return null;
    try {
      const rows = await nuvemReq.req('portal_config?select=*&organization_id=eq.' + encodeURIComponent(org()));
      cfg = (Array.isArray(rows) && rows[0]) || { organization_id: org(), ativo: false, confirmacao: 'aprovacao', antecedencia_h: 24, janela_dias: 60,
        prazo_alteracao_h: 24, tipos: [{ k: 'pre', rot: TIPOS[0].rot, duracao: 30 }, { k: 'consulta', rot: TIPOS[1].rot, duracao: 30 }], regras: [], bloqueios: [], lgpd_texto: '', editores: [] };
    } catch (e) { cfg = null; }
    return cfg;
  }
  /* TEXTOS DO PORTAL (0041) — os mesmos padrões de src/portal/portal.js */
  const TEXTOS_PADRAO = {
    boas_vindas_titulo: 'Que bom ter você aqui! 😊',
    boas_vindas: 'Para mostrar os horários disponíveis, precisamos só do CPF e da data de nascimento do paciente.',
    escolha_titulo: 'Escolha o melhor dia e horário para você',
    cadastro_intro: 'Falta só um pequeno cadastro para garantirmos o seu horário — leva menos de 2 minutos. Precisamos dos seus dados para identificar você e, se for o caso, o seu plano de saúde.',
    espera_intro: 'Deixe o seu cadastro: assim que abrir uma vaga, a clínica chama você pelo celular.',
    final_obrigado: 'Obrigado pela confiança!',
    aviso_whatsapp: 'Mais informações serão dadas por nossa equipe pelo WhatsApp. Fique atento!',
    duvidas: 'Dificuldades e dúvidas? Entre em contato com a nossa equipe',
    msg_tcle: 'Olá, {nome}! Aqui é da {clinica}. 😊\n\nO seu termo de consentimento (TCLE) está pronto para você ler e assinar pelo celular:\n{link}\n\nEntre com o seu CPF e a data de nascimento e toque em ✍️ Ler e assinar. Dúvidas? É só responder esta mensagem.',
    msg_vaga: 'Olá, {nome}! Aqui é da {clinica}. 😊\n\nAbriu vaga para a sua {tipo}.{horarios}\n\nPara garantir, responda esta mensagem ou escolha o horário pelo portal:\n{link}',
    pesquisa: 'Autorizo, de forma opcional, que os meus dados de saúde deste atendimento sejam usados em pesquisas e publicações científicas da equipe, sempre de forma ANÔNIMA — sem nome, CPF, imagem ou qualquer dado que permita me identificar. Posso retirar esta autorização a qualquer momento, falando com a clínica. Não autorizar não muda em nada o meu atendimento.'
  };
  const textos = () => Object.assign({}, (cfg && cfg.textos && typeof cfg.textos === 'object') ? cfg.textos : {});
  /* os locais das faixas de horário (para o endereço de cada um) */
  const locais = () => Array.from(new Set(((cfg && cfg.regras) || []).map(r => String((r && r.local) || '').trim()).filter(Boolean)));
  async function salvarTextos(novos) {
    if (!podeEditar()) throw new Error('Só o gestor, ou quem ele autorizou em Ajustes, muda os textos do portal.');
    await nuvemReq.rpc('app_portal_textos', { p_org: org(), p_textos: novos });
    cfg = Object.assign({}, cfg || {}, { textos: novos });
    return true;
  }
  async function salvarConfig(novo) {
    await nuvemReq.rpc('app_portal_salvar_config', { p_org: org(), p_cfg: novo });
    cfg = Object.assign({}, cfg || {}, novo);
    return true;
  }

  /* ---------------- 🗓️ AGENDA ONLINE: o que está liberado, marcado, bloqueado ----------------
     A mesma conta que o portal faz (regras, duração, bloqueios, antecedência),
     agora vista pela equipe, com os nomes: livre · aguardando aprovação ·
     confirmado pelo portal · ocupado na Agenda · bloqueado. Toque num horário
     livre para bloquear só ele; no dia, para bloquear o dia inteiro. */
  const minutos = h => { const m = /^(\d{1,2}):(\d{2})$/.exec(String(h || '')); return m ? (+m[1]) * 60 + (+m[2]) : null; };
  const hhmm = m => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
  const isoLocal = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  /* TEMPO DO SLOT — a mesma conta da função do portal: por tipo na faixa
     (r.slots), único na liberação extra (r.slot), senão a duração do tipo */
  function duracaoSlot(r, tipo) {
    const k = tipo && tipo.k;
    const v = Number(r && r.slots && typeof r.slots === 'object' ? r.slots[k] : 0) || Number(r && r.slot) || Number(tipo && tipo.duracao) || 30;
    return Math.max(5, Math.min(240, Math.round(v)));
  }
  /* período bloqueado do dia: "2026-12-20 08:00-10:00" */
  const RE_PERIODO = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})-(\d{2}:\d{2})$/;
  function periodosBloqueados(bloqueios) {
    const out = {};
    (bloqueios || []).forEach(x => {
      const m = RE_PERIODO.exec(String(x)); if (!m) return;
      const a = minutos(m[2]), b = minutos(m[3]); if (a == null || b == null || a >= b) return;
      (out[m[1]] = out[m[1]] || []).push([a, b]);
    });
    return out;
  }
  /* REGRA GERAL (dias da semana) + LIBERAÇÕES EXTRAS (regra com datas: só
     naqueles dias). A função do portal faz a mesma conta. */
  const ehExtra = r => !!(r && Array.isArray(r.datas) && r.datas.length);
  const regraValeNoDia = (r, data, dow) => !!r && (ehExtra(r) ? r.datas.indexOf(data) >= 0 : (Array.isArray(r.dias) && r.dias.indexOf(dow) >= 0));
  function gradeOnline(dias, inicio) {
    const c = cfg || {};
    const tiposAt = (c.tipos || []).filter(Boolean);
    const bloq = new Set((c.bloqueios || []).map(String));
    const periodos = periodosBloqueados(c.bloqueios);
    const agora = Date.now(), ini = agora + (Number(c.antecedencia_h) || 0) * 3600e3;
    const ag = (store.list('agenda') || []).filter(a => a && a.data && a.hora && !/cancel/i.test(String(a.status || '')));
    const fila = listaEspera();
    const out = [];
    const d0 = inicio ? new Date(inicio + 'T12:00:00') : new Date(); d0.setHours(12, 0, 0, 0);
    for (let n = 0; n < (dias || 14); n++) {
      const d = new Date(d0.getTime() + n * 864e5), data = isoLocal(d), dow = d.getDay();
      const slots = [];
      (c.regras || []).forEach(r => {
        if (!regraValeNoDia(r, data, dow)) return;
        const a = minutos(r.inicio), b = minutos(r.fim); if (a == null || b == null) return;
        /* o menor slot dos tipos desta faixa: a equipe vê todos os inícios possíveis */
        const daFaixa = tiposAt.filter(t => !Array.isArray(r.tipos) || !r.tipos.length || r.tipos.indexOf(t.k) >= 0);
        const dur = Math.min.apply(null, (daFaixa.length ? daFaixa : [{ duracao: 30 }]).map(t => duracaoSlot(r, t)));
        for (let m = a; m + dur <= b; m += dur) {
          const hora = hhmm(m);
          if (slots.some(s => s.hora === hora)) continue;
          const t = new Date(data + 'T' + hora + ':00').getTime(), tf = t + dur * 60e3;
          const quem = ag.find(x => x.data === data && (() => { const xi = new Date(x.data + 'T' + String(x.hora).slice(0, 5) + ':00').getTime(); const xf = xi + (Number(x.duracao) || 30) * 60e3; return t < xf && tf > xi; })());
          let estado = 'livre';
          if (bloq.has(data) || bloq.has(data + ' ' + hora) || (periodos[data] || []).some(([p1, p2]) => m < p2 && m + dur > p1)) estado = 'bloqueado';
          else if (quem && quem._origemPortal) estado = (quem._portal && quem._portal.status === 'aguardando') ? 'aguardando' : 'portal';
          else if (quem) estado = 'agenda';
          else if (t < ini) estado = 'passado';
          slots.push({ hora, local: r.local || '', extra: ehExtra(r), estado, ag: quem ? quem._id : '', nome: quem ? (quem.paciente || '') : '' });
        }
      });
      slots.sort((x, y) => x.hora.localeCompare(y.hora));
      if (slots.length || bloq.has(data)) out.push({ data, dow, bloqueado: bloq.has(data), slots });
    }
    const conta = e => out.reduce((s, d) => s + d.slots.filter(x => x.estado === e).length, 0);
    return { dias: out, resumo: { livres: conta('livre'), aguardando: conta('aguardando'), portal: conta('portal'), agenda: conta('agenda'), bloqueados: conta('bloqueado'), espera: fila.length } };
  }
  /* horários do portal para a AGENDA PRINCIPAL (mesma tela dos compromissos):
     só livres e bloqueados — os marcados já são compromissos da Agenda */
  function slotsPeriodo(de, ate) {
    if (!cfg || !de || !ate || ate < de) return [];
    const hoje = isoLocal(new Date()), ini = de < hoje ? hoje : de;
    if (ate < ini) return [];
    const n = Math.min(62, Math.round((new Date(ate + 'T12:00:00') - new Date(ini + 'T12:00:00')) / 864e5) + 1);
    const out = [];
    gradeOnline(n, ini).dias.forEach(d => d.slots.forEach(s => {
      if (s.estado === 'livre' || s.estado === 'bloqueado') out.push({ data: d.data, hora: s.hora, estado: s.estado, local: s.local, extra: !!s.extra });
    }));
    return out;
  }
  /* quem abriu as opções: a grade 📅 ou a Agenda principal (aí volta para ela) */
  let origem = 'grade';
  function voltar() {
    if (origem === 'agenda') { try { modal.close(); } catch (e) {} try { agTimeline.render(); } catch (e) {} return; }
    pintarGrade();
  }
  function opcoesNaAgenda(dia, hora, estado) {
    origem = 'agenda';
    if (hora) acaoHorario(dia, hora, '', estado); else acaoDia(dia);
  }
  const COR = { livre: ['#e6f6ea', '#1e7a3c', '🟢'], aguardando: ['#fff4d6', '#8a5a00', '🟡'], portal: ['#e3edfa', '#1c4f8a', '🔵'],
    agenda: ['#eef0f3', '#4b5563', '⚪'], bloqueado: ['#fde8e8', '#a33', '🚫'], passado: ['#f5f5f5', '#9aa3ad', '·'] };
  async function abrirGrade() {
    if (!disponivel()) { toast('Entre na nuvem da clínica para ver a agenda online.', 'warn'); return; }
    if (!cfg) await carregarConfig();
    if (!cfg) { toast('Não consegui ler a configuração do portal.', 'error'); return; }
    try { await carregarEspera(); } catch (e) {}
    pintarGrade();
  }
  /* SELECIONAR VÁRIOS: na grade, toque nos horários e bloqueie/libere todos de uma vez */
  let selecao = null;
  function pintarGrade() {
    origem = 'grade';
    if (selecao) {   /* a seleção vale só para horários que ainda existem */
      const vivos = new Set(); gradeOnline(14).dias.forEach(d => d.slots.forEach(x => vivos.add(d.data + ' ' + x.hora)));
      Array.from(selecao).forEach(k => { if (!vivos.has(k)) selecao.delete(k); });
    }
    const g = gradeOnline(14), r = g.resumo;
    const DIAS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
    const chip = (s, dia) => { const c = COR[s.estado] || COR.livre;
      const marcado = selecao && selecao.has(dia + ' ' + s.hora);
      return '<button type="button" class="ag-on-chip' + (marcado ? ' ag-on-sel' : '') + '" data-on-slot="' + esc(s.hora) + '" data-on-estado="' + s.estado + '" data-on-ag="' + esc(s.ag) + '"' +
        ' style="background:' + c[0] + ';color:' + c[1] + (marcado ? ';outline:3px solid #1c4f8a;outline-offset:1px' : '') + '" title="' + esc(s.local) + (s.extra ? ' · liberação extra' : '') + '">' + c[2] + ' ' + esc(s.hora) + (s.extra ? '➕' : '') + (s.nome ? ' · ' + esc(String(s.nome).split(' ')[0]) : '') + '</button>'; };
    const corpo = '<div class="ag-on-resumo">' +
        '<span>🟢 <b>' + r.livres + '</b> livres</span><span>🟡 <b>' + r.aguardando + '</b> aguardando aprovação</span><span>🔵 <b>' + r.portal + '</b> marcados pelo portal</span>' +
        '<span>⚪ <b>' + r.agenda + '</b> ocupados na Agenda</span><span>🚫 <b>' + r.bloqueados + '</b> bloqueados</span><span>📋 <b>' + r.espera + '</b> na lista de espera</span></div>' +
      (cfg.ativo ? '' : '<p class="ag-on-aviso">⚠️ O agendamento online está <b>desligado</b>: o paciente não vê estes horários. Ligue em ⚙️ Configurar agenda online.</p>') +
      (selecao ? '<p class="ag-on-aviso" style="background:#e3edfa;color:#1c4f8a">☑ <b>Selecionando vários</b>: toque nos horários (ou no dia, para todos os dele) e use 🚫 Bloquear ou 🟢 Liberar lá embaixo. Selecionados: <b>' + selecao.size + '</b></p>'
        : '<p style="font-size:.78rem;color:var(--text-mute);margin:4px 0 8px">Toque num horário (ou no dia) para ver as opções: bloquear, liberar ou abrir o compromisso. Nada muda sem você confirmar. Para vários de uma vez: ☑ Selecionar vários.</p>') +
      (g.dias.length ? g.dias.map(d => '<div class="ag-on-dia" data-on-dia="' + d.data + '">' +
        '<button type="button" class="ag-on-dia-cab" data-on-dia-btn="' + d.data + '">' + DIAS[d.dow] + ' ' + d.data.slice(8, 10) + '/' + d.data.slice(5, 7) + (d.bloqueado ? ' · 🚫 dia bloqueado' : '') + '</button>' +
        '<div class="ag-on-slots">' + (d.slots.map(x => chip(x, d.data)).join('') || '<small>—</small>') + '</div></div>').join('')
        : '<p class="at-vazio">Nenhum horário configurado nos próximos 14 dias. Configure em ⚙️ Configurar agenda online.</p>') +
      listaExtrasHTML() + listaBloqueiosHTML();
    const rodape = selecao
      ? '<button type="button" class="btn btn-danger" data-on-acao="sel-bloq"' + (selecao.size ? '' : ' disabled') + '>🚫 Bloquear (' + selecao.size + ')</button>' +
        '<button type="button" class="btn btn-success" data-on-acao="sel-lib"' + (selecao.size ? '' : ' disabled') + '>🟢 Liberar (' + selecao.size + ')</button>' +
        '<button type="button" class="btn" data-on-acao="sel-sair">✕ Sair da seleção</button>'
      : '<button type="button" class="btn" data-on-acao="sel">☑ Selecionar vários</button><button type="button" class="btn" data-on-acao="extra">➕ Liberar outra data</button><button type="button" class="btn" data-on-acao="config">⚙️ Horários e regras</button><button type="button" class="btn" data-on-acao="fechar">Fechar</button>';
    modal.open('🗓️ Agenda online — próximos 14 dias', corpo, rodape);
    const raiz = document.getElementById('modal') || document;
    const corpoEl = document.getElementById('modal-body');
    if (corpoEl) corpoEl.onclick = ev => {
      const s = ev.target.closest('[data-on-slot]');
      const d = ev.target.closest('[data-on-dia-btn]');
      if (selecao && (s || d)) {
        if (s) { const k = s.closest('[data-on-dia]').dataset.onDia + ' ' + s.dataset.onSlot; if (selecao.has(k)) selecao.delete(k); else selecao.add(k); }
        else {   /* o dia: marca todos os horários dele (ou desmarca, se todos já estavam) */
          const dia = d.dataset.onDiaBtn, ks = g.dias.filter(x => x.data === dia).flatMap(x => x.slots.map(y => dia + ' ' + y.hora));
          const todos = ks.length && ks.every(k => selecao.has(k));
          ks.forEach(k => { if (todos) selecao.delete(k); else selecao.add(k); });
        }
        const top = corpoEl.scrollTop; pintarGrade(); const nc = document.getElementById('modal-body'); if (nc) nc.scrollTop = top;
        return;
      }
      if (s) {
        const dia = s.closest('[data-on-dia]').dataset.onDia, est = s.dataset.onEstado;
        acaoHorario(dia, s.dataset.onSlot, s.dataset.onAg || '', est);
        return;
      }
      if (d) { acaoDia(d.dataset.onDiaBtn); return; }
      const lb = ev.target.closest('[data-on-liberar]');
      if (lb) { definirBloqueio(lb.dataset.onLiberar, false); return; }
      const rx = ev.target.closest('[data-on-tirar-extra]');
      if (rx) removerExtra(rx.dataset.onTirarExtra);
    };
    const rod = document.getElementById('modal-footer');
    if (rod) rod.onclick = ev => {
      const b = ev.target.closest('[data-on-acao]'); if (!b) return;
      const ac = b.dataset.onAcao;
      if (ac === 'sel') { selecao = new Set(); pintarGrade(); return; }
      if (ac === 'sel-sair') { selecao = null; pintarGrade(); return; }
      if (ac === 'sel-bloq' || ac === 'sel-lib') {
        const ks = Array.from(selecao || []); if (!ks.length) return;
        const bloquear = ac === 'sel-bloq';
        if (!window.confirm((bloquear ? 'Bloquear ' : 'Liberar ') + ks.length + ' horário(s) no portal?')) return;
        selecao = null;
        definirBloqueios(ks, bloquear);
        return;
      }
      if (ac === 'extra') { formExtra(''); return; }
      modal.close();
      if (b.dataset.onAcao === 'config') editarHorarios();
    };
    return g;
  }
  const fmtChave = k => {
    const p = RE_PERIODO.exec(String(k));
    if (p) return p[1].slice(8, 10) + '/' + p[1].slice(5, 7) + '/' + p[1].slice(0, 4) + ' das ' + p[2] + ' às ' + p[3];
    const m = /^(\d{4})-(\d{2})-(\d{2})(?: (\d{2}:\d{2}))?$/.exec(String(k)); return m ? m[3] + '/' + m[2] + '/' + m[1] + (m[4] ? ' às ' + m[4] : ' (dia inteiro)') : String(k); };
  /* todos os bloqueios ativos (também os além dos 14 dias), cada um com Liberar */
  function listaBloqueiosHTML() {
    const hoje = isoLocal(new Date());
    const l = ((cfg && cfg.bloqueios) || []).map(String).filter(k => k.slice(0, 10) >= hoje).sort();
    if (!l.length) return '';
    return '<h4 style="margin:14px 0 6px;font-size:.9rem">🚫 Bloqueios ativos (' + l.length + ')</h4>' +
      l.map(k => '<div style="display:flex;align-items:center;gap:8px;padding:4px 0;border-top:1px solid var(--border);font-size:.84rem">' +
        '<span style="flex:1">' + esc(fmtChave(k)) + '</span><button type="button" class="btn btn-xs" data-on-liberar="' + esc(k) + '">🟢 Liberar</button></div>').join('');
  }
  const chaveExtra = r => r.datas[0] + ' ' + r.inicio + '-' + r.fim;
  function listaExtrasHTML() {
    const hoje = isoLocal(new Date());
    const l = ((cfg && cfg.regras) || []).filter(r => ehExtra(r) && r.datas[0] >= hoje).sort((a, b) => chaveExtra(a).localeCompare(chaveExtra(b)));
    if (!l.length) return '';
    return '<h4 style="margin:14px 0 6px;font-size:.9rem">➕ Liberações fora da regra geral (' + l.length + ')</h4>' +
      l.map(r => '<div style="display:flex;align-items:center;gap:8px;padding:4px 0;border-top:1px solid var(--border);font-size:.84rem">' +
        '<span style="flex:1">' + esc(fmtChave(r.datas[0]).replace(' (dia inteiro)', '') + ' das ' + r.inicio + ' às ' + r.fim + (r.local ? ' · ' + r.local : '')) + '</span>' +
        '<button type="button" class="btn btn-xs" data-on-tirar-extra="' + esc(chaveExtra(r)) + '">✕ Desfazer</button></div>').join('');
  }
  /* formulário: liberar horários num dia específico (com a data já escolhida, ou a escolher) */
  function formExtra(dia) {
    const corpo = '<p style="font-size:.84rem;margin:0 0 10px;color:var(--text-mute)">Libera horários só neste dia, além da regra geral da semana. Para desfazer, use ✕ Desfazer na lista da Agenda online.</p>' +
      '<div class="grid">' +
      '<div class="field col-12"><label>Data</label><input type="date" id="on-x-data" value="' + esc(dia || '') + '"' + (dia ? ' readonly' : '') + '></div>' +
      '<div class="field col-6"><label>Das</label><input type="time" id="on-x-ini" value="08:00"></div>' +
      '<div class="field col-6"><label>Até</label><input type="time" id="on-x-fim" value="12:00"></div>' +
      '<div class="field col-8"><label>Local</label><input type="text" id="on-x-local" placeholder="Consultório…"></div>' +
      '<div class="field col-4"><label>Slot (min)</label><input type="number" id="on-x-slot" min="5" max="240" step="5" placeholder="padrão"></div></div>' +
      '<div style="display:grid;gap:8px;margin-top:8px"><button type="button" class="btn btn-success" data-on-op="salvar-extra">🟢 Liberar estes horários</button></div>';
    modal.open('➕ Liberar horários fora da regra', corpo, '<button type="button" class="btn" data-on-op="voltar">← Voltar</button>');
    ligarOps({ 'salvar-extra': () => {
      const v = id => ((document.getElementById(id) || {}).value || '').trim();
      liberarExtra(v('on-x-data'), v('on-x-ini'), v('on-x-fim'), v('on-x-local'), v('on-x-slot'));
    } });
  }
  async function liberarExtra(dia, inicio, fim, local, slot) {
    if (!podeEditar()) { toast('Só o gestor, ou quem ele autorizou em Ajustes, muda os horários.', 'warn'); return false; }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dia)) || dia < isoLocal(new Date())) { toast('Escolha uma data de hoje em diante.', 'warn'); return false; }
    if (!/^\d{2}:\d{2}$/.test(inicio) || !/^\d{2}:\d{2}$/.test(fim) || inicio >= fim) { toast('Confira o horário: o início precisa ser antes do fim.', 'warn'); return false; }
    const nova = { datas: [dia], inicio, fim, local: String(local || '').slice(0, 120), tipos: [] };
    const sl = Math.round(Number(slot)); if (sl >= 5 && sl <= 240) nova.slot = sl;
    const regras = ((cfg && cfg.regras) || []).filter(r => !(ehExtra(r) && chaveExtra(r) === chaveExtra(nova))).concat([nova]);
    /* liberar num dia bloqueado tira o bloqueio do dia inteiro (os horários bloqueados um a um continuam) */
    const bloqueios = ((cfg && cfg.bloqueios) || []).map(String).filter(x => x !== dia);
    try {
      await salvarConfig(Object.assign({}, cfg, { regras, bloqueios }));
      toast('🟢 ' + fmtChave(dia).replace(' (dia inteiro)', '') + ' liberado das ' + inicio + ' às ' + fim, 'success');
      voltar();
      return true;
    } catch (e) { toast('Não consegui salvar: ' + e.message, 'error'); return false; }
  }
  async function removerExtra(chave) {
    if (!podeEditar()) { toast('Só o gestor, ou quem ele autorizou em Ajustes, muda os horários.', 'warn'); return false; }
    const regras = ((cfg && cfg.regras) || []).filter(r => !(ehExtra(r) && chaveExtra(r) === chave));
    try {
      await salvarConfig(Object.assign({}, cfg, { regras }));
      toast('Liberação extra desfeita', 'success');
      voltar();
      return true;
    } catch (e) { toast('Não consegui salvar: ' + e.message, 'error'); return false; }
  }
  /* AÇÕES PEDEM CONFIRMAÇÃO: um toque (ou um dedo que escorrega na tela) não
     bloqueia nada sozinho — abre as opções daquele horário */
  function acaoHorario(dia, hora, agId, estado) {
    const chave = dia + ' ' + hora;
    const bl = ((cfg && cfg.bloqueios) || []).map(String);
    const diaBloq = bl.indexOf(dia) >= 0, horaBloq = bl.indexOf(chave) >= 0 || (!diaBloq && bloqueadoNoPortal(dia, hora) === 'hora');
    const ag = agId ? store.getById('agenda', agId) : null;
    const corpo = '<p style="font-size:.9rem;margin:0 0 10px"><b>' + esc(fmtChave(chave)) + '</b>' + (ag ? ' — ' + esc(ag.paciente || '') : '') + '</p>' +
      '<div class="pt-acoes" style="display:grid;gap:8px">' +
        (horaBloq ? '<button type="button" class="btn btn-success" data-on-op="liberar">🟢 Liberar este horário</button>'
          : (diaBloq ? '' : '<button type="button" class="btn btn-danger" data-on-op="bloquear">🚫 Bloquear este horário (ninguém marca pelo portal)</button>')) +
        (diaBloq ? '<button type="button" class="btn btn-success" data-on-op="liberar-dia">🟢 Liberar o dia inteiro</button>' : '') +
        (ag ? '<button type="button" class="btn" data-on-op="abrir">📂 Abrir o compromisso</button>' : '') +
        (!ag && estado === 'livre' ? '<button type="button" class="btn btn-primary" data-on-op="marcar">➕ Marcar um paciente neste horário</button>' : '') +
      '</div>';
    modal.open('🗓️ Horário na agenda online', corpo, '<button type="button" class="btn" data-on-op="voltar">← Voltar</button>');
    ligarOps({ bloquear: () => definirBloqueio(chave, true), liberar: () => definirBloqueios([chave], false),
      'liberar-dia': () => definirBloqueio(dia, false),
      marcar: () => { modal.close(); try { ui.navegar('agenda'); agenda.editar(null, dia); const h = document.querySelector('#' + agenda.formId + ' [name="hora"]'); if (h) h.value = hora; } catch (e) {} },
      abrir: () => { modal.close(); try { ui.navegar('agenda'); agenda.editar(agId); } catch (e) {} } });
  }
  function acaoDia(dia) {
    const bl = ((cfg && cfg.bloqueios) || []).map(String);
    const bloq = bl.indexOf(dia) >= 0;
    modal.open('🗓️ Dia na agenda online', '<p style="font-size:.9rem;margin:0 0 10px"><b>' + esc(fmtChave(dia).replace(' (dia inteiro)', '')) + '</b></p>' +
      '<div style="display:grid;gap:8px">' + (bloq ? '<button type="button" class="btn btn-success" data-on-op="liberar">🟢 Liberar o dia inteiro</button>'
        : '<button type="button" class="btn btn-danger" data-on-op="bloquear">🚫 Bloquear o dia inteiro (ninguém marca pelo portal)</button>') +
        (bloq ? '' : '<div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;border:1px solid var(--border);border-radius:8px;padding:8px">' +
          '<span style="font-size:.84rem">🚫 Bloquear um período: das</span><input type="time" id="on-p-ini" value="08:00" style="width:110px">' +
          '<span style="font-size:.84rem">às</span><input type="time" id="on-p-fim" value="12:00" style="width:110px">' +
          '<button type="button" class="btn btn-danger btn-sm" data-on-op="periodo">Bloquear período</button></div>') +
        '<button type="button" class="btn" data-on-op="extra">➕ Liberar horários extras neste dia</button></div>',
      '<button type="button" class="btn" data-on-op="voltar">← Voltar</button>');
    ligarOps({ bloquear: () => definirBloqueio(dia, true), liberar: () => definirBloqueio(dia, false), extra: () => formExtra(dia),
      periodo: () => {
        const a = ((document.getElementById('on-p-ini') || {}).value || ''), b = ((document.getElementById('on-p-fim') || {}).value || '');
        if (!/^\d{2}:\d{2}$/.test(a) || !/^\d{2}:\d{2}$/.test(b) || a >= b) { toast('Confira o período: o início precisa ser antes do fim.', 'warn'); return; }
        definirBloqueio(dia + ' ' + a + '-' + b, true);
      } });
  }
  function ligarOps(ops) {
    const h = ev => {
      const b = ev.target.closest('[data-on-op]'); if (!b) return;
      const op = b.dataset.onOp;
      if (op === 'voltar') { voltar(); return; }
      if (ops[op]) ops[op]();
    };
    const body = document.getElementById('modal-body'), foot = document.getElementById('modal-footer');
    if (body) body.onclick = h;
    if (foot) foot.onclick = h;
  }
  /* VÁRIOS DE UMA VEZ: bloqueia ou libera uma lista de horários num só salvar */
  async function definirBloqueios(chaves, bloquear) {
    if (!podeEditar()) { toast('Só o gestor, ou quem ele autorizou em Ajustes, muda os horários.', 'warn'); return false; }
    const lst = (cfg.bloqueios || []).map(String);
    const set = new Set(lst);
    (chaves || []).forEach(k => { if (bloquear) set.add(String(k)); else set.delete(String(k)); });
    /* liberar um horário que está dentro de um período bloqueado: o período
       é quebrado em volta dele, o resto continua bloqueado */
    if (!bloquear) (chaves || []).forEach(k => {
      const m = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})$/.exec(String(k)); if (!m) return;
      const h = minutos(m[2]);
      Array.from(set).forEach(x => {
        const p = RE_PERIODO.exec(x); if (!p || p[1] !== m[1]) return;
        const a = minutos(p[2]), b = minutos(p[3]); if (h < a || h >= b) return;
        set.delete(x);
        const fimSlot = Math.min(b, h + slotDoDia(m[1], m[2]));
        if (a < h) set.add(p[1] + ' ' + p[2] + '-' + m[2]);
        if (fimSlot < b) set.add(p[1] + ' ' + hhmm(fimSlot) + '-' + p[3]);
      });
    });
    const novo = Array.from(set).sort().slice(-500);
    if (novo.length === lst.length && novo.every((x, i) => x === lst.slice().sort()[i])) { voltar(); return true; }
    try {
      await salvarConfig(Object.assign({}, cfg, { bloqueios: novo }));
      toast((bloquear ? '🚫 ' : '🟢 ') + chaves.length + ' horário(s) ' + (bloquear ? 'bloqueado(s)' : 'liberado(s)') + ' no portal', 'success');
      voltar();
      return true;
    } catch (e) { toast('Não consegui salvar: ' + e.message, 'error'); return false; }
  }
  /* o tamanho do slot que a grade mostra naquele horário */
  function slotDoDia(dia, hora) {
    try { const d = gradeOnline(1, dia).dias[0]; const i = d.slots.findIndex(s => s.hora === hora); const prox = d.slots[i + 1];
      if (i >= 0 && prox) return Math.max(5, minutos(prox.hora) - minutos(hora)); } catch (e) {}
    return 30;
  }
  async function definirBloqueio(chave, bloquear) {
    if (!podeEditar()) { toast('Só o gestor, ou quem ele autorizou em Ajustes, muda os horários.', 'warn'); return false; }
    const lst = (cfg.bloqueios || []).map(String);
    const tem = lst.indexOf(chave) >= 0;
    if (bloquear === tem) { voltar(); return true; }
    const novo = bloquear ? lst.concat([chave]) : lst.filter(x => x !== chave);
    try {
      await salvarConfig(Object.assign({}, cfg, { bloqueios: novo.sort().slice(-500) }));
      toast(bloquear ? '🚫 ' + fmtChave(chave) + ' bloqueado no portal' : '🟢 ' + fmtChave(chave) + ' liberado no portal', 'success');
      voltar();
      return true;
    } catch (e) { toast('Não consegui salvar: ' + e.message, 'error'); return false; }
  }
  /* bloqueio vale também para a equipe: marcar num horário bloqueado pergunta antes */
  function bloqueadoNoPortal(data, hora) {
    const bl = ((cfg && cfg.bloqueios) || []).map(String);
    const h = String(hora || '').slice(0, 5);
    if (bl.indexOf(String(data)) >= 0) return 'dia';
    if (h && bl.indexOf(data + ' ' + h) >= 0) return 'hora';
    const mm = minutos(h);
    if (mm != null && (periodosBloqueados(bl)[data] || []).some(([p1, p2]) => mm >= p1 && mm < p2)) return 'hora';
    return '';
  }
  async function alternarBloqueio(chave, diaInteiro) {
    if (!podeEditar()) { toast('Só o gestor, ou quem ele autorizou em Ajustes, muda os horários.', 'warn'); return false; }
    const lst = (cfg.bloqueios || []).map(String);
    let novo;
    if (diaInteiro && lst.indexOf(diaInteiro) >= 0) novo = lst.filter(x => x !== diaInteiro);       /* liberar o dia */
    else if (lst.indexOf(chave) >= 0) novo = lst.filter(x => x !== chave);
    else novo = lst.concat([chave]);
    try {
      await salvarConfig(Object.assign({}, cfg, { bloqueios: novo.sort().slice(-500) }));
      toast(novo.length > lst.length ? '🚫 Bloqueado no portal' : '🟢 Liberado no portal', 'success');
      pintarGrade();
      return true;
    } catch (e) { toast('Não consegui salvar: ' + e.message, 'error'); return false; }
  }

  /* ---------------- horários e regras (Agenda) ---------------- */
  const minDe = h => { const m = /^(\d{2}):(\d{2})$/.exec(String(h || '')); return m ? Number(m[1]) * 60 + Number(m[2]) : 0; };
  const hm = n => String(Math.floor(n / 60)).padStart(2, '0') + ':' + String(n % 60).padStart(2, '0');
  async function editarHorarios() {
    if (!disponivel()) { toast('Entre na nuvem da clínica para configurar o agendamento online.', 'warn'); return; }
    await carregarConfig();
    if (!cfg) { toast('Não consegui ler a configuração do portal. A migração 0039 já foi aplicada no Supabase?', 'error'); return; }
    if (!podeEditar()) { toast('Só o gestor, ou quem ele autorizou em Ajustes, muda os horários.', 'warn'); return; }
    const c = cfg;
    const tiposAtivos = TIPOS.map(t => { const x = (c.tipos || []).find(y => y.k === t.k); return { k: t.k, rot: t.rot, ativo: !!x, duracao: (x && x.duracao) || 30 }; });
    const linhaRegra = (r, i) => '<tr data-regra="' + i + '"><td>' + DIAS.map((d, n) => '<label class="check" style="display:inline-flex;margin-right:4px;font-size:.78rem"><input type="checkbox" data-dia="' + n + '"' +
        ((r.dias || []).indexOf(n) >= 0 ? ' checked' : '') + '><span>' + d + '</span></label>').join('') + '</td>' +
      '<td><input type="time" data-ini value="' + esc(r.inicio || '08:00') + '"></td><td><input type="time" data-fim value="' + esc(r.fim || '12:00') + '"></td>' +
      '<td><input type="text" data-local value="' + esc(r.local || '') + '" placeholder="Consultório…"></td>' +
      '<td>' + TIPOS.map(t => '<div style="display:flex;align-items:center;gap:4px;margin:2px 0;white-space:nowrap"><label class="check" style="display:inline-flex;font-size:.74rem;min-width:92px"><input type="checkbox" data-tipo="' + t.k + '"' +
        ((r.tipos || []).indexOf(t.k) >= 0 ? ' checked' : '') + '><span>' + esc(t.rot.replace('Consulta ', '')) + '</span></label>' +
        '<input type="number" min="5" max="240" step="5" data-slot="' + t.k + '" value="' + esc((r.slots && r.slots[t.k]) || '') + '" placeholder="padrão" title="Tempo do slot deste tipo nesta faixa (min). Em branco = a duração do tipo." style="width:66px;font-size:.78rem"><small>min</small></div>').join('') +
        '<small style="color:var(--text-mute)">sem tipo marcado, a faixa vale para todos os tipos · min = tempo do slot (em branco = padrão do tipo)</small></td>' +
      '<td><button type="button" class="btn btn-xs btn-danger" data-tirar>✕</button></td></tr>';
    const corpo =
      '<div class="grid">' +
      '<div class="field col-12"><label class="check" style="display:inline-flex"><input type="checkbox" id="pp-ativo"' + (c.ativo ? ' checked' : '') + '> <span><b>Agendamento online ligado</b> (o link do portal mostra os horários abaixo)</span></label></div>' +
      '<div class="field col-6"><label>Nome que o paciente vê</label><input type="text" id="pp-nome" value="' + esc(c.nome_exibicao || '') + '" placeholder="Ex.: Clínica de Anestesiologia"></div>' +
      '<div class="field col-6"><label>Confirmação</label><select id="pp-conf"><option value="aprovacao"' + (c.confirmacao !== 'auto' ? ' selected' : '') + '>A equipe aprova cada pedido</option><option value="auto"' + (c.confirmacao === 'auto' ? ' selected' : '') + '>Confirma automaticamente</option></select></div>' +
      '<div class="field col-4"><label>Antecedência mínima (h)</label><input type="number" min="0" id="pp-antec" value="' + (Number(c.antecedencia_h) || 0) + '"></div>' +
      '<div class="field col-4"><label>Agenda aberta por (dias)</label><input type="number" min="1" id="pp-janela" value="' + (Number(c.janela_dias) || 60) + '"></div>' +
      '<div class="field col-4"><label>Remarcar/desmarcar até (h antes)</label><input type="number" min="0" id="pp-prazo" value="' + (Number(c.prazo_alteracao_h) || 0) + '"></div>' +
      '<div class="field col-12"><label>Tipos de consulta oferecidos</label>' + tiposAtivos.map(t => '<div style="display:flex;gap:10px;align-items:center;margin:3px 0"><label class="check" style="display:inline-flex;min-width:210px"><input type="checkbox" data-tipo-ativo="' + t.k + '"' + (t.ativo ? ' checked' : '') + '> <span>' + esc(t.rot) + '</span></label>' +
        '<span style="font-size:.82rem">slot padrão <input type="number" min="10" max="240" step="5" data-tipo-dur="' + t.k + '" value="' + t.duracao + '" style="width:70px"> min</span></div>').join('') +
        '<small style="color:var(--text-mute)">O slot padrão de cada tipo vale em todas as faixas; numa faixa você pode dar outro tempo ao tipo (coluna Tipos). Faixas diferentes no mesmo turno podem ter tempos diferentes.</small></div>' +
      '<div class="field col-12"><label>🔁 Slots fixos — rotina (valem toda semana)</label><div class="dyn-table-wrap"><table class="dash-detail-table" id="pp-regras"><thead><tr><th>Dias</th><th>Das</th><th>Até</th><th>Local</th><th>Tipos</th><th></th></tr></thead><tbody>' +
        (c.regras || []).filter(r => !ehExtra(r)).map(linhaRegra).join('') + '</tbody></table></div><button type="button" class="btn btn-sm" id="pp-mais">+ Faixa de horário</button></div>' +
      '<div class="field col-12"><label>➕ Slots extras — dia específico (além da rotina)</label><div id="pp-extras"></div>' +
        '<div id="pp-x-form" style="border:1px dashed var(--border);border-radius:8px;padding:8px 10px;margin-top:6px">' +
        '<div style="display:flex;flex-wrap:wrap;gap:8px;align-items:flex-end">' +
        '<label style="font-size:.8rem">Data<br><input type="date" id="pp-x-data" min="' + isoLocal(new Date()) + '"></label>' +
        '<span style="font-size:.8rem"><label class="check" style="display:inline-flex"><input type="radio" name="pp-x-modo" value="faixa" checked> <span>Faixa (vários slots)</span></label> ' +
        '<label class="check" style="display:inline-flex"><input type="radio" name="pp-x-modo" value="unico"> <span>Só um horário</span></label></span></div>' +
        '<div style="display:flex;flex-wrap:wrap;gap:8px;align-items:flex-end;margin-top:6px">' +
        '<label style="font-size:.8rem"><span id="pp-x-rot-ini">Das</span><br><input type="time" id="pp-x-ini" value="08:00"></label>' +
        '<label style="font-size:.8rem" id="pp-x-caixa-fim">Até<br><input type="time" id="pp-x-fim" value="12:00"></label>' +
        '<label style="font-size:.8rem;display:none" id="pp-x-caixa-dur">Duração (min)<br><input type="number" id="pp-x-dur" min="5" max="240" step="5" value="30" style="width:80px"></label>' +
        '<label style="font-size:.8rem;flex:1;min-width:160px">Local<br><input type="text" id="pp-x-local" placeholder="Consultório…"></label></div>' +
        '<div id="pp-x-tipos" style="margin-top:6px">' + TIPOS.map(t => '<div style="display:flex;align-items:center;gap:4px;margin:2px 0;white-space:nowrap"><label class="check" style="display:inline-flex;font-size:.74rem;min-width:150px"><input type="checkbox" data-x-tipo="' + t.k + '"><span>' + esc(t.rot) + '</span></label>' +
          '<input type="number" min="5" max="240" step="5" data-x-slot="' + t.k + '" placeholder="padrão" style="width:66px;font-size:.78rem"><small>min</small></div>').join('') +
          '<small style="color:var(--text-mute)">sem tipo marcado, vale para todos os tipos · min = tempo do slot (em branco = padrão do tipo)</small></div>' +
        '<button type="button" class="btn btn-sm btn-success" id="pp-x-add" style="margin-top:6px">➕ Adicionar extra</button></div>' +
        '<small style="color:var(--text-mute)">Extras valem só na data escolhida. Extra num dia bloqueado libera só a faixa do extra. Os extras criados pela 🗓️ Agenda online também aparecem aqui.</small></div>' +
      '<p class="field col-12" style="font-size:.8rem;color:var(--text-mute);margin:0">📍 Endereço de cada local, WhatsApp da equipe e as mensagens que o paciente lê: <b>Paciente conectado → ✏️ Textos</b>.</p>' +
      '<div class="field col-12"><label>Datas bloqueadas (férias, feriados) — uma por linha, dd/mm/aaaa</label><textarea id="pp-bloq" rows="3">' + esc((c.bloqueios || []).filter(d => /^\d{4}-\d{2}-\d{2}$/.test(String(d))).map(d => d.split('-').reverse().join('/')).join('\n')) + '</textarea></div>' +
      '<div class="field col-12"><label>Aviso de LGPD que o paciente aceita</label><textarea id="pp-lgpd" rows="5">' + esc(c.lgpd_texto || LGPD_PADRAO) + '</textarea></div>' +
      '</div>';
    modal.open('🗓️ Agendamento online — horários e regras', corpo,
      '<button type="button" class="btn" data-pp-x>Cancelar</button><button type="button" class="btn btn-primary" data-pp-ok>Salvar</button>');
    try { modal.arrastavel(); } catch (e) {}
    const raiz = document.getElementById('modal') || document;
    const tbody = raiz.querySelector('#pp-regras tbody');
    raiz.querySelector('#pp-mais').addEventListener('click', () => { tbody.insertAdjacentHTML('beforeend', linhaRegra({ dias: [1, 2, 3, 4, 5], inicio: '08:00', fim: '12:00' }, tbody.children.length)); });
    tbody.addEventListener('click', ev => { const b = ev.target.closest('[data-tirar]'); if (b) b.closest('tr').remove(); });
    /* SLOTS EXTRAS: lista de trabalho; só grava ao Salvar */
    const hojeX = isoLocal(new Date());
    let extras = (c.regras || []).filter(r => ehExtra(r) && r.datas[0] >= hojeX).map(r => JSON.parse(JSON.stringify(r)));
    const extrasPassados = (c.regras || []).filter(r => ehExtra(r) && r.datas[0] < hojeX);
    const rotTipo = k => ((TIPOS.find(t => t.k === k) || {}).rot || k).replace('Consulta ', '');
    const descExtra = r => {
      const unico = r.slot && (minDe(r.fim) - minDe(r.inicio)) === Number(r.slot);
      const tipos = (r.tipos || []).length ? r.tipos.map(k => rotTipo(k) + (r.slots && r.slots[k] ? ' ' + r.slots[k] + ' min' : '')).join(', ') : 'todos os tipos';
      return fmtChave(r.datas[0]).replace(' (dia inteiro)', '') + ' · ' + (unico ? 'só às ' + r.inicio + ' (' + r.slot + ' min)' : 'das ' + r.inicio + ' às ' + r.fim + (r.slot ? ' · slot ' + r.slot + ' min' : '')) +
        (r.local ? ' · ' + r.local : '') + ' · ' + tipos;
    };
    const hostX = raiz.querySelector('#pp-extras');
    const pintarExtras = () => {
      extras.sort((a, b) => chaveExtra(a).localeCompare(chaveExtra(b)));
      hostX.innerHTML = extras.length ? extras.map((r, i) => '<div style="display:flex;align-items:center;gap:6px;padding:4px 0;border-top:1px solid var(--border);font-size:.84rem"><span style="flex:1">' + esc(descExtra(r)) + '</span>' +
        '<button type="button" class="btn btn-xs" data-x-editar="' + i + '">✏️ Editar</button><button type="button" class="btn btn-xs btn-danger" data-x-tirar="' + i + '">✕</button></div>').join('')
        : '<p style="font-size:.8rem;color:var(--text-mute);margin:2px 0">Nenhum extra marcado.</p>';
    };
    const formX = id => raiz.querySelector('#' + id);
    const modoX = () => ((raiz.querySelector('[name="pp-x-modo"]:checked') || {}).value || 'faixa');
    const ajustarModo = () => { const u = modoX() === 'unico'; formX('pp-x-caixa-fim').style.display = u ? 'none' : ''; formX('pp-x-caixa-dur').style.display = u ? '' : 'none'; formX('pp-x-rot-ini').textContent = u ? 'Horário' : 'Das'; };
    raiz.querySelectorAll('[name="pp-x-modo"]').forEach(x => x.addEventListener('change', ajustarModo));
    hostX.addEventListener('click', ev => {
      const t = ev.target.closest('[data-x-tirar]'); if (t) { extras.splice(Number(t.dataset.xTirar), 1); pintarExtras(); return; }
      const e = ev.target.closest('[data-x-editar]'); if (!e) return;
      const r = extras.splice(Number(e.dataset.xEditar), 1)[0]; pintarExtras();
      const unico = r.slot && (minDe(r.fim) - minDe(r.inicio)) === Number(r.slot);
      formX('pp-x-data').value = r.datas[0]; formX('pp-x-ini').value = r.inicio; formX('pp-x-fim').value = r.fim; formX('pp-x-dur').value = r.slot || 30; formX('pp-x-local').value = r.local || '';
      raiz.querySelector('[name="pp-x-modo"][value="' + (unico ? 'unico' : 'faixa') + '"]').checked = true; ajustarModo();
      raiz.querySelectorAll('[data-x-tipo]').forEach(x => { x.checked = (r.tipos || []).indexOf(x.dataset.xTipo) >= 0; });
      raiz.querySelectorAll('[data-x-slot]').forEach(x => { x.value = (r.slots && r.slots[x.dataset.xSlot]) || ''; });
      formX('pp-x-add').textContent = '💾 Salvar alteração do extra';
      formX('pp-x-form').scrollIntoView({ block: 'nearest' });
    });
    formX('pp-x-add').addEventListener('click', () => {
      const dia = formX('pp-x-data').value, ini = formX('pp-x-ini').value;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dia) || dia < hojeX) { toast('Escolha a data do extra (de hoje em diante).', 'warn'); return; }
      if (!/^\d{2}:\d{2}$/.test(ini)) { toast('Confira o horário do extra.', 'warn'); return; }
      const r = { datas: [dia], inicio: ini, fim: formX('pp-x-fim').value, local: formX('pp-x-local').value.trim().slice(0, 120),
        tipos: Array.from(raiz.querySelectorAll('[data-x-tipo]')).filter(x => x.checked).map(x => x.dataset.xTipo) };
      if (modoX() === 'unico') {
        const dur = Math.round(Number(formX('pp-x-dur').value));
        if (!(dur >= 5 && dur <= 240)) { toast('Duração do horário: de 5 a 240 minutos.', 'warn'); return; }
        const f = minDe(ini) + dur; if (f > 24 * 60 - 1) { toast('O horário passa da meia-noite.', 'warn'); return; }
        r.fim = String(Math.floor(f / 60)).padStart(2, '0') + ':' + String(f % 60).padStart(2, '0'); r.slot = dur;
      } else {
        if (!/^\d{2}:\d{2}$/.test(r.fim) || r.inicio >= r.fim) { toast('Confira a faixa: o início precisa ser antes do fim.', 'warn'); return; }
        const sl = {}; raiz.querySelectorAll('[data-x-slot]').forEach(x => { const n = Math.round(Number(x.value)); if (n >= 5 && n <= 240) sl[x.dataset.xSlot] = n; });
        if (Object.keys(sl).length) r.slots = sl;
      }
      extras = extras.filter(x => chaveExtra(x) !== chaveExtra(r)).concat([r]);
      pintarExtras();
      formX('pp-x-add').textContent = '➕ Adicionar extra';
      toast('➕ Extra incluído — clique em Salvar para valer no portal', 'info');
    });
    pintarExtras();
    raiz.querySelector('[data-pp-x]').addEventListener('click', () => modal.close());
    raiz.querySelector('[data-pp-ok]').addEventListener('click', async () => {
      const v = id => (raiz.querySelector('#' + id) || {}).value || '';
      const tipos = TIPOS.filter(t => (raiz.querySelector('[data-tipo-ativo="' + t.k + '"]') || {}).checked)
        .map(t => ({ k: t.k, rot: t.rot, duracao: Math.max(10, Number((raiz.querySelector('[data-tipo-dur="' + t.k + '"]') || {}).value) || 30) }));
      const regras = Array.from(tbody.querySelectorAll('tr')).map(tr => ({
        dias: Array.from(tr.querySelectorAll('[data-dia]')).filter(x => x.checked).map(x => Number(x.dataset.dia)),
        inicio: (tr.querySelector('[data-ini]') || {}).value || '', fim: (tr.querySelector('[data-fim]') || {}).value || '',
        local: ((tr.querySelector('[data-local]') || {}).value || '').trim(),
        tipos: Array.from(tr.querySelectorAll('[data-tipo]')).filter(x => x.checked).map(x => x.dataset.tipo),
        slots: Array.from(tr.querySelectorAll('[data-slot]')).reduce((o, x) => { const n = Math.round(Number(x.value)); if (n >= 5 && n <= 240) o[x.dataset.slot] = n; return o; }, {})
      })).map(r => { if (!Object.keys(r.slots).length) delete r.slots; return r; }).filter(r => r.dias.length && /^\d{2}:\d{2}$/.test(r.inicio) && /^\d{2}:\d{2}$/.test(r.fim) && r.inicio < r.fim)
        /* slots extras: a lista desta tela (inclui os criados na 🗓️ Agenda online) e os de datas passadas */
        .concat(extras, extrasPassados);
      const bloqueios = v('pp-bloq').split(/\s*[\n,;]\s*/).map(s => { const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(s.trim()); return m ? m[3] + '-' + m[2] + '-' + m[1] : ''; }).filter(Boolean)
        /* horários bloqueados na 🗓️ Agenda online não aparecem aqui e continuam valendo */
        .concat((c.bloqueios || []).map(String).filter(x => / \d{2}:\d{2}$/.test(x) || RE_PERIODO.test(x)));
      /* extra num dia bloqueado: o dia inteiro vira bloqueio de períodos, menos as faixas dos extras */
      const bloqFinal = [];
      bloqueios.forEach(b => {
        const ex = /^\d{4}-\d{2}-\d{2}$/.test(b) ? extras.filter(r => r.datas[0] === b) : [];
        if (!ex.length) { bloqFinal.push(b); return; }
        let ini = 0;
        ex.map(r => [minDe(r.inicio), minDe(r.fim)]).sort((x, y) => x[0] - y[0]).forEach(([a, z]) => { if (a > ini) bloqFinal.push(b + ' ' + hm(ini) + '-' + hm(a)); ini = Math.max(ini, z); });
        if (ini < 24 * 60 - 1) bloqFinal.push(b + ' ' + hm(ini) + '-23:59');
      });
      bloqueios.length = 0; Array.prototype.push.apply(bloqueios, Array.from(new Set(bloqFinal)));
      const novo = { ativo: !!(raiz.querySelector('#pp-ativo') || {}).checked, nome_exibicao: v('pp-nome').trim(), confirmacao: v('pp-conf') === 'auto' ? 'auto' : 'aprovacao',
        antecedencia_h: Math.max(0, Number(v('pp-antec')) || 0), janela_dias: Math.max(1, Number(v('pp-janela')) || 60), prazo_alteracao_h: Math.max(0, Number(v('pp-prazo')) || 0),
        tipos, regras, bloqueios, lgpd_texto: v('pp-lgpd').trim() };
      if (novo.ativo && (!tipos.length || !regras.length)) { toast('Para ligar, escolha ao menos um tipo de consulta e uma faixa de horário.', 'warn'); return; }
      try { await salvarConfig(novo); modal.close(); toast('🗓️ Agendamento online salvo' + (novo.ativo ? ' e ligado' : ' (desligado)'), 'success'); }
      catch (e) { toast('Não consegui salvar: ' + e.message, 'error'); }
    });
  }

  /* ---------------- quem pode editar (Ajustes, só o gestor) ---------------- */
  async function renderAjustes() {
    const host = document.getElementById('portal-editores'); if (!host) return;
    if (!disponivel()) { host.innerHTML = '<p style="font-size:.82rem;color:var(--text-mute)">Entre na nuvem da clínica para escolher.</p>'; return; }
    if (!ehGestor()) { host.innerHTML = '<p style="font-size:.82rem;color:var(--text-mute)">Só o gestor escolhe quem edita os horários do agendamento online.</p>'; return; }
    host.innerHTML = '<p style="font-size:.82rem;color:var(--text-mute)">⏳ Carregando a equipe…</p>';
    await carregarConfig();
    let lista = [];
    try { lista = (await equipeNuvem.listar()) || []; } catch (e) {}
    const ed = new Set((cfg && cfg.editores) || []);
    host.innerHTML = '<p style="font-size:.8rem;color:var(--text-soft);margin:0 0 6px">O gestor sempre pode. Marque quem mais da clínica pode mudar dias e horários de consulta do agendamento online:</p>' +
      (lista.filter(m => m.ativo && m.role !== 'gestor').map(m => '<label class="check" style="display:flex;margin:3px 0"><input type="checkbox" data-pp-ed="' + esc(m.uid) + '"' + (ed.has(m.uid) ? ' checked' : '') + '> <span>' +
        esc(m.nome || m.email || m.uid) + ' <small style="color:var(--text-mute)">' + esc(m.email || '') + '</small></span></label>').join('') || '<p style="font-size:.8rem;color:var(--text-mute)">Nenhum outro membro ativo na equipe.</p>') +
      '<button type="button" class="btn btn-sm btn-primary" data-pp-salvar-ed style="margin-top:6px">Salvar quem edita</button>';
    const b = host.querySelector('[data-pp-salvar-ed]');
    if (b) b.addEventListener('click', async () => {
      const editores = Array.from(host.querySelectorAll('[data-pp-ed]')).filter(x => x.checked).map(x => x.dataset.ppEd);
      try { await salvarConfig(Object.assign({}, cfg || {}, { editores })); toast('✅ Quem edita os horários foi salvo', 'success'); }
      catch (e) { toast('Não consegui salvar: ' + e.message, 'error'); }
    });
  }

  /* ---------------- pedidos do portal → Agenda + cadastro ---------------- */
  function acharPaciente(p) {
    const lst = store.list('pacientes') || [];
    const cpf = digitos(p.cpf);
    let x = cpf ? lst.find(c => c && digitos(c.cpf) === cpf) : null;
    if (!x) {
      const n = utils.semAcento(String(p.nome || '')).toLowerCase().replace(/\s+/g, ' ').trim();
      x = lst.find(c => c && c.nascimento === p.nascimento && utils.semAcento(String(c.nome || '')).toLowerCase().replace(/\s+/g, ' ').trim() === n) || null;
    }
    return x;
  }
  /* PORTAL → CADASTRO (18/12): o que o paciente preenche ao marcar entra no
     cadastro. Campo EM BRANCO é preenchido direto (celular, CPF, nascimento,
     plano, carteirinha, responsável, acomodação lida da foto da
     carteirinha); campo já preenchido com outro valor NÃO é sobrescrito —
     vira "atualização sugerida" para a secretária aceitar ou não. */
  const marcadoCad = v => v === true || v === '1' || v === 1 || v === 'true' || v === 'on';
  function preencherBrancos(cad, p, convenio) {
    const novo = Object.assign({}, cad), sug = {}, preenchidos = [];
    const vazio = k => !String(cad[k] == null ? '' : cad[k]).trim();
    const porCampo = (k, v, rot) => { if (!String(v || '').trim()) return; if (vazio(k)) { novo[k] = v; preenchidos.push(rot); } };
    const cel = celValido(p.celular) ? normCel(p.celular) : '';
    if (cel) { if (vazio('telefone')) porCampo('telefone', fmtCel(cel), 'celular'); else if (cel !== normCel(cad.telefone)) sug.telefone = fmtCel(cel); }
    if (digitos(p.cpf)) { if (vazio('cpf')) porCampo('cpf', fmtCpf(p.cpf), 'CPF'); else if (digitos(p.cpf) !== digitos(cad.cpf)) sug.cpf = fmtCpf(p.cpf); }
    if (/^\d{4}-\d{2}-\d{2}$/.test(String(p.nascimento || ''))) porCampo('nascimento', p.nascimento, 'nascimento');
    const plano = p.pagamento === 'plano' ? (p.plano || '') : convenio;
    if (plano) { if (vazio('plano')) porCampo('plano', plano, 'plano'); else if (p.pagamento === 'plano' && p.plano && p.plano !== cad.plano) sug.plano = p.plano; }
    if (p.carteirinha) { if (vazio('carteirinha')) porCampo('carteirinha', fmtCart(p.carteirinha, p.plano), 'carteirinha'); else if (digitos(p.carteirinha) !== digitos(cad.carteirinha)) sug.carteirinha = fmtCart(p.carteirinha, p.plano); }
    if (p.responsavel && p.responsavel.nome) {
      novo.responsavel = p.responsavel;
      if (vazio('responsavel_legal') && !marcadoCad(cad.responsavel_sao_os_pais)) porCampo('responsavel_legal', p.responsavel.nome, 'responsável');
    }
    /* acomodação lida da foto da carteirinha: só marca se nenhuma caixa estiver marcada */
    if (p.acomodacao === 'apartamento' || p.acomodacao === 'enfermaria') {
      const atual = marcadoCad(cad.apartamento) ? 'apartamento' : marcadoCad(cad.enfermaria) ? 'enfermaria' : '';
      if (!atual) { novo.apartamento = p.acomodacao === 'apartamento' ? '1' : ''; novo.enfermaria = p.acomodacao === 'enfermaria' ? '1' : ''; preenchidos.push('acomodação (' + p.acomodacao + ')'); }
      else if (atual !== p.acomodacao) sug.acomodacao = p.acomodacao;
    }
    /* validade e produto da carteirinha (18/12): campos próprios do cadastro */
    const valid = String(p.carteirinha_validade || '').trim(), prod = String(p.carteirinha_produto || '').trim();
    if (valid) { if (vazio('carteirinha_validade')) porCampo('carteirinha_validade', valid, 'validade da carteirinha'); else if (valid !== String(cad.carteirinha_validade).trim()) sug.carteirinha_validade = valid; }
    if (prod) { if (vazio('carteirinha_produto')) porCampo('carteirinha_produto', prod, 'produto do plano'); else if (prod !== String(cad.carteirinha_produto).trim()) sug.carteirinha_produto = prod; }
    return { novo, sug, preenchidos };
  }
  function ligarCadastro(ped) {
    const p = ped.paciente || {};
    const anexos = (ped.anexos || []).map(a => ({ path: a.path, nome: a.nome, tipo: a.tipo, em: a.em, pedido: ped.protocolo }));
    const convenio = p.pagamento === 'plano' ? (p.plano || 'Plano') : 'Particular';
    let cad = acharPaciente(p);
    if (cad) {
      const { novo, sug, preenchidos } = preencherBrancos(cad, p, convenio);
      if (Object.keys(sug).length) novo._atualizacaoSugerida = Object.assign({}, cad._atualizacaoSugerida || {}, sug, { em: new Date().toISOString(), origem: 'portal' });
      if (preenchidos.length) novo._preenchidoPeloPortal = { campos: Array.from(new Set(((cad._preenchidoPeloPortal || {}).campos || []).concat(preenchidos))), em: new Date().toISOString(), protocolo: ped.protocolo };
      const ja = new Set((cad._anexosPortal || []).map(a => a.path));
      novo._anexosPortal = (cad._anexosPortal || []).concat(anexos.filter(a => !ja.has(a.path)));
      if (p.carteirinha_por_foto === true) novo._carteirinhaPorFoto = { em: new Date().toISOString(), protocolo: ped.protocolo };
      if (p.pesquisa === true) novo._pesquisa = { autorizou: true, em: p.pesquisa_em || new Date().toISOString(), origem: 'portal', protocolo: ped.protocolo };
      /* nada mudou (pedido já aplicado antes): não regrava */
      const igual = JSON.stringify(Object.assign({}, novo, { _preenchidoPeloPortal: null, _atualizacaoSugerida: null })) === JSON.stringify(Object.assign({}, cad, { _preenchidoPeloPortal: null, _atualizacaoSugerida: null })) &&
        !Object.keys(sug).length;
      if (!igual) { novo._atualizadoVia = 'portal'; cad = store.save('pacientes', novo); }
    } else {
      const base = { nome: p.nome, responsavel: p.responsavel || null, _origemPortal: true, _conferir: true, _anexosPortal: anexos,
        _carteirinhaPorFoto: p.carteirinha_por_foto === true ? { em: new Date().toISOString(), protocolo: ped.protocolo } : undefined,
        _pesquisa: p.pesquisa === true ? { autorizou: true, em: p.pesquisa_em || new Date().toISOString(), origem: 'portal', protocolo: ped.protocolo } : undefined };
      const { novo } = preencherBrancos(base, p, convenio);
      novo._atualizadoVia = 'portal';
      cad = store.save('pacientes', novo);
    }
    return { cad, convenio };
  }
  /* o que vem do portal entra no cadastro já formatado (pontos e traços) */
  const fmtCpf = v => { const d = digitos(v); return d.length === 11 ? d.slice(0, 3) + '.' + d.slice(3, 6) + '.' + d.slice(6, 9) + '-' + d.slice(9) : String(v || ''); };
  const fmtCel = v => { const d = normCel(v); return d.length === 11 ? '(' + d.slice(0, 2) + ') ' + d.slice(2, 7) + '-' + d.slice(7) : d.length === 10 ? '(' + d.slice(0, 2) + ') ' + d.slice(2, 6) + '-' + d.slice(6) : String(v || ''); };
  const fmtCart = (v, plano) => { const s = String(v || '').trim(); const d = digitos(s);
    return /unimed/i.test(String(plano || '')) && d.length === 17 ? d.slice(0, 4) + '.' + d.slice(4, 16) + '-' + d.slice(16) : s; };
  const STATUS_AGENDA = { aguardando: 'agendado', confirmado: 'confirmado', recusado: 'cancelado', cancelado_paciente: 'cancelado', cancelado_clinica: 'cancelado' };
  function aplicarPedido(ped) {
    const id = 'portal_' + ped.id;
    const atual = store.getById('agenda', id);
    const tipo = TIPOS.find(t => t.k === ped.tipo) || TIPOS[0];
    const { cad, convenio } = ligarCadastro(ped);
    const data = dataLocal(ped.inicio), hora = horaLocal(ped.inicio);
    const ultima = (ped.alteracoes || []).slice(-1)[0];
    let alerta = 'novo';
    /* TROCA DE DATA pelo paciente (já tinha consulta e ficou com a nova): a
       nova chega com o que ela substitui; a anterior chega desmarcada */
    const substitui = String((ped.paciente || {}).substitui || '').slice(0, 300);
    if (!atual && substitui) alerta = 'trocou';
    if (atual) alerta = ped.status === 'cancelado_paciente' ? (ultima && ultima.acao === 'trocou' ? 'trocou_saiu' : 'desmarcou') : (atual.data !== data || atual.hora !== hora) ? 'remarcou' : (atual._portalAlerta || '');
    const item = Object.assign({}, atual || {}, {
      _id: id, data, hora, tipo: 'Consulta', modalidade: tipo.modalidade, procedimento: tipo.rot, paciente: (ped.paciente || {}).nome || '',
      local: ped.local || (atual && atual.local) || '', convenio, status: STATUS_AGENDA[ped.status] || 'agendado',
      duracao: Math.round((Date.parse(ped.fim) - Date.parse(ped.inicio)) / 60e3) || 30,
      _patientRef: cad && cad._id, _origemPortal: true,
      _portal: { id: ped.id, protocolo: ped.protocolo, status: ped.status, celular: (ped.paciente || {}).celular || '', anexos: (ped.anexos || []).length },
      _portalAlerta: alerta || undefined,
      _remarcacoes: Number((atual && atual._remarcacoes) || 0) + (alerta === 'remarcou' ? 1 : 0),
      observacoes: (atual && atual.observacoes) || ('📲 Agendado pelo paciente no portal — protocolo ' + ped.protocolo +
        (substitui ? '\n🔁 Troca de data pelo paciente: no lugar da consulta de ' + substitui + ' (desmarcada, horário liberado)' : ''))
    });
    if (alerta === 'remarcou' && atual) item.observacoes = [atual.observacoes, '📲 Remarcado pelo paciente de ' + utils.formatarData(atual.data) + ' ' + atual.hora + ' para ' + utils.formatarData(data) + ' ' + hora].filter(Boolean).join('\n');
    if (alerta === 'desmarcou' || alerta === 'trocou_saiu') item.observacoes = [item.observacoes, '📲 Desmarcado pelo paciente' + (ultima && ultima.motivo ? ': ' + ultima.motivo : '')].filter(Boolean).join('\n');
    return store.save('agenda', item);
  }
  async function sincronizar(opts) {
    opts = opts || {};
    if (!disponivel()) return 0;
    if (sincronizando) return sincronizando;
    sincronizando = (async () => {
      let n = 0, novos = 0;
      try {
        const peds = await nuvemReq.req('portal_pedidos?select=*&organization_id=eq.' + encodeURIComponent(org()) + '&processado_em=is.null&order=created_at.asc&limit=100');
        for (const ped of (Array.isArray(peds) ? peds : [])) {
          try {
            /* lista de espera: sem horário, não vai para a Agenda — liga o
               cadastro e aparece no alerta e na lista do Paciente conectado */
            if (!ped.inicio) {
              if (ped.status === 'espera') { ligarCadastro(ped); novos++; }
              await nuvemReq.rpc('app_portal_pedido_decidir', { p_id: ped.id, p_status: null, p_agenda_ref: null });
              n++; continue;
            }
            const salvo = aplicarPedido(ped);
            await nuvemReq.rpc('app_portal_pedido_decidir', { p_id: ped.id, p_status: null, p_agenda_ref: salvo && salvo._id });
            n++; if (salvo && salvo._portalAlerta) novos++;
          } catch (e) {}
        }
        const docs = await nuvemReq.req('portal_documentos?select=id,tipo,ref,status,metodo,assinado_path,assinado_em,evidencias,titulo,primeiro_nome&organization_id=eq.' + encodeURIComponent(org()) +
          '&processado_em=is.null&status=in.(assinado,assinado_govbr)&limit=100');
        for (const d of (Array.isArray(docs) ? docs : [])) {
          try { aplicarAssinatura(d); await nuvemReq.rpc('app_portal_documento_processado', { p_id: d.id }); n++; novos++; } catch (e) {}
        }
        await carregarEspera();
        await enviarRestritos();
        await enviarIdentidade();
        await enviarCadastros();
      } catch (e) { /* migração 0039 ainda não aplicada: fica quieto */ }
      if (novos && !opts.silencioso) { try { toast('📲 ' + novos + ' novidade(s) do portal do paciente — veja na Agenda', 'info'); } catch (e) {} }
      if (n) { pintarAlertas(); try { if (state.currentModule === 'agenda') agenda.render(); } catch (e) {} try { if (state.currentModule === 'trabalho') areaTrabalho.render(); } catch (e) {} }
      return n;
    })();
    try { return await sincronizando; } finally { sincronizando = null; }
  }
  /* ---------------- bloqueio de agendamento → portal ----------------
     Quem tem o agendamento bloqueado no cadastro (Meu paciente → 🔒) não vê
     horário no portal. Sobe só o hash (CPF, ou nome + nascimento, com a
     clínica) — nunca o dado aberto. */
  async function sha256hex(t) {
    const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t));
    return Array.from(new Uint8Array(b)).map(x => x.toString(16).padStart(2, '0')).join('');
  }
  const nomeNorm = n => utils.semAcento(String(n || '')).toLowerCase().replace(/\s+/g, ' ').trim();
  async function hashesRestritos() {
    const o = String(org() || '').toLowerCase();
    const lst = (store.list('pacientes') || []).filter(p => { try { return p && meuPaciente.bloqueios(p).agenda; } catch (e) { return false; } });
    const out = new Set();
    for (const p of lst) {
      const cpf = digitos(p.cpf);
      if (cpf.length === 11) out.add(await sha256hex(o + ':' + cpf));
      const nasc = String(p.nascimento || '').slice(0, 10);
      if (p.nome && /^\d{4}-\d{2}-\d{2}$/.test(nasc)) out.add(await sha256hex(o + ':n:' + nomeNorm(p.nome) + '|' + nasc));
    }
    return Array.from(out).sort();
  }
  /* ---------------- identidade da clínica no portal ----------------
     O mesmo nome e logo das impressões deste ambiente vão para o topo do
     portal deste ambiente. O logo é reduzido aqui (≤ 320×120, WEBP/PNG) para
     caber no limite da nuvem. */
  function reduzirLogo(src) {
    return new Promise(resolve => {
      if (!src || !/^data:image\//.test(src)) { resolve(''); return; }
      const img = new Image();
      img.onload = () => {
        try {
          const k = Math.min(1, 320 / (img.naturalWidth || 1), 120 / (img.naturalHeight || 1));
          const c = document.createElement('canvas');
          c.width = Math.max(1, Math.round((img.naturalWidth || 1) * k)); c.height = Math.max(1, Math.round((img.naturalHeight || 1) * k));
          c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
          let d = c.toDataURL('image/webp', 0.85);
          if (!/^data:image\/webp/.test(d)) d = c.toDataURL('image/png');
          resolve(d.length <= 200000 ? d : '');
        } catch (e) { resolve(''); }
      };
      img.onerror = () => resolve('');
      img.src = src;
    });
  }
  let identidadeEnviada = null;
  async function enviarIdentidade() {
    try {
      let nome = '', bruto = '';
      try { nome = clinicaIdentidade.nome(); } catch (e) {}
      try { bruto = logoUsuario.daClinica(); } catch (e) {}
      const sigBruta = nome + '|' + bruto.length + '|' + bruto.slice(-64);
      if (sigBruta === identidadeEnviada) return false;
      const logo = await reduzirLogo(bruto);
      /* o nome digitado em "Nome que o paciente vê" manda; sem ele, vale o da identidade */
      const nomeEnviar = (cfg && cfg.nome_exibicao) ? null : (nome || null);
      if (cfg && (cfg.logo || '') === logo && (nomeEnviar === null || cfg.nome_exibicao === nomeEnviar)) { identidadeEnviada = sigBruta; return false; }
      await nuvemReq.rpc('app_portal_identidade', { p_org: org(), p_nome: nomeEnviar, p_logo: logo || null });
      identidadeEnviada = sigBruta;
      if (cfg) { cfg.nome_exibicao = cfg.nome_exibicao || nome; cfg.logo = logo; }
      return true;
    } catch (e) { return false; }
  }
  let restritosEnviados = null;
  async function enviarRestritos() {
    try {
      const hs = await hashesRestritos();
      const sig = hs.join(',');
      if (restritosEnviados === null && cfg && Array.isArray(cfg.restritos)) restritosEnviados = cfg.restritos.slice().sort().join(',');
      if (sig === restritosEnviados) return false;
      await nuvemReq.rpc('app_portal_restritos', { p_org: org(), p_hashes: hs });
      restritosEnviados = sig;
      return true;
    } catch (e) { return false; }
  }

  /* ---------------- PACIENTE JÁ CONHECIDO NO PORTAL (0042) ----------------
     Cópia mínima do cadastro (nome, celular, plano, carteirinha), com o CPF só
     em hash, para o portal preencher quem digita CPF + nascimento conhecidos.
     Na primeira vez vão todos; depois, só o que mudou. O controle do que já
     foi fica neste aparelho só em códigos opacos, por clínica. */
  const cpfOk = c => { const d = digitos(c); if (d.length !== 11 || /^(\d)\1{10}$/.test(d)) return false;
    const dv = n => { let t = 0; for (let i = 0; i < n; i++) t += +d[i] * (n + 1 - i); const r = (t * 10) % 11; return r === 10 ? 0 : r; };
    return dv(9) === +d[9] && dv(10) === +d[10]; };
  let enviandoCad = false;
  async function cadastrosParaPortal() {
    const o = String(org() || '').toLowerCase();
    const out = new Map();
    for (const p of (store.listaLeitura ? store.listaLeitura('pacientes') : store.list('pacientes')) || []) {
      if (!p || p._excluido) continue;
      const cpf = digitos(p.cpf), nasc = String(p.nascimento || '').slice(0, 10);
      if (!cpfOk(cpf) || !/^\d{4}-\d{2}-\d{2}$/.test(nasc) || !String(p.nome || '').trim()) continue;
      const plano = String(p.plano || p.convenio || '').trim();
      const ehPlano = !!plano && !/particular/i.test(plano);
      const d = { nome: String(p.nome).trim().slice(0, 120), celular: normCel(p.celular || p.telefone || p.whatsapp).slice(0, 11),
        pagamento: ehPlano ? 'plano' : 'particular', plano: ehPlano ? plano.slice(0, 80) : '', carteirinha: ehPlano ? String(p.carteirinha || '').trim().slice(0, 40) : '' };
      const h = await sha256hex(o + ':' + cpf);
      out.set(h + '|' + nasc, { h, n: nasc, d });
    }
    return out;
  }
  async function enviarCadastros() {
    if (enviandoCad || !disponivel()) return 0;
    enviandoCad = true;
    try {
      const chave = 'medsys.v7.portal_cad:' + String(org() || '').toLowerCase();
      let antes = {}; try { antes = JSON.parse(localStorage.getItem(chave) || '{}') || {}; } catch (e) { antes = {}; }
      const agora = await cadastrosParaPortal();
      /* aqui só ficam códigos opacos (hash do hash + nascimento → hash do conteúdo):
         nenhum dado legível do paciente fica no aparelho */
      const sigs = {}, mudou = [];
      for (const [k, it] of agora) { const ko = await sha256hex('k:' + k); sigs[ko] = (await sha256hex(JSON.stringify(it.d))).slice(0, 24); if (antes[ko] !== sigs[ko]) mudou.push(it); }
      if (!mudou.length) return 0;
      for (let i = 0; i < mudou.length; i += 200) {
        await nuvemReq.rpc('app_portal_cadastros', { p_org: org(), p_upsert: mudou.slice(i, i + 200), p_remover: [] });
      }
      try { localStorage.setItem(chave, JSON.stringify(sigs)); } catch (e) {}
      return mudou.length;
    } catch (e) { return 0; }   /* sem a 0042: tenta de novo no próximo ciclo */
    finally { enviandoCad = false; }
  }

  /* ---------------- lista de espera (lida da nuvem; nada fica no aparelho) ---------------- */
  let espera = [];
  async function carregarEspera() {
    try {
      const l = await nuvemReq.req('portal_pedidos?select=id,protocolo,tipo,paciente,created_at&organization_id=eq.' + encodeURIComponent(org()) + '&status=eq.espera&order=created_at.asc&limit=200');
      espera = (Array.isArray(l) ? l : []).map(p => ({ id: p.id, protocolo: p.protocolo, tipo: p.tipo, em: p.created_at,
        nome: (p.paciente || {}).nome || '', celular: (p.paciente || {}).celular || '', convenio: (p.paciente || {}).pagamento === 'plano' ? ((p.paciente || {}).plano || 'Plano') : 'Particular',
        urgente: !!(p.paciente || {}).cirurgia_proxima_semana,
        /* (18/12) plano: acomodação; e a consulta que ele já tem (quer antecipar) */
        acomodacao: (p.paciente || {}).pagamento === 'plano' ? ((p.paciente || {}).acomodacao || '') : '',
        plano: (p.paciente || {}).pagamento === 'plano',
        antecipar: (p.paciente || {}).antecipar && (p.paciente || {}).antecipar.data ? (p.paciente || {}).antecipar : null }))
        .sort((a, b) => (b.urgente - a.urgente) || String(a.em).localeCompare(String(b.em)));
      pintarBotaoEspera();
      const sig = espera.map(e => e.id).join(',');
      if (sig !== carregarEspera._sig) { carregarEspera._sig = sig; try { if (state.currentModule === 'trabalho') areaTrabalho.render(); } catch (e) {} }
    } catch (e) { /* sem a migração: lista vazia */ }
    return espera;
  }
  const listaEspera = () => espera.slice();
  /* 📋 Lista de espera na própria Agenda: o botão mostra quantos esperam */
  function pintarBotaoEspera() {
    try {
      const b = document.getElementById('ag-espera-btn'); if (!b) return;
      const urg = espera.filter(e => e.urgente).length;
      b.textContent = '📋 Lista de espera (' + espera.length + ')' + (urg ? ' · ' + urg + ' urgente' + (urg > 1 ? 's' : '') : '');
      b.classList.toggle('btn-warning', !!urg);
    } catch (e) {}
  }
  async function abrirEspera() {
    if (disponivel()) { try { await carregarEspera(); } catch (e) {} if (!cfg) { try { await carregarConfig(); } catch (e) {} } }
    const corpo = espera.length ? '<div id="pe-modal">' + htmlEspera() + '</div>'
      : '<p class="at-vazio">Ninguém na lista de espera agora. Quem não acha horário no portal pode entrar nela, e aparece aqui.</p>';
    modal.open('📋 Lista de espera', corpo + '<p style="font-size:.78rem;color:var(--text-mute);margin:10px 0 0">🗓️ = a cirurgia está prevista para a próxima semana (vem primeiro). ➕ Marcar abre um compromisso já com o nome; depois toque em ✔ Já agendei.</p>',
      '<button type="button" class="btn" data-pe-x>Fechar</button>');
    const raiz = document.getElementById('modal') || document;
    const x = raiz.querySelector('[data-pe-x]'); if (x) x.addEventListener('click', () => modal.close());
    const host = raiz.querySelector('#pe-modal'); if (host) ligarEspera(host);
  }
  function htmlEspera() {
    if (!espera.length) return '';
    const tipoRot = k => (TIPOS.find(t => t.k === k) || { rot: k }).rot;
    return '<h3 class="at-tit">📋 Lista de espera (' + espera.length + ')</h3>' + espera.map(e => '<div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;padding:6px 0;border-top:1px solid var(--border)">' +
      '<span style="flex:1;min-width:200px"><b>' + esc(e.nome) + '</b> · ' + esc(tipoRot(e.tipo)) + ' · <b>' + esc(e.convenio) + '</b>' +
      (e.plano ? (e.acomodacao === 'apartamento' ? ' · 🏨 Apartamento' : e.acomodacao === 'enfermaria' ? ' · 🛏️ Enfermaria' : ' · <small style="color:var(--text-mute)">acomodação não informada</small>') : '') +
      (e.antecipar ? ' <span style="background:#e8f1fa;color:#1c64a9;border-radius:6px;padding:1px 6px;font-size:.75rem;font-weight:700">já marcado para ' + esc(utils.formatarData(e.antecipar.data)) + ' às ' + esc(e.antecipar.hora || '') + ' — quer antecipar</span>' : '') +
      (e.urgente ? ' <span style="background:#fff1d6;color:#8a5300;border-radius:6px;padding:1px 6px;font-size:.75rem;font-weight:700">🗓️ cirurgia na próxima semana</span>' : '') +
      ' <small style="color:var(--text-mute)">desde ' + esc(utils.formatarData(String(e.em || '').slice(0, 10))) + '</small></span>' +
      (digitos(e.celular) ? '<button type="button" class="btn btn-xs" data-pe-acao="whats" data-pe-id="' + esc(e.id) + '">💬 WhatsApp</button>' : '') +
      '<button type="button" class="btn btn-xs btn-primary" data-pe-acao="marcar" data-pe-id="' + esc(e.id) + '">➕ Marcar</button>' +
      '<button type="button" class="btn btn-xs btn-success" data-pe-acao="atendida" data-pe-id="' + esc(e.id) + '">✔ Já agendei</button>' +
      '<button type="button" class="btn btn-xs btn-danger" data-pe-acao="remover" data-pe-id="' + esc(e.id) + '">Remover</button></div>').join('');
  }
  let marcandoDaEspera = null;
  async function depoisDeSalvarAgenda(saved, novo) {
    const m = marcandoDaEspera; marcandoDaEspera = null;
    if (!m || !novo || !saved || Date.now() - m.em > 60 * 60e3) return;
    if (typeof meuDia !== 'undefined' && meuDia._norm && meuDia._norm(saved.paciente) !== meuDia._norm(m.nome)) return;
    try { await nuvemReq.rpc('app_portal_pedido_decidir', { p_id: m.esperaId, p_status: 'espera_atendida', p_agenda_ref: saved._id }); espera = espera.filter(x => x.id !== m.esperaId); } catch (e) {}
    if (m.antecipar && m.antecipar.id) {
      try {
        await nuvemReq.rpc('app_portal_pedido_decidir', { p_id: m.antecipar.id, p_status: 'cancelado_clinica', p_agenda_ref: null });
        const velho = (store.list('agenda') || []).find(a => a && a._portal && a._portal.id === m.antecipar.id);
        if (velho) store.save('agenda', Object.assign({}, velho, { status: 'cancelado', _portal: Object.assign({}, velho._portal, { status: 'cancelado_clinica' }),
          observacoes: [velho.observacoes, 'Antecipada pela lista de espera para ' + utils.formatarData(saved.data) + ' às ' + (saved.hora || '')].filter(Boolean).join('\n') }));
        toast('🔁 Consulta de ' + utils.formatarData(m.antecipar.data) + ' às ' + (m.antecipar.hora || '') + ' desmarcada — o horário ficou livre no portal', 'success');
        try { if (state.currentModule === 'agenda') agenda.render(); } catch (e) {}
      } catch (e) { toast('A nova data foi salva, mas não consegui desmarcar a anterior: ' + e.message + '. Desmarque-a na Agenda.', 'warn'); }
    }
    pintarAlertas(); pintarBotaoEspera();
  }
  async function decidirEspera(id, status) {
    const e = espera.find(x => x.id === id); if (!e) return;
    if (status === 'cancelado_clinica' && !window.confirm('Remover ' + e.nome + ' da lista de espera?')) return;
    try {
      await nuvemReq.rpc('app_portal_pedido_decidir', { p_id: id, p_status: status, p_agenda_ref: null });
      espera = espera.filter(x => x.id !== id);
      toast(status === 'espera_atendida' ? '✔ Saiu da lista de espera (agendado)' : 'Removido da lista de espera', 'success');
      pintarAlertas(); pintarBotaoEspera(); try { if (state.currentModule === 'conectado') pacienteConectado.render(); } catch (err) {}
      try { const h = document.getElementById('pe-modal'); if (h) h.innerHTML = htmlEspera() || '<p class="at-vazio">Lista de espera vazia.</p>'; } catch (err) {}
    } catch (err) { toast('Não consegui registrar: ' + err.message, 'error'); }
  }
  /* MENSAGEM DE VAGA (lista de espera → WhatsApp): o nome da clínica, os
     próximos horários livres da agenda online e o link do portal para o
     paciente garantir sozinho. Só dados de agenda — nada clínico. */
  function nomeDaClinica() {
    let n = (cfg && cfg.nome_exibicao) || '';
    if (!n) { try { n = clinicaIdentidade.nome() || ''; } catch (e) {} }
    return String(n || '').trim();
  }
  function proximosLivres(max) {
    if (!cfg) return [];
    const hoje = new Date(), fim = new Date(hoje.getTime() + Math.min(30, Number(cfg.janela_dias) || 30) * 864e5);
    let l = [];
    try { l = slotsPeriodo(isoLocal(hoje), isoLocal(fim)).filter(x => x.estado === 'livre'); } catch (e) { l = []; }
    /* no máximo um horário por dia: dá opções em dias diferentes */
    const out = [], dias = new Set();
    for (const x of l) { if (dias.has(x.data)) continue; dias.add(x.data); out.push(x); if (out.length >= max) break; }
    return out;
  }
  function msgVaga(e) {
    const nome = String((e && e.nome) || '').trim().split(/\s+/)[0] || '';
    const tipo = ((TIPOS.find(t => t.k === (e && e.tipo)) || {}).rot || 'consulta').toLowerCase();
    const livres = proximosLivres(3);
    const dia = iso => { const d = new Date(iso + 'T12:00:00'); return DIAS[d.getDay()] + ' ' + iso.slice(8, 10) + '/' + iso.slice(5, 7); };
    const horarios = livres.length ? '\nHorários disponíveis:\n' + livres.map(x => '• ' + dia(x.data) + ' às ' + x.hora + (x.local ? ' — ' + x.local : '')).join('\n') : '';
    /* o texto padrão pode ser trocado em Paciente conectado → ✏️ Textos */
    const modelo = String(textos().msg_vaga || '').trim() || TEXTOS_PADRAO.msg_vaga;
    const campos = { nome, clinica: nomeDaClinica() || 'clínica', tipo, horarios, link: link() };
    let m = modelo.replace(/\{(nome|clinica|tipo|horarios|link)\}/g, (_, k) => campos[k]);
    if (!nome) m = m.replace(/^Olá, !/, 'Olá!');
    return m.replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim();
  }
  function ligarEspera(host) {
    if (!host || host._peLigado) return;
    host._peLigado = true;
    host.addEventListener('click', ev => {
      const b = ev.target.closest('[data-pe-acao]'); if (!b) return;
      const id = b.dataset.peId, a = b.dataset.peAcao, e = espera.find(x => x.id === id);
      if (a === 'whats' && e) { if (!celValido(e.celular)) { toast(AVISO_CEL, 'warn'); return; } window.open(waLink(e.celular, msgVaga(e)), '_blank', 'noopener'); }
      else if (a === 'marcar' && e) {
        try { modal.close(); } catch (err) {}
        try {
          ui.navegar('agenda'); agenda.editar(null);
          const f = document.getElementById(agenda.formId);
          const put = (n, v) => { const el = f && f.querySelector('[name="' + n + '"]'); if (el && v) el.value = v; };
          put('paciente', e.nome); put('convenio', e.convenio); put('tipo', 'Consulta');
          if (e.tipo && f && f.querySelector('[name="modalidade"]')) { put('modalidade', (TIPOS.find(t => t.k === e.tipo) || {}).modalidade || ''); try { agenda._mostrarModalidade(); } catch (err) {} }
          put('observacoes', 'Veio da lista de espera do portal' + (e.urgente ? ' (cirurgia na próxima semana)' : '') +
            (e.antecipar ? ' · antecipa a consulta de ' + utils.formatarData(e.antecipar.data) + ' às ' + (e.antecipar.hora || '') : '') + (e.celular ? ' · cel. ' + e.celular : ''));
          /* ao SALVAR o compromisso novo: sai da espera e, se antecipou, a
             consulta anterior é desmarcada e o horário liberado no portal */
          marcandoDaEspera = { esperaId: e.id, antecipar: e.antecipar || null, nome: e.nome, em: Date.now() };
          if (e.antecipar) toast('Ao salvar a nova data, a consulta de ' + utils.formatarData(e.antecipar.data) + ' às ' + (e.antecipar.hora || '') + ' é desmarcada e o horário fica livre.', 'info');
        } catch (err) {}
      }
      else if (a === 'atendida') decidirEspera(id, 'espera_atendida');
      else if (a === 'remover') decidirEspera(id, 'cancelado_clinica');
    });
  }
  /* TCLE NO PORTAL — o que foi enviado e o que já voltou assinado.
     Termo finalizado não se reescreve, então o envio fica também num mapa
     deste aparelho (só ids, nenhum dado do paciente). */
  const ENV_KEY = () => 'medsys.v7.tcle_portal:' + String(org() || '').toLowerCase();
  function enviados() { try { const x = JSON.parse(localStorage.getItem(ENV_KEY()) || '{}'); return x && typeof x === 'object' ? x : {}; } catch (e) { return {}; } }
  function marcarEnviado(id, info) {
    if (!id) return;
    try { const m = enviados(); const ant = m[id] || {};
      m[id] = Object.assign({}, ant, { docId: info.docId, status: info.status, em: info.enviadoEm || info.em || ant.em || new Date().toISOString(), path: info.path || ant.path || '',
        enviadoEm: info.enviadoEm || ant.enviadoEm || ant.em || '', assinadoEm: info.assinadoEm || ant.assinadoEm || '', assinante: info.assinante || ant.assinante || null, codigo: info.codigo || ant.codigo || '' });
      const ks = Object.keys(m); if (ks.length > 500) ks.sort((x, y) => String(m[x].em).localeCompare(String(m[y].em))).slice(0, ks.length - 500).forEach(k => delete m[k]);
      localStorage.setItem(ENV_KEY(), JSON.stringify(m)); } catch (e) {}
  }
  /* '' (não enviado) · 'aguardando' · 'assinado' */
  function statusTcle(t) {
    if (!t) return '';
    const p = t._portal || {}, m = enviados()[t._id] || {};
    if (/^assinado/.test(String(p.status || '')) || /^assinado/.test(String(m.status || '')) || (t._adendos || []).some(a => a && a.motivo === 'assinatura_portal')) return 'assinado';
    if (p.status === 'pendente' || m.status === 'pendente') return 'aguardando';
    return '';
  }
  const ROT_TCLE = { aguardando: '📲 TCLE aguardando a assinatura do paciente no portal', assinado: '✅ TCLE assinado pelo paciente no portal' };
  /* SITUAÇÃO DO TCLE (18/12) — o que se sabe do termo, num lugar só:
     💾 gravado (quando, quantas vezes) · 📲 enviado ao portal · ✅ assinado
     (portal ou na tela, por quem, código, PDF guardado). A linha do tempo
     mora no próprio registro (_tcleHist, sincronizada com a nuvem); termos
     antigos completam pelo envio/adendo já gravados. */
  function situacaoTcle(t) {
    if (!t) return null;
    const i = infoTcle(t) || {};
    const hist = Array.isArray(t._tcleHist) ? t._tcleHist.filter(h => h && h.ev) : [];
    const grav = hist.filter(h => h.ev === 'gravado'), env = hist.filter(h => h.ev === 'enviado');
    const assTela = hist.slice().reverse().find(h => h.ev === 'assinado' && h.metodo === 'tela');
    const naTela = i.status !== 'assinado' && !!t._finalizado && (!!String(t.sig_paciente_dataurl || '').trim() || !!assTela);
    const estado = i.status === 'assinado' || naTela ? 'assinado' : i.status === 'aguardando' ? 'aguardando' : t._finalizado ? 'finalizado' : 'gravado';
    return { estado, metodo: i.status === 'assinado' ? 'portal' : naTela ? 'tela' : '',
      gravadoEm: (grav.length ? grav[grav.length - 1].em : '') || t._updatedAt || t._createdAt || '', vezes: grav.length,
      enviadoEm: i.enviadoEm || (env.length ? env[env.length - 1].em : ''), envios: env.length,
      assinadoEm: i.assinadoEm || (assTela && assTela.em) || (naTela ? (t._finalizadoEm || t._updatedAt || '') : ''),
      assinante: i.assinante || null, codigo: i.codigo || '', path: i.path || '' };
  }
  const SELO_TCLE = {
    gravado: { curto: '💾 TCLE gravado', cor: '#2d4a6b', fundo: '#e8eef6' },
    aguardando: { curto: '⏳ TCLE aguardando assinatura', cor: '#8a5a00', fundo: '#fff4d6' },
    assinado: { curto: '✅ TCLE assinado', cor: '#1e7a3c', fundo: '#e6f6ea' },
    finalizado: { curto: '✅ TCLE finalizado', cor: '#1e7a3c', fundo: '#e6f6ea' }
  };
  function seloTcle(t) {
    const s = situacaoTcle(t); if (!s) return null;
    return Object.assign({ estado: s.estado }, SELO_TCLE[s.estado]);
  }
  function seloTcleHTML(t, curto) {
    const s = seloTcle(t); if (!s) return '';
    return '<span class="tcle-selo" style="display:inline-block;font-size:.7rem;font-weight:600;border-radius:999px;padding:2px 8px;background:' + s.fundo + ';color:' + s.cor + '">' +
      esc(curto ? s.curto.replace(' TCLE', '') : s.curto) + '</span>';
  }
  /* o TCLE ligado a uma pré (pelo vínculo gravado) */
  function tcleDaPre(p) {
    const tid = p && p._links && p._links.termo_id;
    return tid ? store.getById('termo', tid) : null;
  }
  function pintarStatusTermo() {
    try {
      const el = document.getElementById('termo-portal-status'); if (!el) return;
      const f = document.getElementById('form-termo');
      const id = f && ((f.querySelector('[name="_id"]') || {}).value || '');
      const t = id ? store.getById('termo', id) : null;
      const s = t ? situacaoTcle(t) : null;
      if (!s) { el.innerHTML = ''; el.style.cssText = 'display:none'; return; }
      const sel = SELO_TCLE[s.estado];
      const txt = s.estado === 'assinado' ? '✅ TCLE assinado ' + (s.metodo === 'tela' ? 'na tela' : quemAssinou(s.assinante) || 'no portal') + (s.assinadoEm ? ' em ' + quandoBR(s.assinadoEm) : '')
        : s.estado === 'aguardando' ? ROT_TCLE.aguardando + (s.enviadoEm ? ' (enviado em ' + quandoBR(s.enviadoEm) + ')' : '')
        : s.estado === 'finalizado' ? sel.curto : '💾 TCLE gravado' + (s.gravadoEm ? ' em ' + quandoBR(s.gravadoEm) : '');
      el.innerHTML = esc(txt) + (s.estado === 'assinado' ? ' <button type="button" class="btn btn-xs" data-tcle-id="' + esc(t._id) + '" onclick="portalPaciente.verAssinado(this.getAttribute(\'data-tcle-id\'))">👁️ Ver assinado</button>' : '');
      el.style.cssText = 'display:inline-block;align-self:center;font-size:.8rem;font-weight:600;border-radius:999px;padding:4px 10px;background:' + sel.fundo + ';color:' + sel.cor;
    } catch (e) {}
  }
  /* o TCLE mais recente do paciente (pelo nome, sem acento) e a situação dele */
  function tcleDoPaciente(nome) {
    const n = utils.semAcento(String(nome || '')).toLowerCase().replace(/\s+/g, ' ').trim();
    if (!n) return null;
    const l = (store.list('termo') || []).filter(t => t && utils.semAcento(String(t.nome || '')).toLowerCase().replace(/\s+/g, ' ').trim() === n)
      .sort((x, y) => String(y._updatedAt || y._createdAt || '').localeCompare(String(x._updatedAt || x._createdAt || '')));
    if (!l.length) return null;
    return { termo: l[0], status: statusTcle(l[0]) };
  }
  function msgTcle(nome) {
    const modelo = String(textos().msg_tcle || '').trim() || TEXTOS_PADRAO.msg_tcle;
    const campos = { nome: String(nome || '').trim().split(/\s+/)[0] || '', clinica: nomeDaClinica() || 'clínica', link: link() };
    let m = modelo.replace(/\{(nome|clinica|link)\}/g, (_, k) => campos[k]);
    if (!campos.nome) m = m.replace(/^Olá, !/, 'Olá!');
    return m.replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim();
  }
  /* depois de enviar: a mensagem pronta para o paciente (um toque abre o WhatsApp) */
  function avisarPaciente(termoId, ide, depois) {
    const t = store.getById('termo', termoId);
    const nome = (ide && ide.nome) || (t && t.nome) || '';
    const cel = (ide && ide.celular) || '';
    const resp = (ide && ide.responsavel) || responsavelDoTermo(t);
    const txt = msgTcle(resp ? resp.nome : nome);
    modal.open('📲 TCLE enviado ao portal', '<p style="font-size:.9rem;margin:0 0 8px">O termo de <b>' + esc(nome) + '</b> já está no portal. Avise ' +
      (resp ? 'o responsável, <b>' + esc(resp.nome) + '</b>' + (resp.vinculo ? ' (' + esc(resp.vinculo) + ')' : '') : 'o paciente') + ':</p>' +
      (ide && ide.cpfDoResponsavel ? '<p style="font-size:.8rem;margin:0 0 6px;color:#8a5a00">Para abrir o portal: CPF do responsável + data de nascimento do paciente.</p>' : '') +
      '<textarea id="tcle-msg" rows="7" style="width:100%">' + esc(txt) + '</textarea>' +
      (cel ? '' : '<p style="font-size:.8rem;color:var(--text-mute);margin:6px 0 0">Sem celular no cadastro: copie a mensagem e envie pelo seu WhatsApp.</p>'),
      (cel ? '<button type="button" class="btn btn-success" data-tcle-op="wa">💬 Enviar pelo WhatsApp</button>' : '') +
      '<button type="button" class="btn" data-tcle-op="copiar">📋 Copiar</button><button type="button" class="btn" data-tcle-op="fechar">Fechar</button>');
    const foot = document.getElementById('modal-footer');
    if (foot) foot.onclick = ev => {
      const b = ev.target.closest('[data-tcle-op]'); if (!b) return;
      const op = b.dataset.tcleOp, msg = ((document.getElementById('tcle-msg') || {}).value || txt);
      if (op === 'wa') window.open(waLink(cel, msg), '_blank', 'noopener');
      if (op === 'copiar') { try { navigator.clipboard.writeText(msg); toast('Mensagem copiada', 'success'); } catch (e) {} return; }
      modal.close();
      if (typeof depois === 'function') { try { depois(); } catch (e) {} }
    };
  }
  /* AO SALVAR O TCLE: oferecer o envio ao portal (um toque).
     Só quando há nuvem, o termo tem paciente e ainda não está no portal (ou
     está, mas agora foi finalizado — vai a versão final). */
  function deveOferecerTcle(t, finalizando) {
    if (!t || !t._id || !String(t.nome || '').trim() || !disponivel()) return false;
    const s = statusTcle(t);
    if (s === 'assinado') return false;
    if (s === 'aguardando') return !!finalizando;
    const ide = identidade('termo', t, true);
    return ide.cpf.length === 11 && /^\d{4}-\d{2}-\d{2}$/.test(ide.nascimento);
  }
  /* ao finalizar, o formulário do termo é limpo; para montar o PDF (e a
     impressão que vem depois) o termo volta a ele, e sai ao fechar */
  function noFormulario(id) {
    const f = document.getElementById('form-termo');
    const atual = f && ((f.querySelector('[name="_id"]') || {}).value || '');
    if (!id || atual === id) return false;
    const rec = store.getById('termo', id); if (!rec) return false;
    termo.carregar(rec); return true;
  }
  async function oferecerTcle(t, finalizando, depois) {
    const reenvio = statusTcle(t) === 'aguardando';
    const recarregou = noFormulario(t._id);
    const fim = () => {
      if (typeof depois === 'function') {
        if (recarregou) printPreview._zerarAoFechar = (printPreview._zerarAoFechar || []).concat('termo');
        try { depois(); } catch (e) {}
      } else if (recarregou) { try { termo._zerar(); } catch (e) {} }
    };
    if (!window.confirm(reenvio ? 'Enviar a versão FINAL deste termo ao portal? A versão anterior, ainda não assinada, é substituída.'
      : 'Enviar agora este TCLE para ' + (String(t.nome || '').split(' ')[0] || 'o paciente') + ' assinar no portal?\n\nO paciente abre com CPF + data de nascimento.')) {
      fim();
      return null;
    }
    return enviarTermoParaAssinatura({ jaConfirmado: true, depois: fim });
  }
  /* tudo o que se sabe do TCLE no portal: envio, assinatura, quem assinou */
  function infoTcle(t) {
    const st = statusTcle(t); if (!st) return null;
    const p = t._portal || {}, m = enviados()[t._id] || {};
    const ad = (t._adendos || []).slice().reverse().find(a => a && a.motivo === 'assinatura_portal') || {};
    return { status: st, enviadoEm: p.enviadoEm || m.enviadoEm || (st === 'aguardando' ? m.em : '') || '',
      assinadoEm: st === 'assinado' ? (p.assinadoEm || ad._portalEm || m.assinadoEm || (p.status !== 'pendente' ? p.em : '') || '') : '',
      assinante: p.assinante || ad._portalAssinante || m.assinante || null, codigo: p.codigo || ad._portalCodigo || m.codigo || '',
      path: p.path || ad._portalPath || m.path || '' };
  }
  const quandoBR = iso => { const d = Date.parse(iso || ''); return d ? new Date(d).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : ''; };
  function quemAssinou(a) {
    if (!a || !a.nome) return '';
    if (a.papel === 'paciente') return 'pelo paciente';
    if (a.papel === 'govbr') return 'pelo gov.br';
    return 'por ' + a.nome + (a.vinculo ? ' (' + a.vinculo + ')' : a.papel === 'responsavel' ? ' (responsável legal)' : '');
  }
  /* LINHA DO TEMPO do termo, numa linha: gravado → enviado → assinado, e os
     botões para ver / baixar o termo assinado. Prontuário, Meu paciente,
     seção TCLE da pré. */
  function htmlTcleLinha(t, opts) {
    const s = t && situacaoTcle(t); if (!s) return '';
    const partes = [];
    if (s.gravadoEm) partes.push('💾 Gravado em ' + quandoBR(s.gravadoEm) + (s.vezes > 1 ? ' (' + s.vezes + ' gravações)' : ''));
    if (s.enviadoEm) partes.push('📲 Enviado ao portal em ' + quandoBR(s.enviadoEm) + (s.envios > 1 ? ' (' + s.envios + ' envios)' : ''));
    if (s.estado === 'assinado') partes.push('✍️ Assinado ' + (s.metodo === 'tela' ? 'na tela' : (quemAssinou(s.assinante) || 'no portal')) + (s.assinadoEm ? ' em ' + quandoBR(s.assinadoEm) : '') + (s.codigo ? ' · código ' + s.codigo : ''));
    else if (s.estado === 'aguardando') partes.push('⏳ assinatura pendente no portal');
    else if (s.estado === 'gravado') partes.push('✍️ ainda sem a assinatura do paciente');
    const sel = SELO_TCLE[s.estado];
    const idA = esc(t._id);
    return '<div class="tcle-linha" style="font-size:.76rem;margin-top:3px;color:' + sel.cor + '">' + seloTcleHTML(t) + ' ' + esc(partes.join(' · ')) +
      (s.estado === 'assinado' ? ' <button type="button" class="btn btn-xs" data-tcle-id="' + idA + '" onclick="event.stopPropagation(); portalPaciente.verAssinado(this.getAttribute(\'data-tcle-id\'))">👁️ Ver assinado</button>' : '') +
      (s.estado === 'assinado' && s.path ? ' <button type="button" class="btn btn-xs" data-tcle-id="' + idA + '" onclick="event.stopPropagation(); portalPaciente.baixarTermoAssinado(this.getAttribute(\'data-tcle-id\'))">⬇️ Baixar</button>' : '') + '</div>';
  }
  /* 👁️ VER ASSINADO: o PDF assinado no portal abre numa janela dentro do
     sistema (sem baixar), com imprimir / baixar / compartilhar. Assinado na
     tela: o próprio registro fechado, na pré-visualização. */
  async function verAssinado(id) {
    const t = store.getById('termo', id); if (!t) { toast('Termo não encontrado.', 'warn'); return; }
    const s = situacaoTcle(t);
    if (!s.path) {
      if (s.estado === 'assinado' || t._finalizado) { try { historico.visualizarItem('termo', id); } catch (e) {} return; }
      toast('Este TCLE ainda não foi assinado pelo paciente.', 'info'); return;
    }
    toast('Abrindo o termo assinado…');
    let u;
    try { u = await urlArquivo(s.path); } catch (e) { toast('Não consegui abrir o termo assinado: ' + e.message, 'error'); return; }
    const nome = 'TCLE_assinado_' + utils.semAcento(String(t.nome || 'paciente')).replace(/[^\w]+/g, '_') + '.pdf';
    const podeComp = typeof navigator !== 'undefined' && typeof navigator.share === 'function';
    modal.open('✅ TCLE assinado — ' + esc(t.nome || ''),
      '<div style="font-size:.8rem;margin:0 0 6px">' + htmlTcleLinha(t).replace(/<button[\s\S]*?<\/button>/g, '') + '</div>' +
      '<iframe id="tcle-pdf-view" src="' + esc(u.url) + '" title="TCLE assinado" style="width:100%;height:70vh;border:1px solid var(--border);border-radius:6px;background:#fff"></iframe>',
      '<button type="button" class="btn" data-tv="abrir">↗️ Abrir em nova aba</button><button type="button" class="btn" data-tv="imprimir">🖨️ Imprimir</button>' +
      '<button type="button" class="btn" data-tv="baixar">⬇️ Baixar</button>' + (podeComp ? '<button type="button" class="btn" data-tv="compartilhar">📤 Compartilhar</button>' : '') +
      '<button type="button" class="btn" data-tv="fechar">Fechar</button>');
    setTimeout(() => { try { URL.revokeObjectURL(u.url); } catch (e) {} }, 15 * 60e3);
    const foot = document.getElementById('modal-footer');
    if (foot) foot.onclick = async ev => {
      const b = ev.target.closest('[data-tv]'); if (!b) return;
      const op = b.dataset.tv;
      if (op === 'abrir') { const w = window.open(u.url, '_blank'); if (!w) toast('Permita pop-ups para abrir o PDF', 'warn'); }
      else if (op === 'imprimir') { try { document.getElementById('tcle-pdf-view').contentWindow.print(); } catch (e) { window.open(u.url, '_blank'); } }
      else if (op === 'baixar') { const a = document.createElement('a'); a.href = u.url; a.download = nome; document.body.appendChild(a); a.click(); setTimeout(() => a.remove(), 1000); }
      else if (op === 'compartilhar') {
        try { const bl = await (await fetch(u.url)).blob(); await navigator.share({ files: [new File([bl], nome, { type: 'application/pdf' })], title: 'TCLE assinado' }); }
        catch (e) { if (!e || e.name !== 'AbortError') toast('Não consegui compartilhar: ' + ((e && e.message) || ''), 'warn'); }
      }
      else if (op === 'fechar') modal.close();
    };
  }
  /* Paciente conectado → 📲 TCLE no portal: todos os termos enviados */
  function listaTcle(filtro, busca) {
    const n = x => utils.semAcento(String(x || '')).toLowerCase();
    const q = n(busca).trim();
    return (store.list('termo') || []).map(t => ({ t, i: t && infoTcle(t) })).filter(x => x.i &&
      (filtro === 'pendentes' ? x.i.status === 'aguardando' : filtro === 'assinados' ? x.i.status === 'assinado' : true) &&
      (!q || n(x.t.nome).indexOf(q) >= 0 || n(x.t.procedimento).indexOf(q) >= 0))
      .sort((a, b) => String(b.i.assinadoEm || b.i.enviadoEm || '').localeCompare(String(a.i.assinadoEm || a.i.enviadoEm || '')));
  }
  function htmlTclePortal(filtro, busca) {
    filtro = filtro || 'pendentes';
    const todos = listaTcle('todos', '');
    const conta = f => todos.filter(x => f === 'todos' || (f === 'pendentes' ? x.i.status === 'aguardando' : x.i.status === 'assinado')).length;
    const l = listaTcle(filtro, busca);
    const bt = (f, rot) => '<button type="button" class="btn btn-xs' + (filtro === f ? ' btn-primary' : '') + '" data-tcle-filtro="' + f + '">' + rot + ' (' + conta(f) + ')</button>';
    return '<section class="card no-collapse"><div class="card-body"><h3 class="at-tit">📲 TCLE no portal</h3>' +
      '<div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-bottom:8px">' + bt('pendentes', '⏳ Pendentes') + bt('assinados', '✅ Assinados') + bt('todos', 'Todos') +
      '<input type="search" id="cx-busca" placeholder="Buscar paciente ou procedimento" value="' + esc(busca || '') + '" style="flex:1;min-width:180px"></div>' +
      (l.length ? l.map(({ t, i }) => '<div class="cx-item" data-tcle-item="' + esc(t._id) + '"><span style="flex:1;min-width:220px"><b>' + esc(t.nome || '') + '</b>' +
        (t.procedimento ? ' · ' + esc(t.procedimento) : '') + ' <small style="font-weight:600;color:' + (i.status === 'assinado' ? '#1e7a3c' : '#8a5a00') + '">' +
        (i.status === 'assinado' ? '✅ assinado' : '⏳ pendente') + '</small>' + htmlTcleLinha(t) + '</span>' +
        '<button type="button" class="btn btn-xs" data-tcle-ver="' + esc(t._id) + '">👁 Ver termo</button>' +
        (i.status === 'aguardando' ? '<button type="button" class="btn btn-xs" data-tcle-avisar="' + esc(t._id) + '">💬 Avisar de novo</button>' : '') + '</div>').join('')
        : '<p class="at-vazio">' + (filtro === 'pendentes' ? 'Nenhum termo esperando assinatura.' : 'Nenhum termo encontrado.') + '</p>') +
      '<p style="font-size:.76rem;color:var(--text-mute);margin:8px 0 0">O termo vai ao portal quando você salva ou finaliza o TCLE e confirma o envio. O paciente — ou um terceiro / responsável que se identifica — assina com CPF + data de nascimento do paciente.</p>' +
      '</div></section>';
  }
  function verTermo(id) {
    const t = store.getById('termo', id); if (!t) return;
    try { ui.navegar('termo'); termo.carregar(t); } catch (e) {}
  }
  /* Paciente conectado → Novidades: termos esperando a assinatura */
  function htmlTclePendentes() {
    const l = (store.list('termo') || []).filter(t => t && statusTcle(t) === 'aguardando');
    if (!l.length) return '';
    return '<h3 class="at-tit">📲 TCLE aguardando assinatura (' + l.length + ')</h3>' + l.map(t => '<div class="cx-item"><span><b>' + esc(t.nome || '') + '</b>' +
      (t.procedimento ? ' · ' + esc(t.procedimento) : '') + '</span><button type="button" class="btn btn-xs" data-tcle-avisar="' + esc(t._id) + '">💬 Avisar de novo</button></div>').join('');
  }
  function ligarTclePendentes(host) {
    if (!host || host._tcleLigado) return; host._tcleLigado = true;
    host.addEventListener('click', ev => {
      const v = ev.target.closest('[data-tcle-ver]'); if (v) { verTermo(v.dataset.tcleVer); return; }
      const b = ev.target.closest('[data-tcle-avisar]'); if (!b) return;
      const t = store.getById('termo', b.dataset.tcleAvisar); if (t) avisarPaciente(t._id, identidade('termo', t, true)); });
  }
  function aplicarAssinatura(d) {
    if (d.tipo !== 'tcle' || !d.ref) return;
    const t = store.getById('termo', d.ref);
    if (!t) return;
    const ev = d.evidencias || {};
    const assinante = { nome: String(ev.nome || '').slice(0, 120), papel: ev.papel || (d.metodo === 'govbr' ? 'govbr' : 'paciente'), vinculo: String(ev.vinculo || '').slice(0, 60) };
    const info = { docId: d.id, status: d.status, metodo: d.metodo, em: d.assinado_em, assinadoEm: d.assinado_em, path: d.assinado_path, codigo: ev.codigo || '', assinante };
    marcarEnviado(t._id, info);
    if (t._finalizado) {
      /* finalizado não se reescreve: a assinatura entra como complemento
         (adendo) e o PDF assinado fica guardado no portal */
      try {
        const quando = d.assinado_em ? new Date(d.assinado_em).toLocaleString('pt-BR') : '';
        if (!(t._adendos || []).some(a => a && a._portalDoc === d.id)) {
          const ad = adendos.registrarTexto('termo', t._id, '✍️ Termo assinado pelo paciente no portal' + (quando ? ' em ' + quando : '') +
            (assinante.nome && assinante.papel !== 'paciente' ? ' — assinado por ' + assinante.nome + (assinante.vinculo ? ' (' + assinante.vinculo + ')' : assinante.papel === 'responsavel' ? ' (responsável legal)' : '') : '') +
            (d.metodo === 'govbr' || d.status === 'assinado_govbr' ? ' (assinatura gov.br)' : ' (assinatura eletrônica com selfie)') +
            (info.codigo ? ' · código ' + info.codigo : '') + '. O PDF assinado está guardado no portal.', 'assinatura_portal');
          if (ad) { const l = store.list('termo'); const r = l.find(x => x._id === t._id);
            const a2 = r && (r._adendos || []).find(x => x.id === ad.id); if (a2) { a2._portalDoc = d.id; a2._portalPath = d.assinado_path || ''; a2._portalEm = d.assinado_em || '';
              a2._portalAssinante = assinante; a2._portalCodigo = info.codigo; store.setList('termo', l); } }
        }
      } catch (e) {}
      return;
    }
    const novo = Object.assign({}, t, { _portal: Object.assign({}, t._portal || {}, info), _portalAlerta: 'assinou', _finalizado: true,
      _tcleHist: (Array.isArray(t._tcleHist) ? t._tcleHist : []).concat({ ev: 'assinado', em: d.assinado_em || new Date().toISOString(), metodo: 'portal', codigo: info.codigo, docId: d.id }).slice(-60) });
    store.save('termo', novo);
  }

  /* ---------------- alertas para a secretária ---------------- */
  const VISTOS_KEY = 'medsys.v7.portal_vistos';
  const vistos = () => { try { const x = JSON.parse(localStorage.getItem(VISTOS_KEY) || '[]'); return Array.isArray(x) ? x : []; } catch (e) { return []; } };
  const ROT_ALERTA = { espera: '📋 Entrou na lista de espera', novo: '🆕 Novo agendamento pelo paciente', remarcou: '🔁 Paciente remarcou', desmarcou: '❌ Paciente desmarcou', trocou: '🔁 Paciente trocou a data (nova consulta)', trocou_saiu: '🔁 Paciente trocou a data (esta foi desmarcada)', assinou: '✍️ TCLE assinado pelo paciente' };
  function alertas() {
    const ag = (store.list('agenda') || []).filter(a => a && a._portalAlerta);
    const vs = new Set(vistos());
    const te = (store.list('termo') || []).filter(t => t && t._portalAlerta && !vs.has(t._id));
    return ag.map(a => ({ mod: 'agenda', id: a._id, tipo: a._portalAlerta, nome: a.paciente, quando: a.data ? utils.formatarData(a.data) + ' ' + (a.hora || '') : '', aguardando: a._portal && a._portal.status === 'aguardando', celular: a._portal && a._portal.celular, ref: a._patientRef || '', convenio: a.convenio || '' }))
      .concat(te.map(t => ({ mod: 'termo', id: t._id, tipo: t._portalAlerta, nome: t.nome, quando: '' })))
      .concat(espera.filter(e => !vs.has('espera_' + e.id)).map(e => ({ mod: 'espera', id: 'espera_' + e.id, tipo: 'espera', nome: e.nome,
        quando: e.urgente ? '🗓️ cirurgia prevista para a próxima semana' : '', celular: e.celular })));
  }
  /* "Checar dados" no próprio aviso: abre a conferência do cadastro (a mesma
     da tela de Pacientes), com a carteirinha e os anexos que o paciente
     mandou à vista — sem precisar sair da Agenda para procurar. */
  function temCadastro(a) { return !!(a.ref && store.getById('pacientes', a.ref)); }
  function htmlAlertas() {
    const lst = alertas();
    if (!lst.length) return '';
    lst.forEach(a => { a._env = a.mod === 'agenda' && temCadastro(a); });
    return '<div class="card no-collapse" style="border-left:4px solid var(--primary);margin-bottom:12px"><div class="card-body" style="padding:10px 12px">' +
      '<b>📲 Portal do paciente</b>' + lst.map(a => '<div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;padding:6px 0;border-top:1px solid var(--border);margin-top:6px">' +
        '<span style="flex:1;min-width:200px">' + esc(ROT_ALERTA[a.tipo] || a.tipo) + ': <b>' + esc(a.nome || '') + '</b> ' + esc(a.quando) + (a.aguardando ? ' <small style="color:#b26a00">aguardando aprovação</small>' : '') +
'</span>' +
        (a.aguardando ? '<button type="button" class="btn btn-xs btn-success" data-pp-acao="confirmar" data-pp-id="' + esc(a.id) + '">✔ Confirmar</button><button type="button" class="btn btn-xs btn-danger" data-pp-acao="recusar" data-pp-id="' + esc(a.id) + '">Recusar</button>' : '') +
        (a.celular && a.mod !== 'espera' ? '<button type="button" class="btn btn-xs" data-pp-acao="whats" data-pp-id="' + esc(a.id) + '">💬 WhatsApp</button>' : '') +
        (a.mod === 'termo' ? '<button type="button" class="btn btn-xs" data-pp-acao="baixar" data-pp-id="' + esc(a.id) + '">⬇️ Termo assinado</button>' : '') +
        (a._env ? '<button type="button" class="btn btn-xs" data-pp-acao="checar" data-pp-id="' + esc(a.id) + '" title="Dados e documentos que o paciente enviou: conferir e aplicar ao cadastro">🔎 Checar dados</button>' : '') +
        '<button type="button" class="btn btn-xs" data-pp-acao="ok" data-pp-mod="' + a.mod + '" data-pp-id="' + esc(a.id) + '">OK, visto</button></div>').join('') + '</div></div>';
  }
  function ligarAlertas(host) {
    if (!host || host._ppLigado) return;
    host._ppLigado = true;
    host.addEventListener('click', ev => {
      const b = ev.target.closest('[data-pp-acao]'); if (!b) return;
      const id = b.dataset.ppId, a = b.dataset.ppAcao;
      if (a === 'confirmar') decidir(id, 'confirmado');
      else if (a === 'recusar') decidir(id, 'recusado');
      else if (a === 'whats') whatsapp(id);
      else if (a === 'baixar') baixarTermoAssinado(id);
      else if (a === 'checar') {
        const ag = store.getById('agenda', id);
        const cad = ag && ag._patientRef ? store.getById('pacientes', ag._patientRef) : null;
        if (!cad) { toast('Cadastro do paciente não encontrado', 'warn'); return; }
        try { patientsView.conferirPortal(cad._id); } catch (e) { toast('Não consegui abrir os dados do paciente', 'error'); }
      }
      else if (a === 'ok') visto(b.dataset.ppMod || 'agenda', id);
    });
  }
  function pintarAlertas() {
    const n = alertas().length;
    const nav = document.querySelector('.nav-item[data-module="agenda"]');
    if (nav) {
      let s = nav.querySelector('.pp-badge');
      if (!s) { s = document.createElement('span'); s.className = 'pp-badge'; nav.appendChild(s); }
      s.textContent = n ? String(n) : ''; s.hidden = !n;
    }
    const host = document.getElementById('portal-alertas-agenda');
    if (host) { host.innerHTML = htmlAlertas(); ligarAlertas(host); }
  }
  function visto(mod, id) {
    if (mod === 'espera') {
      try { localStorage.setItem(VISTOS_KEY, JSON.stringify(vistos().concat([id]).slice(-500))); } catch (e) {}
      pintarAlertas(); try { if (state.currentModule === 'trabalho') areaTrabalho.render(); } catch (e) {}
      return;
    }
    const r = store.getById(mod, id); if (!r) return;
    if (mod === 'termo') {
      /* o termo assinado já está finalizado e não se regrava: o "visto" fica
         na lista da clínica (sincronizada com os outros aparelhos) */
      try { localStorage.setItem(VISTOS_KEY, JSON.stringify(vistos().concat([id]).slice(-500))); } catch (e) {}
      pintarAlertas(); try { if (state.currentModule === 'trabalho') areaTrabalho.render(); } catch (e) {}
      return;
    }
    const novo = Object.assign({}, r); delete novo._portalAlerta;
    store.save(mod, novo); pintarAlertas();
    try { if (state.currentModule === 'trabalho') areaTrabalho.render(); } catch (e) {}
  }
  async function decidir(agId, status) {
    const a = store.getById('agenda', agId); if (!a || !a._portal) return;
    if (status === 'recusado' && !window.confirm('Recusar o pedido de ' + (a.paciente || '') + '? O horário volta a ficar livre no portal.')) return;
    try {
      await nuvemReq.rpc('app_portal_pedido_decidir', { p_id: a._portal.id, p_status: status, p_agenda_ref: agId });
      const novo = Object.assign({}, a, { status: status === 'confirmado' ? 'confirmado' : 'cancelado', _portal: Object.assign({}, a._portal, { status }) });
      delete novo._portalAlerta;
      store.save('agenda', novo);
      toast(status === 'confirmado' ? '✔ Agendamento confirmado' : 'Pedido recusado', 'success');
      pintarAlertas(); try { if (state.currentModule === 'agenda') agenda.render(); } catch (e) {}
    } catch (e) { toast('Não consegui registrar: ' + e.message, 'error'); }
  }
  function waLink(celular, texto) {
    let d = normCel(celular); if (d.length === 10 || d.length === 11) d = '55' + d;
    return 'https://wa.me/' + d + '?text=' + encodeURIComponent(texto || '');
  }
  function whatsapp(agId, texto) {
    const a = store.getById('agenda', agId); if (!a) return;
    const cad = (store.list('pacientes') || []).find(p => p && p._id === a._patientRef) || null;
    const cel = celularPara(cad, a._portal && a._portal.celular);
    if (!cel) { toast(digitos((cad && cad.telefone) || (a._portal && a._portal.celular)) ? AVISO_CEL : 'Sem celular no cadastro.', 'warn'); return; }
    const nome = String(a.paciente || '').split(' ')[0];
    const msg = texto || ('Olá, ' + nome + '! Sua consulta está marcada para ' + utils.formatarData(a.data) + ' às ' + a.hora + (a.local ? ', em ' + a.local : '') + '. Qualquer dúvida, estamos à disposição.');
    window.open(waLink(cel, msg), '_blank', 'noopener');
  }

  /* ---------------- documentos e TCLE para o portal ---------------- */
  async function chamarFuncao(op, corpo) {
    if (!(await cloud._garantirToken())) throw new Error(cloud.motivoSemToken());
    const s = cloud.session(), c = cloud.config();
    const r = await fetch(String(c.url || '').replace(/\/$/, '') + '/functions/v1/portal?op=' + op, {
      method: 'POST', headers: Object.assign({}, cloud._headers(false), { Authorization: 'Bearer ' + s.access_token, 'Content-Type': 'application/json' }),
      body: JSON.stringify(Object.assign({ org: org() }, corpo))
    });
    const d = await r.json().catch(() => ({}));
    if (r.status === 404 && !(d && d.erro)) throw new Error('A função "portal" ainda não foi publicada no Supabase.');
    if (!r.ok) throw new Error((d && d.erro) || ('Portal: erro ' + r.status));
    return d;
  }
  function identidade(mod, rec, semPerguntar) {
    const nome = (rec && (rec.nome || (rec.paciente && rec.paciente.nome) || rec.paciente_nome)) || '';
    const lst = store.list('pacientes') || [];
    const ref = rec && (rec._patientRef || (rec.paciente && rec.paciente._patientRef));
    const n = utils.semAcento(String(nome)).toLowerCase().trim();
    const cad = (ref && lst.find(p => p && (p._id === ref || p._patientRef === ref))) || lst.find(p => p && utils.semAcento(String(p.nome || '')).toLowerCase().trim() === n) || {};
    let cpf = digitos((rec && rec.cpf) || cad.cpf);
    let nasc = String((rec && (rec.nascimento || rec.nasc)) || cad.nascimento || '').slice(0, 10);
    /* criança (ou paciente) sem CPF: entra com o CPF do responsável anotado
       no termo + a data de nascimento do paciente */
    const resp = responsavelDoTermo(mod === 'termo' ? rec : null);
    let cpfDoResponsavel = false;
    if (cpf.length !== 11 && resp && resp.cpf.length === 11) { cpf = resp.cpf; cpfDoResponsavel = true; }
    if (semPerguntar) return { nome, cpf, nascimento: nasc, celular: (celValido(cad.telefone || cad.celular || cad.whatsapp) ? normCel(cad.telefone || cad.celular || cad.whatsapp) : ''), responsavel: resp, cpfDoResponsavel };
    if (cpf.length !== 11) { cpf = digitos(window.prompt('CPF do paciente ' + nome + ' (o portal pede CPF + nascimento para abrir o documento; criança sem CPF: o do responsável):', '') || ''); }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(nasc)) {
      const t = window.prompt('Data de nascimento de ' + nome + ' (dd/mm/aaaa):', '') || '';
      const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(t.trim()); nasc = m ? m[3] + '-' + m[2] + '-' + m[1] : '';
    }
    return { nome, cpf, nascimento: nasc, celular: (celValido(cad.telefone || cad.celular || cad.whatsapp) ? normCel(cad.telefone || cad.celular || cad.whatsapp) : ''), responsavel: resp, cpfDoResponsavel };
  }
  /* o responsável legal anotado no termo (quando marcado) */
  function responsavelDoTermo(t) {
    if (!t) return null;
    const marcado = t.tem_responsavel === true || t.tem_responsavel === 'on' || t.tem_responsavel === '1' || t.tem_responsavel === 'true' || t.tem_responsavel === 1;
    const nome = String(t.resp_nome || '').trim();
    if (!marcado || !nome) return null;
    return { nome, vinculo: String(t.resp_vinculo || '').trim(), cpf: digitos(t.resp_documento) };
  }
  /* O TCLE NO PORTAL IGUAL À IMPRESSÃO (18/12): o mesmo PDF do 📤 Compartilhar
     (a folha fotografada página a página, no aparelho). O PDF de texto fica só
     de reserva — se a imagem falhar ou o arquivo passar de 7 MB. */
  async function pdfDaPrevia() {
    const J = (window.jspdf && window.jspdf.jsPDF) || window.jsPDF;
    const ppp = document.getElementById('ppp');
    if (!J || !ppp) throw new Error('Abra a pré-visualização do documento primeiro.');
    /* na linha do paciente: a assinatura vem na página final, pelo portal */
    const pac = ppp.querySelector('.pp-signature-pac');
    let marca = null;
    if (pac) { marca = document.createElement('div'); marca.textContent = 'Assinatura eletrônica no portal (página final)'; pac.appendChild(marca); }
    try {
      let b64 = '';
      try {
        if (typeof printPreview._pdfIgualImpressao === 'function') {
          const doc = await printPreview._pdfIgualImpressao(J, ppp);
          b64 = String(doc.output('datauristring')).split(',')[1] || '';
          if (b64.length * 0.75 > 7 * 1024 * 1024) b64 = '';
        }
      } catch (e) { b64 = ''; }
      if (!b64) b64 = String(printPreview._gerarDocDeTexto(J, ppp).output('datauristring')).split(',')[1];
      return b64;
    } finally { if (marca) marca.remove(); }
  }
  /* da pré-visualização: TCLE vai para assinatura; outro documento, para baixar */
  async function enviarDaPrevia(opcoes = {}) {
    const ctx = printPreview._verCtx || {};
    const mod = ctx.mod, form = ctx.formId && document.getElementById(ctx.formId);
    const id = form && ((form.querySelector('[name="_id"]') || {}).value || '');
    if (!mod || !id) { toast('Salve o documento antes de enviar ao paciente.', 'warn'); return null; }
    /* SÓ O TERMO VAI PARA O PORTAL. Pré, consulta, receita, ficha: nunca —
       nem a impressão conjunta pré + termo (ela levaria a pré junto). */
    if (mod !== 'termo') {
      toast('O portal do paciente recebe só o termo de consentimento. Abra o termo (ou a seção TCLE da pré) e use 📲 Enviar para assinatura no portal.', 'warn');
      return null;
    }
    const rec = store.getById(mod, id);
    if (statusTcle(rec) === 'assinado') { toast('Este termo já foi assinado pelo paciente no portal.', 'info'); return null; }
    const ide = identidade(mod, rec);
    if (ide.cpf.length !== 11 || !ide.nascimento) { toast('Sem CPF e data de nascimento o paciente não consegue abrir o documento no portal.', 'warn'); return null; }
    const tipo = mod === 'termo' ? 'tcle' : 'documento';
    const titulo = tipo === 'tcle' ? 'Termo de consentimento' : (({ pre: 'Avaliação pré-anestésica', documentos: 'Documento', prescricao: 'Receita', consulta: 'Consulta', anestesia: 'Ficha de anestesia', recuperacao: 'Recuperação pós-anestésica' })[mod] || 'Documento');
    if (!opcoes.jaConfirmado && !window.confirm('Enviar este TCLE para o paciente assinar no portal?' +
      '\n\nO PDF vai para o celular do paciente, que o abre com CPF + data de nascimento.')) return null;
    try {
      const corpo = { tipo, titulo, ref: id, nome: ide.nome, cpf: ide.cpf, nascimento: ide.nascimento, pdf: await pdfDaPrevia() };
      if (ide.responsavel) corpo.responsavel = { nome: ide.responsavel.nome, vinculo: ide.responsavel.vinculo };
      const r = await chamarFuncao('staff_documento', corpo);
      const info = { docId: r.id, status: 'pendente', enviadoEm: new Date().toISOString() };
      if (rec && !rec._finalizado) store.save(mod, Object.assign({}, rec, { _portal: info,
        _tcleHist: (Array.isArray(rec._tcleHist) ? rec._tcleHist : []).concat({ ev: 'enviado', em: info.enviadoEm, docId: r.id }).slice(-60) }));
      marcarEnviado(id, info);
      toast('📲 TCLE enviado para assinatura no portal', 'success');
      pintarStatusTermo();
      if (!opcoes.semAviso) avisarPaciente(id, ide, opcoes.depois);
      return r;
    } catch (e) { toast('Não consegui enviar: ' + e.message, 'error'); return null; }
  }
  async function enviarTermoParaAssinatura(opcoes = {}) {
    try {
      const f = document.getElementById('form-termo');
      let id = f && ((f.querySelector('[name="_id"]') || {}).value || '');
      if (!id) { termo.salvar({ _dupOk: true, _semPortal: true }); id = f && ((f.querySelector('[name="_id"]') || {}).value || ''); }
      if (!id) return null;
      /* a pré-visualização segue o módulo da tela: o TCLE pode estar dentro da
         pré, então o módulo é trocado só para montar a folha do termo */
      const antes = state.currentModule;
      state.currentModule = 'termo';
      try { printPreview.abrir(); } finally { state.currentModule = antes; }
      await new Promise(r => setTimeout(r, 400));
      let r;
      try { r = await enviarDaPrevia(Object.assign({}, opcoes, { semAviso: true })); } finally { try { printPreview.fechar(); } catch (e) {} }
      if (r && !opcoes.semAviso) { const t = store.getById('termo', id); avisarPaciente(id, identidade('termo', t, true), opcoes.depois); }
      else if (!r && typeof opcoes.depois === 'function') opcoes.depois();
      return r;
    } catch (e) { toast(e.message, 'error'); return null; }
  }
  /* o anexo como endereço local (blob), para ver a imagem na própria janela */
  async function urlArquivo(path) {
    const r = await chamarFuncao('staff_arquivo', { path });
    const bin = atob(r.base64), u = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    return { url: URL.createObjectURL(new Blob([u], { type: r.tipo || 'application/octet-stream' })), tipo: r.tipo || '' };
  }
  async function baixarArquivo(path, nome) {
    try {
      const r = await chamarFuncao('staff_arquivo', { path });
      const bin = atob(r.base64), u = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
      const url = URL.createObjectURL(new Blob([u], { type: r.tipo || 'application/octet-stream' }));
      const a = document.createElement('a'); a.href = url; a.download = nome || 'arquivo'; document.body.appendChild(a); a.click();
      setTimeout(() => { a.remove(); URL.revokeObjectURL(url); }, 2000);
    } catch (e) { toast('Não consegui baixar: ' + e.message, 'error'); }
  }
  function baixarTermoAssinado(termoId) {
    const t = store.getById('termo', termoId);
    const ad = t && (t._adendos || []).slice().reverse().find(a => a && a._portalPath);
    const path = (t && t._portal && t._portal.path) || (ad && ad._portalPath) || (enviados()[termoId] || {}).path || '';
    if (!t || !path) { toast('Termo assinado ainda não chegou.', 'warn'); return; }
    baixarArquivo(path, 'TCLE_assinado_' + utils.semAcento(String(t.nome || 'paciente')).replace(/[^\w]+/g, '_') + '.pdf');
  }

  /* QR do link geral, para o fim da pré impressa */
  function qrHTML() {
    const l = link();
    if (!l || !window.SoftQR) return '';
    let svg = '';
    try { svg = window.SoftQR.svg(l, { px: 104, ecl: 'M' }); } catch (e) { return ''; }
    return '<div class="pp-qr-portal" style="display:flex;gap:12px;align-items:center;margin-top:14px;padding-top:8px;border-top:1px dashed #b5bcc6;page-break-inside:avoid">' + svg +
      '<div style="font-size:9.5pt;line-height:1.35"><b>Portal do paciente</b><br>Aponte a câmera do celular para o código, entre com o seu <b>CPF</b> e <b>data de nascimento</b> e assine o seu <b>termo de consentimento</b>. ' +
      'Pelo mesmo link você também remarca ou desmarca a consulta.</div></div>';
  }

  function cicloSync() {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      try { if (!document.hidden) await sincronizar({ silencioso: false }); } catch (e) {}
      cicloSync();
    }, 2 * 60e3);
  }
  if (typeof window !== 'undefined') setTimeout(() => { try { pintarAlertas(); sincronizar({ silencioso: true }); } catch (e) {} cicloSync(); }, 15000);

  /* conferência do cadastro vindo do link (tela Pacientes): a gravação fica aqui,
     a apresentação só pede — undefined remove a marca */
  function atualizarCadastro(id, mud) {
    const atual = store.getById('pacientes', id); if (!atual) return false;
    const novo = Object.assign({}, atual, mud);
    Object.keys(mud || {}).forEach(k => { if (mud[k] === undefined) delete novo[k]; });
    store.save('pacientes', novo); return true;
  }
  return { depoisDeSalvarAgenda, normCel, celValido, celularPara, fmtCel, preencherBrancos, infoTcle, situacaoTcle, seloTcle, seloTcleHTML, tcleDaPre, verAssinado, htmlTcleLinha, htmlTclePortal, listaTcle, verTermo, responsavelDoTermo, statusTcle, tcleDoPaciente, msgTcle, avisarPaciente, deveOferecerTcle, oferecerTcle, pintarStatusTermo, htmlTclePendentes, ligarTclePendentes, msgVaga, definirBloqueios, duracaoSlot, periodosBloqueados, enviarCadastros, cadastrosParaPortal, TEXTOS_PADRAO, textos, locais, salvarTextos, abrirEspera, pintarBotaoEspera, gradeOnline, slotsPeriodo, opcoesNaAgenda, abrirGrade, liberarExtra, removerExtra, formExtra, alternarBloqueio, definirBloqueio, acaoHorario, acaoDia, bloqueadoNoPortal, enviarIdentidade, reduzirLogo, hashesRestritos, enviarRestritos, atualizarCadastro, carregarEspera, listaEspera, htmlEspera, ligarEspera, decidirEspera, TIPOS, link, carregarConfig, salvarConfig, editarHorarios, renderAjustes, podeEditar, sincronizar, aplicarPedido, alertas, htmlAlertas, ligarAlertas, pintarAlertas,
    decidir, visto, whatsapp, waLink, urlArquivo, enviarDaPrevia, enviarTermoParaAssinatura, baixarArquivo, baixarTermoAssinado, qrHTML, identidade, cfg: () => cfg, _set: c => { cfg = c; } };
})();
