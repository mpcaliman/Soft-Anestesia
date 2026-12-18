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
  /* Paciente que ainda não existe: abre o MESMO formulário completo do
     cadastro, numa janela por cima do Meu paciente (sem trocar de tela). O
     cartão é emprestado do módulo Pacientes e devolvido ao fechar ou salvar;
     salvou, a janela fecha e o paciente novo já fica escolhido. */
  cadastrarNovo() {
    const nome = ((meuPaciente._host('mp-busca') || {}).value || '').trim();
    meuPaciente._fecharSugestoes();
    try { if (auth.estaLogado && auth.estaLogado() && !auth.podeAcessar('pacientes')) { toast('Você não tem permissão para cadastrar pacientes.', 'warn'); return; } } catch (e) {}
    const card = document.getElementById(pacientes.cardId);
    if (!card) return;
    meuPaciente._fecharJanelaCadastro();
    const fundo = document.createElement('div');
    fundo.id = 'mp-cad-janela';
    fundo.className = 'mp-cad-janela';
    fundo.setAttribute('role', 'dialog');
    fundo.setAttribute('aria-modal', 'true');
    meuPaciente._cadOrigem = { pai: card.parentNode, depois: card.nextSibling };
    document.body.appendChild(fundo);
    fundo.appendChild(card);
    document.body.classList.add('tem-modal');
    /* fechou (✕, Cancelar ou salvou): o cartão some — devolve e tira a janela */
    meuPaciente._cadObs = new MutationObserver(() => { if (card.style.display === 'none') meuPaciente._fecharJanelaCadastro(); });
    meuPaciente._cadObs.observe(card, { attributes: true, attributeFilter: ['style'] });
    pacientes.editar(null, salvo => {
      meuPaciente._fecharJanelaCadastro();
      if (salvo && salvo._id) setTimeout(() => meuPaciente.escolher(salvo._id), 80);
    });
    setTimeout(() => {
      const inp = document.querySelector('#' + pacientes.formId + ' [name="nome"]');
      if (inp && nome) { inp.value = nome; inp.dispatchEvent(new Event('input', { bubbles: true })); }
      try { fundo.scrollTop = 0; } catch (e) {}
    }, 100);
  },
  _cadOrigem: null,
  _cadObs: null,
  _fecharJanelaCadastro() {
    if (meuPaciente._cadObs) { try { meuPaciente._cadObs.disconnect(); } catch (e) {} meuPaciente._cadObs = null; }
    const card = document.getElementById(pacientes.cardId);
    const o = meuPaciente._cadOrigem;
    if (card && o && o.pai) {
      if (o.depois && o.depois.parentNode === o.pai) o.pai.insertBefore(card, o.depois); else o.pai.appendChild(card);
    }
    meuPaciente._cadOrigem = null;
    const fundo = document.getElementById('mp-cad-janela');
    if (fundo) fundo.remove();
    if (!document.getElementById('modal-backdrop') || !document.getElementById('modal-backdrop').classList.contains('show')) document.body.classList.remove('tem-modal');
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
    const cli = meuPaciente.clinicoResumo();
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
        meuPaciente._htmlClinico(cli) +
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
  /* ALERGIAS E COMORBIDADES SEMPRE À VISTA (pedido dele, 03/12), logo
     abaixo do nome: o que há, ou "Nega", ou "Sem registro".
       • Alergias: SOMA de todos os registros do paciente — uma alergia anotada
         uma vez não some porque o registro seguinte não a repetiu.
       • Comorbidades: o registro mais recente que falou delas.
     Cada linha diz de onde veio e a data. */
  FONTES_CLINICAS: [
    ['pre', 'alergias', 'comorbidades', 'pré-anestésica'],
    ['anestesia', 'pre_alergias', 'pre_comorbidades', 'ficha de anestesia'],
    ['consulta', 'alergias', 'antecedentes', 'consulta']
  ],
  _ehNega(t) { return /^\s*(nega|nenhum|nenhuma|sem\b|ausente|n[aã]o\s|nada\b|nda\b|-+\s*$)/i.test(String(t || '')); },
  _itens(t) {
    return String(t || '').split(/[\n;,]+|\s+e\s+/).map(x => x.replace(/^[\s•\-–*]+|[\s.]+$/g, '').trim()).filter(Boolean);
  },
  clinicoResumo(p) {
    p = p || meuPaciente._pac;
    const regs = [];
    meuPaciente.FONTES_CLINICAS.forEach(([mod, ka, kc, rot]) => meuPaciente.docs(mod).forEach(d => {
      const r = rot === 'consulta' && d.tipo_atendimento === 'consulta_dor' ? 'consulta de dor' : rot;
      regs.push({ data: meuPaciente._data(mod, d) || String(d._updatedAt || '').slice(0, 10), quando: String(d._updatedAt || d._createdAt || ''),
        alergias: String(d[ka] || '').trim(), comorb: String(d[kc] || '').trim(), fonte: r });
    }));
    if (p) regs.push({ data: String(p._updatedAt || '').slice(0, 10), quando: String(p._updatedAt || ''), alergias: String(p.alergias || '').trim(),
      comorb: String(p.comorbidades || '').trim(), fonte: 'cadastro' });
    regs.sort((a, b) => (b.data || '').localeCompare(a.data || '') || b.quando.localeCompare(a.quando));
    /* alergias: une as positivas de todos; sem nenhuma positiva, vale a negação mais recente */
    const vistos = new Map(); let fontesA = [];
    regs.forEach(r => {
      if (!r.alergias || meuPaciente._ehNega(r.alergias)) return;
      let novo = false;
      meuPaciente._itens(r.alergias).forEach(it => {
        const k = utils.semAcento(it).toLowerCase();
        if (!vistos.has(k)) { vistos.set(k, it); novo = true; }
      });
      if (novo) fontesA.push(r);
    });
    let alergia;
    if (vistos.size) alergia = { tipo: 'tem', texto: Array.from(vistos.values()).join(', '), fontes: fontesA };
    else {
      const n = regs.find(r => r.alergias && meuPaciente._ehNega(r.alergias));
      alergia = n ? { tipo: 'nega', texto: 'Nega alergias', fontes: [n] } : { tipo: 'sem', texto: 'Sem registro', fontes: [] };
    }
    const c = regs.find(r => r.comorb);
    const comorb = !c ? { tipo: 'sem', texto: 'Sem registro', fontes: [] }
      : meuPaciente._ehNega(c.comorb) ? { tipo: 'nega', texto: 'Nega comorbidades', fontes: [c] }
      : { tipo: 'tem', texto: c.comorb.replace(/\s*\n+\s*/g, '; '), fontes: [c] };
    return { alergia, comorb };
  },
  _htmlClinico(cli) {
    const e = meuPaciente._e;
    const origem = fs => fs.length ? ' <small class="mp-cli-fonte">— ' + e(fs.slice(0, 2).map(f => 'da ' + f.fonte + (f.data ? ' de ' + utils.formatarData(f.data) : '')).join('; ')) +
      (fs.length > 2 ? ' e mais ' + (fs.length - 2) : '') + '</small>' : '';
    const linha = (ic, rot, x) => '<div class="mp-cli mp-cli-' + x.tipo + '" data-mp-cli="' + rot.toLowerCase() + '">' + ic + ' <b>' + rot + ':</b> ' + e(x.texto) + origem(x.fontes) + '</div>';
    return '<div class="mp-cab-clinico">' + linha('🚨', 'Alergias', cli.alergia) + linha('🩺', 'Comorbidades', cli.comorb) + '</div>';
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
    recuperacao: ['🏥', 'SRPA'], termo: ['✍️', 'TCLE'], prescricao: ['💊', 'Receituário'], documentos: ['📄', 'Documento'],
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
        let tcle = '';
        if (mod === 'termo') { try { tcle = portalPaciente.htmlTcleLinha(d); if (!det) det = d.procedimento || ''; } catch (e) {} }
        /* a pré mostra a situação do TCLE ligado a ela */
        if (mod === 'pre') { try { const t = portalPaciente.tcleDaPre(d); if (t) tcle = portalPaciente.htmlTcleLinha(t); } catch (e) {} }
        let estado = mod === 'financeiro' || mod === 'agenda' ? '' : (d._finalizado ? 'finalizado' : 'em aberto');
        if (mod === 'termo') { try { const sl = portalPaciente.seloTcle(d); if (sl) estado = sl.curto.replace(/^\S+\s/, '').replace('TCLE ', ''); } catch (e) {} }
        ev.push({ tcle, mod, tipo, id: d._id, data: meuPaciente._data(mod, d), det: String(det || '').slice(0, 90),
          estado,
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
          (x.det ? '<div class="mp-tempo-det">' + e(x.det) + '</div>' : '') + (x.tcle || '') + '</div></li>';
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
    /* rascunhos abertos (abas) deste paciente: continuar em vez de abrir outro */
    const rasc = meuPaciente.rascunhosDoPaciente(mod).filter(r => {
      const t = r.dados && r.dados.tipo_atendimento;
      return k === 'dor' ? t === 'consulta_dor' : (k !== 'consulta' || t !== 'consulta_dor');
    });
    if (!docs.length && !rasc.length) return meuPaciente.novoDoc(k);
    const e = meuPaciente._e;
    docs.sort((a, b) => (!b._finalizado - !a._finalizado) || meuPaciente._data(mod, b).localeCompare(meuPaciente._data(mod, a)));
    meuPaciente._painelProprio(meuPaciente.ACOES.find(a => a[0] === k).slice(1).join(' '),
      '<p><button type="button" class="btn btn-primary btn-sm" data-mp-novo-doc="' + e(k) + '" onclick="meuPaciente.novoDoc(this.getAttribute(\'data-mp-novo-doc\'))">➕ Novo</button></p>' +
      (rasc.length ? '<h4 style="margin:6px 0 4px;font-size:.86rem">✏️ Rascunhos em aberto deste paciente</h4><ul class="mp-lista" data-mp-rascunhos>' + rasc.map(r =>
        '<li><span>' + e(r.label || 'Rascunho') + ' · <small>' + e(r.updatedAt ? utils.formatarData(String(r.updatedAt).slice(0, 10)) : '') + '</small></span>' +
        '<button type="button" class="btn btn-xs btn-primary" data-mp-mod="' + e(mod) + '" data-mp-rasc="' + e(r.id) + '" onclick="meuPaciente.continuarRascunho(this.getAttribute(\'data-mp-mod\'), this.getAttribute(\'data-mp-rasc\'))">Continuar</button></li>').join('') + '</ul>' : '') +
      (docs.length ? '<h4 style="margin:10px 0 4px;font-size:.86rem">📄 Salvos</h4>' : '') +
      '<ul class="mp-lista">' + docs.slice(0, 50).map(d =>
        '<li><span>' + e(utils.formatarData(meuPaciente._data(mod, d)) || 'sem data') + ' · ' + (d._finalizado ? 'finalizado' : '<b>em aberto</b>') + '</span>' +
        '<button type="button" class="btn btn-xs" data-mp-mod="' + e(mod) + '" data-mp-id="' + e(d._id) + '" onclick="meuPaciente.abrirDoc(this.getAttribute(\'data-mp-mod\'), this.getAttribute(\'data-mp-id\'))">' + (d._finalizado ? 'Abrir' : 'Continuar') + '</button></li>').join('') + '</ul>');
  },
  /* Rascunhos (abas) do módulo que são deste paciente — mesmo critério dos
     documentos salvos (vínculo do cadastro ou nome). Rascunho vazio fica fora. */
  rascunhosDoPaciente(mod, p) {
    p = p || meuPaciente._pac;
    if (!p || typeof rascunhos === 'undefined' || !rascunhos.FORMS || !rascunhos.FORMS[mod]) return [];
    let lista = [];
    try { lista = rascunhos.list(mod) || []; } catch (e) { return []; }
    return lista.filter(r => r && r.id && r.dados && meuPaciente.ehDoPaciente(mod, r.dados, p))
      .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
  },
  continuarRascunho(mod, id) {
    const p = meuPaciente._pac;
    if (p && meuPaciente.bloqueado(p, 'edicao')) { meuPaciente._avisoBloqueio(p, 'edicao'); return; }
    if (p) meuPaciente._alertados.add(p._id + '|' + mod);
    meuPaciente._abrirModulo(mod, () => { try { rascunhos.ativar(mod, id); } catch (e) { console.error(e); } });
  },
  /* novo documento já com o paciente. Em módulo com abas de rascunho, o novo
     é SEMPRE uma aba nova: limpar a aba ativa apagava o rascunho de outro
     paciente que estivesse em andamento nela. */
  _novoEmCurso: 0,
  novoDoc(k) {
    const p = meuPaciente._pac;
    if (!p) return;
    const mod = k === 'dor' ? 'consulta' : k;
    if (meuPaciente.bloqueado(p, 'edicao')) { meuPaciente._avisoBloqueio(p, 'edicao'); return; }
    /* duplo toque / segundo disparo: uma ficha só */
    if (Date.now() - meuPaciente._novoEmCurso < 1500) return;
    meuPaciente._novoEmCurso = Date.now();
    meuPaciente._alertados.add(p._id + '|' + mod);   /* já viu o alerta ao escolher */
    const comAbas = typeof rascunhos !== 'undefined' && rascunhos.FORMS && rascunhos.FORMS[mod];
    if (!comAbas && state.dirty && state.currentModule === mod && !confirm('Há alterações não salvas em ' + (meuPaciente.ROT[mod] || mod) + '. Descartar e começar um novo?')) { meuPaciente._novoEmCurso = 0; return; }
    meuPaciente._abrirModulo(mod, () => {
      try {
        if (comAbas) {
          const ativo = rascunhos.ativo(mod);
          const r = ativo ? (rascunhos.list(mod) || []).find(x => x.id === ativo) : null;
          let atual = null;
          try { atual = rascunhos._coletar(mod); } catch (e) {}
          const vazio = !ativo || (!rascunhos.temConteudo(mod, r) && !rascunhos.temConteudo(mod, { dados: atual }));
          if (vazio) rascunhos._zerar(mod);
          else rascunhos.novo(mod, { silencioso: true });
        } else { const alvo = meuPaciente._modulo(mod); if (alvo && typeof alvo._zerar === 'function') alvo._zerar(); else utils.clearForm('form-' + mod); }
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
    try { meuPaciente._bannerEscopo(); } catch (e) {}
    meuPaciente._abrindo = mod;
    try { ui.navegar(mod); } finally { meuPaciente._abrindo = ''; }
    if (meuPaciente._abas.indexOf(mod) < 0) meuPaciente._abas.push(mod);
    meuPaciente._abaAtiva = mod;
    meuPaciente._mostrarPainel(true);
    meuPaciente._pintarAbas();
    try { if (typeof rascunhos !== 'undefined' && rascunhos.FORMS && rascunhos.FORMS[mod]) rascunhos.renderAbas(mod); } catch (e) {}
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
    const mods = Array.from(meuPaciente._embutidos.keys());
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
    /* de volta ao normal: abas de rascunho de todos os pacientes */
    mods.forEach(m => { try { if (typeof rascunhos !== 'undefined' && rascunhos.FORMS && rascunhos.FORMS[m]) rascunhos.renderAbas(m); } catch (e) {} });
  },

  /* ===================== escopo: só o paciente escolhido =====================
     Módulo aberto AQUI DENTRO mostra só o que é deste paciente: abas de
     rascunho, "Carregar", "Buscar / Histórico"; Financeiro, Agenda e Pacientes
     mostram só o formulário (sem a lista dos outros nem os botões gerais —
     fechar caixa, conciliação, importar, relatórios). Nada é apagado: fora do
     Meu paciente tudo volta como era. */
  escopo(mod) {
    const p = meuPaciente._pac;
    if (!p || !mod || !meuPaciente._embutidos.has(mod)) return null;
    const el = document.getElementById('module-' + mod);
    const painel = meuPaciente._host('mp-painel');
    if (!el || !painel || el.parentNode !== painel) return null;
    return p;
  },
  filtrar(mod, lista) {
    const p = meuPaciente.escopo(mod);
    if (!p || !Array.isArray(lista)) return lista;
    return lista.filter(d => meuPaciente.ehDoPaciente(mod, d, p));
  },
  filtrarAbas(mod, wrap) {
    const p = meuPaciente.escopo(mod);
    if (!p || !wrap) return;
    let ativo = '';
    try { ativo = rascunhos.ativo(mod); } catch (e) {}
    const lista = (() => { try { return rascunhos.list(mod) || []; } catch (e) { return []; } })();
    let ocultas = 0;
    wrap.querySelectorAll('.rasc-tab[data-id]').forEach(t => {
      const r = lista.find(x => x.id === t.dataset.id);
      const dele = r && r.dados && meuPaciente.ehDoPaciente(mod, r.dados, p);
      if (!dele && t.dataset.id !== ativo) { t.style.display = 'none'; ocultas++; }
    });
    const cont = wrap.querySelector('.rasc-tab-count');
    if (cont) cont.remove();
    if (ocultas) {
      const s = document.createElement('span');
      s.className = 'rasc-tab-count';
      s.textContent = 'só de ' + (p.nome || 'este paciente') + ' · ' + ocultas + ' de outros pacientes ocultas aqui';
      wrap.appendChild(s);
    }
  },
  _bannerEscopo() {
    const painel = meuPaciente._host('mp-painel');
    const p = meuPaciente._pac;
    if (!painel) return;
    let b = painel.querySelector(':scope > .mp-escopo-banner');
    if (!p) { if (b) b.remove(); painel.classList.remove('mp-escopo'); return; }
    if (!b) { b = document.createElement('div'); b.className = 'mp-escopo-banner'; painel.insertBefore(b, painel.firstChild); }
    b.textContent = '👤 Mostrando só: ' + (p.nome || '') + ' — fora do Meu paciente, tudo volta ao normal. ';
    const v = document.createElement('button');
    v.type = 'button'; v.className = 'btn btn-xs'; v.textContent = '↩ Voltar ao paciente';
    v.addEventListener('click', () => { try { meuPaciente.voltar(); } catch (e) {} });
    b.appendChild(v);
    painel.classList.add('mp-escopo');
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
  /* ===================== anexos =====================
     Tudo o que foi anexado para o paciente, de qualquer módulo (clínicos,
     financeiro, orçamento) e do próprio cadastro. Incluir aqui (📷 foto ou
     📄 PDF) guarda no CADASTRO do paciente: o arquivo sobe para a nuvem da
     clínica (mesmo caminho e mesmas regras do prontuário) e o cadastro leva
     só a referência — nunca o arquivo dentro do registro. */
  MODS_ANEXO: ['pre', 'consulta', 'anestesia', 'recuperacao', 'termo', 'prescricao', 'documentos', 'risco', 'financeiro', 'orcamento'],
  _todosAnexos() {
    const p = meuPaciente._pac;
    const itens = [];
    if (!p) return itens;
    const cad = store.getById('pacientes', p._id) || p;
    try { prontuario._anexosDo(cad).forEach(r => itens.push({ mod: 'pacientes', id: cad._id, campo: r.campo, indice: r.indice, doc: r.doc, data: r.doc.data || '' })); } catch (e) {}
    meuPaciente.MODS_ANEXO.forEach(mod => {
      let docs = [];
      try { docs = meuPaciente.docs(mod); } catch (e) {}
      docs.forEach(d => {
        let refs = [];
        try { refs = prontuario._anexosDo(d); } catch (e) {}
        refs.forEach(r => itens.push({ mod, id: d._id, campo: r.campo, indice: r.indice, doc: r.doc, data: r.doc.data || meuPaciente._data(mod, d) }));
      });
    });
    itens.sort((a, b) => String(b.data || '').localeCompare(String(a.data || '')));
    return itens;
  },
  _htmlAnexos() {
    const e = meuPaciente._e;
    const itens = meuPaciente._todosAnexos();
    meuPaciente._anexosVistos = itens;
    const cats = (typeof prontuario !== 'undefined' && prontuario.CATS) || ['Exame', 'Documento', 'Outro'];
    const podeExcluir = meuPaciente.podeExcluirAnexo();
    const topo = '<div class="mp-anexo-novo">' +
      '<label style="font-size:.8rem">Categoria <select id="mp-anexo-cat">' + cats.map(c => '<option>' + e(c) + '</option>').join('') + '</select></label> ' +
      '<label class="btn btn-primary btn-sm">📷 Foto<input type="file" id="mp-anexo-foto" accept="image/*" capture="environment" hidden onchange="meuPaciente.incluirAnexos(this)"></label> ' +
      '<label class="btn btn-primary btn-sm">📄 PDF / arquivo<input type="file" id="mp-anexo-arq" accept="image/*,application/pdf" multiple hidden onchange="meuPaciente.incluirAnexos(this)"></label>' +
      '<p style="font-size:.76rem;color:var(--text-mute);margin:4px 0 0">Fica no cadastro do paciente, na nuvem da clínica. Fotos e PDF (até 10 MB).</p></div>';
    if (!itens.length) return topo + '<p class="mp-vazio">Nenhum anexo deste paciente ainda.</p>';
    return topo + '<ul class="mp-lista">' + itens.map((x, i) => {
      const d = x.doc || {};
      const ic = d.tipo === 'pdf' ? '📄' : (d.tipo === 'imagem' ? '🖼️' : '📎');
      const onde = x.mod === 'pacientes' ? 'Cadastro' : (meuPaciente.ROT[x.mod] || x.mod);
      return '<li><span>' + ic + ' ' + e(d.nome || d.name || 'anexo') + (d.categoria ? ' <small>(' + e(d.categoria) + ')</small>' : '') +
        ' · ' + e(onde) + ' · ' + e(x.data ? utils.formatarData(String(x.data).slice(0, 10)) : '—') + '</span><span style="display:flex;gap:4px">' +
        '<button type="button" class="btn btn-xs" data-mp-anexo="' + i + '" onclick="meuPaciente.verAnexo(+this.getAttribute(\'data-mp-anexo\'))">👁 Abrir</button>' +
        (x.mod !== 'pacientes' ? meuPaciente._botaoAbrir(x.mod, x.id, 'Documento') : '') +
        (x.mod === 'pacientes' && podeExcluir ? '<button type="button" class="btn btn-xs btn-danger" data-mp-anexo="' + i + '" onclick="meuPaciente.excluirAnexo(+this.getAttribute(\'data-mp-anexo\'))">✕</button>' : '') +
        '</span></li>';
    }).join('') + '</ul>';
  },
  _anexosVistos: [],
  verAnexo(i) {
    const x = meuPaciente._anexosVistos[i];
    if (!x) return;
    try { prontuario.verDoc(x.doc); } catch (e) { toast('Não consegui abrir o anexo', 'warn'); }
  },
  /* quem pode excluir (Ajustes → Bloqueio de tela): só gestor (padrão),
     gestor e médicos, ou todos */
  KEY_EXCLUSAO: 'medsys.v7.anexos_exclusao',
  regraExclusao() {
    try { const v = localStorage.getItem(meuPaciente.KEY_EXCLUSAO); if (v === 'medicos' || v === 'todos') return v; } catch (e) {}
    return 'gestor';
  },
  _perfil() {
    try { const u = auth.usuarioAtual && auth.usuarioAtual(); return u ? (u.perfil || '') : 'admin'; } catch (e) { return ''; }
  },
  podeExcluirAnexo() {
    const r = meuPaciente.regraExclusao(), pf = meuPaciente._perfil();
    if (pf === 'admin') return true;
    if (r === 'todos') return true;
    return r === 'medicos' && pf === 'medico';
  },
  definirExclusaoAnexos(v) {
    if (meuPaciente._perfil() !== 'admin') {
      toast('Só o gestor muda quem pode excluir anexos.', 'warn');
      meuPaciente.pintarAjusteExclusao();
      return;
    }
    try { localStorage.setItem(meuPaciente.KEY_EXCLUSAO, (v === 'medicos' || v === 'todos') ? v : 'gestor'); } catch (e) {}
    toast('Exclusão de anexos: ' + ({ gestor: 'só o gestor', medicos: 'gestor e médicos', todos: 'todos' }[meuPaciente.regraExclusao()]));
  },
  pintarAjusteExclusao() {
    const sel = document.getElementById('anexos-exclusao');
    if (!sel) return;
    sel.value = meuPaciente.regraExclusao();
    sel.disabled = meuPaciente._perfil() !== 'admin';
  },
  _lerArquivo(file) {
    return new Promise((ok, falha) => {
      const ehPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
      const r = new FileReader();
      r.onerror = () => falha(new Error('não consegui ler ' + file.name));
      r.onload = () => {
        if (ehPdf) { ok({ dataurl: r.result, mime: 'application/pdf', tipo: 'pdf', bytes: file.size }); return; }
        const img = new Image();
        img.onerror = () => falha(new Error('não consegui ler a imagem ' + file.name));
        img.onload = () => {
          const max = prontuario.MAX_DIM || 1600;
          const esc = Math.min(1, max / Math.max(img.width, img.height));
          const w = Math.round(img.width * esc), h = Math.round(img.height * esc);
          const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
          cv.getContext('2d').drawImage(img, 0, 0, w, h);
          const du = cv.toDataURL('image/jpeg', 0.82);
          ok({ dataurl: du, mime: 'image/jpeg', tipo: 'imagem', bytes: Math.round(du.length * 0.75) });
        };
        img.src = r.result;
      };
      r.readAsDataURL(file);
    });
  },
  async incluirAnexos(input) {
    const p = meuPaciente._pac;
    const files = Array.from((input && input.files) || []);
    if (input) input.value = '';
    if (!p || !files.length) return;
    if (meuPaciente.bloqueado(p, 'edicao')) { meuPaciente._avisoBloqueio(p, 'edicao'); return; }
    if (!prontuario._nuvemOk()) { toast('📴 Anexo do cadastro precisa da nuvem: entre na conta e tente de novo.', 'warn'); return; }
    const cat = ((document.getElementById('mp-anexo-cat') || {}).value) || 'Exame';
    const pacId = p._id;
    let ok = 0;
    for (const file of files) {
      const ehImg = String(file.type || '').indexOf('image/') === 0;
      const ehPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
      if (!ehImg && !ehPdf) { toast('Só foto ou PDF: ' + file.name, 'warn'); continue; }
      if (ehPdf && file.size > prontuario.MAX_PDF_NUVEM) { toast('PDF "' + file.name + '" acima de ' + Math.round(prontuario.MAX_PDF_NUVEM / 1048576) + ' MB', 'warn'); continue; }
      try {
        toast('☁️ Enviando ' + file.name + '…');
        const lido = await meuPaciente._lerArquivo(file);
        const attachmentId = prontuario._novoId();
        const up = await prontuario._upload(prontuario._dataurlParaBlob(lido.dataurl, lido.mime), file.name, lido.mime, { attachmentId });
        /* trocou de paciente no meio do envio: não grava no paciente errado */
        if (!meuPaciente._pac || meuPaciente._pac._id !== pacId) return;
        const atual = store.getById('pacientes', pacId);
        if (!atual) return;
        let quem = '';
        try { const u = auth.usuarioAtual && auth.usuarioAtual(); quem = (u && (u.nome || u.email)) || ''; } catch (e) {}
        const doc = { attachment_id: up.attachmentId || attachmentId, nome: file.name, tipo: lido.tipo, mime_type: lido.mime,
          categoria: cat, tamanho: lido.bytes, data: utils.hojeISO(), storage_path: up.path, hash: up.hash || null,
          origem: 'Meu paciente', incluido_por: quem, incluido_em: new Date().toISOString() };
        const docs = (Array.isArray(atual._docs) ? atual._docs : []).concat([doc]);
        const salvo = store.save('pacientes', Object.assign({}, atual, { _docs: docs }));
        try { store.notificarNuvem(salvo, 'Paciente', { silencioso: true }); } catch (e) {}
        if (salvo) meuPaciente._pac = salvo;
        ok++;
      } catch (er) {
        toast('⚠️ Não foi possível anexar ' + file.name + ': ' + (er && er.message || er), 'warn');
      }
    }
    if (ok) {
      toast('📎 ' + ok + ' anexo(s) incluído(s) no cadastro de ' + (p.nome || 'paciente'));
      meuPaciente._painelProprio('📎 Anexos', meuPaciente._htmlAnexos());
      try { meuPaciente.renderTempo(); } catch (e) {}
    }
  },
  excluirAnexo(i) {
    const x = meuPaciente._anexosVistos[i];
    const p = meuPaciente._pac;
    if (!x || !p || x.mod !== 'pacientes') return;
    if (!meuPaciente.podeExcluirAnexo()) { toast('Você não tem permissão para excluir anexos (Ajustes).', 'warn'); return; }
    if (meuPaciente.bloqueado(p, 'edicao')) { meuPaciente._avisoBloqueio(p, 'edicao'); return; }
    if (!confirm('Excluir o anexo "' + ((x.doc && x.doc.nome) || 'anexo') + '" do cadastro?')) return;
    const atual = store.getById('pacientes', p._id);
    if (!atual) return;
    const alvo = x.doc || {};
    const docs = (Array.isArray(atual._docs) ? atual._docs : []).filter(d => !(d && ((alvo.attachment_id && d.attachment_id === alvo.attachment_id) || (alvo.storage_path && d.storage_path === alvo.storage_path))));
    const salvo = store.save('pacientes', Object.assign({}, atual, { _docs: docs }));
    try { store.notificarNuvem(salvo, 'Paciente', { silencioso: true }); } catch (e) {}
    if (salvo) meuPaciente._pac = salvo;
    toast('Anexo retirado do cadastro');
    meuPaciente._painelProprio('📎 Anexos', meuPaciente._htmlAnexos());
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
    /* o portal do paciente passa a recusar quem teve o agendamento bloqueado */
    try { if (window.portalPaciente) portalPaciente.enviarRestritos(); } catch (e) {}
    meuPaciente._pac = salvo;
    meuPaciente._alertados.clear();
    try { modal.close(); } catch (e) {}
    toast('🔒 Bloqueios de ' + p.nome + ' atualizados', 'success');
    meuPaciente._pintar();
  }
};
window.meuPaciente = meuPaciente;
