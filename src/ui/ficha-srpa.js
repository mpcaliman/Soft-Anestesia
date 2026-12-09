'use strict';
/* ============================================================================
   SRPA COMO ÚLTIMA SEÇÃO DA FICHA DE ANESTESIA (pedido dele, 04/12)
   O mesmo que se fez com o TCLE dentro da pré: o formulário do módulo SRPA é
   emprestado enquanto a ficha está na tela, e o registro é o mesmo que o
   módulo SRPA mostra (uma SRPA só, visível nos dois lugares).
     • Em branco (não aberta) não cria SRPA nenhuma.
     • Salvar a ficha salva a SRPA junto.
     • Finalizar a ficha finaliza a SRPA junto SE a alta já foi preenchida;
       paciente ainda na recuperação: a SRPA fica gravada e ligada à ficha,
       "em andamento", e termina-se pelo módulo SRPA ou reabrindo a ficha.
     • Imprimir a ficha (barra enxuta) sai com a SRPA quando ela está ligada.
     • O módulo SRPA continua existindo.
   O gráfico é um só componente com dois contextos (anestesia.graficoUI
   ._contexto): tocar dentro da seção põe o contexto na SRPA; tocar no resto
   da ficha, de volta na anestesia.
============================================================================ */
window.fichaSrpa = (() => {
  /* ESTADO
     ativo        — a seção está aberta e o formulário da SRPA está emprestado
     fichaSecao   — a ficha DONA da SRPA que está na seção (a gravação usa este
                    id, nunca o que estiver no formulário da ficha no momento)
     abaDoModulo  — a aba de rascunho que o módulo SRPA tinha ativa antes do
                    empréstimo: enquanto emprestado, nenhuma aba do módulo fica
                    ativa (nada da seção é escrito no rascunho de outro paciente)
                    e, na devolução, a aba volta com o conteúdo dela
     sujo         — há edição da SRPA ainda não gravada */
  let ativo = false, origem = null, fichaSecao = null, abaDoModulo, sujo = false, timer = null;
  const formSrpa = () => document.getElementById('form-recuperacao');
  const formFicha = () => document.getElementById('form-anestesia');
  const host = () => document.getElementById('ficha-srpa-host');
  const val = (f, n) => { const el = f && f.querySelector('[name="' + n + '"]'); return el ? String(el.value || '').trim() : ''; };
  const temRasc = () => typeof rascunhos !== 'undefined' && rascunhos.FORMS && rascunhos.FORMS.recuperacao;
  /* o "alterações não salvas" é da FICHA: mexer na SRPA não pode zerá-lo */
  function semMexerNoSujo(fn) {
    let d = false;
    try { d = !!state.dirty; } catch (e) {}
    try { return fn(); } finally { try { if (d) markDirty(); } catch (e) {} }
  }
  function ctxSrpa() { try { anestesia.graficoUI._contexto = 'recuperacao'; } catch (e) {} }
  function ctxFicha() { try { anestesia.graficoUI._contexto = 'anestesia'; } catch (e) {} }

  function emprestar() {
    const f = formSrpa(), h = host();
    if (!f || !h || h.contains(f)) return;
    /* o que estava no módulo SRPA fica guardado na aba DELE antes de sair */
    if (temRasc()) {
      try { rascunhos.salvarAtual('recuperacao'); } catch (e) {}
      try { abaDoModulo = rascunhos.ativo('recuperacao') || null; rascunhos.setAtivo('recuperacao', null); } catch (e) {}
    }
    if (!origem) origem = { pai: f.parentNode, prox: f.nextSibling };
    h.appendChild(f);
    f.classList.add('ficha-srpa-embutida');
  }
  function devolver() {
    const f = formSrpa();
    try { recuperacao._linkPendente = null; } catch (e) {}
    if (!f || !origem || !origem.pai || origem.pai.contains(f)) return;
    origem.pai.insertBefore(f, origem.prox && origem.prox.parentNode === origem.pai ? origem.prox : null);
    f.classList.remove('ficha-srpa-embutida');
    /* a aba que o módulo tinha volta, com o conteúdo dela */
    if (temRasc() && abaDoModulo !== undefined) {
      semMexerNoSujo(() => {
        try {
          if (abaDoModulo) rascunhos.setAtivo('recuperacao', abaDoModulo);
          const r = abaDoModulo ? rascunhos.list('recuperacao').find(x => x.id === abaDoModulo) : null;
          if (r && r.dados) rascunhos._restaurar('recuperacao', r.dados); else rascunhos._zerar('recuperacao');
          rascunhos.renderAbas('recuperacao');
        } catch (e) {}
      });
    }
    abaDoModulo = undefined;
  }
  function fichaAtual() {
    const id = val(formFicha(), '_id');
    return id ? store.getById('anestesia', id) : null;
  }
  function srpaDe(fichaId) {
    const d = fichaId ? store.getById('anestesia', fichaId) : null;
    const sid = d && d._links && d._links.recuperacao_id;
    return sid ? store.getById('recuperacao', sid) : null;
  }
  function srpaLigada() { const d = fichaAtual(); return d ? srpaDe(d._id) : null; }
  function temSrpaLigada() { return !!srpaLigada(); }
  function altaPreenchida() { return !!val(formSrpa(), 'alta'); }
  function pintar() {
    const b = document.getElementById('ficha-srpa-abrir'), s = document.getElementById('ficha-srpa-estado');
    if (b) b.style.display = ativo ? 'none' : '';
    const au = document.getElementById('ficha-srpa-auto'); if (au) au.style.display = ativo ? 'none' : '';
    const pp = document.getElementById('ficha-srpa-padrao'); if (pp) pp.style.display = ativo ? '' : 'none';
    const h = host(); if (h) h.style.display = ativo ? '' : 'none';
    if (s) {
      let txt = 'Não incluída — a ficha sai sozinha.';
      if (ativo) txt = altaPreenchida()
        ? '✅ Incluída, com a alta preenchida — será finalizada junto com a ficha.'
        : '🛏️ Incluída — paciente ainda na recuperação: ao finalizar a ficha, a SRPA fica "em andamento" (termine pelo módulo SRPA ou reabrindo a ficha).';
      s.textContent = txt;
    }
  }

  /* grava a SRPA da seção, ligada à ficha dona dela */
  function gravar(opts) {
    opts = opts || {};
    if (!ativo || !fichaSecao) return null;
    const f = formSrpa(); if (!f || !host() || !host().contains(f)) return null;
    if (!val(f, 'nome') || !val(f, 'data')) return null;
    const ficha = store.getById('anestesia', fichaSecao);
    if (!ficha) return null;
    const sidForm = val(f, '_id'), sidLig = ficha._links && ficha._links.recuperacao_id;
    if (sidForm && sidLig && sidForm !== sidLig) return null;
    const finalizar = opts.finalizar === true && altaPreenchida();
    clearTimeout(timer);
    semMexerNoSujo(() => {
      try {
        recuperacao._linkPendente = { mod: 'anestesia', id: fichaSecao };
        recuperacao.salvar({ finalizar, auto: !!opts.auto, _dupOk: true, _dentroDaFicha: true });
      } catch (e) {}
      finally { try { recuperacao._linkPendente = null; } catch (e) {} }
    });
    sujo = false;
    const sid = val(f, '_id') || ((store.getById('anestesia', fichaSecao) || {})._links || {}).recuperacao_id || '';
    pintar();
    return { srpa: sid ? store.getById('recuperacao', sid) : null, finalizou: finalizar };
  }
  function salvarSeSujo() {
    clearTimeout(timer);
    if (ativo && sujo) gravar({ auto: true });
  }
  function fecharSecao() {
    devolver();
    ativo = false; fichaSecao = null; sujo = false;
    clearTimeout(timer);
    pintar();
  }

  /* abre a seção: a SRPA já ligada à ficha, ou uma nova com os dados dela */
  function abrir(opts) {
    opts = opts || {};
    let ficha = fichaAtual();
    if (!ficha) {
      if (!val(formFicha(), 'paciente_nome')) { toast('Preencha o paciente da ficha antes de incluir a SRPA.', 'warn'); return false; }
      try { anestesia.salvar({ auto: true }); } catch (e) {}
      ficha = fichaAtual();
      if (!ficha) { toast('Salve a ficha antes de incluir a SRPA.', 'warn'); return false; }
    }
    if (ativo && fichaSecao && fichaSecao !== ficha._id) { salvarSeSujo(); fecharSecao(); }
    if (ativo && fichaSecao === ficha._id) { pintar(); return true; }
    emprestar();
    fichaSecao = ficha._id;
    const s = srpaDe(ficha._id);
    semMexerNoSujo(() => {
      if (s) { try { recuperacao.carregar(s); } catch (e) {} }
      else {
        try { recuperacao._zerar(); } catch (e) {}
        try { modelos.importarRegistro('recuperacao', 'anestesia', ficha._id); } catch (e) {}
        try { recuperacao._linkPendente = null; } catch (e) {}
        const f = formSrpa();
        const ent = f && f.querySelector('[name="entrada"]');
        if (ent && !ent.value) { try { ent.value = utils.horaAtual(); } catch (e) {} }
        const dt = f && f.querySelector('[name="data"]');
        if (dt && !dt.value) { try { dt.value = (ficha.data_anestesia || utils.hojeISO()); } catch (e) {} }
      }
    });
    ativo = true; sujo = false;
    pintar();
    const f = formSrpa();
    if (f && !f._fichaSrpaLigado) {
      f._fichaSrpaLigado = true;
      const mexeu = () => {
        pintar();
        if (!ativo || !host() || !host().contains(f)) return;
        sujo = true;
        clearTimeout(timer);
        timer = setTimeout(() => { try { if (ativo && sujo) gravar({ auto: true }); } catch (e) {} }, 2500);
      };
      f.addEventListener('change', mexeu); f.addEventListener('input', mexeu);
    }
    setTimeout(() => { ctxSrpa(); try { recuperacao.grafico.atualizar(); } catch (e) {} ctxFicha(); }, 60);
    ctxFicha();
    /* incluiu pelo botão: a seção e os campos da SRPA aparecem abertos */
    if (!opts.silencioso) {
      try { document.getElementById('ficha-srpa-card').classList.remove('collapsed'); } catch (e) {}
      try { (formSrpa() || document).querySelectorAll('.card.collapsed').forEach(c => c.classList.remove('collapsed')); } catch (e) {}
      try { document.getElementById('ficha-srpa-card').scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (e) {}
    }
    return true;
  }
  function fechar() { salvarSeSujo(); fecharSecao(); }
  /* ⚡ SRPA automática sem intercorrências — o mesmo fluxo de sempre
     (anestesia._srpaAutomatica): só a entrada e a alta, sai finalizada e
     ligada à ficha. A ficha precisa estar gravada. */
  function automatica() {
    let ficha = fichaAtual();
    if (!ficha) {
      if (!val(formFicha(), 'paciente_nome')) { toast('Preencha o paciente da ficha antes da SRPA.', 'warn'); return false; }
      try { anestesia.salvar({ auto: true }); } catch (e) {}
      ficha = fichaAtual();
      if (!ficha) { toast('Salve a ficha antes da SRPA.', 'warn'); return false; }
    }
    if (srpaDe(ficha._id)) { abrir(); toast('Esta ficha já tem SRPA — aberta aqui para revisar.', 'info'); return false; }
    try { anestesia._srpaAutomatica(ficha._id); return true; } catch (e) { return false; }
  }

  /* chamado por anestesia.salvar depois de gravar a ficha */
  function aoSalvarFicha(fichaSalva, opts) {
    opts = opts || {};
    if (!ativo || !fichaSalva) return null;
    if (fichaSecao && fichaSalva._id !== fichaSecao) return null;
    if (opts.auto) { salvarSeSujo(); return null; }
    const r = gravar({ finalizar: opts.finalizar === true });
    if (r && r.srpa && opts.finalizar && !r.finalizou) {
      try { toast('🛏️ SRPA gravada em andamento — finalize na alta (módulo SRPA ou reabrindo a ficha)', 'info'); } catch (e) {}
    }
    ctxFicha();
    return r && r.srpa;
  }
  function aoCarregarFicha(item) {
    /* só com a ficha NA TELA: a impressão conjunta e o fechamento carregam a
       ficha por baixo estando em outro módulo (inclusive no da SRPA) */
    try { if (state.currentModule !== 'anestesia') return; } catch (e) { return; }
    if (item && item._id && srpaDe(item._id)) abrir({ silencioso: true });
  }
  /* a ficha da tela vai ser trocada/limpa: a SRPA dela grava o que falta e o
     formulário volta ao módulo SRPA — nunca é zerada sem gravar */
  function aoZerarFicha() { if (ativo) { salvarSeSujo(); fecharSecao(); } }
  function aoNavegar(mod) {
    if (mod === 'recuperacao') { if (ativo) { salvarSeSujo(); fecharSecao(); } }
    else if (mod === 'anestesia') {
      if (!ativo && srpaLigada()) abrir({ silencioso: true });
    }
  }
  /* antes de imprimir ficha + SRPA (que relê a SRPA gravada) */
  function antesDeImprimir() { salvarSeSujo(); }
  /* contexto do gráfico segue onde a pessoa está mexendo */
  if (typeof document !== 'undefined') {
    const seguir = ev => {
      try {
        if (!ativo || !ev.target || !ev.target.closest) return;
        if (ev.target.closest('#ficha-srpa-host')) ctxSrpa();
        else if (ev.target.closest('#form-anestesia')) ctxFicha();
      } catch (e) {}
    };
    document.addEventListener('pointerdown', seguir, true);
    document.addEventListener('focusin', seguir, true);
  }
  /* 🧪 da SRPA a partir do botão da seção: o gráfico é o da SRPA */
  function preencherPadrao() {
    ctxSrpa();
    try { recuperacao.preencherPadrao(); } finally { ctxFicha(); }
    sujo = true;
  }
  /* ⚡ com a ficha ainda aberta: a SRPA automática entra NA SEÇÃO (entrada,
     alta, vitais padrão, Aldrete/PADSS, textos, quem assina) e fica gravada,
     sem finalizar — o Finalizar da ficha finaliza as duas e abre a cobrança */
  function preencherAutomatica(o) {
    o = o || {};
    if (!abrir({ silencioso: true })) return false;
    const f = formSrpa(); if (!f) return false;
    const set = (n, v) => { const el = f.querySelector('[name="' + n + '"]'); if (el && v != null && v !== '') el.value = v; };
    set('entrada', o.entrada); set('alta', o.alta); set('procedencia', 'Centro cirúrgico');
    ctxSrpa();
    try { recuperacao.gerarPadraoNormal({ entrada: o.entrada, alta: o.alta, silent: true, base: o.base || {} }); } catch (e) {}
    finally { ctxFicha(); }
    if (o.responsavel) {
      set('responsavel', o.responsavel);
      try { assinatura.aplicarCarimboPorNome('sig-recuperacao', o.responsavel, 'form-recuperacao'); } catch (e) {}
    }
    if (o.crm) set('registro', o.crm);
    try {
      const dEl = f.querySelector('[name="assinatura_dataurl"]');
      if (dEl && !dEl.value && o.assinaturaDataurl) assinatura._aplicarCarimbo('sig-recuperacao', o.assinaturaDataurl, 'form-recuperacao');
    } catch (e) {}
    sujo = true;
    salvarSeSujo();
    pintar();
    return true;
  }
  return { abrir, fechar, automatica, preencherPadrao, preencherAutomatica, aoSalvarFicha, aoCarregarFicha, aoZerarFicha, aoNavegar, antesDeImprimir, salvarSeSujo, temSrpaLigada,
    ativo: () => ativo, pintar, ctxFicha };
})();
