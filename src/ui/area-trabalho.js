'use strict';
/* ============================================================================
   PACOTE 04/12 (pedidos dele)
     1. ajustesSalvar — botão 💾 Salvar em Ajustes, com confirmação visível.
     2. barraEnxuta  — nos documentos clínicos, a barra de cima (e a do fim,
        que é espelho dela) fica só com Novo · Salvar · Finalizar · Limpar ·
        Imprimir/PDF · Recolher/Expandir · ☰. O ☰ abre uma janela com todos
        os outros botões do módulo — e o 🗑️ Apagar documento.
     3. emBranco     — entrar no módulo PELO MENU abre a tela em branco (como
        clicar em Novo). O que estava aberto fica guardado na aba de rascunho;
        nada se perde. Entrar por um paciente/registro continua abrindo ele.
     4. areaTrabalho — módulo "Área de trabalho": Novo (pré, consulta, dor,
        ficha, SRPA), cada um numa aba; as abas abertas de todos os módulos
        numa faixa só; e o que está pendente hoje.
   Nada aqui duplica regra: os botões do ☰ acionam o botão original, e as
   abas são os rascunhos que cada módulo já tinha (rascunhos.*).
============================================================================ */

/* ---------------------------------------------------------------- 1 ---- */
window.ajustesSalvar = (() => {
  const KEY = 'medsys.v7.ajustes.salvoEm';
  let sujo = false;
  const hora = d => d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  function pintar() {
    const st = document.getElementById('ajustes-salvar-estado');
    const b = document.getElementById('ajustes-salvar-btn');
    if (b) b.classList.toggle('ajs-sujo', sujo);
    if (!st) return;
    if (sujo) { st.textContent = '● Alterações não salvas'; st.className = 'ajs-estado ajs-pendente'; return; }
    let quando = '';
    try { quando = localStorage.getItem(KEY) || ''; } catch (e) {}
    st.textContent = quando ? '✅ Salvo às ' + hora(new Date(quando)) : '';
    st.className = 'ajs-estado';
  }
  function montar() {
    const mod = document.getElementById('module-ajustes');
    if (!mod || document.getElementById('ajustes-salvar-barra')) return;
    const barra = document.createElement('div');
    barra.id = 'ajustes-salvar-barra';
    barra.className = 'ajustes-salvar-barra no-print';
    const b = document.createElement('button');
    b.type = 'button'; b.id = 'ajustes-salvar-btn'; b.className = 'btn btn-success';
    b.innerHTML = '<span class="icon">💾</span> Salvar ajustes';
    b.title = 'Aplica e grava todas as mudanças desta tela (e envia à nuvem da clínica)';
    b.addEventListener('click', () => { salvar(); });
    const st = document.createElement('span');
    st.id = 'ajustes-salvar-estado'; st.className = 'ajs-estado';
    barra.appendChild(b); barra.appendChild(st);
    mod.appendChild(barra);
    const marcar = ev => {
      const t = ev.target;
      if (!t || !t.closest || t.closest('#ajustes-salvar-barra')) return;
      if (!/^(INPUT|SELECT|TEXTAREA)$/.test(t.tagName) || t.type === 'file' || t.type === 'search') return;
      if (!sujo) { sujo = true; pintar(); }
    };
    mod.addEventListener('input', marcar, true);
    mod.addEventListener('change', marcar, true);
    pintar();
  }
  async function salvar() {
    const mod = document.getElementById('module-ajustes');
    /* o campo que está sendo digitado ainda não "mudou": sair dele aplica */
    try {
      const a = document.activeElement;
      if (a && mod && mod.contains(a) && /^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName)) {
        a.dispatchEvent(new Event('change', { bubbles: true }));
        a.blur();
      }
    } catch (e) {}
    let nuvem = null;
    try { if (typeof configSync !== 'undefined' && configSync.enviar) nuvem = await configSync.enviar(); } catch (e) { nuvem = false; }
    try { if (typeof clinicaSync !== 'undefined' && clinicaSync.enviar) await clinicaSync.enviar(); } catch (e) {}
    let logado = false;
    try { logado = !!(cloud.estaConfigurado() && cloud.estaLogado()); } catch (e) {}
    const agora = new Date();
    try { localStorage.setItem(KEY, agora.toISOString()); } catch (e) {}
    sujo = false;
    pintar();
    const b = document.getElementById('ajustes-salvar-btn');
    if (b) { b.classList.add('ajs-ok'); setTimeout(() => b.classList.remove('ajs-ok'), 1600); }
    try {
      if (logado && nuvem === false) toast('💾 Ajustes salvos neste aparelho às ' + hora(agora) + ' — a nuvem não confirmou; sobem na próxima sincronização.', 'warn');
      else toast('✅ Ajustes salvos às ' + hora(agora), 'success');
    } catch (e) {}
    return true;
  }
  if (typeof document !== 'undefined') {
    if (document.readyState !== 'loading') setTimeout(montar, 0);
    else document.addEventListener('DOMContentLoaded', montar);
  }
  return { montar, salvar, pintar, sujo: () => sujo };
})();

