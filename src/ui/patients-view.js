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
  /* cadastro que veio pelo portal do paciente: conferir, aplicar a
     atualização sugerida e baixar os documentos que ele enviou */
  conferirPortal(id) {
    const p = store.getById('pacientes', id); if (!p) return;
    const esc = utils.escapeHTML, sug = p._atualizacaoSugerida || null;
    const ROT = { telefone: 'Celular', plano: 'Plano', carteirinha: 'Carteirinha', cpf: 'CPF' };
    const linhasSug = sug ? Object.keys(ROT).filter(k => sug[k]).map(k => '<tr><td>' + ROT[k] + '</td><td>' + esc(p[k] || '—') + '</td><td><b>' + esc(sug[k]) + '</b></td></tr>').join('') : '';
    /* o anexo aparece na própria janela (imagem); PDF e HEIC ficam no Baixar */
    const anexos = (p._anexosPortal || []).map((a, i) => '<li style="margin-bottom:8px">' + esc(a.nome || ('documento ' + (i + 1))) + ' <button type="button" class="btn btn-xs" data-pp-anexo="' + i + '">⬇️ Baixar</button>' +
      (/^image\/(jpeg|png|webp)$/.test(String(a.tipo || '')) ? '<div class="pp-anexo-prev" data-pp-prev="' + i + '" style="font-size:.76rem;color:var(--text-mute);margin-top:4px">carregando a imagem…</div>' : '') + '</li>').join('');
    modal.open('📲 Dados enviados pelo paciente — ' + esc(p.nome || ''),
      (p._conferir ? '<p style="font-size:.86rem;margin:0 0 8px">Cadastro <b>criado pelo portal</b>. Confira nome, CPF, nascimento e plano; corrija em <b>Editar</b> se precisar.</p>' : '') +
      (p._carteirinhaPorFoto ? '<p style="font-size:.84rem;margin:0 0 8px">📷 A carteirinha veio <b>por foto</b> — confira o número na imagem (Documentos do paciente) e complete em <b>Editar</b>.</p>' : '') +
      (p._pesquisa && p._pesquisa.autorizou ? '<p style="font-size:.84rem;margin:0 0 8px">🔬 <b>Autorizou</b> o uso anônimo dos dados em pesquisa científica em ' + utils.escapeHTML(utils.formatarData(String(p._pesquisa.em || '').slice(0, 10))) + ' (portal).</p>' : '') +
      '<p style="font-size:.84rem;margin:0 0 8px">CPF <b>' + esc(p.cpf || '—') + '</b> · nascimento <b>' + esc(utils.formatarData(p.nascimento) || '—') + '</b> · ' + esc(p.plano || '—') + (p.carteirinha ? ' · carteirinha ' + esc(p.carteirinha) : '') +
        (p.responsavel && p.responsavel.nome ? '<br>Responsável: <b>' + esc(p.responsavel.nome) + '</b>' + (p.responsavel.cpf ? ' (CPF ' + esc(p.responsavel.cpf) + ')' : '') : '') + '</p>' +
      (linhasSug ? '<p style="font-size:.84rem;margin:8px 0 4px"><b>O paciente informou dados diferentes do cadastro:</b></p><table class="dash-detail-table"><thead><tr><th>Campo</th><th>Cadastro</th><th>Informado</th></tr></thead><tbody>' + linhasSug + '</tbody></table>' : '') +
      (anexos ? '<p style="font-size:.84rem;margin:10px 0 4px"><b>Documentos enviados (CNH, RG, carteirinha…):</b></p><ul style="margin:0;padding-left:18px">' + anexos + '</ul>' : ''),
      (sug ? '<button type="button" class="btn btn-primary" data-pp-aplicar>Usar os dados informados</button><button type="button" class="btn" data-pp-ignorar>Manter o cadastro</button>' : '') +
      (p._conferir ? '<button type="button" class="btn btn-success" data-pp-conferido>✔ Conferido</button>' : '') +
      '<button type="button" class="btn" data-pp-fechar>Fechar</button>');
    const raiz = document.getElementById('modal') || document;
    const salvar = (mud) => { portalPaciente.atualizarCadastro(id, mud); modal.close(); pacientes.render(); try { portalPaciente.pintarAlertas(); } catch (e) {} };
    raiz.querySelectorAll('[data-pp-anexo]').forEach(b => b.addEventListener('click', () => { const a = (p._anexosPortal || [])[Number(b.dataset.ppAnexo)]; if (a) portalPaciente.baixarArquivo(a.path, a.nome || 'documento'); }));
    raiz.querySelectorAll('[data-pp-prev]').forEach(box => {
      const a = (p._anexosPortal || [])[Number(box.dataset.ppPrev)]; if (!a) return;
      portalPaciente.urlArquivo(a.path).then(r => {
        if (!box.isConnected) { URL.revokeObjectURL(r.url); return; }
        const img = document.createElement('img');
        img.src = r.url; img.alt = a.nome || 'documento';
        img.style.maxWidth = '100%'; img.style.maxHeight = '360px'; img.style.border = '1px solid var(--border)'; img.style.borderRadius = '6px'; img.style.display = 'block';
        box.textContent = ''; box.appendChild(img);
      }).catch(() => { box.textContent = 'Não consegui mostrar a imagem — use ⬇️ Baixar.'; });
    });
    const on = (sel, fn) => { const b = raiz.querySelector(sel); if (b) b.addEventListener('click', fn); };
    on('[data-pp-aplicar]', () => { const mud = { _atualizacaoSugerida: undefined }; Object.keys(ROT).forEach(k => { if (sug[k]) mud[k] = sug[k]; }); salvar(mud); toast('Cadastro atualizado com os dados do paciente', 'success'); });
    on('[data-pp-ignorar]', () => salvar({ _atualizacaoSugerida: undefined }));
    on('[data-pp-conferido]', () => salvar({ _conferir: undefined }));
    on('[data-pp-fechar]', () => modal.close());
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
