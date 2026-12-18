'use strict';

/* Apresentação da lista de pacientes. Este componente lê o store e delega
   ações pelo ID; não salva, exclui ou sincroniza registros diretamente. */
const patientsView = {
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
  _wireActions(tbody) {
    if (!tbody || tbody.dataset.pacActionsWired === '1') return;
    tbody.dataset.pacActionsWired = '1';
    tbody.addEventListener('click', event => {
      const alvo = event.target && event.target.closest
        ? event.target.closest('[data-pac-action][data-pac-id]')
        : null;
      if (!alvo || !tbody.contains(alvo)) return;
      const id = alvo.dataset.pacId || '';
      const p = store.getById('pacientes', id);
      if (!p) { toast('Paciente não encontrado', 'warn'); return; }
      switch (alvo.dataset.pacAction) {
        case 'editar': pacientes.editar(id); break;
        case 'corrigir-nome': pacientes.corrigirNome(id); break;
        case 'historico': historico.prontuario(p.nome || '', p._id || p._patientRef || '', linker._chavePaciente(p) || ''); break;
        case 'resumo': pacientes.resumo(p.nome || '', p._id || p._patientRef || '', linker._chavePaciente(p) || ''); break;
        case 'acoes': quickActions.abrir(id); break;
        case 'portal': patientsView.conferirPortal(id); break;
        case 'excluir': pacientes.excluir(id); break;
      }
    });
  },

  /* Preenche o filtro de planos com os que EXISTEM no cadastro — oferecer um
     plano que ninguém tem é oferecer uma lista vazia. */
  _planosNoCadastro() {
    /* "Unimed", "UNIMED" e "Unimed " são o mesmo plano: fica a grafia mais usada */
    return patientsView._fmt('grafiasUnicas', pacientes.list().map(p => p.plano))
      .sort((a, b) => a.localeCompare(b, 'pt-BR'));
  },
  _encherPlanos() {
    const sel = document.getElementById('pac-f-plano');
    if (!sel) return;
    const atual = sel.value;
    const planos = pacientes._planosNoCadastro();
    sel.innerHTML = '<option value="">Todos os planos</option>' +
      planos.map(v => '<option value="' + utils.escapeAttr(v) + '">' + utils.escapeHTML(v) + '</option>').join('');
    if (atual && planos.indexOf(atual) >= 0) sel.value = atual;
  },
  /* Clique no cabeçalho: mesma coluna de novo inverte, quando faz sentido. */
  /* A seta no cabeçalho diz por onde a lista está ordenada. Sem ela, clicar
     numa coluna e ver a lista mudar não explica o que aconteceu. */
  _marcarSetaOrdem() {
    const sel = document.getElementById('pac-f-ordem');
    const atual = sel ? sel.value : 'nome';
    const seta = { nome: '▲', nome_desc: '▼', nasc_novo: '▼', nasc_velho: '▲', plano: '▲' };
    document.querySelectorAll('#pacientes-table th[data-ord]').forEach(th => {
      const chave = th.getAttribute('data-ord');
      const casa = (chave === atual) ||
        (chave === 'nome' && atual === 'nome_desc') ||
        (chave === 'nasc_novo' && atual === 'nasc_velho');
      const antiga = th.querySelector('.ord-seta');
      if (antiga) antiga.remove();
      if (!casa) return;
      const el = document.createElement('span');
      el.className = 'ord-seta';
      el.textContent = seta[atual] || '▲';
      th.appendChild(el);
    });
  },
  ordenarPor(chave) {
    const sel = document.getElementById('pac-f-ordem');
    if (!sel) return;
    const par = { nome: 'nome_desc', nome_desc: 'nome', nasc_novo: 'nasc_velho', nasc_velho: 'nasc_novo' };
    sel.value = (sel.value === chave && par[chave]) ? par[chave] : chave;
    pacientes.render();
  },
  limparFiltros() {
    const b = document.getElementById('pac-f-busca'); if (b) b.value = '';
    const p = document.getElementById('pac-f-plano'); if (p) p.value = '';
    const o = document.getElementById('pac-f-ordem'); if (o) o.value = 'nome';
    pacientes.render();
  },
  filtrar() {
    const q = (document.getElementById('pac-f-busca')?.value || '').toLowerCase().trim();
    const plano = (document.getElementById('pac-f-plano')?.value || '').trim();
    const ordem = (document.getElementById('pac-f-ordem')?.value || 'nome');
    let list = pacientes.list();
    /* vindos pelo portal do paciente (link) / ainda a conferir */
    const origem = (document.getElementById('pac-f-origem') || {}).value || '';
    if (origem === 'portal') list = list.filter(p => p && p._origemPortal);
    if (origem === 'conferir') list = list.filter(p => p && (p._conferir || p._atualizacaoSugerida));
    if (plano) list = list.filter(p => patientsView._fmt('semAcento', p.plano) === patientsView._fmt('semAcento', plano));
    const qDig = patientsView._fmt('soDigitos', q);
    if (q) list = list.filter(p => {
      /* nomes anteriores e número de cadastro também acham o paciente */
      const nomes = (typeof pacientes.todosOsNomes === 'function') ? pacientes.todosOsNomes(p) : [p.nome || ''];
      const reg = (typeof pacientes.registroDe === 'function') ? pacientes.registroDe(p) : '';
      const blob = nomes.join(' ') + ' ' + (p.cpf || '') + ' ' + (p.plano || '') + ' ' + (p.carteirinha || '') + ' ' + reg + ' ' + reg.replace('-', '');
      /* CPF com ou sem ponto e traço: 12345678909 acha 123.456.789-09 */
      return patientsView._fmt('contem', blob, q) || (qDig.length >= 4 && patientsView._fmt('soDigitos', p.cpf).indexOf(qDig) >= 0);
    });
    const cmp = pacientes.ORDENS[ordem] || pacientes.ORDENS.nome;
    /* cópia: ordenar a lista do store trocaria a ordem de gravação */
    return list.slice().sort(cmp);
  },
  /* cadastro que veio pelo portal do paciente (18/12): a própria janela é
     uma FICHA EDITÁVEL — corrige o que o paciente digitou errado ou o que a
     leitura da foto trouxe errado, com a foto da carteirinha ao lado. O que
     o paciente informou diferente do cadastro aparece embaixo do campo, com
     "Usar". Salvar grava direto no cadastro do paciente. */
  conferirPortal(id) {
    const p = store.getById('pacientes', id); if (!p) return;
    const esc = utils.escapeHTML, sug = p._atualizacaoSugerida || {};
    const marcado = v => v === true || v === '1' || v === 1 || v === 'true' || v === 'on';
    const acomAtual = marcado(p.apartamento) ? 'apartamento' : marcado(p.enfermaria) ? 'enfermaria' : '';
    const temSug = Object.keys(sug).some(k => k !== 'em' && k !== 'origem' && sug[k]);
    const preench = p._preenchidoPeloPortal && Array.isArray(p._preenchidoPeloPortal.campos) ? p._preenchidoPeloPortal.campos : [];
    const telBom = !p.telefone || utils.celularValido(p.telefone);
    const dica = k => sug[k] ? '<small class="pp-sug" style="display:block;margin-top:3px;color:#8a5a00">Paciente informou: <b>' + esc(sug[k]) + '</b> <button type="button" class="btn btn-xs" data-pp-usar="' + esc(k) + '">Usar</button></small>' : '';
    const campo = (k, rot, col, extra) => '<div class="field col-' + col + '"><label>' + rot + '</label><input type="text" name="' + k + '" value="' + utils.escapeAttr(p[k] == null ? '' : String(p[k])) + '"' + (extra || '') + '>' + dica(k) + '</div>';
    const anexos = (p._anexosPortal || []).map((a, i) => '<li style="margin-bottom:8px">' + esc(a.nome || ('documento ' + (i + 1))) + ' <button type="button" class="btn btn-xs" data-pp-anexo="' + i + '">⬇️ Baixar</button>' +
      (/^image\/(jpeg|png|webp)$/.test(String(a.tipo || '')) ? '<div class="pp-anexo-prev" data-pp-prev="' + i + '" style="font-size:.76rem;color:var(--text-mute);margin-top:4px">carregando a imagem…</div>' : '') + '</li>').join('');
    const resp = p.responsavel && p.responsavel.nome;
    const quando = p._updatedAt || p._relUpdatedAt || p._createdAt;
    modal.open('📲 Dados enviados pelo paciente — ' + esc(p.nome || ''),
      (p._conferir ? '<p style="font-size:.86rem;margin:0 0 8px">Cadastro <b>criado pelo portal</b>. Confira e corrija aqui mesmo: o que salvar vale para o cadastro do paciente.</p>' : '<p style="font-size:.86rem;margin:0 0 8px">Confira e corrija aqui mesmo: o que salvar vale para o cadastro do paciente.</p>') +
      (p._carteirinhaPorFoto ? '<p style="font-size:.84rem;margin:0 0 8px">📷 A carteirinha veio <b>por foto</b> — compare o número com a imagem abaixo.</p>' : '') +
      (p._pesquisa && p._pesquisa.autorizou ? '<p style="font-size:.84rem;margin:0 0 8px">🔬 <b>Autorizou</b> o uso anônimo dos dados em pesquisa científica em ' + esc(utils.formatarData(String(p._pesquisa.em || '').slice(0, 10))) + ' (portal).</p>' : '') +
      (preench.length ? '<p style="font-size:.82rem;margin:0 0 8px">✅ Estavam em branco e foram preenchidos com o que o paciente informou: ' + esc(preench.join(', ')) + '.</p>' : '') +
      (temSug ? '<p style="font-size:.82rem;margin:0 0 8px;color:#8a5a00">✎ O paciente informou dados <b>diferentes</b> do cadastro — veja embaixo de cada campo e clique em <b>Usar</b> se for o certo.</p>' : '') +
      '<form id="pp-conf-form" autocomplete="off"><div class="grid">' +
        campo('nome', 'Nome completo', 12) +
        campo('cpf', 'CPF', 4, ' placeholder="000.000.000-00"') +
        '<div class="field col-4"><label>Nascimento</label><input type="date" name="nascimento" value="' + utils.escapeAttr(p.nascimento || '') + '"></div>' +
        '<div class="field col-4"><label>Celular (WhatsApp)</label><input type="text" name="telefone" value="' + utils.escapeAttr(p.telefone || '') + '" placeholder="(73) 99999-9999">' +
          (telBom ? '' : '<small class="pp-cel-ruim" style="display:block;margin-top:3px;color:#b3261e">📵 Celular incompleto ou inválido — corrija com o paciente.</small>') + dica('telefone') + '</div>' +
        campo('plano', 'Plano', 4) + campo('carteirinha', 'Carteirinha', 4) +
        campo('carteirinha_validade', 'Validade da carteirinha', 2, ' placeholder="mm/aaaa"') + campo('carteirinha_produto', 'Produto', 2) +
        '<div class="field col-12"><label>Acomodação (faturamento)</label><div style="display:flex;flex-wrap:wrap;gap:8px">' +
          [['apartamento', '🏨 Apartamento'], ['enfermaria', '🛏️ Enfermaria'], ['', 'Não informado']].map(([v, r]) =>
            '<label class="check-chip" style="display:inline-flex;align-items:center;gap:6px;padding:7px 12px;border:1px solid var(--border);border-radius:8px;cursor:pointer;font-size:.88rem"><input type="radio" name="pp_acomodacao" value="' + v + '"' + (acomAtual === v ? ' checked' : '') + '> ' + r + '</label>').join('') +
        '</div>' + dica('acomodacao') + '</div>' +
        (resp || p.responsavel_legal ? campo('responsavel_legal', 'Responsável legal', 12) : '') +
      '</div></form>' +
      (quando ? '<p class="pp-atualizado" style="font-size:.76rem;color:var(--text-mute);margin:8px 0 0">🕐 Cadastro atualizado em ' + esc(new Date(quando).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })) + '</p>' : '') +
      (anexos ? '<p style="font-size:.84rem;margin:10px 0 4px"><b>Documentos enviados (CNH, RG, carteirinha…):</b></p><ul style="margin:0;padding-left:18px">' + anexos + '</ul>' : ''),
      '<button type="button" class="btn btn-success" data-pp-salvar>' + (p._conferir ? '✔ Conferido e salvar' : '💾 Salvar no cadastro') + '</button>' +
      '<button type="button" class="btn" data-pp-fechar>Fechar</button>');
    const raiz = document.getElementById('modal') || document;
    const form = raiz.querySelector('#pp-conf-form');
    raiz.querySelectorAll('[data-pp-anexo]').forEach(b => b.addEventListener('click', () => { const a = (p._anexosPortal || [])[Number(b.dataset.ppAnexo)]; if (a) portalPaciente.baixarArquivo(a.path, a.nome || 'documento'); }));
    raiz.querySelectorAll('[data-pp-prev]').forEach(box => {
      const a = (p._anexosPortal || [])[Number(box.dataset.ppPrev)]; if (!a) return;
      portalPaciente.urlArquivo(a.path).then(r => {
        if (!box.isConnected) { URL.revokeObjectURL(r.url); return; }
        const img = document.createElement('img');
        img.src = r.url; img.alt = a.nome || 'documento';
        img.style.maxWidth = '100%'; img.style.maxHeight = '420px'; img.style.border = '1px solid var(--border)'; img.style.borderRadius = '6px'; img.style.display = 'block';
        box.textContent = ''; box.appendChild(img);
      }).catch(() => { box.textContent = 'Não consegui mostrar a imagem — use ⬇️ Baixar.'; });
    });
    raiz.querySelectorAll('[data-pp-usar]').forEach(b => b.addEventListener('click', () => {
      const k = b.dataset.ppUsar;
      if (k === 'acomodacao') { const r = form.querySelector('[name="pp_acomodacao"][value="' + sug.acomodacao + '"]'); if (r) r.checked = true; }
      else { const inp = form.querySelector('[name="' + k + '"]'); if (inp) inp.value = sug[k]; }
      const sm = b.closest('.pp-sug'); if (sm) sm.remove();
    }));
    const on = (sel, fn) => { const b = raiz.querySelector(sel); if (b) b.addEventListener('click', fn); };
    on('[data-pp-fechar]', () => modal.close());
    on('[data-pp-salvar]', () => {
      const v = k => { const el = form.querySelector('[name="' + k + '"]'); return el ? String(el.value || '').trim() : undefined; };
      const ruim = (k, msg) => { const el = form.querySelector('[name="' + k + '"]'); if (el) { const f = el.closest('.field'); if (f) f.classList.add('invalid'); el.focus(); } toast(msg, 'warn'); return false; };
      form.querySelectorAll('.field.invalid').forEach(f => f.classList.remove('invalid'));
      const nome = v('nome');
      if (!nome) return ruim('nome', 'Informe o nome do paciente');
      if (v('cpf') && !utils.cpfValido(v('cpf'))) return ruim('cpf', 'CPF inválido — confira os números');
      if (v('telefone') && !utils.celularValido(v('telefone'))) return ruim('telefone', '📵 Celular incompleto ou inválido: DDD + número, por exemplo (73) 99999-9999');
      const outro = v('cpf') ? pacientes._cpfDeOutro(v('cpf'), id) : null;
      if (outro) return ruim('cpf', 'Este CPF já é do cadastro de "' + outro.nome + '". Abra em Editar para juntar os dois.');
      const acom = (form.querySelector('[name="pp_acomodacao"]:checked') || {}).value || '';
      const mud = {
        nome, cpf: v('cpf') ? utils.formatarCpf(v('cpf')) : '', nascimento: v('nascimento') || '',
        telefone: v('telefone') ? utils.formatarTelefone(v('telefone')) : '',
        plano: v('plano') || '', carteirinha: v('carteirinha') || '',
        carteirinha_validade: v('carteirinha_validade') || '', carteirinha_produto: v('carteirinha_produto') || '',
        apartamento: acom === 'apartamento' ? '1' : '', enfermaria: acom === 'enfermaria' ? '1' : '',
        _atualizacaoSugerida: undefined, _conferir: undefined, _atualizadoVia: 'conferência do portal'
      };
      if (v('responsavel_legal') !== undefined) mud.responsavel_legal = v('responsavel_legal');
      try { mud.plano = precos.identificarPlano(mud.plano, mud.carteirinha); } catch (e) {}
      const nomeAntigo = p.nome && utils.semAcento(p.nome) !== utils.semAcento(nome) ? p.nome : '';
      const chaveAntiga = nomeAntigo ? (linker._chavePaciente(p) || '') : '';
      if (nomeAntigo) { const tmp = Object.assign({}, p); pacientes._guardarNomeAnterior(tmp, nomeAntigo); mud.nomesAnteriores = tmp.nomesAnteriores; }
      portalPaciente.atualizarCadastro(id, mud);
      if (nomeAntigo) { try { const salvo = store.getById('pacientes', id); pacientes.renomear(nomeAntigo, nome, { patient: salvo, patientRef: id, patientKey: chaveAntiga }); } catch (e) {} }
      try { store.notificarNuvem(store.getById('pacientes', id), 'Paciente "' + nome + '"'); } catch (e) {}
      modal.close(); pacientes.render(); try { portalPaciente.pintarAlertas(); } catch (e) {}
      toast('✅ Cadastro do paciente atualizado', 'success');
    });
  },
  render() {
    pacientes._encherPlanos();
    pacientes._marcarSetaOrdem();
    const listaCompleta = pacientes.filtrar();
    const tbody = document.getElementById('pacientes-tbody');
    if (!tbody) return;
    pacientes._wireActions(tbody);
    if (listaCompleta.length === 0) {
      /* "Nenhum paciente cadastrado" com filtro ligado é mentira: há
         cadastro, o filtro é que não deixou passar. */
      const total = pacientes.list().length;
      tbody.innerHTML = '<tr class="empty-row"><td colspan="7">' +
        (total ? 'Nenhum paciente com este filtro — há <b>' + total + '</b> no cadastro. ' +
                 '<button type="button" class="btn btn-xs" onclick="pacientes.limparFiltros()">Limpar filtros</button>'
               : 'Nenhum paciente cadastrado') + '</td></tr>';
      return;
    }
    /* Performance: renderiza no máximo 100 por vez. Com muitos pacientes,
       orienta o usuário a refinar a busca em vez de travar a tela. */
    const LIMITE = 100;
    const list = listaCompleta.slice(0, LIMITE);
    const excedente = listaCompleta.length - list.length;
    tbody.innerHTML = list.map(p => `
      <tr>
        <td data-label="Nome"><strong>${utils.escapeHTML(p.nome || '')}</strong>${(typeof pacientes.registroDe === 'function' && pacientes.registroDe(p)) ? ' <small class="pac-registro" style="font-family:ui-monospace,monospace;color:var(--text-mute);white-space:nowrap">' + utils.escapeHTML(pacientes.registroDe(p)) + '</small>' : ''}${(Array.isArray(p.nomesAnteriores) && p.nomesAnteriores.length) ? '<br><small style="color:var(--text-mute)">antes: ' + utils.escapeHTML(p.nomesAnteriores.join('; ')) + '</small>' : ''}${(p.apartamento === true || p.apartamento === '1' || p.apartamento === 1) ? ' <span style="font-size:.66rem;background:#e8f1fa;color:#1c64a9;padding:2px 7px;border-radius:10px;font-weight:600;white-space:nowrap">🏨 Apto</span>' : ''}${(p._pesquisa && p._pesquisa.autorizou) ? ' <span title="Autorizou o uso anônimo dos dados em pesquisa científica (portal)" style="font-size:.66rem;background:#eef7ee;color:#2e7d52;padding:2px 7px;border-radius:10px;font-weight:600;white-space:nowrap">🔬 Pesquisa ✓</span>' : ''}${(p._conferir || p._atualizacaoSugerida || p._carteirinhaPorFoto || (p._anexosPortal && p._anexosPortal.length)) ? '<br><button type="button" class="btn btn-xs" data-pac-action="portal" data-pac-id="' + utils.escapeAttr(p._id || '') + '" title="Dados e documentos enviados pelo paciente no portal">' + (p._conferir ? '🆕 Novo pelo link — conferir' : p._atualizacaoSugerida ? '✎ Atualização sugerida pelo paciente' : p._carteirinhaPorFoto ? '📷 Carteirinha por foto — conferir' : '📎 Documentos do paciente') + (p._anexosPortal && p._anexosPortal.length ? ' · 📎 ' + p._anexosPortal.length : '') + '</button>' : ''}</td>
        <td data-label="CPF">${utils.escapeHTML(patientsView._fmt('formatarCpf', p.cpf || ''))}</td>
        <td data-label="Nascimento">${utils.formatarData(p.nascimento)}</td>
        <td data-label="Plano">${utils.escapeHTML(p.plano || '')}</td>
        <td data-label="Carteirinha">${utils.escapeHTML(p.carteirinha || '')}</td>
        <td data-label="Telefone">${utils.escapeHTML(p.telefone || '')}</td>
        <td class="actions-cell">
          <button class="btn btn-xs" data-pac-action="editar" data-pac-id="${utils.escapeAttr(p._id || '')}">Editar</button>
          <button class="btn btn-xs" data-pac-action="corrigir-nome" data-pac-id="${utils.escapeAttr(p._id || '')}" title="Corrige o nome no cadastro E em todos os registros deste paciente">✏️ Nome</button>
          <button class="btn btn-xs" data-pac-action="historico" data-pac-id="${utils.escapeAttr(p._id || '')}" title="Tudo deste paciente: cadastro, documentos com data, financeiro, o que está pago e o que está em aberto">📚 Histórico</button>
          <button class="btn btn-xs" data-pac-action="resumo" data-pac-id="${utils.escapeAttr(p._id || '')}" title="Resumo clínico com evolução da dor (EVA)">📋 Resumo</button>
          <button class="btn btn-xs" data-pac-action="acoes" data-pac-id="${utils.escapeAttr(p._id || '')}">⚡ Ações</button>
          <button class="btn btn-xs btn-danger" data-pac-action="excluir" data-pac-id="${utils.escapeAttr(p._id || '')}">×</button>
        </td>
      </tr>
    `).join('') + (excedente > 0 ? `
      <tr class="empty-row"><td colspan="7" style="color:var(--text-mute);font-style:italic">Mostrando os primeiros ${LIMITE} de ${listaCompleta.length}. Use a busca acima para refinar e encontrar um paciente específico.</td></tr>` : '');
  },
};

/* FIM DA APRESENTAÇÃO DE PACIENTES */
