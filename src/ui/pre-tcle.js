'use strict';
/* ============================================================================
   TCLE COMO ÚLTIMA SEÇÃO DA PRÉ (pedido dele, 03/12)
   O vai-e-vem pré → termo → pré acabava aqui: o termo é preenchido DENTRO da
   pré, como a última seção. Não é cópia de campos — é o próprio formulário do
   módulo TCLE, emprestado enquanto a pré está na tela, e o registro é o mesmo
   que o módulo TCLE mostra (um termo só, visível nos dois lugares).
     • Em branco (não aberto) não cria termo nenhum.
     • Salvar a pré salva o termo; finalizar a pré finaliza o termo junto —
       se o paciente já assinou. Sem a assinatura do paciente, o termo fica
       gravado e ligado à pré "aguardando assinatura do paciente": abre-se no
       módulo TCLE, o paciente assina e finaliza-se lá. (O banco não aceita
       assinatura acrescentada a documento já finalizado.)
     • Impressão da pré finalizada sai junto com o TCLE.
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
  function pintar() {
    const b = document.getElementById('pre-tcle-abrir'), s = document.getElementById('pre-tcle-estado');
    if (b) b.style.display = ativo ? 'none' : '';
    const h = host(); if (h) h.style.display = ativo ? '' : 'none';
    if (s) {
      let txt = 'Não incluído — a pré sai sozinha.';
      if (ativo) {
        const f = formTermo(), assin = f && f.querySelector('[name="sig_paciente_dataurl"]');
        txt = assin && assin.value ? '✅ Incluído, com a assinatura do paciente — será finalizado junto com a pré.'
          : '✍️ Incluído — sem a assinatura do paciente ainda: ao finalizar a pré, o termo fica "aguardando assinatura" no módulo TCLE.';
      }
      s.textContent = txt;
    }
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
      try { termo.novo(); } catch (e) {}
      const f = formTermo(); const d = dadosDaPre();
      if (f) Object.keys(d).forEach(k => { const el = f.querySelector('[name="' + k + '"]'); if (el && d[k]) el.value = d[k]; });
      try { termo.calcIdade(); } catch (e) {}
    }
    ativo = true;
    pintar();
    const f = formTermo();
    if (f && !f._preTcleLigado) { f._preTcleLigado = true; f.addEventListener('change', pintar); f.addEventListener('input', pintar); }
    if (!opts.silencioso) { try { document.getElementById('pre-tcle-card').scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (e) {} }
  }
  function fechar() { devolver(); ativo = false; pintar(); }

  /* chamado por pre.salvar depois de gravar a pré */
  function aoSalvarPre(preSalva, opts) {
    if (!ativo || !preSalva) return null;
    const f = formTermo(); if (!f) return null;
    /* salvamento automático da pré: o termo vai junto (sem finalizar), para
       uma assinatura colhida não se perder se a tela fechar antes do Salvar;
       só quando já tem o nome, para não pedir campo obrigatório no meio da
       digitação */
    if (opts.auto) {
      if (!String((f.querySelector('[name="nome"]') || {}).value || '').trim()) return null;
      try { termo._linkPendente = { mod: 'pre', id: preSalva._id }; termo.salvar({ auto: true, _dentroDaPre: true }); } catch (e) {}
      return null;
    }
    const assinou = !!((f.querySelector('[name="sig_paciente_dataurl"]') || {}).value);
    const finalizar = opts.finalizar === true && assinou;
    try { termo._linkPendente = { mod: 'pre', id: preSalva._id }; } catch (e) {}
    try { termo.salvar({ finalizar, _dupOk: true, _dentroDaPre: true }); } catch (e) { return null; }
    const tid = (f.querySelector('[name="_id"]') || {}).value;
    const t = tid ? store.getById('termo', tid) : null;
    if (t && opts.finalizar && !assinou) {
      try { toast('✍️ TCLE gravado aguardando a assinatura do paciente — finalize pelo módulo TCLE', 'info'); } catch (e) {}
    }
    pintar();
    return t;
  }
  /* pré carregada: se já tem TCLE ligado, a seção abre com ele */
  function aoCarregarPre(item) {
    const tid = item && item._links && item._links.termo_id;
    if (tid && store.getById('termo', tid)) abrir({ silencioso: true });
    else fechar();
  }
  function aoZerarPre() { if (ativo) { fechar(); try { termo.novo(); } catch (e) {} } }
  /* o formulário do TCLE volta ao módulo dele quando a pessoa vai para lá */
  function aoNavegar(mod) {
    if (mod === 'termo') devolver();
    else if (mod === 'pre' && ativo) mover();
  }
  return { abrir, fechar, aoSalvarPre, aoCarregarPre, aoZerarPre, aoNavegar, ativo: () => ativo, pintar };
})();
