'use strict';

/* ============================================================================
   MEU PACIENTE — tudo de um paciente num lugar só
   ----------------------------------------------------------------------------
   Escolhe-se o paciente (ou cadastra-se um novo) e a página mostra o que dá
   para fazer com ele — consulta, dor, pré, ficha, SRPA, termo, documentos,
   cadastro, financeiro, histórico, pendências, anexos, agendamentos e
   bloqueio — e, ao lado, a linha do tempo dele.

   É MAIS UM CAMINHO, não um sistema paralelo: cada ícone abre o MÓDULO DE
   VERDADE (o mesmo formulário do menu), levado para dentro desta página.
   Salvar, finalizar, imprimir e retificar são os de sempre. Ao sair para
   outro item do menu, o módulo volta para o lugar dele.
============================================================================ */
const meuPaciente = {
  MOD: 'meupaciente',
  _pac: null,          /* paciente escolhido (registro do cadastro) */
  _embutidos: new Map(), /* mod → { pai, depois } para devolver o módulo */
  _abrindo: '',        /* módulo sendo aberto aqui dentro */
  _abas: [],           /* módulos abertos nesta página */
  _filtroTempo: '',

  ROT: {
    consulta: 'Consulta', dor: 'Dor', pre: 'Pré-anestésica', anestesia: 'Ficha de anestesia',
    recuperacao: 'SRPA', termo: 'Termo (TCLE)', prescricao: 'Receituário', documentos: 'Documentos',
    pacientes: 'Cadastro', financeiro: 'Financeiro', agenda: 'Agenda'
  },
  ACOES: [
    ['consulta', '🩺', 'Consulta'], ['dor', '💢', 'Dor'], ['pre', '📋', 'Pré-anestésica'],
    ['anestesia', '💉', 'Ficha de anestesia'], ['recuperacao', '🏥', 'SRPA'], ['termo', '✍️', 'Termo'],
    ['prescricao', '💊', 'Receituário'], ['documentos', '📄', 'Documentos'], ['cadastro', '🪪', 'Cadastro'],
    ['financeiro', '💰', 'Financeiro'], ['historico', '📚', 'Histórico'], ['pendencias', '⚠️', 'Pendências'],
    ['anexos', '📎', 'Anexos'], ['agenda', '📅', 'Agendamentos'], ['bloqueio', '🔒', 'Bloqueio']
  ],
  /* módulos clínicos que este paciente pode ter */
  CLINICOS: ['consulta', 'pre', 'anestesia', 'recuperacao', 'termo', 'prescricao', 'documentos'],

  _e(s) { return utils.escapeHTML(String(s == null ? '' : s)); },
  /* os objetos dos módulos são globais do script principal, não de window */
  _modulo(mod) {
    try {
      return ({
        pre: typeof pre !== 'undefined' ? pre : null,
        consulta: typeof consulta !== 'undefined' ? consulta : null,
        anestesia: typeof anestesia !== 'undefined' ? anestesia : null,
        recuperacao: typeof recuperacao !== 'undefined' ? recuperacao : null,
        termo: typeof termo !== 'undefined' ? termo : null,
        prescricao: typeof prescricao !== 'undefined' ? prescricao : null,
        documentos: typeof documentos !== 'undefined' ? documentos : null
      })[mod] || null;
    } catch (e) { return null; }
  },
  _host(id) { return document.getElementById(id); },

  /* ===================== escolha do paciente ===================== */
  render() {
    meuPaciente._ligarBusca();
    if (meuPaciente._pac) {
      const atual = store.getById('pacientes', meuPaciente._pac._id);
      if (atual) meuPaciente._pac = atual;
    }
    meuPaciente._pintar();
  },
  _ligarBusca() {
    const inp = meuPaciente._host('mp-busca');
    if (!inp || inp.dataset.ligado) return;
    inp.dataset.ligado = '1';
    inp.addEventListener('input', () => meuPaciente._sugerir(inp.value));
    inp.addEventListener('focus', () => meuPaciente._sugerir(inp.value));
    inp.addEventListener('keydown', ev => {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        const primeiro = document.querySelector('#mp-sugestoes [data-mp-pac]');
        if (primeiro) primeiro.click();
      } else if (ev.key === 'Escape') meuPaciente._fecharSugestoes();
    });
  },
  /* nome (atual ou anterior), nº de cadastro, CPF ou carteirinha */
  buscar(texto) {
    const q = String(texto || '').trim();
    if (!q) return [];
    const dig = q.replace(/\D/g, '');
    const lista = store.list('pacientes') || [];
    const out = [];
    try { const p = pacientes.porRegistro(q); if (p) out.push(p); } catch (e) {}
    lista.forEach(p => {
      if (!p || out.indexOf(p) >= 0) return;
      const nomes = pacientes.todosOsNomes(p);
      const porNome = nomes.some(n => utils.contem(n, q));
      const porDoc = dig.length >= 4 && [p.cpf, p.carteirinha, p.matricula, p.prontuario, p.registro_atendimento]
        .some(v => String(v || '').replace(/\D/g, '').indexOf(dig) >= 0);
      if (porNome || porDoc) out.push(p);
    });
    return out.slice(0, 12);
  },
  _sugerir(texto) {
    const host = meuPaciente._host('mp-sugestoes');
    if (!host) return;
    const q = String(texto || '').trim();
    if (!q) { meuPaciente._fecharSugestoes(); return; }
    const e = meuPaciente._e;
    const achados = meuPaciente.buscar(q);
    host.innerHTML = achados.map(p => '<button type="button" class="mp-sug" data-mp-pac="' + e(p._id) + '" onclick="meuPaciente.escolher(this.getAttribute(\'data-mp-pac\'))">' +
        '<b>' + e(p.nome) + '</b> <small>' + e([pacientes.registroDe(p), p.plano || p.convenio, p.nascimento ? utils.formatarData(p.nascimento) : ''].filter(Boolean).join(' · ')) + '</small></button>').join('') +
      '<button type="button" class="mp-sug mp-sug-novo" data-mp-novo="1" onclick="meuPaciente.cadastrarNovo()">➕ Cadastrar novo paciente' + (q ? ': <b>' + e(q) + '</b>' : '') + '</button>';
    host.style.display = '';
  },
  _fecharSugestoes() { const h = meuPaciente._host('mp-sugestoes'); if (h) { h.style.display = 'none'; h.innerHTML = ''; } },
  escolher(id) {
    const p = store.getById('pacientes', id);
    if (!p) { toast('Paciente não encontrado', 'warn'); return; }
    meuPaciente._devolverTodos();
    meuPaciente._abas = [];
    meuPaciente._pac = p;
    meuPaciente._fecharSugestoes();
    const inp = meuPaciente._host('mp-busca'); if (inp) inp.value = '';
    meuPaciente._pintar();
    meuPaciente.alertar(p);
  },
  trocar() {
    meuPaciente._devolverTodos();
    meuPaciente._pac = null; meuPaciente._abas = [];
    meuPaciente._pintar();
    setTimeout(() => { const inp = meuPaciente._host('mp-busca'); if (inp) inp.focus(); }, 50);
  },
  cadastrarNovo() {
    const nome = ((meuPaciente._host('mp-busca') || {}).value || '').trim();
    meuPaciente._fecharSugestoes();
    meuPaciente._abrirModulo('pacientes', () => {
      pacientes.editar(null, salvo => { if (salvo && salvo._id) setTimeout(() => meuPaciente.escolher(salvo._id), 80); });
      setTimeout(() => {
        const inp = document.querySelector('#' + pacientes.formId + ' [name="nome"]');
        if (inp && nome) { inp.value = nome; inp.dispatchEvent(new Event('input', { bubbles: true })); }
      }, 100);
    });
  },

  /* ===================== página do paciente ===================== */
  _idade(nasc) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(nasc || ''));
    if (!m) return '';
    const h = new Date(), n = new Date(+m[1], +m[2] - 1, +m[3]);
    let a = h.getFullYear() - n.getFullYear();
    if (h.getMonth() < n.getMonth() || (h.getMonth() === n.getMonth() && h.getDate() < n.getDate())) a--;
    return a >= 0 && a < 130 ? a + ' anos' : '';
  },
  _pintar() {
    const escolha = meuPaciente._host('mp-escolha'), pagina = meuPaciente._host('mp-pagina');
    if (!escolha || !pagina) return;
    const p = meuPaciente._pac;
    escolha.style.display = p ? 'none' : '';
    pagina.style.display = p ? '' : 'none';
    if (!p) return;
    const e = meuPaciente._e;
    const ultima = meuPaciente._ultimoClinico();
    const alergias = String(p.alergias || (ultima && (ultima.alergias || ultima.pre_alergias)) || '').trim();
    const comorb = String(p.comorbidades || (ultima && (ultima.comorbidades || ultima.pre_comorbidades)) || '').trim();
    const bl = meuPaciente.bloqueios(p);
    const pend = meuPaciente._pendencias();
    const cab = meuPaciente._host('mp-cabecalho');
    if (cab) {
      cab.innerHTML =
        '<div class="mp-cab-nome">' + e(p.nome) + ' <small>' + e([meuPaciente._idade(p.nascimento), p.sexo].filter(Boolean).join(' · ')) + '</small></div>' +
        '<div class="mp-cab-dados">' + [
          ['Nº de cadastro', pacientes.registroDe(p)], ['Convênio', p.plano || p.convenio], ['Carteirinha', p.carteirinha],
          ['Prontuário', p.prontuario], ['Registro', p.registro_atendimento], ['CPF', p.cpf], ['Telefone', p.telefone]
        ].filter(x => x[1]).map(x => '<span><small>' + e(x[0]) + '</small> ' + e(x[1]) + '</span>').join('') + '</div>' +
        (alergias ? '<div class="mp-cab-alerta">⚠️ <b>Alergias:</b> ' + e(alergias) + '</div>' : '') +
        (comorb ? '<div class="mp-cab-info"><b>Comorbidades:</b> ' + e(comorb) + '</div>' : '') +
        Object.keys(bl).map(k => '<div class="mp-cab-bloqueio">🔒 <b>' + e(meuPaciente.BLOQUEIOS[k]) + '</b> — ' + e(bl[k].motivo || '') + '</div>').join('') +
        (pend.length ? '<div class="mp-cab-info">⚠️ ' + pend.length + ' pendência(s) — veja em <a href="#" onclick="event.preventDefault(); meuPaciente.acao(\'pendencias\')">Pendências</a></div>' : '') +
        '<button type="button" class="btn btn-xs mp-trocar" onclick="meuPaciente.trocar()">↺ Trocar paciente</button>';
    }
    const grade = meuPaciente._host('mp-acoes');
    if (grade) {
      grade.innerHTML = meuPaciente.ACOES.map(([k, ic, rot]) =>
        '<button type="button" class="mp-acao' + (k === 'bloqueio' && Object.keys(bl).length ? ' mp-acao-ativa' : '') + '" data-mp-acao="' + k + '" onclick="meuPaciente.acao(this.getAttribute(\'data-mp-acao\'))">' +
        '<span class="mp-acao-ic">' + ic + '</span><span>' + e(rot) + '</span></button>').join('');
    }
    meuPaciente._pintarAbas();
    meuPaciente.renderTempo();
  },
  _pintarAbas() {
    const host = meuPaciente._host('mp-abas');
    if (!host) return;
    const e = meuPaciente._e;
    host.innerHTML = '<button type="button" class="mp-aba' + (meuPaciente._abaAtiva ? '' : ' ativa') + '" onclick="meuPaciente.voltar()">👤 Paciente</button>' +
      meuPaciente._abas.map(m => '<button type="button" class="mp-aba' + (meuPaciente._abaAtiva === m ? ' ativa' : '') + '" data-mp-aba="' + e(m) + '" onclick="meuPaciente.irAba(this.getAttribute(\'data-mp-aba\'))">' +
        e(meuPaciente.ROT[m] || m) + '</button>').join('');
  },

  /* ===================== documentos do paciente ===================== */
  _nomesN() {
    const p = meuPaciente._pac;
    if (!p) return new Set();
    return new Set(pacientes.todosOsNomes(p).map(n => utils.semAcento(n)).filter(Boolean));
  },
  _nomeDoc(mod, d) {
    if (!d) return '';
    if (mod === 'anestesia') return (d.paciente && typeof d.paciente === 'object' ? d.paciente.nome : '') || d.paciente_nome || '';
    if (mod === 'financeiro' || mod === 'agenda') return d.paciente || '';
    return d.nome || d.paciente_nome || (typeof d.paciente === 'string' ? d.paciente : '') || '';
  },
  ehDoPaciente(mod, d, p) {
    p = p || meuPaciente._pac;
    if (!p || !d) return false;
    const ref = p._patientRef || p._id;
    if (d._patientRef && (d._patientRef === ref || d._patientRef === p._id)) return true;
    try { const k = linker._chavePaciente(p); if (k && d._patientKey && d._patientKey === k) return true; } catch (e) {}
    const n = utils.semAcento(meuPaciente._nomeDoc(mod, d));
    if (!n) return false;
    return pacientes.todosOsNomes(p).some(x => utils.semAcento(x) === n);
  },
  docs(mod) {
    return (store.list(mod) || []).filter(d => d && d._id && meuPaciente.ehDoPaciente(mod, d));
  },
  _data(mod, d) {
    try { return String(historico._dataItem(d) || '').slice(0, 10); } catch (e) {}
    return String(d.data || d.data_proc || d._createdAt || '').slice(0, 10);
  },
  _ultimoClinico() {
    const todos = [];
    ['pre', 'consulta', 'anestesia'].forEach(m => meuPaciente.docs(m).forEach(d => todos.push(d)));
    todos.sort((a, b) => String(b._updatedAt || '').localeCompare(String(a._updatedAt || '')));
    return todos[0] || null;
  },

  /* ===================== linha do tempo ===================== */
  TIPOS_TEMPO: {
    consulta: ['🩺', 'Consulta'], dor: ['💢', 'Dor'], pre: ['📋', 'Pré-anestésica'], anestesia: ['💉', 'Ficha de anestesia'],
    recuperacao: ['🏥', 'SRPA'], termo: ['✍️', 'Termo'], prescricao: ['💊', 'Receituário'], documentos: ['📄', 'Documento'],
    financeiro: ['💰', 'Financeiro'], agenda: ['📅', 'Agendamento']
  },
  eventos() {
    const ev = [];
    meuPaciente.CLINICOS.concat(['financeiro', 'agenda']).forEach(mod => {
      meuPaciente.docs(mod).forEach(d => {
        const tipo = mod === 'consulta' && d.tipo_atendimento === 'consulta_dor' ? 'dor' : mod;
        let det = '';
        if (mod === 'anestesia') det = (d.procedimento && d.procedimento.descricao) || '';
        else if (mod === 'pre') det = d.cirurgia || '';
        else if (mod === 'financeiro') det = [d.procedimento, d.status].filter(Boolean).join(' · ');
        else if (mod === 'agenda') det = [d.hora, d.tipo, d.procedimento, d.status].filter(Boolean).join(' · ');
        else if (mod === 'consulta') det = d.queixa || d.hipotese || '';
        ev.push({ mod, tipo, id: d._id, data: meuPaciente._data(mod, d), det: String(det || '').slice(0, 90),
          estado: mod === 'financeiro' || mod === 'agenda' ? '' : (d._finalizado ? 'finalizado' : 'em aberto'),
          retif: !!(d._adendos && d._adendos.length) || !!d._retificacaoDe });
      });
    });
    ev.sort((a, b) => String(b.data).localeCompare(String(a.data)));
    return ev;
  },
  filtrarTempo(t) { meuPaciente._filtroTempo = t || ''; meuPaciente.renderTempo(); },
  renderTempo() {
    const host = meuPaciente._host('mp-tempo');
    if (!host || !meuPaciente._pac) return;
    const e = meuPaciente._e;
    const todos = meuPaciente.eventos();
    const tipos = Array.from(new Set(todos.map(x => x.tipo)));
    const f = meuPaciente._filtroTempo;
    const lista = f ? todos.filter(x => x.tipo === f) : todos;
    host.innerHTML =
      '<div class="mp-tempo-filtros"><button type="button" class="btn btn-xs' + (f ? '' : ' btn-primary') + '" onclick="meuPaciente.filtrarTempo(\'\')">Tudo (' + todos.length + ')</button>' +
      tipos.map(t => '<button type="button" class="btn btn-xs' + (f === t ? ' btn-primary' : '') + '" data-mp-tipo="' + e(t) + '" onclick="meuPaciente.filtrarTempo(this.getAttribute(\'data-mp-tipo\'))">' +
        e((meuPaciente.TIPOS_TEMPO[t] || ['', t])[0] + ' ' + (meuPaciente.TIPOS_TEMPO[t] || ['', t])[1]) + '</button>').join('') + '</div>' +
      (lista.length ? '<ol class="mp-tempo-lista">' + lista.map(x => {
        const tt = meuPaciente.TIPOS_TEMPO[x.tipo] || ['•', x.tipo];
        return '<li class="mp-tempo-item" data-mp-mod="' + e(x.mod) + '" data-mp-id="' + e(x.id) + '" onclick="meuPaciente.abrirDoc(this.getAttribute(\'data-mp-mod\'), this.getAttribute(\'data-mp-id\'))" title="Abrir">' +
          '<span class="mp-tempo-ic">' + tt[0] + '</span><div><b>' + e(tt[1]) + '</b> <small>' + e(x.data ? utils.formatarData(x.data) : 'sem data') + '</small>' +
          (x.estado ? ' <span class="mp-tempo-estado' + (x.estado === 'em aberto' ? ' aberto' : '') + '">' + e(x.estado) + '</span>' : '') +
          (x.retif ? ' <span class="mp-tempo-estado">retificado</span>' : '') +
          (x.det ? '<div class="mp-tempo-det">' + e(x.det) + '</div>' : '') + '</div></li>';
      }).join('') + '</ol>' : '<p class="mp-vazio">Nada registrado ainda para este paciente.</p>');
  },

  /* ===================== ações (ícones) ===================== */
  acao(k) {
    if (!meuPaciente._pac) return;
    const p = meuPaciente._pac;
    if (k === 'bloqueio') return meuPaciente.abrirBloqueio();
    if (k === 'cadastro') return meuPaciente._abrirModulo('pacientes', () => pacientes.editar(p._id, () => setTimeout(() => meuPaciente.render(), 60)));
    if (k === 'historico') return meuPaciente._painelProprio('📚 Histórico', meuPaciente._htmlHistorico());
    if (k === 'pendencias') return meuPaciente._painelProprio('⚠️ Pendências', meuPaciente._htmlPendencias());
    if (k === 'anexos') return meuPaciente._painelProprio('📎 Anexos', meuPaciente._htmlAnexos());
    if (k === 'financeiro') return meuPaciente._painelProprio('💰 Financeiro', meuPaciente._htmlFinanceiro());
    if (k === 'agenda') return meuPaciente._painelProprio('📅 Agendamentos', meuPaciente._htmlAgenda());
    /* módulo clínico: existe documento em aberto? escolhe; senão, começa novo */
    const mod = k === 'dor' ? 'consulta' : k;
    const docs = meuPaciente.docs(mod).filter(d => k !== 'dor' || d.tipo_atendimento === 'consulta_dor')
      .filter(d => k !== 'consulta' || d.tipo_atendimento !== 'consulta_dor');
    if (!docs.length) return meuPaciente.novoDoc(k);
    const e = meuPaciente._e;
    docs.sort((a, b) => (!b._finalizado - !a._finalizado) || meuPaciente._data(mod, b).localeCompare(meuPaciente._data(mod, a)));
    meuPaciente._painelProprio(meuPaciente.ACOES.find(a => a[0] === k).slice(1).join(' '),
      '<p><button type="button" class="btn btn-primary btn-sm" data-mp-novo-doc="' + e(k) + '" onclick="meuPaciente.novoDoc(this.getAttribute(\'data-mp-novo-doc\'))">➕ Novo</button></p>' +
      '<ul class="mp-lista">' + docs.slice(0, 50).map(d =>
        '<li><span>' + e(utils.formatarData(meuPaciente._data(mod, d)) || 'sem data') + ' · ' + (d._finalizado ? 'finalizado' : '<b>em aberto</b>') + '</span>' +
        '<button type="button" class="btn btn-xs" data-mp-mod="' + e(mod) + '" data-mp-id="' + e(d._id) + '" onclick="meuPaciente.abrirDoc(this.getAttribute(\'data-mp-mod\'), this.getAttribute(\'data-mp-id\'))">' + (d._finalizado ? 'Abrir' : 'Continuar') + '</button></li>').join('') + '</ul>');
  },
  /* novo documento já com o paciente */
  novoDoc(k) {
    const p = meuPaciente._pac;
    if (!p) return;
    const mod = k === 'dor' ? 'consulta' : k;
    if (meuPaciente.bloqueado(p, 'edicao')) { meuPaciente._avisoBloqueio(p, 'edicao'); return; }
    meuPaciente._alertados.add(p._id + '|' + mod);   /* já viu o alerta ao escolher */
    if (state.dirty && state.currentModule === mod && !confirm('Há alterações não salvas em ' + (meuPaciente.ROT[mod] || mod) + '. Descartar e começar um novo?')) return;
    meuPaciente._abrirModulo(mod, () => {
      try {
        if (typeof rascunhos !== 'undefined' && rascunhos.FORMS && rascunhos.FORMS[mod]) rascunhos._zerar(mod);
        else { const alvo = meuPaciente._modulo(mod); if (alvo && typeof alvo._zerar === 'function') alvo._zerar(); else utils.clearForm('form-' + mod); }
      } catch (e) {}
      const f = document.getElementById('form-' + mod);
      if (!f) return;
      const ctx = { patient: p, identityKey: (() => { try { return linker._chavePaciente(p); } catch (e) { return ''; } })(), patientRef: p._patientRef || p._id };
      try { linker.aplicarContextoPaciente(mod, p, ctx); } catch (e) {}
      const campo = ['paciente_nome', 'nome', 'paciente'].map(n => f.querySelector('[name="' + n + '"]')).find(Boolean);
      if (campo) { campo.value = p.nome; campo.dispatchEvent(new Event('input', { bubbles: true })); }
      if (k === 'dor') {
        const t = f.querySelector('[name="tipo_atendimento"]');
        if (t) { t.value = 'consulta_dor'; t.dispatchEvent(new Event('change', { bubbles: true })); }
      }
      setTimeout(() => { try { linker.autoPreencherDadosPaciente(p.nome, mod, ctx); } catch (e) {} }, 80);
      try { markDirty(); } catch (e) {}
    });
  },
  abrirDoc(mod, id) {
    const d = store.getById(mod, id);
    if (!d) { toast('Registro não encontrado neste aparelho', 'warn'); return; }
    if (mod === 'financeiro') return meuPaciente._abrirModulo('financeiro', () => financeiro.editar(id));
    if (mod === 'agenda') return meuPaciente._abrirModulo('agenda', () => agenda.editar(id));
    const alvo = meuPaciente._modulo(mod);
    meuPaciente._abrirModulo(mod, () => {
      try { if (alvo && typeof alvo.carregar === 'function') alvo.carregar(d); } catch (e) { console.error(e); }
    });
  },

  /* ===================== o módulo de verdade, aqui dentro ===================== */
  _abrirModulo(mod, depois) {
    try { if (auth.estaLogado && auth.estaLogado() && !auth.podeAcessar(mod)) { toast('Você não tem permissão para acessar este módulo.', 'warn'); return; } } catch (e) {}
    const el = document.getElementById('module-' + mod);
    const painel = meuPaciente._host('mp-painel');
    if (!el || !painel) return;
    if (!meuPaciente._embutidos.has(mod)) meuPaciente._embutidos.set(mod, { pai: el.parentNode, depois: el.nextSibling });
    painel.querySelectorAll(':scope > .mp-proprio').forEach(x => x.remove());
    Array.from(painel.children).forEach(c => { if (c !== el) c.classList.remove('mp-visivel'); });
    painel.appendChild(el);
    el.classList.add('mp-visivel');
    meuPaciente._abrindo = mod;
    try { ui.navegar(mod); } finally { meuPaciente._abrindo = ''; }
    if (meuPaciente._abas.indexOf(mod) < 0) meuPaciente._abas.push(mod);
    meuPaciente._abaAtiva = mod;
    meuPaciente._mostrarPainel(true);
    meuPaciente._pintarAbas();
    if (typeof depois === 'function') setTimeout(() => { try { depois(); } catch (e) { console.error(e); } }, 60);
  },
  irAba(mod) {
    if (mod === 'pacientes' || meuPaciente._embutidos.has(mod)) meuPaciente._abrirModulo(mod);
  },
  _painelProprio(titulo, html) {
    const painel = meuPaciente._host('mp-painel');
    if (!painel) return;
    Array.from(painel.children).forEach(c => c.classList.remove('mp-visivel'));
    painel.querySelectorAll(':scope > .mp-proprio').forEach(x => x.remove());
    const box = document.createElement('section');
    box.className = 'card no-collapse mp-proprio mp-visivel';
    box.innerHTML = '<div class="card-header"><div class="card-title-wrap"><h2>' + meuPaciente._e(titulo) + '</h2></div></div><div class="card-body">' + html + '</div>';
    painel.appendChild(box);
    meuPaciente._abaAtiva = '';
    meuPaciente._mostrarPainel(true);
    meuPaciente._pintarAbas();
    try { box.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (e) {}
  },
  _mostrarPainel(sim) {
    const ac = meuPaciente._host('mp-acoes');
    const painel = meuPaciente._host('mp-painel');
    if (ac) ac.style.display = sim && meuPaciente._abaAtiva ? 'none' : '';
    if (painel) painel.style.display = sim ? '' : 'none';
  },
  /* volta à grade do paciente: o módulo continua aberto na aba dele */
  voltar() {
    meuPaciente._abaAtiva = '';
    const painel = meuPaciente._host('mp-painel');
    if (painel) Array.from(painel.children).forEach(c => c.classList.remove('mp-visivel'));
    meuPaciente._mostrarPainel(false);
    if (state.currentModule !== meuPaciente.MOD) {
      meuPaciente._abrindo = meuPaciente.MOD;
      try { ui.navegar(meuPaciente.MOD); } finally { meuPaciente._abrindo = ''; }
    }
    meuPaciente.render();
  },
  /* chamado por ui.navegar ANTES de trocar de módulo */
  _aoNavegar(mod) {
    if (meuPaciente._abrindo) return;
    if (mod === meuPaciente.MOD) return;
    meuPaciente._devolverTodos();
  },
  /* chamado por ui.navegar DEPOIS de mostrar o módulo */
  _depoisDeNavegar(mod) {
    if (!meuPaciente._abrindo || meuPaciente._abrindo === meuPaciente.MOD) return;
    const pag = document.getElementById('module-' + meuPaciente.MOD);
    if (pag) pag.classList.add('active');
    document.querySelectorAll('.nav-item').forEach(n => n.classList.toggle('active', n.dataset.module === meuPaciente.MOD));
    /* o título do topo é escrito por navegar() logo depois deste gancho */
    setTimeout(() => {
      const bc = document.getElementById('breadcrumb-current');
      if (bc && document.getElementById('module-' + mod) && document.getElementById('module-' + mod).closest('#mp-painel')) bc.textContent = 'Meu paciente › ' + (meuPaciente.ROT[mod] || mod);
    }, 0);
  },
  _devolverTodos() {
    meuPaciente._embutidos.forEach((orig, mod) => {
      const el = document.getElementById('module-' + mod);
      if (!el || !orig.pai) return;
      el.classList.remove('mp-visivel');
      try {
        if (orig.depois && orig.depois.parentNode === orig.pai) orig.pai.insertBefore(el, orig.depois);
        else orig.pai.appendChild(el);
      } catch (e) {}
    });
    meuPaciente._embutidos.clear();
    meuPaciente._abas = [];
    meuPaciente._abaAtiva = '';
    const painel = meuPaciente._host('mp-painel');
    if (painel) painel.querySelectorAll(':scope > .mp-proprio').forEach(x => x.remove());
  },

  /* ===================== painéis próprios ===================== */
  _botaoAbrir(mod, id, rot) {
    const e = meuPaciente._e;
    return '<button type="button" class="btn btn-xs" data-mp-mod="' + e(mod) + '" data-mp-id="' + e(id) + '" onclick="meuPaciente.abrirDoc(this.getAttribute(\'data-mp-mod\'), this.getAttribute(\'data-mp-id\'))">' + e(rot || 'Abrir') + '</button>';
  },
  _htmlHistorico() {
    const e = meuPaciente._e;
    const ev = meuPaciente.eventos().filter(x => x.mod !== 'financeiro' && x.mod !== 'agenda');
    if (!ev.length) return '<p class="mp-vazio">Nenhum documento deste paciente.</p>';
    return '<ul class="mp-lista">' + ev.map(x => {
      const tt = meuPaciente.TIPOS_TEMPO[x.tipo] || ['•', x.tipo];
      return '<li><span>' + tt[0] + ' <b>' + e(tt[1]) + '</b> · ' + e(x.data ? utils.formatarData(x.data) : 'sem data') + ' · ' + e(x.estado) + (x.det ? ' — ' + e(x.det) : '') + '</span>' +
        meuPaciente._botaoAbrir(x.mod, x.id) + '</li>';
    }).join('') + '</ul>';
  },
  _pendencias() {
    const out = [];
    meuPaciente.CLINICOS.forEach(mod => meuPaciente.docs(mod).forEach(d => {
      if (!d._finalizado) out.push({ mod, id: d._id, texto: (meuPaciente.ROT[mod] || mod) + ' em aberto (não finalizado)', data: meuPaciente._data(mod, d) });
    }));
    meuPaciente.docs('financeiro').forEach(f => {
      if (f.status === 'cancelado' || f.pago) return;
      if (['pendente', 'faturado', 'glosado', 'parcial', ''].indexOf(f.status || '') >= 0)
        out.push({ mod: 'financeiro', id: f._id, texto: 'Financeiro ' + (f.status || 'pendente') + (f.procedimento ? ' — ' + String(f.procedimento).slice(0, 50) : ''), data: String(f.data_proc || '').slice(0, 10) });
    });
    return out.sort((a, b) => String(b.data).localeCompare(String(a.data)));
  },
  _htmlPendencias() {
    const e = meuPaciente._e;
    const p = meuPaciente._pendencias();
    if (!p.length) return '<p class="mp-vazio">Nenhuma pendência deste paciente. 🎉</p>';
    return '<ul class="mp-lista">' + p.map(x => '<li><span>' + e(x.data ? utils.formatarData(x.data) : 'sem data') + ' · ' + e(x.texto) + '</span>' + meuPaciente._botaoAbrir(x.mod, x.id) + '</li>').join('') + '</ul>';
  },
  _htmlAnexos() {
    const e = meuPaciente._e;
    const itens = [];
    meuPaciente.CLINICOS.concat(['financeiro']).forEach(mod => meuPaciente.docs(mod).forEach(d => {
      const anexos = [].concat(Array.isArray(d._docs) ? d._docs : [], Array.isArray(d.anexos) ? d.anexos : [], Array.isArray(d._docsOrigem) ? d._docsOrigem : []);
      anexos.forEach(a => { if (a) itens.push({ mod, id: d._id, nome: a.nome || a.name || a.categoria || 'anexo', cat: a.categoria || '', data: meuPaciente._data(mod, d) }); });
    }));
    if (!itens.length) return '<p class="mp-vazio">Nenhum anexo nos documentos deste paciente.</p>';
    return '<p style="font-size:.8rem;color:var(--text-mute)">O anexo abre dentro do documento em que foi guardado.</p><ul class="mp-lista">' +
      itens.map(x => '<li><span>📎 ' + e(x.nome) + (x.cat ? ' <small>(' + e(x.cat) + ')</small>' : '') + ' · ' + e(meuPaciente.ROT[x.mod] || x.mod) + ' de ' + e(x.data ? utils.formatarData(x.data) : '—') + '</span>' +
        meuPaciente._botaoAbrir(x.mod, x.id, 'Abrir documento') + '</li>').join('') + '</ul>';
  },
  _htmlFinanceiro() {
    const e = meuPaciente._e;
    const l = meuPaciente.docs('financeiro').sort((a, b) => String(b.data_proc || '').localeCompare(String(a.data_proc || '')));
    const brl = v => 'R$ ' + (Number(v) || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    let prev = 0, rec = 0;
    l.forEach(x => { try { const v = financeiro.valores(x); prev += v.prev || 0; rec += v.rec || 0; } catch (er) { prev += Number(x.valor_previsto) || 0; rec += Number(x.valor_recebido) || 0; } });
    return '<p><button type="button" class="btn btn-primary btn-sm" onclick="meuPaciente.novoLancamento()">➕ Novo lançamento</button> ' +
      '<small style="color:var(--text-mute)">' + l.length + ' lançamento(s) · previsto ' + brl(prev) + ' · recebido ' + brl(rec) + '</small></p>' +
      (l.length ? '<ul class="mp-lista">' + l.map(x => '<li><span>' + e(x.data_proc ? utils.formatarData(x.data_proc) : '—') + ' · ' + e(String(x.procedimento || '').slice(0, 60)) +
        ' · ' + e(x.convenio || x.tipo_pagamento || '') + ' · <b>' + e(x.status || 'pendente') + '</b> · ' + brl(x.valor_previsto) + '</span>' +
        meuPaciente._botaoAbrir('financeiro', x._id, 'Editar') + '</li>').join('') + '</ul>' : '<p class="mp-vazio">Nenhum lançamento deste paciente.</p>');
  },
  novoLancamento() {
    const p = meuPaciente._pac;
    if (!p) return;
    meuPaciente._abrirModulo('financeiro', () => financeiro.novoRegistro({ paciente: p.nome, convenio: p.plano || p.convenio || '', data_proc: utils.hojeISO() }));
  },
  _htmlAgenda() {
    const e = meuPaciente._e;
    const l = meuPaciente.docs('agenda').sort((a, b) => (String(b.data || '') + (b.hora || '')).localeCompare(String(a.data || '') + (a.hora || '')));
    const bl = meuPaciente.bloqueado(meuPaciente._pac, 'agenda');
    return (bl ? '<div class="mp-cab-bloqueio">🔒 Novo agendamento bloqueado — ' + e(bl.motivo || '') + '</div>'
      : '<p><button type="button" class="btn btn-primary btn-sm" onclick="meuPaciente.novoAgendamento()">➕ Agendar</button></p>') +
      (l.length ? '<ul class="mp-lista">' + l.map(x => '<li><span>' + e(x.data ? utils.formatarData(x.data) : '—') + ' ' + e(x.hora || '') + ' · ' + e(x.tipo || '') +
        (x.procedimento ? ' — ' + e(x.procedimento) : '') + ' · ' + e(x.status || '') + '</span>' + meuPaciente._botaoAbrir('agenda', x._id, 'Editar') + '</li>').join('') + '</ul>'
        : '<p class="mp-vazio">Nenhum agendamento deste paciente.</p>');
  },
  novoAgendamento() {
    const p = meuPaciente._pac;
    if (!p) return;
    if (meuPaciente.bloqueado(p, 'agenda')) { meuPaciente._avisoBloqueio(p, 'agenda'); return; }
    meuPaciente._abrirModulo('agenda', () => {
      agenda.editar(null);
      const f = document.getElementById(agenda.formId);
      const set = (n, v) => { const el = f && f.querySelector('[name="' + n + '"]'); if (el && v) el.value = v; };
      set('paciente', p.nome); set('convenio', p.plano || p.convenio); set('telefone', p.telefone);
    });
  },

  /* ===================== BLOQUEIO =====================
     Guardado no cadastro do paciente (campo `bloqueios`), com motivo, quem e
     quando; desbloquear também fica registrado no histórico. */
  BLOQUEIOS: { agenda: 'Novo agendamento bloqueado', alerta: 'Alerta ao abrir', edicao: 'Edição de documentos bloqueada' },
  _pacienteDe(ref) {
    if (!ref) return null;
    if (typeof ref === 'object' && ref._id && store.getById('pacientes', ref._id)) return store.getById('pacientes', ref._id);
    const lista = store.list('pacientes') || [];
    if (typeof ref === 'object') {
      const r = ref._patientRef;
      if (r) { const p = lista.find(x => x && (x._id === r || x._patientRef === r)); if (p) return p; }
      const nome = meuPaciente._nomeDoc('pre', ref) || meuPaciente._nomeDoc('anestesia', ref) || ref.paciente || '';
      ref = typeof nome === 'string' ? nome : '';
    }
    const n = utils.semAcento(ref);
    if (!n) return null;
    return lista.find(p => p && pacientes.todosOsNomes(p).some(x => utils.semAcento(x) === n)) || null;
  },
  bloqueios(p) {
    const b = (p && p.bloqueios && typeof p.bloqueios === 'object') ? p.bloqueios : {};
    const out = {};
    Object.keys(meuPaciente.BLOQUEIOS).forEach(k => { if (b[k] && b[k].ativo) out[k] = b[k]; });
    return out;
  },
  bloqueado(ref, tipo) {
    const p = meuPaciente._pacienteDe(ref);
    if (!p) return null;
    return meuPaciente.bloqueios(p)[tipo] || null;
  },
  _avisoBloqueio(ref, tipo) {
    const b = meuPaciente.bloqueado(ref, tipo);
    if (!b) return;
    toast('🔒 ' + meuPaciente.BLOQUEIOS[tipo] + (b.motivo ? ' — ' + b.motivo : '') + '. Desbloqueie em Meu paciente → 🔒 Bloqueio.', 'warn');
  },
  /* alerta ao abrir: uma vez por paciente por módulo nesta sessão */
  _alertados: new Set(),
  alertar(ref, mod) {
    const p = meuPaciente._pacienteDe(ref);
    const b = p && meuPaciente.bloqueios(p).alerta;
    if (!b) return false;
    const k = p._id + '|' + (mod || 'mp');
    if (meuPaciente._alertados.has(k)) return false;
    meuPaciente._alertados.add(k);
    try {
      modal.open('⚠️ Alerta — ' + p.nome,
        '<p style="font-size:.95rem">' + meuPaciente._e(b.motivo || 'Paciente com alerta.') + '</p>' +
        '<p style="font-size:.78rem;color:var(--text-mute)">Registrado por ' + meuPaciente._e(b.por || '—') + ' em ' + meuPaciente._e(b.em ? utils.formatarData(String(b.em).slice(0, 10)) : '—') + '.</p>',
        '<button class="btn btn-primary" onclick="modal.close()">Ciente</button>');
    } catch (e) { toast('⚠️ ' + p.nome + ': ' + (b.motivo || 'alerta'), 'warn'); }
    return true;
  },
  /* salvar no módulo: barra se o paciente estiver com edição bloqueada.
     Registro FINALIZADO editado vira retificação (fica registrada) — passa. */
  _ultimoAviso: 0,
  guardaEdicao(mod) {
    const f = document.getElementById('form-' + mod);
    if (!f) return false;
    try {
      const id = (f.querySelector('[name="_id"]') || f.querySelector('[name="id"]') || {}).value || '';
      const reg = id ? store.getById(mod, id) : null;
      if (reg && reg._finalizado) return false;
    } catch (e) {}
    const campo = ['paciente_nome', 'nome', 'paciente'].map(n => f.querySelector('[name="' + n + '"]')).find(Boolean);
    const nome = campo ? campo.value : '';
    if (!nome || !meuPaciente.bloqueado(nome, 'edicao')) return false;
    if (Date.now() - meuPaciente._ultimoAviso > 20000) { meuPaciente._ultimoAviso = Date.now(); meuPaciente._avisoBloqueio(nome, 'edicao'); }
    return true;
  },
  _quem() {
    try { const u = auth.usuarioAtual() || {}; return u.nome || u.usuario || ''; } catch (e) { return ''; }
  },
  abrirBloqueio() {
    const p = meuPaciente._pac;
    if (!p) return;
    const e = meuPaciente._e;
    const b = (p.bloqueios && typeof p.bloqueios === 'object') ? p.bloqueios : {};
    const linha = (k, desc) => {
      const x = b[k] || {};
      return '<div class="mp-bl-linha"><label class="check"><input type="checkbox" data-mp-bl="' + k + '"' + (x.ativo ? ' checked' : '') + '> <span><b>' + e(meuPaciente.BLOQUEIOS[k]) + '</b> — ' + e(desc) + '</span></label>' +
        '<input type="text" data-mp-bl-motivo="' + k + '" value="' + e(x.ativo ? (x.motivo || '') : '') + '" placeholder="Motivo (obrigatório para ativar)">' +
        (x.ativo ? '<small>Ativo desde ' + e(x.em ? utils.formatarData(String(x.em).slice(0, 10)) : '—') + (x.por ? ' · por ' + e(x.por) : '') + '</small>' : '') + '</div>';
    };
    const hist = Array.isArray(b.historico) ? b.historico.slice(-8).reverse() : [];
    modal.open('🔒 Bloqueio — ' + p.nome,
      linha('agenda', 'a Agenda recusa novo compromisso para este paciente') +
      linha('alerta', 'quem abrir este paciente vê o aviso (inadimplência, convênio, conduta…)') +
      linha('edicao', 'documentos só para ver e imprimir; correção só por retificação') +
      '<p style="font-size:.78rem;color:var(--text-mute);margin:8px 0 0">Sigilo (esconder dos outros usuários) depende do servidor e virá numa segunda etapa.</p>' +
      (hist.length ? '<details style="margin-top:8px"><summary>Histórico</summary><ul style="font-size:.8rem;margin:6px 0 0 18px">' +
        hist.map(h => '<li>' + e(h.em ? utils.formatarData(String(h.em).slice(0, 10)) : '') + ' — ' + e(h.acao) + ' "' + e(meuPaciente.BLOQUEIOS[h.tipo] || h.tipo) + '"' + (h.motivo ? ': ' + e(h.motivo) : '') + (h.por ? ' (' + e(h.por) + ')' : '') + '</li>').join('') + '</ul></details>' : ''),
      '<button class="btn btn-primary" onclick="meuPaciente.salvarBloqueio()">Salvar</button><button class="btn" onclick="modal.close()">Fechar</button>');
  },
  salvarBloqueio() {
    const p = meuPaciente._pac && store.getById('pacientes', meuPaciente._pac._id);
    if (!p) return;
    const atual = (p.bloqueios && typeof p.bloqueios === 'object') ? JSON.parse(JSON.stringify(p.bloqueios)) : {};
    atual.historico = Array.isArray(atual.historico) ? atual.historico : [];
    const agora = new Date().toISOString(), quem = meuPaciente._quem();
    let faltaMotivo = '';
    Object.keys(meuPaciente.BLOQUEIOS).forEach(k => {
      const chk = document.querySelector('[data-mp-bl="' + k + '"]');
      const mot = String((document.querySelector('[data-mp-bl-motivo="' + k + '"]') || {}).value || '').trim();
      if (!chk) return;
      const era = atual[k] && atual[k].ativo;
      if (chk.checked && !mot) { faltaMotivo = meuPaciente.BLOQUEIOS[k]; return; }
      if (chk.checked && (!era || atual[k].motivo !== mot)) {
        atual[k] = { ativo: true, motivo: mot, por: quem, em: agora };
        atual.historico.push({ tipo: k, acao: era ? 'motivo alterado' : 'bloqueado', motivo: mot, por: quem, em: agora });
      } else if (!chk.checked && era) {
        atual[k] = { ativo: false, motivo: atual[k].motivo, por: quem, em: agora };
        atual.historico.push({ tipo: k, acao: 'desbloqueado', motivo: '', por: quem, em: agora });
      }
    });
    if (faltaMotivo) { toast('Escreva o motivo para "' + faltaMotivo + '"', 'warn'); return; }
    const salvo = store.save('pacientes', Object.assign({}, p, { bloqueios: atual }));
    try { store.notificarNuvem(salvo, 'Paciente', { silencioso: true }); } catch (e) {}
    meuPaciente._pac = salvo;
    meuPaciente._alertados.clear();
    try { modal.close(); } catch (e) {}
    toast('🔒 Bloqueios de ' + p.nome + ' atualizados', 'success');
    meuPaciente._pintar();
  }
};
window.meuPaciente = meuPaciente;