/* ---------------------------------------------------------------- 2 ---- */
window.barraEnxuta = (() => {
  const MODS = ['pre', 'consulta', 'anestesia', 'recuperacao', 'termo'];
  const ROT = { pre: 'avaliação pré-anestésica', consulta: 'consulta', anestesia: 'ficha de anestesia', recuperacao: 'SRPA', termo: 'termo (TCLE)', financeiro: 'financeiro' };
  /* FINANCEIRO ENXUTO (pedido de 08/12): à vista só o que se usa todo dia —
     Novo · Sem lançamento · Conciliação · Relatórios · Fechar caixa · ☰.
     Importar, Unimed, Juntar, extrato, valores pagos, relatório, busca,
     impressão e exportação moram no ☰. */
  const FIN = [['novo', /^\s*financeiro\.novoRegistro\s*(\(|$)/], ['semlanc', /^\s*financeiro\.semLancamentoAbrir\s*(\(|$)/],
    ['conc', /^\s*financeiro\.conciliar\s*(\(|$)/], ['rel', /^\s*financeiro\.relatorios\s*(\(|$)/], ['caixa', /^\s*financeiro\.caixa\.abrir\s*(\(|$)/]];
  const EXTRAS = ['financeiro'];
  const acaoDe = b => String((b && (b.getAttribute('data-soft-name-click') || b.getAttribute('onclick'))) || '');
  const ESSENCIAIS = ['novo', 'salvar', 'finalizar', 'limpar'];
  function papel(b, mod) {
    if (!b || b.tagName !== 'BUTTON') return null;
    if (/^btn-expandir-/.test(b.id || '')) return 'expandir';
    if (b.dataset && b.dataset.beProprio) return b.dataset.beProprio;
    const a = acaoDe(b);
    if (mod === 'financeiro') { const f = FIN.find(x => x[1].test(a)); return f ? f[0] : null; }
    const m = new RegExp('^\\s*' + mod + '\\.(novo|nova|salvar|finalizar|limpar)\\s*(\\(|$)').exec(a);
    if (m) return m[1] === 'nova' ? 'novo' : m[1];
    return null;
  }
  function ativo(mod) { return MODS.indexOf(mod) >= 0 || EXTRAS.indexOf(mod) >= 0; }
  const _obs = {};
  function arrumar(mod) {
    const modulo = document.getElementById('module-' + mod);
    const bar = modulo && modulo.querySelector('.action-bar');
    if (!bar) return;
    /* as mudanças feitas AQUI não podem acordar o observador de novo — era um
       laço sem fim (e a barra do fim, espelho desta, refeita sem parar) */
    const obs = _obs[mod];
    if (obs) obs.disconnect();
    try { _arrumar(mod, bar); }
    finally { if (obs) { obs.takeRecords(); obs.observe(bar, { childList: true }); } }
  }
  function _arrumar(mod, bar) {
    let oculto = bar.querySelector(':scope > .be-mais');
    if (!oculto) {
      oculto = document.createElement('div');
      oculto.className = 'be-mais'; oculto.hidden = true;
      bar.appendChild(oculto);
    }
    const fin = mod === 'financeiro';
    if (!fin && !bar.querySelector(':scope > [data-be-proprio="imprimir"]')) {
      const imp = document.createElement('button');
      imp.type = 'button'; imp.className = 'btn';
      imp.dataset.beProprio = 'imprimir';
      imp.innerHTML = '<span class="icon">🖨️</span> Imprimir / PDF';
      imp.title = mod === 'anestesia' ? 'Visualizar e imprimir — com a SRPA junto quando ela estiver ligada'
        : mod === 'pre' ? 'Visualizar e imprimir — com o TCLE junto quando ele estiver ligado' : 'Visualizar e imprimir';
      imp.addEventListener('click', ev => { ev.preventDefault(); imprimir(mod); });
      bar.appendChild(imp);
    }
    if (!bar.querySelector(':scope > [data-be-proprio="menu"]')) {
      const mb = document.createElement('button');
      mb.type = 'button'; mb.className = 'btn be-menu-btn';
      mb.dataset.beProprio = 'menu';
      mb.innerHTML = '☰';
      mb.title = fin ? 'Mais opções: importar, Unimed, juntar, extrato, relatório, buscar, imprimir, exportar…' : 'Mais opções: carregar, buscar, exportar, apagar…';
      mb.setAttribute('aria-label', 'Mais opções');
      mb.addEventListener('click', ev => { ev.preventDefault(); abrirMenu(mod); });
      bar.appendChild(mb);
    }
    /* o resto (inclusive o que outros módulos injetam depois) vai para o ☰ */
    const vistos = new Set();
    Array.from(bar.children).forEach(el => {
      if (el === oculto) return;
      const p = papel(el, mod);
      /* sem papel essencial, ou papel repetido: vai para o ☰ */
      if (!p || vistos.has(p)) { oculto.appendChild(el); return; }
      vistos.add(p);
    });
    /* ordem pedida: Novo · Salvar · Finalizar · Limpar · Imprimir · Recolher/Expandir · ☰
       — só mexe se estiver fora de ordem */
    const ordem = fin ? ['novo', 'semlanc', 'conc', 'rel', 'caixa', 'expandir', 'menu'] : ['novo', 'salvar', 'finalizar', 'limpar', 'imprimir', 'expandir', 'menu'];
    const desejado = ordem.map(p => Array.from(bar.children).find(x => x !== oculto && papel(x, mod) === p)).filter(Boolean).concat([oculto]);
    const atual = Array.from(bar.children);
    if (desejado.length !== atual.length || desejado.some((el, i) => atual[i] !== el)) {
      desejado.forEach(el => bar.appendChild(el));
    }
    bar.classList.add('be-enxuta');
  }
  function imprimir(mod) {
    try {
      if (mod === 'anestesia' && window.fichaSrpa && fichaSrpa.temSrpaLigada()) {
        /* a impressão conjunta relê a SRPA gravada: grava antes o que falta,
           e não deixa a releitura zerar o "não salvo" da ficha nem o gráfico */
        try { fichaSrpa.antesDeImprimir(); } catch (e) {}
        let d = false; try { d = !!state.dirty; } catch (e) {}
        try { anestesia.imprimirComSrpa(); } finally { try { if (d) markDirty(); } catch (e) {} try { fichaSrpa.ctxFicha(); } catch (e) {} }
        return;
      }
      if (mod === 'pre' && window.preTcle && preTcle.temTermoLigado && preTcle.temTermoLigado()) { printPreview.preTermoDaTela(); return; }
    } catch (e) {}
    try { printPreview.abrir(); } catch (e) { toast('Não consegui abrir a impressão: ' + (e.message || ''), 'error'); }
  }
  function _itensDoMenu(mod) {
    const bar = document.querySelector('#module-' + mod + ' .action-bar');
    const oculto = bar && bar.querySelector(':scope > .be-mais');
    if (!oculto) return [];
    return Array.from(oculto.querySelectorAll('button')).filter(b =>
      !b.closest('.dropdown-menu') && !(b.parentElement && b.parentElement.classList.contains('dropdown')) &&
      b.style.display !== 'none' && !b.hidden && !b.disabled);
  }
  function abrirMenu(mod) {
    const itens = _itensDoMenu(mod);
    const e = utils.escapeHTML;
    const corpo = '<div class="be-menu-lista">' +
      itens.map((b, i) => '<button type="button" class="btn be-menu-item" data-be-i="' + i + '" title="' + utils.escapeAttr(b.title || '') + '">' +
        b.innerHTML + '</button>').join('') +
      (mod === 'financeiro' ? '' :
        '<button type="button" class="btn be-menu-item" data-be-acao="carregar"><span class="icon">📂</span> Carregar / Buscar</button>' +
        (document.querySelector('#form-' + mod + ' .form-toolbar') ? '<button type="button" class="btn be-menu-item" data-be-acao="reaproveitar"><span class="icon">♻️</span> Mostrar / ocultar "Reaproveitar"</button>' : '') +
        '<button type="button" class="btn btn-danger be-menu-item" data-be-acao="apagar"><span class="icon">🗑️</span> Apagar documento</button>') +
      '</div>';
    modal.open('☰ Mais opções — ' + e(ROT[mod] || mod), corpo, '<button type="button" class="btn" data-be-acao="fechar">Fechar</button>');
    const raiz = document.getElementById('modal') || document;
    raiz.querySelectorAll('[data-be-i]').forEach(btn => btn.addEventListener('click', () => {
      const orig = itens[Number(btn.dataset.beI)];
      modal.close();
      if (orig) setTimeout(() => { try { orig.click(); } catch (er) {} }, 0);
    }));
    raiz.querySelectorAll('[data-be-acao]').forEach(btn => btn.addEventListener('click', () => {
      const a = btn.dataset.beAcao;
      modal.close();
      if (a === 'apagar') setTimeout(() => apagar(mod), 0);
      else if (a === 'carregar') setTimeout(() => { try { historico.abrir(mod); } catch (er) {} }, 0);
      else if (a === 'reaproveitar') setTimeout(() => { try { acoesUI.alternar(mod); } catch (er) {} }, 0);
    }));
  }
  function _idAtual(mod) {
    const f = document.getElementById('form-' + mod);
    return ((f && f.querySelector('[name="_id"]')) || {}).value || '';
  }
  function _zerarTela(mod) {
    try {
      if (typeof rascunhos !== 'undefined' && rascunhos.FORMS[mod]) { rascunhos.removerAtivo(mod); return; }
    } catch (e) {}
    try { if (mod === 'anestesia') anestesia.limparSilencioso(); else if (window[mod] && window[mod]._zerar) window[mod]._zerar(); } catch (e) {}
    try { ui.atualizarDocStatus(mod, null); } catch (e) {}
  }
  function apagar(mod) {
    /* a mesma permissão que esconde os botões de editar/excluir originais */
    try { if (auth.estaLogado && auth.estaLogado() && auth.podeEditar && !auth.podeEditar(mod)) { toast('Você não tem permissão para apagar documentos deste módulo.', 'warn'); return false; } } catch (e) {}
    try { if (typeof meuPaciente !== 'undefined' && meuPaciente.guardaEdicao && meuPaciente.guardaEdicao(mod)) return false; } catch (e) {}
    const id = _idAtual(mod);
    if (!id) { toast('Este documento ainda não foi salvo — não há o que apagar. Use 🗑️ Limpar para esvaziar a tela.', 'info'); return false; }
    const rec = store.getById(mod, id);
    if (!rec) { toast('Documento não encontrado neste aparelho.', 'warn'); return false; }
    if (rec._finalizado) {
      modal.open('🔒 Documento finalizado',
        '<p style="font-size:.9rem;margin:0 0 8px">Documento <b>finalizado</b> é registro permanente do prontuário e não pode ser apagado.</p>' +
        '<p style="font-size:.86rem;color:var(--text-soft);margin:0">Para corrigir, use um <b>adendo/correção</b>: o original fica preservado e a correção sai na ficha.</p>',
        '<button type="button" class="btn btn-primary" data-be-adendo="1">📝 Corrigir com adendo</button><button type="button" class="btn" data-be-fechar="1">Fechar</button>');
      const raiz = document.getElementById('modal') || document;
      const ad = raiz.querySelector('[data-be-adendo]'), fc = raiz.querySelector('[data-be-fechar]');
      if (ad) ad.addEventListener('click', () => { modal.close(); setTimeout(() => { try { adendos.abrir(mod); } catch (e) {} }, 0); });
      if (fc) fc.addEventListener('click', () => modal.close());
      return false;
    }
    let nome = '';
    try { nome = historico._nomeDe(mod, rec) || ''; } catch (e) {}
    if (!window.confirm('Apagar ' + (ROT[mod] || 'documento') + (nome ? ' de "' + nome + '"' : '') + '?\n\nEle vai para a Lixeira e pode ser recuperado por 30 dias.')) return false;
    if (store.delete(mod, id) === false) return false;
    try { store.notificarNuvem(rec, 'Exclusão do registro'); } catch (e) {}
    _zerarTela(mod);
    try { if (window.preTcle && mod === 'pre') preTcle.aoZerarPre(); } catch (e) {}
    try { if (window.fichaSrpa && mod === 'anestesia') fichaSrpa.aoZerarFicha(); } catch (e) {}
    toast('🗑️ Documento apagado — fica 30 dias na Lixeira (Ajustes → Armazenamento)', 'success');
    return true;
  }
  function instalar() {
    MODS.concat(EXTRAS).forEach(mod => {
      const bar = document.querySelector('#module-' + mod + ' .action-bar');
      if (!bar || bar._beLigado) return;
      bar._beLigado = true;
      arrumar(mod);
      try { if (typeof acoesUI !== 'undefined') acoesUI._aplicar(mod); } catch (e) {}
      let agendado = false;
      const obs = new MutationObserver(() => {
        if (agendado) return;
        agendado = true;
        setTimeout(() => { agendado = false; try { arrumar(mod); } catch (e) {} }, 0);
      });
      _obs[mod] = obs;
      obs.observe(bar, { childList: true });
    });
  }
  if (typeof document !== 'undefined') {
    if (document.readyState !== 'loading') setTimeout(instalar, 0);
    else document.addEventListener('DOMContentLoaded', instalar);
  }
  return { MODS, ativo, instalar, arrumar, abrirMenu, apagar, imprimir, papel, _itensDoMenu };
})();

/* ---------------------------------------------------------------- 3 ---- */
window.emBranco = (() => {
  const MODS = ['pre', 'consulta', 'anestesia', 'recuperacao', 'termo'];
  let pedido = null;
  function _form(mod) { return document.getElementById('form-' + mod); }
  function vazio(mod) {
    const f = _form(mod);
    if (!f) return true;
    const id = f.querySelector('[name="_id"]');
    if (id && id.value) return false;
    return !['nome', 'paciente_nome', 'nome_paciente'].some(n => {
      const el = f.querySelector('[name="' + n + '"]');
      return el && String(el.value || '').trim();
    });
  }
  /* deixa a tela em branco SEM perder o que estava nela */
  function zerar(mod) {
    if (MODS.indexOf(mod) < 0 || vazio(mod)) return false;
    /* TCLE dentro da pré: o termo (com a assinatura do paciente) não tem aba
       de rascunho — a pré aberta fica como está, nada se perde */
    if (mod === 'pre' && window.preTcle && preTcle.ativo()) return false;
    /* SRPA dentro da ficha: grava o que falta antes (a seção devolve o
       formulário ao módulo SRPA quando a ficha é trocada) */
    if (mod === 'anestesia' && window.fichaSrpa && fichaSrpa.ativo()) { try { fichaSrpa.salvarSeSujo(); } catch (e) {} }
    if (typeof rascunhos !== 'undefined' && rascunhos.FORMS[mod]) {
      try { rascunhos.salvarAtual(mod); } catch (e) {}
      const ativoId = rascunhos.ativo(mod);
      const lista = rascunhos.list(mod);
      const atual = lista.find(r => r.id === ativoId);
      if (!atual || !rascunhos.temConteudo(mod, atual)) {
        /* a aba ativa não guarda nada (ex.: ficha finalizada aberta só para
           ver): basta limpar a tela */
        rascunhos._zerar(mod);
      } else {
        const vaga = lista.find(r => r.id !== ativoId && !rascunhos.temConteudo(mod, r));
        if (vaga) rascunhos.ativar(mod, vaga.id);
        else rascunhos.novo(mod, { silencioso: true });
      }
      try { rascunhos.renderAbas(mod); } catch (e) {}
    } else if (mod === 'termo') {
      /* o termo não tem aba de rascunho: só fica em branco se o que está na
         tela estiver GRAVADO — senão a tela fica como está */
      const f = _form('termo');
      const idAntes = ((f && f.querySelector('[name="_id"]')) || {}).value || '';
      if (!idAntes) {
        try { termo.salvar({ auto: true, _dupOk: true }); } catch (e) {}
        const idDepois = ((f && f.querySelector('[name="_id"]')) || {}).value || '';
        if (!idDepois) { try { toast('O termo aberto ainda não foi salvo — ele continua na tela.', 'info'); } catch (e) {} return false; }
      } else {
        let rec = null; try { rec = store.getById('termo', idAntes); } catch (e) {}
        if (rec && !rec._finalizado && state.dirty) { try { termo.salvar({ auto: true, _dupOk: true }); } catch (e) {} }
      }
      try { termo._zerar(); } catch (e) {}
    }
    try { markClean(); } catch (e) {}
    return true;
  }
  function marcarPedido(mod) { pedido = { mod, t: Date.now() }; }
  function depoisDeNavegar(mod) {
    const p = pedido; pedido = null;
    if (!p || p.mod !== mod || Date.now() - p.t > 3000) return false;
    return zerar(mod);
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('click', ev => {
      try {
        const a = ev.target && ev.target.closest ? ev.target.closest('.nav-item[data-module], .bottom-nav [data-module], [data-nav-menu][data-module]') : null;
        if (a && MODS.indexOf(a.getAttribute('data-module')) >= 0) marcarPedido(a.getAttribute('data-module'));
      } catch (e) {}
    }, true);
  }
  return { MODS, vazio, zerar, marcarPedido, depoisDeNavegar };
})();

/* ---------------------------------------------------------------- 4 ---- */
window.areaTrabalho = (() => {
  const MOD = 'trabalho';
  const TIPOS = [
    { k: 'pre', mod: 'pre', ico: '📋', rot: 'Pré-anestésico' },
    { k: 'consulta', mod: 'consulta', ico: '🩺', rot: 'Consulta' },
    { k: 'dor', mod: 'consulta', ico: '💢', rot: 'Dor', tipo: 'consulta_dor' },
    { k: 'anestesia', mod: 'anestesia', ico: '💉', rot: 'Ficha de anestesia' },
    { k: 'recuperacao', mod: 'recuperacao', ico: '🛏️', rot: 'SRPA' }
  ];
  const ROT_MOD = { pre: 'Pré', consulta: 'Consulta', anestesia: 'Ficha', recuperacao: 'SRPA' };
  /* ícones dos módulos de apoio na própria Área de trabalho */
  const ATALHOS = [
    { mod: 'conectado', ico: '📲', rot: 'Paciente conectado' },
    { mod: 'contabil', ico: '🧾', rot: 'Contábil' },
    { mod: 'agenda', ico: '📅', rot: 'Agenda' },
    { mod: 'ajustes', ico: '⚙️', rot: 'Ajustes' }
  ];
  const esc = s => utils.escapeHTML(String(s == null ? '' : s));

  /* ➕ Novo: abre o módulo numa aba (rascunho) nova, em branco */
  function novo(k) {
    const t = TIPOS.find(x => x.k === k);
    if (!t) return false;
    try { if (auth.estaLogado && auth.estaLogado() && !auth.podeAcessar(t.mod)) { toast('Você não tem acesso a este módulo.', 'warn'); return false; } } catch (e) {}
    ui.navegar(t.mod);
    try {
      if (typeof rascunhos !== 'undefined' && rascunhos.FORMS[t.mod]) {
        try { rascunhos.salvarAtual(t.mod); } catch (e) {}
        const ativoId = rascunhos.ativo(t.mod);
        const atual = rascunhos.list(t.mod).find(r => r.id === ativoId);
        if (atual && !rascunhos.temConteudo(t.mod, atual) && emBranco.vazio(t.mod)) rascunhos._zerar(t.mod);
        else rascunhos.novo(t.mod, { silencioso: true });
        rascunhos.renderAbas(t.mod);
      }
    } catch (e) {}
    if (t.tipo) {
      try {
        const sel = document.querySelector('#form-consulta [name="tipo_atendimento"]');
        if (sel) { sel.value = t.tipo; sel.dispatchEvent(new Event('change', { bubbles: true })); }
      } catch (e) {}
    }
    try { markClean(); } catch (e) {}
    toast(t.ico + ' ' + t.rot + ' — nova aba aberta', 'success');
    return true;
  }
  /* todas as abas abertas (rascunhos) dos quatro módulos de ficha */
  function abas() {
    const out = [];
    try {
      (rascunhos.MODS || []).forEach(mod => {
        const ativoId = rascunhos.ativo(mod);
        (rascunhos.list(mod) || []).forEach(r => {
          if (!rascunhos.temConteudo(mod, r) && r.id !== ativoId) return;
          const nome = rascunhos._extrairNomePaciente(mod, r.dados) || '';
          if (!nome && !rascunhos.temConteudo(mod, r)) return;
          out.push({ mod, id: r.id, nome: nome || r.label || 'Rascunho', em: r.updatedAt || r.createdAt || '' });
        });
      });
    } catch (e) {}
    return out.sort((a, b) => String(b.em).localeCompare(String(a.em)));
  }
  function irPara(mod, id) {
    ui.navegar(mod);
    try { rascunhos.ativar(mod, id); rascunhos.renderAbas(mod); } catch (e) {}
  }
  function fecharAba(mod, id) {
    try { rascunhos.fechar(mod, id); } catch (e) {}
    render();
  }
  function _hoje() { return utils.hojeISO(); }
  function pendentes() {
    const r = { agenda: [], termos: [], srpa: [] };
    const hoje = _hoje();
    try { r.agenda = (store.list('agenda') || []).filter(a => a && String(a.data || '').slice(0, 10) === hoje && a.status !== 'cancelado').sort((a, b) => String(a.hora || '').localeCompare(String(b.hora || ''))); } catch (e) {}
    try { r.termos = (store.list('termo') || []).filter(t => t && !t._finalizado && t._links && t._links.pre_id && !t.sig_paciente_dataurl); } catch (e) {}
    try { r.srpa = (store.list('recuperacao') || []).filter(s => s && !s._finalizado && String(s.data || '').slice(0, 10) === hoje); } catch (e) {}
    return r;
  }
  function abrirRegistro(mod, id) {
    const rec = store.getById(mod, id);
    if (!rec) return;
    ui.navegar(mod);
    try { window[mod].carregar(rec); } catch (e) {}
  }
  /* 📌 AVISOS FIXOS: o que pede ação da secretaria fica sempre no topo da
     Área de trabalho — portal (novo agendamento, remarcou, desmarcou, termo
     assinado), paciente novo pelo link a conferir, lista de espera e
     pendências de convênio. Cada linha mostra a contagem, mesmo zerada. */
  function avisosFixos() {
    const pp = window.portalPaciente;
    let conferir = 0, pend = 0, verPend = false;
    try { conferir = (store.list('pacientes') || []).filter(x => x && (x._conferir || x._atualizacaoSugerida)).length; } catch (e) {}
    try { verPend = typeof pendencias !== 'undefined' && pendencias.podeVer(); if (verPend) pend = pendencias.listar().length; } catch (e) {}
    const espera = (pp && pp.listaEspera) ? pp.listaEspera() : [];
    const urgentes = espera.filter(e => e.urgente).length;
    const chip = (ico, rot, n, attr, cor) => '<button type="button" class="at-fixo-chip" ' + attr + (n ? ' style="border-color:' + cor + '"' : '') + '>' +
      '<span>' + ico + ' ' + esc(rot) + '</span><b' + (n ? ' style="background:' + cor + '"' : '') + '>' + n + '</b></button>';
    return '<section class="at-fixos" id="at-fixos" aria-label="Avisos fixos">' +
      '<div class="at-fixos-chips">' +
        chip('🆕', 'Pacientes novos pelo link a conferir', conferir, 'data-at-fixo="conferir"', '#b26a00') +
        chip('📋', 'Lista de espera' + (urgentes ? ' (' + urgentes + ' com cirurgia na próxima semana)' : ''), espera.length, 'data-at-fixo="espera"', urgentes ? '#c0392b' : '#3b5b7e') +
        (verPend ? chip('🔔', 'Pendências de convênio', pend, 'data-at-fixo="pendencias"', '#b3261e') : '') +
      '</div>' +
      (pp && pp.htmlAlertas ? '<div id="at-portal-alertas">' + pp.htmlAlertas() + '</div>' : '') +
      (pp && pp.htmlEspera && espera.length ? '<div id="at-espera" class="at-fixos-espera">' + pp.htmlEspera() + '</div>' : '') +
    '</section>';
  }
  function render() {
    const host = document.getElementById('at-pagina');
    if (!host) return;
    const lst = abas();
    const p = pendentes();
    const botoesNovo = TIPOS.map(t => '<button type="button" class="at-novo" data-at-novo="' + t.k + '"><span class="at-novo-ico">' + t.ico + '</span><span>' + esc(t.rot) + '</span></button>').join('');
    const faixa = lst.length
      ? lst.map(a => '<span class="at-aba" data-at-ir="' + esc(a.mod) + '|' + esc(a.id) + '" title="Abrir">' +
          '<small>' + esc(ROT_MOD[a.mod] || a.mod) + '</small> ' + esc(a.nome) +
          '<button type="button" class="at-aba-x" data-at-fechar="' + esc(a.mod) + '|' + esc(a.id) + '" aria-label="Fechar aba" title="Fechar aba">×</button></span>').join('')
      : '<span class="at-vazio">Nenhuma aba aberta. Use ➕ Novo.</span>';
    const linha = (txt, attr) => '<li><button type="button" class="at-link" ' + attr + '>' + txt + '</button></li>';
    const ag = p.agenda.slice(0, 20).map(a => '<li>' + esc(String(a.hora || '').slice(0, 5)) + ' · ' + esc(a.paciente || '') + (a.local ? ' <small>' + esc(a.local) + '</small>' : '') + '</li>').join('');
    const te = p.termos.slice(0, 20).map(t => linha('✍️ ' + esc(t.nome || 'Termo'), 'data-at-abrir="termo|' + esc(t._id) + '"')).join('');
    const sr = p.srpa.slice(0, 20).map(s => linha('🛏️ ' + esc(s.nome || 'SRPA'), 'data-at-abrir="recuperacao|' + esc(s._id) + '"')).join('');
    host.innerHTML =
      '<div class="mp-principal">' +
        '<div class="mp-cabecalho"><div class="mp-cab-nome">🗂️ Área de trabalho <small>— tudo o que está aberto, num lugar só</small></div>' +
        '<div class="mp-cab-dados"><span><small>Abas abertas</small> <b>' + lst.length + '</b></span><span><small>Hoje na agenda</small> <b>' + p.agenda.length + '</b></span></div></div>' +
        avisosFixos() +
        '<h3 class="at-tit">➕ Novo</h3><div class="at-novos">' + botoesNovo + '</div>' +
        '<h3 class="at-tit">🧭 Atalhos</h3><div class="at-novos">' + ATALHOS.map(a => '<button type="button" class="at-novo" data-at-ir-mod="' + a.mod + '"><span class="at-novo-ico">' + a.ico + '</span><span>' + esc(a.rot) + '</span></button>').join('') + '</div>' +
        '<h3 class="at-tit">📑 Abas abertas</h3><div class="at-abas">' + faixa + '</div>' +
      '</div>' +
      '<aside class="mp-lateral">' +
        '<h3 class="mp-lateral-tit">📅 Hoje</h3>' + (ag ? '<ul class="at-lista">' + ag + '</ul>' : '<p class="at-vazio">Nada na agenda de hoje.</p>') +
        '<h3 class="mp-lateral-tit">✍️ TCLE aguardando assinatura</h3>' + (te ? '<ul class="at-lista">' + te + '</ul>' : '<p class="at-vazio">Nenhum.</p>') +
        '<h3 class="mp-lateral-tit">🛏️ SRPA em andamento</h3>' + (sr ? '<ul class="at-lista">' + sr + '</ul>' : '<p class="at-vazio">Nenhuma.</p>') +
      '</aside>';
    try { const al = host.querySelector('#at-portal-alertas'); if (al) portalPaciente.ligarAlertas(al); } catch (e) {}
    try { const es = host.querySelector('#at-espera'); if (es) portalPaciente.ligarEspera(es); } catch (e) {}
    if (!host._atLigado) {
      host._atLigado = true;
      host.addEventListener('click', ev => {
        const t = ev.target;
        const fx = t.closest('[data-at-fechar]');
        if (fx) { ev.preventDefault(); ev.stopPropagation(); const [m, i] = fx.dataset.atFechar.split('|'); fecharAba(m, i); return; }
        const fx2 = t.closest('[data-at-fixo]');
        if (fx2) {
          ev.preventDefault();
          const k = fx2.dataset.atFixo;
          if (k === 'pendencias') { try { pendencias.abrir(false); } catch (e) {} return; }
          if (k === 'espera') { location.hash = '#conectado'; return; }
          if (k === 'conferir') {
            location.hash = '#pacientes';
            setTimeout(() => { const s = document.getElementById('pac-f-origem'); if (s) { s.value = 'conferir'; try { pacientes.render(); } catch (e) {} } }, 120);
            return;
          }
        }
        const im = t.closest('[data-at-ir-mod]');
        if (im) { ev.preventDefault(); location.hash = '#' + im.dataset.atIrMod; return; }
        const nv = t.closest('[data-at-novo]');
        if (nv) { ev.preventDefault(); novo(nv.dataset.atNovo); return; }
        const ir = t.closest('[data-at-ir]');
        if (ir) { ev.preventDefault(); const [m, i] = ir.dataset.atIr.split('|'); irPara(m, i); return; }
        const ab = t.closest('[data-at-abrir]');
        if (ab) { ev.preventDefault(); const [m, i] = ab.dataset.atAbrir.split('|'); abrirRegistro(m, i); }
      });
    }
  }
  return { MOD, TIPOS, ATALHOS, novo, abas, irPara, fecharAba, pendentes, render };
})();
