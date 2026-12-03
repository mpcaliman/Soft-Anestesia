'use strict';
/* ============================================================================
   USO DOS BOTÕES (pedido dele, 03/12): quais ações do sistema são mais usadas.
   O que se conta é SÓ o nome da ação que o build já grava em cada botão
   (data-soft-name-click, ex.: "financeiro.editar") — nunca o texto da tela,
   nunca os argumentos, nunca dado de paciente. Por dia, por clínica.
     • Fica no aparelho (contagem do dia) e sobe em lote, de minutos em minutos,
       pela função app_registrar_uso_botoes (migração 0038), que confere que a
       pessoa é da clínica. Sem a migração aplicada, a contagem fica só aqui.
     • Só o programador vê o total de todos (prog_uso_botoes); no aparelho,
       qualquer um vê o próprio.
============================================================================ */
window.usoBotoes = (() => {
  const CHAVE = 'medsys.v7.uso_botoes';
  const NOME = /^[A-Za-z_][A-Za-z0-9_.]{0,79}$/;
  const MAX_ACOES = 400;
  let pendente = Object.create(null);   /* "dia|acao" → vezes ainda não enviadas */
  let timer = null, enviando = false, semServidor = false;

  const hoje = () => {
    const d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  };
  const ler = () => { try { const x = JSON.parse(localStorage.getItem(CHAVE) || '{}'); return x && typeof x === 'object' ? x : {}; } catch (e) { return {}; } };
  const gravar = x => { try { localStorage.setItem(CHAVE, JSON.stringify(x)); } catch (e) {} };

  function registrar(acao) {
    acao = String(acao || '');
    if (!NOME.test(acao)) return false;
    const dia = hoje();
    const k = dia + '|' + acao;
    pendente[k] = (pendente[k] || 0) + 1;
    /* local: só os últimos 31 dias */
    const loc = ler();
    if (!loc[dia]) loc[dia] = {};
    if (Object.keys(loc[dia]).length < MAX_ACOES || loc[dia][acao]) loc[dia][acao] = (loc[dia][acao] || 0) + 1;
    const corte = new Date(Date.now() - 31 * 864e5).toISOString().slice(0, 10);
    Object.keys(loc).forEach(d => { if (d < corte) delete loc[d]; });
    gravar(loc);
    agendar();
    return true;
  }
  function agendar() { if (!timer) timer = setTimeout(() => { timer = null; enviar(); }, 120000); }

  async function enviar() {
    if (enviando || semServidor) return 0;
    const itens = Object.keys(pendente).slice(0, 500).map(k => { const i = k.indexOf('|'); return { dia: k.slice(0, i), acao: k.slice(i + 1), vezes: pendente[k] }; });
    if (!itens.length) return 0;
    let org = '';
    try { org = (typeof ambiente !== 'undefined' && ambiente.id()) || ''; } catch (e) {}
    try { if (!org || !(typeof cloudRel !== 'undefined' && cloudRel.disponivel())) return 0; } catch (e) { return 0; }
    enviando = true;
    try {
      await programador._rpc('app_registrar_uso_botoes', { p_org: org, p_itens: itens });
      itens.forEach(it => { const k = it.dia + '|' + it.acao; pendente[k] -= it.vezes; if (pendente[k] <= 0) delete pendente[k]; });
      return itens.length;
    } catch (e) {
      /* migração ainda não aplicada: para de tentar nesta aba, conta só no aparelho */
      if (/Could not find|schema cache|not exist|404/i.test(String(e && e.message || ''))) semServidor = true;
      return 0;
    } finally { enviando = false; }
  }

  /* do aparelho: soma por ação nos últimos N dias */
  function local(dias) {
    const loc = ler(), soma = Object.create(null);
    const corte = new Date(Date.now() - (Number(dias) || 30) * 864e5).toISOString().slice(0, 10);
    Object.keys(loc).forEach(d => { if (d < corte) return; Object.keys(loc[d] || {}).forEach(a => { soma[a] = (soma[a] || 0) + (Number(loc[d][a]) || 0); }); });
    return Object.keys(soma).map(acao => ({ acao, vezes: soma[acao] })).sort((a, b) => b.vezes - a.vezes);
  }

  function ouvir() {
    document.addEventListener('click', ev => {
      try {
        const el = ev.target && ev.target.closest ? ev.target.closest('[data-soft-name-click]') : null;
        if (el && !el.disabled) registrar(el.getAttribute('data-soft-name-click'));
      } catch (e) {}
    }, true);
    window.addEventListener('pagehide', () => { try { enviar(); } catch (e) {} });
  }
  if (typeof document !== 'undefined') ouvir();

  return { registrar, enviar, local, _pendente: () => pendente, _reset() { pendente = Object.create(null); semServidor = false; gravar({}); } };
})();
