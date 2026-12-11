'use strict';

/* Apresentação da Agenda. Lê compromissos e delega ações explícitas ao
   módulo agenda; não salva, exclui, sincroniza ou inicia atendimentos. */
const agendaView = {
  /* Consulta com modalidade: "Consulta · Dor", "Consulta · Pré", "Consulta · Geral" */
  MODALIDADES: { pre: 'Pré', consulta_geral: 'Geral', consulta_dor: 'Dor' },
  /* selo do WhatsApp na coluna Status: enviada / respondeu */
  waSelo(x) {
    const w = x && x._wa;
    if (!w) return '';
    const txt = w.pediuRemarcar ? '📲 pediu para remarcar' : w.resposta === 'confirmar' ? '📲 confirmou' : w.resposta === 'cancelar' ? '📲 cancelou' : w.enviadaEm ? '📲 enviada' : '';
    if (!txt) return '';
    const cor = w.pediuRemarcar ? '#a35b00' : w.resposta === 'cancelar' ? '#b42318' : w.resposta ? '#1e7a3c' : 'var(--text-mute)';
    return '<br><small data-wa-selo style="color:' + cor + ';font-weight:600">' + utils.escapeHTML(txt) + '</small>';
  },
  /* BOLAS NA FRENTE DO NOME — histórico do paciente na agenda:
     🟠 remarca com frequência (2 ou mais remarcações), 🔴 faltou uma vez,
     🟣 faltou duas ou mais. Conta pelo vínculo do cadastro ou, sem ele,
     pelo nome. Índice refeito no máximo a cada 2 s (só leitura). */
  _histCache: null,
  _histIdx() {
    const agora = Date.now();
    if (agendaView._histCache && agora - agendaView._histCache.t < 2000) return agendaView._histCache.m;
    const m = new Map();
    const chave = x => (x && x._patientRef) ? 'r:' + x._patientRef : 'n:' + utils.semAcento(String((x && x.paciente) || '')).toLowerCase().replace(/\s+/g, ' ').trim();
    (store.list('agenda') || []).forEach(x => {
      if (!x || !x.paciente) return;
      const ks = [chave(x)];
      if (x._patientRef) ks.push('n:' + utils.semAcento(String(x.paciente)).toLowerCase().replace(/\s+/g, ' ').trim());
      ks.forEach(k => {
        const h = m.get(k) || { faltas: 0, remarcacoes: 0 };
        if (String(x.status || '').toLowerCase() === 'faltou') h.faltas++;
        h.remarcacoes += Number(x._remarcacoes || 0);
        m.set(k, h);
      });
    });
    agendaView._histCache = { t: agora, m };
    return m;
  },
  historico(x) {
    const m = agendaView._histIdx();
    const nome = 'n:' + utils.semAcento(String((x && x.paciente) || '')).toLowerCase().replace(/\s+/g, ' ').trim();
    return (x && x._patientRef && m.get('r:' + x._patientRef)) || m.get(nome) || { faltas: 0, remarcacoes: 0 };
  },
  marcas(x) {
    if (!x || !x.paciente) return '';
    const h = agendaView.historico(x);
    let out = '';
    if (h.remarcacoes >= 2) out += '<span class="ag-marca remarca" title="Remarcou ' + h.remarcacoes + ' vezes" aria-label="Remarca com frequência"></span>';
    if (h.faltas >= 2) out += '<span class="ag-marca falta2" title="Faltou ' + h.faltas + ' vezes" aria-label="Faltou duas ou mais vezes"></span>';
    else if (h.faltas === 1) out += '<span class="ag-marca falta1" title="Faltou 1 vez" aria-label="Faltou uma vez"></span>';
    return out;
  },
  tipoTexto(x) {
    const t = (x && x.tipo) || '';
    const m = x && agendaView.MODALIDADES[x.modalidade];
    return t && m ? t + ' · ' + m : t;
  },
  /* formatos padrão (utils). Numa tela isolada (teste de fronteira) sem
     utils, busca segue sem acento e o resto passa como veio. */
  _fmt(nome, ...a) {
    if (typeof utils !== 'undefined' && typeof utils[nome] === 'function') return utils[nome](...a);
    const plano = x => String(x == null ? '' : x).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
    if (nome === 'semAcento') return plano(a[0]);
    if (nome === 'contem') return !plano(a[1]) || plano(a[0]).indexOf(plano(a[1])) >= 0 ||
      plano(a[1]).split(' ').every(w => plano(a[0]).indexOf(w) >= 0);
    if (nome === 'soDigitos') return String(a[0] == null ? '' : a[0]).replace(/\D+/g, '');
    if (nome === 'grafiasUnicas') return Array.from(new Set((a[0] || []).map(v => String(v == null ? '' : v).trim()).filter(Boolean)));
    return a[0];
  },
  /* ===== CALENDÁRIO MENSAL ===== */
  cal: {
    _ref: null,   /* Date do mês exibido */
    _diaAberto: null,

    _init() { if (!agenda.cal._ref) agenda.cal._ref = new Date(); },
    mes(delta) {
      agenda.cal._init();
      agenda.cal._ref.setMonth(agenda.cal._ref.getMonth() + delta);
      agenda.cal._diaAberto = null;
      agenda.cal.render();
    },
    hoje() {
      agenda.cal._ref = new Date();
      agenda.cal._diaAberto = utils.hojeISO();
      agenda.cal.render();
      agenda.cal.abrirDia(utils.hojeISO());
    },
    render() {
      agenda.cal._init();
      const ref = agenda.cal._ref;
      const ano = ref.getFullYear(), mes = ref.getMonth();
      const titulo = document.getElementById('ag-cal-titulo');
      if (titulo) titulo.textContent = ref.toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });
      const grid = document.getElementById('ag-cal-grid');
      if (!grid) return;

      /* agrupa compromissos por dia (YYYY-MM-DD) */
      const porDia = {};
      store.list('agenda').forEach(a => {
        if (!a.data) return;
        (porDia[a.data] = porDia[a.data] || []).push(a);
      });

      const primeiro = new Date(ano, mes, 1);
      const inicioSemana = primeiro.getDay();            /* 0=Dom */
      const diasNoMes = new Date(ano, mes + 1, 0).getDate();
      const hoje = utils.hojeISO();

      let cells = '';
      /* células vazias antes do dia 1 */
      for (let i = 0; i < inicioSemana; i++) cells += '<div class="ag-cal-cell empty"></div>';
      for (let d = 1; d <= diasNoMes; d++) {
        const iso = `${ano}-${String(mes + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
        const items = porDia[iso] || [];
        const isHoje = iso === hoje;
        const aberto = iso === agenda.cal._diaAberto;
        /* pontinhos por status */
        let dots = '';
        if (items.length) {
          const cores = { agendado: '#f0a500', confirmado: '#1c64a9', realizado: '#28a745', cancelado: '#c92a52', faltou: '#6b7280' };
          const uniq = [...new Set(items.map(i => i.status || 'agendado'))].slice(0, 4);
          dots = '<div class="ag-cal-dots">' + uniq.map(s => `<span style="background:${cores[s] || '#888'}"></span>`).join('') + '</div>';
        }
        const badge = items.length ? `<span class="ag-cal-badge">${items.length}</span>` : '';
        cells += `<div class="ag-cal-cell${isHoje ? ' hoje' : ''}${aberto ? ' aberto' : ''}${items.length ? ' tem' : ''}" data-ag-day="${utils.escapeAttr(iso)}" onclick="agenda.cal.abrirDia(${utils.jsArg(iso)})">
          <span class="ag-cal-num">${d}</span>${badge}${dots}
        </div>`;
      }
      grid.innerHTML = cells;
      /* Reabre o dia se havia um aberto no mês exibido */
      if (agenda.cal._diaAberto && agenda.cal._diaAberto.startsWith(`${ano}-${String(mes + 1).padStart(2, '0')}`)) {
        agenda.cal.abrirDia(agenda.cal._diaAberto);
      } else {
        const box = document.getElementById('ag-cal-dia');
        if (box) box.style.display = 'none';
      }
    },
    abrirDia(iso) {
      agenda.cal._diaAberto = iso;
      document.querySelectorAll('.ag-cal-cell').forEach(c => {
        c.classList.toggle('aberto', c.getAttribute('data-ag-day') === iso);
      });
      const box = document.getElementById('ag-cal-dia');
      if (!box) return;
      const items = store.list('agenda').filter(a => a.data === iso)
        .sort((a, b) => (a.hora || '').localeCompare(b.hora || ''));
      const dataFmt = new Date(iso + 'T00:00:00').toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

      let lista;
      if (!items.length) {
        lista = '<div class="ag-dia-vazio">Nenhum compromisso neste dia.</div>';
      } else {
        lista = items.map(x => {
          const cores = { agendado: '#f0a500', confirmado: '#1c64a9', realizado: '#28a745', cancelado: '#c92a52', faltou: '#6b7280' };
          return `<div class="ag-dia-item" style="border-left:3px solid ${cores[x.status] || '#888'}">
            <div class="ag-dia-item-top">
              <span class="ag-dia-hora">${utils.escapeHTML(x.hora || '--:--')}</span>
              <span class="ag-dia-pac">${agendaView.marcas(x)}${utils.escapeHTML(x.paciente || '(sem nome)')}</span>
              <span class="status-pill ${x.status || ''}">${utils.escapeHTML(x.status || '—')}</span>
            </div>
            <div class="ag-dia-item-sub">${utils.escapeHTML([agendaView.tipoTexto(x), x.procedimento, x.cirurgiao, x.local].filter(Boolean).join(' · '))}</div>
            <div class="ag-dia-item-acoes">
              <button class="btn btn-xs btn-success" onclick="agenda.atender(${utils.jsArg(x._id)})">▶ Atender</button>
              ${x.paciente ? `<button class="btn btn-xs" onclick="agenda.tcle(${utils.jsArg(x._id)})" title="Abrir o termo de consentimento (TCLE) deste paciente">📝 TCLE</button>` : ''}
              <button class="btn btn-xs" onclick="agenda.editar(${utils.jsArg(x._id)})">Editar</button>
              <button class="btn btn-xs btn-danger" onclick="agenda.excluir(${utils.jsArg(x._id)}); agenda.cal.render();">Excluir</button>
            </div>
          </div>`;
        }).join('');
      }
      box.innerHTML = `
        <div class="ag-dia-header">
          <b>${dataFmt}</b>
          <button class="btn btn-primary btn-sm" onclick="agenda.editar(null, ${utils.jsArg(iso)})">+ Adicionar tarefa</button>
        </div>
        ${lista}`;
      box.style.display = 'block';
    }
  },

  /* Atualiza o card de contadores do dia (chamado sempre que render rola) */
  _atualizarContador() {
    const hoje = utils.hojeISO();
    const elData = document.getElementById('ag-contador-data');
    if (!elData) return;  /* card pode não existir em alguma renderização */
    const data = new Date(hoje + 'T00:00:00');
    elData.textContent = data.toLocaleDateString('pt-BR', {
      weekday: 'long', day: 'numeric', month: 'long'
    });
    const todos = store.list('agenda').filter(x => x.data === hoje);
    const contar = (st) => todos.filter(x => x.status === st).length;
    const pend = todos.filter(x => !x.status || x.status === 'agendado').length;
    const setN = (id, n) => { const e = document.getElementById(id); if (e) e.textContent = n; };
    setN('ag-c-total', todos.length);
    setN('ag-c-pend', pend);
    setN('ag-c-conf', contar('confirmado'));
    setN('ag-c-real', contar('realizado'));
    setN('ag-c-canc', contar('cancelado'));
  },

  /* Aplica filtro de hoje + status específico ao clicar em um card */
  _filtrarHoje(status) {
    const hoje = utils.hojeISO();
    const setV = (id, v) => { const e = document.getElementById(id); if (e) e.value = v; };
    setV('ag-f-de', hoje);
    setV('ag-f-ate', hoje);
    setV('ag-f-tipo', '');
    setV('ag-f-status', status);
    setV('ag-f-busca', '');
    /* com a visão única, os cartões do dia abrem o relatório de hoje */
    if (window.agTimeline) {
      agTimeline.irPara(hoje, 'dia');
      agTimeline.relatorio(status || 'todos');
      return;
    }
    agenda.render();
    /* Rola até a tabela */
    setTimeout(() => {
      const tbody = document.getElementById('agenda-tbody');
      if (tbody) tbody.closest('.card, table')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 100);
  },

  filtrar() {
    const list = store.list('agenda');
    const fDe = document.getElementById('ag-f-de').value;
    const fAte = document.getElementById('ag-f-ate').value;
    /* Tipo e Status aceitam várias opções (separadas por vírgula; vazio = todos) */
    const lista = v => String(v || '').split(',').map(x => x.trim()).filter(Boolean);
    const fTipos = lista(document.getElementById('ag-f-tipo').value);
    const fStatus = lista(document.getElementById('ag-f-status').value);
    const fBusca = (document.getElementById('ag-f-busca').value || '').toLowerCase();
    return list.filter(x => {
      if (fDe && (!x.data || x.data < fDe)) return false;
      if (fAte && (!x.data || x.data > fAte)) return false;
      if (fTipos.length && !fTipos.some(fTipo => {
        /* "Consulta|consulta_dor": tipo e modalidade */
        const [t, m] = fTipo.split('|');
        return x.tipo === t && (!m || (x.modalidade || '') === m);
      })) return false;
      if (fStatus.length && fStatus.indexOf(x.status || 'agendado') < 0) return false;
      if (agendaView._soWhatsapp && !(x._wa && (x._wa.resposta || x._wa.pediuRemarcar))) return false;
      if (fBusca) {
        if (!agendaView._fmt('contem', (x.paciente || '') + ' ' + (x.cirurgiao || '') + ' ' + (x.procedimento || ''), fBusca)) return false;
      }
      return true;
    }).sort((a, b) => {
      /* ordena por data + hora ASC */
      const da = (a.data || '') + ' ' + (a.hora || '');
      const db = (b.data || '') + ' ' + (b.hora || '');
      return da.localeCompare(db);
    });
  },
  /* filtros de várias opções (caixinhas): o valor fica no campo escondido, como antes */
  _msLigar() {
    document.querySelectorAll('.ms[data-ms]').forEach(box => {
      if (box._ligado) return; box._ligado = true;
      const lista = box.querySelector('.ms-lista'), btn = box.querySelector('[data-ms-btn]'), campo = box.querySelector('input[type="hidden"]');
      if (!lista.querySelector('.ms-todos')) lista.insertAdjacentHTML('beforeend', '<div class="ms-todos"><button type="button" class="btn btn-xs" data-ms-marcar="1">Marcar todos</button><button type="button" class="btn btn-xs" data-ms-marcar="0">Desmarcar todos</button></div>');
      btn.addEventListener('click', ev => { ev.stopPropagation(); const abrir = lista.hidden; document.querySelectorAll('.ms-lista').forEach(l => { l.hidden = true; }); lista.hidden = !abrir; });
      lista.addEventListener('click', ev => {
        ev.stopPropagation();
        const m = ev.target.closest('[data-ms-marcar]');
        if (m) lista.querySelectorAll('input[type="checkbox"]').forEach(c => { c.checked = m.dataset.msMarcar === '1'; });
        else if (!ev.target.matches('input[type="checkbox"]')) return;
        const marcados = Array.from(lista.querySelectorAll('input[type="checkbox"]:checked')).map(c => c.value);
        const total = lista.querySelectorAll('input[type="checkbox"]').length;
        campo.value = marcados.length === total ? '' : marcados.join(',');
        /* nenhuma marcada = mostra todos, mas as caixinhas ficam desmarcadas para a próxima escolha */
        box._nenhum = !marcados.length; box._ultimo = campo.value;
        agenda.render();
      });
    });
    if (!agendaView._msFora) { agendaView._msFora = true; document.addEventListener('click', () => document.querySelectorAll('.ms-lista').forEach(l => { l.hidden = true; })); }
  },
  _msSync() {
    document.querySelectorAll('.ms[data-ms]').forEach(box => {
      const campo = box.querySelector('input[type="hidden"]'), btn = box.querySelector('[data-ms-btn]');
      const vals = String(campo.value || '').split(',').filter(Boolean);
      if (campo.value !== box._ultimo) box._nenhum = false;     /* mudou por fora (relatório, limpar) */
      const caixas = Array.from(box.querySelectorAll('.ms-lista input[type="checkbox"]'));
      caixas.forEach(c => { c.checked = vals.length ? vals.indexOf(c.value) >= 0 : !box._nenhum; });
      const rot = caixas.filter(c => c.checked).map(c => c.parentNode.textContent.trim());
      btn.textContent = !vals.length ? 'Todos' : (rot.length > 2 ? rot.length + ' selecionados' : rot.join(', '));
    });
  },
  render() {
    try { agendaView._msLigar(); agendaView._msSync(); } catch (e) {}
    /* Renderiza o calendário mensal */
    try { agenda.cal.render(); } catch (e) {}
    /* e a visão única (Hoje / Semana / Quinzena / Mês) */
    try { if (window.agTimeline) agTimeline.render(); } catch (e) {}
    /* Atualiza os contadores do dia (sempre, mesmo se a lista estiver vazia) */
    agenda._atualizarContador();
    const list = agenda.filtrar();
    const tbody = document.getElementById('agenda-tbody');
    if (list.length === 0) {
      tbody.innerHTML = '<tr class="empty-row"><td colspan="10">Nenhum compromisso encontrado</td></tr>';
      return;
    }
    tbody.innerHTML = list.map(x => {
      /* Mostra botão "Confirmar" apenas se status permite */
      const podeConfirmar = !x.status || x.status === 'agendado';
      const btnConfirmar = podeConfirmar
        ? `<button class="btn btn-xs btn-primary" onclick="agenda.confirmar(${utils.jsArg(x._id)})" title="Marcar como confirmado">✓ Confirmar</button>`
        : '';
      return `
      <tr>
        <td data-label="Data">${utils.formatarData(x.data)}</td>
        <td data-label="Hora">${utils.escapeHTML(x.hora || '')}</td>
        <td data-label="Tipo">${utils.escapeHTML(agendaView.tipoTexto(x))}</td>
        <td data-label="Paciente">${agendaView.marcas(x)}${utils.escapeHTML(x.paciente || '')}</td>
        <td data-label="Procedimento">${utils.escapeHTML(x.procedimento || '')}</td>
        <td data-label="Profissional">${utils.escapeHTML(x.cirurgiao || '')}</td>
        <td data-label="Local">${utils.escapeHTML(x.local || '')}</td>
        <td data-label="Convênio">${utils.escapeHTML(x.convenio || '')}</td>
        <td data-label="Status"><span class="status-pill ${x.status || ''}">${utils.escapeHTML(x.status || '—')}</span>${agendaView.waSelo(x)}</td>
        <td class="actions-cell">
          ${btnConfirmar}
          ${(!x.status || x.status === 'agendado') ? `<button class="btn btn-xs" data-wa-enviar="${utils.escapeAttr(x._id)}" onclick="whatsappConf.enviar(${utils.jsArg(x._id)})" title="Enviar a confirmação da consulta pelo WhatsApp (Confirmar / Remarcar / Cancelar)">📲</button>` : ''}
          <button class="btn btn-xs" onclick="msgProntas.escolher(${utils.jsArg(x._id)})" title="Mensagem pelo WhatsApp: confirmação, lembrete, remarcar, desmarcação">💬</button>
          ${x.status === 'faltou' ? `<button class="btn btn-xs" onclick="agenda.faltou(${utils.jsArg(x._id)}, true)" title="Desfazer a falta">↩ Falta</button>` : (x.status !== 'cancelado' && x.status !== 'realizado' ? `<button class="btn btn-xs btn-warning" onclick="agenda.faltou(${utils.jsArg(x._id)})" title="O paciente não veio">🚫 Faltou</button>` : '')}
          <button class="btn btn-xs btn-success" onclick="agenda.atender(${utils.jsArg(x._id)})" title="Iniciar atendimento (Consulta/Pré/Anestesia conforme o tipo)">▶ Atender</button>
          ${x.paciente ? `<button class="btn btn-xs" onclick="agenda.tcle(${utils.jsArg(x._id)})" title="Abrir o termo de consentimento (TCLE) deste paciente">📝 TCLE</button>` : ''}
          <button class="btn btn-xs" onclick="agenda.editar(${utils.jsArg(x._id)})">Editar</button>
          <button class="btn btn-xs btn-danger" onclick="agenda.excluir(${utils.jsArg(x._id)})">Excluir</button>
        </td>
      </tr>`;
    }).join('');
  },
  /* RELATÓRIOS PARA IMPRIMIR: período, modelo e colunas. Status, Tipo e a
     busca da tela continuam valendo (mesmo filtro da lista). */
  _MODELOS: {
    lista: 'Lista completa',
    dia: 'Por dia (uma seção por dia)',
    confirmacao: 'Para confirmar (com celular e ☐ confirmado / ☐ remarcar)',
    presenca: 'Lista de presença (com assinatura)'
  },
  _COLUNAS: [['tipo', 'Tipo'], ['procedimento', 'Procedimento'], ['cirurgiao', 'Profissional'], ['local', 'Local'], ['convenio', 'Convênio'], ['status', 'Status'], ['celular', 'Celular'], ['observacoes', 'Observações']],
  _optsImpressao() {
    try { return Object.assign({ modelo: 'lista', colunas: ['tipo', 'procedimento', 'cirurgiao', 'local', 'status'], livres: false }, JSON.parse(localStorage.getItem('medsys.v7.agenda.impressao') || '{}')); }
    catch (e) { return { modelo: 'lista', colunas: ['tipo', 'procedimento', 'cirurgiao', 'local', 'status'], livres: false }; }
  },
  imprimirOpcoes() {
    const esc = v => utils.escapeHTML(String(v == null ? '' : v));
    const o = agendaView._optsImpressao();
    const g = id => (document.getElementById(id) || {}).value || '';
    let de = g('ag-f-de'), ate = g('ag-f-ate');
    if (!de || !ate) { try { const p = agTimeline.periodo(); de = de || p.de; ate = ate || p.ate; } catch (e) {} }
    const filtros = [g('ag-f-status') && 'Status: ' + g('ag-f-status').split(',').join(', '), g('ag-f-tipo') && 'Tipo: ' + g('ag-f-tipo').split(',').join(', '), g('ag-f-busca') && 'Busca: ' + g('ag-f-busca')].filter(Boolean);
    const corpo = '<div class="grid">' +
      '<div class="field col-6"><label>De</label><input type="date" id="agp-de" value="' + esc(de) + '"></div>' +
      '<div class="field col-6"><label>Até</label><input type="date" id="agp-ate" value="' + esc(ate) + '"></div>' +
      '<div class="field col-12"><label>Modelo</label>' + Object.keys(agendaView._MODELOS).map(k =>
        '<label class="check" style="display:flex;margin:3px 0"><input type="radio" name="agp-modelo" value="' + k + '"' + (o.modelo === k ? ' checked' : '') + '> <span>' + esc(agendaView._MODELOS[k]) + '</span></label>').join('') + '</div>' +
      '<div class="field col-12"><label>Colunas</label><div style="display:flex;flex-wrap:wrap;gap:4px 14px">' + agendaView._COLUNAS.map(c =>
        '<label class="check" style="display:inline-flex"><input type="checkbox" data-agp-col="' + c[0] + '"' + (o.colunas.indexOf(c[0]) >= 0 ? ' checked' : '') + '> <span>' + esc(c[1]) + '</span></label>').join('') + '</div></div>' +
      '<div class="field col-12"><label class="check" style="display:inline-flex"><input type="checkbox" id="agp-livres"' + (o.livres ? ' checked' : '') + '> <span>Incluir os horários livres da agenda online (portal)</span></label></div>' +
      '<p class="col-12" style="font-size:.78rem;color:var(--text-mute);margin:0">' + (filtros.length ? 'Filtros da tela que valem: ' + esc(filtros.join(' · ')) : 'Sem filtro de Status/Tipo: entram todos os compromissos do período.') + '</p>' +
      '</div>';
    modal.open('🖨️ Relatório da agenda', corpo, '<button type="button" class="btn" data-agp-x>Cancelar</button><button type="button" class="btn btn-primary" data-agp-ok>Visualizar / Imprimir</button>');
    const raiz = document.getElementById('modal') || document;
    raiz.querySelector('[data-agp-x]').addEventListener('click', () => modal.close());
    raiz.querySelector('[data-agp-ok]').addEventListener('click', () => {
      const novo = {
        modelo: ((raiz.querySelector('input[name="agp-modelo"]:checked') || {}).value) || 'lista',
        colunas: Array.from(raiz.querySelectorAll('[data-agp-col]')).filter(x => x.checked).map(x => x.dataset.agpCol),
        livres: !!(raiz.querySelector('#agp-livres') || {}).checked
      };
      try { localStorage.setItem('medsys.v7.agenda.impressao', JSON.stringify(novo)); } catch (e) {}
      const d1 = (raiz.querySelector('#agp-de') || {}).value || '', d2 = (raiz.querySelector('#agp-ate') || {}).value || '';
      const set = (id, v) => { const e = document.getElementById(id); if (e) e.value = v; };
      set('ag-f-de', d1); set('ag-f-ate', d2);
      agendaView._impressao = Object.assign({ de: d1, ate: d2 }, novo);
      modal.close();
      try { agenda.render(); } catch (e) {}
      printPreview.abrir();
    });
  },
  /* monta o HTML do relatório (usado pelo printPreview) */
  _htmlRelatorio(opts) {
    const o = Object.assign(agendaView._optsImpressao(), opts || agendaView._impressao || {});
    const esc = v => utils.escapeHTML(String(v == null ? '' : v));
    const list = agendaView.filtrar();
    const cel = x => { try { return (x._portal && x._portal.celular) || whatsappConf.telefoneDe(x) || ''; } catch (e) { return (x._portal && x._portal.celular) || ''; } };
    const val = (x, k) => k === 'tipo' ? agendaView.tipoTexto(x) : k === 'celular' ? cel(x) : k === 'status' ? (x.status || 'agendado') : (x[k] || '');
    const cols = agendaView._COLUNAS.filter(c => (o.colunas || []).indexOf(c[0]) >= 0);
    let livres = [];
    if (o.livres && o.de && o.ate) { try { livres = (portalPaciente.slotsPeriodo(o.de, o.ate) || []).filter(x => x.estado === 'livre'); } catch (e) {} }
    const nomePac = x => (x._origemPortal ? '🌐 ' : '') + esc(x.paciente || x.tipo || '');
    let corpo = '';
    if (o.modelo === 'confirmacao') {
      corpo = '<table class="pp-table"><thead><tr><th>Data</th><th>Hora</th><th>Paciente</th><th>Celular</th><th>Tipo</th><th>Local</th><th>☐ Confirmado</th><th>☐ Remarcar</th><th>Anotação</th></tr></thead><tbody>' +
        list.map(x => '<tr><td>' + esc(utils.formatarData(x.data)) + '</td><td>' + esc(x.hora || '') + '</td><td>' + nomePac(x) + '</td><td>' + esc(cel(x)) + '</td><td>' + esc(agendaView.tipoTexto(x)) +
          '</td><td>' + esc(x.local || '') + '</td><td>☐</td><td>☐</td><td style="min-width:120px"></td></tr>').join('') + '</tbody></table>';
    } else if (o.modelo === 'presenca') {
      corpo = '<table class="pp-table"><thead><tr><th>Data</th><th>Hora</th><th>Paciente</th><th>Tipo</th><th>Chegada</th><th style="min-width:200px">Assinatura</th></tr></thead><tbody>' +
        list.filter(x => !/cancel/i.test(String(x.status || ''))).map(x => '<tr style="height:34px"><td>' + esc(utils.formatarData(x.data)) + '</td><td>' + esc(x.hora || '') + '</td><td>' + nomePac(x) +
          '</td><td>' + esc(agendaView.tipoTexto(x)) + '</td><td></td><td></td></tr>').join('') + '</tbody></table>';
    } else {
      const cab = '<thead><tr>' + (o.modelo === 'dia' ? '' : '<th>Data</th>') + '<th>Hora</th><th>Paciente</th>' + cols.map(c => '<th>' + esc(c[1]) + '</th>').join('') + '</tr></thead>';
      const lin = x => '<tr>' + (o.modelo === 'dia' ? '' : '<td>' + esc(utils.formatarData(x.data)) + '</td>') + '<td>' + esc(x.hora || '') + '</td><td>' + nomePac(x) + '</td>' +
        cols.map(c => '<td>' + esc(val(x, c[0])) + '</td>').join('') + '</tr>';
      const linLivre = l => '<tr style="color:#1e6b38">' + (o.modelo === 'dia' ? '' : '<td>' + esc(utils.formatarData(l.data)) + '</td>') + '<td>' + esc(l.hora) + '</td><td>🟢 livre online</td>' + cols.map(() => '<td></td>').join('') + '</tr>';
      const junta = (a, b) => a.map(x => ({ k: (x.data || '') + ' ' + (x.hora || '99'), h: lin(x) })).concat(b.map(l => ({ k: l.data + ' ' + l.hora, h: linLivre(l) }))).sort((p, q) => p.k.localeCompare(q.k)).map(z => z.h).join('');
      if (o.modelo === 'dia') {
        const dias = Array.from(new Set(list.map(x => x.data).concat(livres.map(l => l.data)).filter(Boolean))).sort();
        corpo = dias.map(d => '<h3 style="font-size:11pt;margin:12px 0 4px">' + esc(new Date(d + 'T12:00:00').toLocaleDateString('pt-BR', { weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric' })) +
          ' — ' + list.filter(x => x.data === d).length + ' compromisso(s)</h3><table class="pp-table">' + cab + '<tbody>' + junta(list.filter(x => x.data === d), livres.filter(l => l.data === d)) + '</tbody></table>').join('');
      } else corpo = '<table class="pp-table">' + cab + '<tbody>' + junta(list, livres) + '</tbody></table>';
    }
    if (!list.length && !livres.length) corpo = '<div class="empty-state">Nenhum compromisso no período</div>';
    const per = o.de || o.ate ? (o.de ? utils.formatarData(o.de) : '…') + ' a ' + (o.ate ? utils.formatarData(o.ate) : '…') : 'todo o período';
    return { corpo, meta: '<strong>' + esc(agendaView._MODELOS[o.modelo] || 'Agenda') + '</strong><br>' + esc(per) + '<br>' + list.length + ' compromisso(s)' };
  },
  limparFiltros() {
    ['ag-f-de', 'ag-f-ate', 'ag-f-tipo', 'ag-f-status', 'ag-f-busca'].forEach(id => {
      document.getElementById(id).value = '';
    });
    agenda.render();
  },
};

/* FIM DA APRESENTAÇÃO DA AGENDA */
