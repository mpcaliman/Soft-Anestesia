'use strict';
/* ============================================================================
   TCLE COMO ÚLTIMA SEÇÃO DA PRÉ (pedido dele, 03/12)
   O vai-e-vem pré → termo → pré acabava aqui: o termo é preenchido DENTRO da
   pré, como a última seção. Não é cópia de campos — é o próprio formulário do
   módulo TCLE, emprestado enquanto a pré está na tela, e o registro é o mesmo
   que o módulo TCLE mostra (um termo só, visível nos dois lugares).
     • Em branco (não aberto) não cria termo nenhum.
     • 18/12: pré e TCLE são registros INDEPENDENTES, ligados. 💾 Gravar TCLE
       grava o termo a qualquer hora (continua editável) e oferece o portal;
       a pré se edita e finaliza à parte. O termo fecha só quando a
       assinatura do paciente chega (portal ou tela). (O banco não aceita
       assinatura acrescentada a documento já finalizado.)
     • Impressão da pré + TCLE sai num arquivo único, dos registros gravados.
     • O módulo TCLE continua existindo para os termos avulsos.
============================================================================ */
window.preTcle = (() => {
  let ativo = false, origem = null;
  const formTermo = () => document.getElementById('form-termo');
  const host = () => document.getElementById('pre-tcle-host');

  function mover() {
    const f = formTermo(), h = host();
    if (!f || !h || h.contains(f)) return;
    if (!origem) origem = { pai: f.parentNode, prox: f.nextSibling };
    h.appendChild(f);
    f.classList.add('pre-tcle-embutido');
  }
  function devolver() {
    const f = formTermo();
    if (!f || !origem || !origem.pai || origem.pai.contains(f)) return;
    origem.pai.insertBefore(f, origem.prox && origem.prox.parentNode === origem.pai ? origem.prox : null);
    f.classList.remove('pre-tcle-embutido');
  }
  /* o termo ligado a esta pré (registro gravado) */
  function termoLigado() {
    const preId = (document.querySelector('#form-pre [name="_id"]') || {}).value || '';
    const doc = preId ? store.getById('pre', preId) : null;
    const tid = doc && doc._links && doc._links.termo_id;
    return tid ? store.getById('termo', tid) : null;
  }
  function pintar() {
    const b = document.getElementById('pre-tcle-abrir'), s = document.getElementById('pre-tcle-estado');
    if (b) b.style.display = ativo ? 'none' : '';
    ['pre-tcle-gravar', 'pre-tcle-riscos', 'pre-tcle-portal', 'pre-tcle-imprimir'].forEach(id => { const el = document.getElementById(id); if (el) el.style.display = ativo ? '' : 'none'; });
    const t = ativo ? termoLigado() : null;
    const assinado = !!(t && t._finalizado);
    const gb = document.getElementById('pre-tcle-gravar'); if (gb && assinado) gb.style.display = 'none';
    const pb = document.getElementById('pre-tcle-portal'); if (pb && assinado) pb.style.display = 'none';
    const h = host(); if (h) h.style.display = ativo ? '' : 'none';
    const selo = document.getElementById('pre-tcle-selo');
    if (selo) { let html = ''; try { html = t ? portalPaciente.htmlTcleLinha(t, { sempre: true }) : ''; } catch (e) {} selo.innerHTML = html; selo.style.display = html ? '' : 'none'; }
    if (s) {
      let txt = 'Não incluído — a pré sai sozinha.';
      if (ativo) {
        const f = formTermo(), assin = f && f.querySelector('[name="sig_paciente_dataurl"]');
        txt = assinado ? '✅ TCLE assinado — fechado. Abre também pelo módulo TCLE.'
          : t ? '💾 TCLE gravado e ligado a esta pré — continua editável. Use 💾 Gravar TCLE depois de mexer.'
          : assin && assin.value ? '✍️ O paciente assinou na tela — use 💾 Gravar TCLE para guardar.'
          : '📝 Preencha e use 💾 Gravar TCLE. A pré e o TCLE são registros separados: um não tranca o outro.';
      }
      s.textContent = txt;
    }
  }
  /* zera o termo SEM perguntar e SEM mexer no "alterações não salvas" da
     pré: a pergunta de termo.novo(), cancelada, deixava o termo anterior (de
     outro paciente, com a assinatura dele) no formulário */
  function zerarTermo() {
    let sujo = false;
    try { sujo = !!state.dirty; } catch (e) {}
    try { termo._zerar(); } catch (e) {}
    try { if (sujo) markDirty(); } catch (e) {}
  }
  function dadosDaPre() {
    const g = n => { const el = document.querySelector('#form-pre [name="' + n + '"]'); return el ? String(el.value || '').trim() : ''; };
    return { nome: g('nome'), nascimento: g('nascimento') || g('nasc'), sexo: g('sexo'), convenio: g('convenio') || g('plano'),
      procedimento: g('cirurgia') || g('procedimento') };
  }
  /* abre a seção: termo já ligado à pré, ou um novo já preenchido */
  function abrir(opts) {
    opts = opts || {};
    mover();
    const preId = (document.querySelector('#form-pre [name="_id"]') || {}).value || '';
    const doc = preId ? store.getById('pre', preId) : null;
    const tid = doc && doc._links && doc._links.termo_id;
    const t = tid ? store.getById('termo', tid) : null;
    if (t) { try { termo.carregar(t); } catch (e) {} }
    else {
      zerarTermo();
      const f = formTermo(); const d = dadosDaPre();
      if (f) Object.keys(d).forEach(k => { const el = f.querySelector('[name="' + k + '"]'); if (el && d[k]) el.value = d[k]; });
      try { termo.calcIdade(); } catch (e) {}
    }
    ativo = true;
    pintar();
    const f = formTermo();
    if (f && !f._preTcleLigado) { f._preTcleLigado = true; f.addEventListener('change', pintar); f.addEventListener('input', pintar); }
    /* incluiu pelo botão: a seção e os campos do termo aparecem abertos */
    if (!opts.silencioso) {
      try { document.getElementById('pre-tcle-card').classList.remove('collapsed'); } catch (e) {}
      try { (formTermo() || document).querySelectorAll('.card.collapsed').forEach(c => c.classList.remove('collapsed')); } catch (e) {}
      try { document.getElementById('pre-tcle-card').scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (e) {}
    }
  }
  function fechar() { devolver(); ativo = false; pintar(); }

  /* chamado por pre.salvar depois de gravar a pré.
     PRÉ E TCLE SÃO INDEPENDENTES (18/12): salvar ou finalizar a pré GRAVA o
     termo junto (para nada se perder), mas não o fecha. O termo só fecha
     quando a assinatura do paciente chega — pelo portal, ou colhida na tela
     (aí fecha ao gravar). Termo já assinado não se regrava. */
  function aoSalvarPre(preSalva, opts) {
    if (!ativo || !preSalva) return null;
    const f = formTermo(); if (!f) return null;
    const tidF = (f.querySelector('[name="_id"]') || {}).value || '', tidL = preSalva._links && preSalva._links.termo_id;
    /* o termo do formulário tem de ser o desta pré (ou um novo) */
    if (tidF && tidL && tidF !== tidL) return null;
    const atual = tidF ? store.getById('termo', tidF) : null;
    if (atual && atual._finalizado) return atual;
    /* salvamento automático da pré: o termo vai junto, para uma assinatura
       colhida não se perder se a tela fechar; só quando já tem o nome, para
       não pedir campo obrigatório no meio da digitação */
    if (opts.auto) {
      if (!String((f.querySelector('[name="nome"]') || {}).value || '').trim()) return null;
      try { termo._linkPendente = { mod: 'pre', id: preSalva._id }; termo.salvar({ auto: true, _dentroDaPre: true }); } catch (e) {}
      finally { try { termo._linkPendente = null; } catch (e) {} }
      return null;
    }
    const assinou = !!((f.querySelector('[name="sig_paciente_dataurl"]') || {}).value);
    let t = null;
    try {
      termo._linkPendente = { mod: 'pre', id: preSalva._id };
      t = termo.salvar({ gravar: !!opts._tcleGravar, finalizar: opts.finalizar === true && assinou, _dupOk: true, _dentroDaPre: true, _comPortal: !!opts._tcleGravar });
    }
    catch (e) { return null; }
    finally { try { termo._linkPendente = null; } catch (e) {} }
    const tid = (f.querySelector('[name="_id"]') || {}).value;
    t = tid ? store.getById('termo', tid) : t;
    if (t && opts.finalizar && !t._finalizado) {
      try { toast('💾 TCLE gravado e ligado à pré — aguardando a assinatura do paciente', 'info'); } catch (e) {}
    }
    pintar();
    return t || null;
  }
  /* 💾 Gravar TCLE (botão da seção): grava o termo agora, ligado à pré, sem
     finalizar nada. Pré nova (ou em edição) é salva junto — o termo precisa
     de uma pré gravada para se ligar. Pré finalizada não é regravada. */
  function gravar() {
    if (!ativo) abrir({ silencioso: true });
    const preId = (document.querySelector('#form-pre [name="_id"]') || {}).value || '';
    const doc = preId ? store.getById('pre', preId) : null;
    if (doc && doc._finalizado) {
      const f = formTermo();
      const tidF = f && ((f.querySelector('[name="_id"]') || {}).value || '');
      const tidL = doc._links && doc._links.termo_id;
      if (tidF && tidL && tidF !== tidL) { toast('O termo aberto não é o desta pré.', 'warn'); return null; }
      try { if (!tidL) termo._linkPendente = { mod: 'pre', id: doc._id }; termo.salvar({ gravar: true, _dupOk: true, _dentroDaPre: true, _comPortal: true }); }
      finally { try { termo._linkPendente = null; } catch (e) {} }
      pintar();
      return termoLigado();
    }
    try { pre.salvar({ _tcleGravar: true }); } catch (e) {}
    pintar();
    return termoLigado();
  }
  /* 📑 Pré + TCLE num arquivo único, a partir dos REGISTROS GRAVADOS (não da
     tela): grava antes o que estiver em edição */
  function imprimir() {
    const preId0 = (document.querySelector('#form-pre [name="_id"]') || {}).value || '';
    const doc0 = preId0 ? store.getById('pre', preId0) : null;
    if (!doc0 || !doc0._finalizado) { try { pre.salvar(); } catch (e) {} }
    const preId = (document.querySelector('#form-pre [name="_id"]') || {}).value || '';
    const doc = preId ? store.getById('pre', preId) : null;
    if (!doc) return;
    const t = termoLigado();
    printPreview.imprimirPar('pre', doc, t ? 'termo' : null, t, { zerar: false, voltarPara: 'pre' });
  }
  /* pré carregada: se já tem TCLE ligado, a seção abre com ele */
  function aoCarregarPre(item) {
    const tid = item && item._links && item._links.termo_id;
    if (tid && store.getById('termo', tid)) abrir({ silencioso: true });
    else fechar();
  }
  function aoZerarPre() { if (ativo) { fechar(); zerarTermo(); } }
  /* o formulário do TCLE volta ao módulo dele quando a pessoa vai para lá */
  /* Ao ir para o módulo TCLE, a seção da pré se desliga (o que estiver lá é
     do módulo TCLE). Ao voltar à pré, reabre só o termo LIGADO a esta pré —
     nunca o que o módulo TCLE tiver aberto. */
  function aoNavegar(mod) {
    if (mod === 'termo') { devolver(); ativo = false; pintar(); }
    else if (mod === 'pre') {
      const preId = (document.querySelector('#form-pre [name="_id"]') || {}).value || '';
      const doc = preId ? store.getById('pre', preId) : null;
      const tid = doc && doc._links && doc._links.termo_id;
      if (tid && store.getById('termo', tid)) abrir({ silencioso: true });
      else if (ativo) { devolver(); ativo = false; pintar(); }
    }
  }
  /* a pré aberta tem TCLE ligado? (a barra enxuta imprime os dois juntos) */
  function temTermoLigado() {
    const preId = (document.querySelector('#form-pre [name="_id"]') || {}).value || '';
    const doc = preId ? store.getById('pre', preId) : null;
    const tid = doc && doc._links && doc._links.termo_id;
    return !!(tid && store.getById('termo', tid));
  }
  return { abrir, fechar, gravar, imprimir, termoLigado, aoSalvarPre, aoCarregarPre, aoZerarPre, aoNavegar, temTermoLigado, ativo: () => ativo, pintar };
})();
