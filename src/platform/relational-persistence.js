'use strict';

/* ============================================================================
   CLOUD RELACIONAL (Fase 6) — leitura/escrita direta nas tabelas relacionais.
   Piloto: módulo Pacientes. Usa a MESMA identidade (patKey por nome) da
   migração, então salvar um paciente ATUALIZA a linha migrada em vez de
   duplicar. Offline/sem org → no-op honesto; o localStorage segue como cache.
============================================================================ */
const cloudRel = {
  /* Compatibilidade nominal: estas chaves existiam antes do contexto por aba,
     mas não são mais autoridade para nenhuma operação. */
  ORG_KEY: 'medsys.v7.cloud.org_id',
  _orgLembrada() { try { return contextoAba.organizationId() || null; } catch (e) { return null; } },
  /* "Não tem clínica" e "ainda não perguntei" eram a mesma coisa: a chave
     ausente. Sem separar os dois, ou o app cala sobre uma conta solta, ou
     acusa toda conta recém-aberta de estar solta. Esta marca só é gravada
     quando o SERVIDOR responde que não há vínculo. */
  SEM_ORG_KEY: 'medsys.v7.cloud.sem_clinica',
  _semClinicaConfirmado() {
    try { return contextoAba.semOrganizacaoConfirmada(); } catch (e) { return false; }
  },
  _marcarSemClinica(b) {
    /* Somente `contextoAba.vincular`, alimentado por buscarPerfil(), pode
       confirmar esse estado. Esta função antiga não cria autoridade. */
    return b ? contextoAba.semOrganizacaoConfirmada() : true;
  },
  _lembrarOrg(org) {
    /* Mantida para chamadas legadas somente como verificação, nunca escrita. */
    return String(org || '') === String(contextoAba.organizationId() || '');
  },
  _org() {
    try { return contextoAba.organizationId() || null; } catch (e) { return null; }
  },
  async _orgAsync() {
    let org = cloudRel._org();
    if (org) return org;
    if (cloudRel._semClinicaConfirmado()) return null;
    try {
      const contextoInicial = contextoAba.capturar();
      const sessaoInicial = cloud.session();
      const uidInicial = sessaoInicial && sessaoInicial.user && sessaoInicial.user.id;
      if (!uidInicial) return null;
      const p = await cloud.buscarPerfil();
      const s = cloud.session();
      const uid = s && s.user && s.user.id;
      if (!p || !uid || uid !== uidInicial || p.uid !== uid ||
          !contextoAba.mesmaGeracao(contextoInicial)) return null;
      if (p.organization_id) {
        await ambiente.aoEntrar(p.organization_id, '', p);
        return cloudRel._org();
      }
      /* resposta clara do servidor: a conta realmente não tem clínica */
      if (p.semVinculo) await ambiente.aoEntrarSemClinica(p);
    } catch (e) {}
    return null;
  },
  disponivel() {
    try {
      /* app e nuvem em contas diferentes → nada entra nem sai (senão os dados
         iriam para a clínica da outra conta) */
      if (cloud.divergencia()) return false;
      return cloud.estaConfigurado() && cloud.estaLogado()
        && contextoAba.operational()
        && contextoAba.compativelComSessoes(cloud.session(), auth.usuarioAtual())
        && (typeof navigator === 'undefined' || navigator.onLine !== false);
    } catch (e) { return false; }
  },
  _capturarContexto() {
    try { return cloudRel.disponivel() ? contextoAba.capturar() : null; }
    catch (e) { return null; }
  },
  _contextoValido(contexto, org) {
    try {
      return contextoAba.corresponde(contexto) &&
        (!org || contexto.organizationId === org) &&
        contextoAba.compativelComSessoes(cloud.session(), auth.usuarioAtual());
    } catch (e) { return false; }
  },

  /* Reconstrói o item local a partir de uma linha relacional de patients.
     Usa o item completo salvo em data, ou as colunas (linhas migradas). */
  _rowParaItem(row, org) {
    const d = row.data;
    const base = (d && typeof d === 'object' && (d._id || d.nome)) ? Object.assign({}, d) : {};
    base.nome = base.nome || row.nome || '';
    /* Saneia linhas antigas em que a coluna nome recebeu o objeto serializado */
    const rep = utils.pacienteDeJSON(base.nome);
    if (rep) {
      base.nome = rep.nome.trim();
      if (!base.nascimento && rep.nascimento) base.nascimento = rep.nascimento;
      if (!base.sexo && rep.sexo) base.sexo = rep.sexo;
      if (!base.prontuario && rep.prontuario) base.prontuario = rep.prontuario;
    }
    if (!base.cpf && row.cpf) base.cpf = row.cpf;
    if (!base.nascimento && row.nascimento) base.nascimento = row.nascimento;
    if (!base.prontuario && row.prontuario) base.prontuario = row.prontuario;
    if (!base.plano && !base.convenio && row.convenio) base.plano = row.convenio;
    if (!base.telefone && row.telefone) base.telefone = row.telefone;
    if (!base.email && row.email) base.email = row.email;
    if (!base.sexo && row.sexo) base.sexo = row.sexo;
    /* Cadastro criado sem documento (origem automática): o número de
       cadastro vem do id da nuvem, igual em todos os aparelhos. */
    if (!base._id && !base.registro && row.id) {
      try { base.registro = window.SoftEncounterIdentity.patientRegistryCode(String(row.id)); } catch (e) {}
    }
    if (!base._id) base._id = 'rel_' + (row.id || '').toString().slice(0, 8) + utils.uid().slice(-4);
    /* A linha da nuvem é endereçada pela chave com que nasceu. Guardá-la
       permite corrigir o nome sem "perder" o cadastro na nuvem. */
    if (row.id) base._relId = row.id;
    if (row.legacy_id) base._relLegacy = row.legacy_id;
    if (row.updated_at) base._relUpdatedAt = row.updated_at;
    if (row.version != null) base._relVersion = Number(row.version);
    if (row.updated_by) base._relUpdatedBy = row.updated_by;
    if (org || row.organization_id) base._relOrg = org || row.organization_id;
    return base;
  },
  _SELECT: 'id,organization_id,nome,cpf,nascimento,prontuario,convenio,telefone,email,sexo,data,legacy_id,version,updated_by,updated_at,deleted_at,last_operation_id,last_operation_checksum',

  /* Lê TODAS as páginas de uma consulta. O PostgREST corta cada resposta em
     `max-rows` (mil por padrão) sem avisar; quem lê uma página só fica com
     parte do acervo achando que tem tudo. Devolve null se qualquer página
     falhar ou o contexto mudar no meio. */
  async _lerPaginado(urlBase, contexto, org, passo = 1000) {
    const out = [], vistos = new Set();
    for (let de = 0; ; de += passo) {
      const r = await fetch(urlBase + '&limit=' + passo + '&offset=' + de, { headers: cloud._headers(true) });
      if (!r.ok) return null;
      const rows = await r.json();
      if (!cloudRel._contextoValido(contexto, org)) return null;
      if (!Array.isArray(rows)) return null;
      rows.forEach(row => {
        const k = row && row.id != null ? String(row.id) : '';
        if (k && vistos.has(k)) return;
        if (k) vistos.add(k);
        out.push(row);
      });
      if (rows.length < passo) break;
      if (de > 200000) return null;
    }
    return out;
  },
  /* Puxa os pacientes da org (tabela relacional). Retorna [{_patKey,item}] ou null. */
  async puxarPacientes() {
    const contexto = cloudRel._capturarContexto(); if (!contexto) return null;
    if (!(await cloud._garantirToken())) return null;
    const org = contexto.organizationId;
    if (!cloudRel._contextoValido(contexto, org)) return null;
    const c = cloud.config();
    try {
      const rows = await cloudRel._lerPaginado(c.url + '/rest/v1/patients?organization_id=eq.' + org +
        '&deleted_at=is.null&select=' + cloudRel._SELECT + '&order=nome.asc,id.asc', contexto, org);
      if (!rows) return null;
      return rows.map(row => {
        const item = cloudRel._rowParaItem(row, org);
        return { _patKey: migracaoFase4._patKey(migracaoFase4._ident(item)), item };
      });
    } catch (e) { return null; }
  },

  _erroLeitura(code, message, status, cause) {
    const erro = new Error(message || code);
    erro.name = 'CloudReadError'; erro.code = code;
    if (Number.isFinite(Number(status)) && Number(status) > 0) erro.status = Number(status);
    if (cause) erro.cause = cause;
    return erro;
  },
  _falhaTipada(erro) {
    return { ok: false, motivo: erro && (erro.message || erro.code) || 'rede',
      code: erro && erro.code || null, status: erro && erro.status || null };
  },
  async _linhasValidas(r) {
    let linhas;
    try { linhas = await r.json(); }
    catch (e) { throw cloudRel._erroLeitura('resposta_invalida', 'resposta_invalida', r.status, e); }
    if (!Array.isArray(linhas) || linhas.length > 1 ||
        linhas.some(linha => !linha || typeof linha !== 'object' || Array.isArray(linha))) {
      throw cloudRel._erroLeitura('resposta_invalida', 'resposta_invalida', r.status);
    }
    return linhas;
  },
  /* null significa SOMENTE um GET bem-sucedido, válido e escopado com []:
     HTTP negado, falha de rede, JSON inválido e contexto trocado são erros.
     Confundir indisponibilidade com ausência apagaria a única cópia do WAL. */
  async _lerAtualTab(tabela, org, key, select) {
    const contexto = cloudRel._capturarContexto();
    if (!contexto || !cloudRel._contextoValido(contexto, org)) {
      throw cloudRel._erroLeitura('contexto_trocado', 'contexto_trocado');
    }
    const c = cloud.config();
    const r = await fetch(c.url + '/rest/v1/' + tabela + '?organization_id=eq.' + encodeURIComponent(org) +
      '&legacy_id=eq.' + encodeURIComponent(key) + '&select=' + select,
      { headers: cloud._headers(true) });
    if (!r.ok) throw cloudRel._erroLeitura('http_error', 'http ' + r.status, r.status);
    if (typeof r.status === 'number' && r.status !== 200) {
      throw cloudRel._erroLeitura('resposta_invalida', 'resposta_invalida', r.status);
    }
    const linhas = await cloudRel._linhasValidas(r);
    if (!cloudRel._contextoValido(contexto, org)) {
      throw cloudRel._erroLeitura('contexto_trocado', 'contexto_trocado');
    }
    const atual = linhas[0] || null;
    if (atual && (atual.organization_id != null && String(atual.organization_id) !== String(org) ||
        atual.legacy_id != null && String(atual.legacy_id) !== String(key))) {
      throw cloudRel._erroLeitura('resposta_invalida', 'resposta_invalida', r.status);
    }
    return atual;
  },
  _lerAtual(org, key) { return cloudRel._lerAtualTab('patients', org, key, cloudRel._SELECT); },

  /* Remove metadados locais antes de persistir o JSON clínico. A versão que
     controla concorrência vive em coluna própria e é incrementada pelo banco. */
  _dadosParaNuvem(item) {
    let dados;
    try { dados = JSON.parse(JSON.stringify(item || {})); }
    catch (e) { dados = Object.assign({}, item || {}); }
    /* Binário de anexo pertence ao Storage, nunca ao JSON relacional. Esta é
       a última barreira defensiva; enviarRegistro faz o upload obrigatório
       antes de chegar aqui. */
    try { if (typeof prontuario !== 'undefined') dados = prontuario.sanitizarParaNuvem(dados); } catch (e) {}
    ['_relVersion','_relUpdatedAt','_relUpdatedBy','_relOrg','_relId','_relEncounterId','_relLegacy',
      'last_operation_id','last_operation_checksum'].forEach(k => { delete dados[k]; });
    return dados;
  },

  _versao(item) {
    const n = Number(item && item._relVersion);
    return Number.isInteger(n) && n > 0 ? n : null;
  },

  /* INSERT que nunca atualiza uma linha já existente. Usado para dependências
     (paciente/encounter) e para a primeira gravação de um documento. */
  async _inserirSemSobrescrever(tabela, org, legacy, row, select) {
    const contexto = cloudRel._capturarContexto();
    if (!contexto || !cloudRel._contextoValido(contexto, org)) return { ok: false, motivo: 'contexto_trocado' };
    const c = cloud.config();
    try {
      const r = await fetch(c.url + '/rest/v1/' + tabela +
        '?on_conflict=organization_id,legacy_id&select=' + select, {
        method: 'POST',
        headers: Object.assign({}, cloud._headers(true), {
          'Content-Type': 'application/json',
          'Prefer': 'resolution=ignore-duplicates,return=representation'
        }),
        body: JSON.stringify([row])
      });
      if (!r.ok) {
        const t = await r.text().catch(() => '');
        return { ok: false, motivo: 'http ' + r.status + (t ? ' — ' + t.slice(0, 180) : '') };
      }
      const rows = await r.json().catch(() => []);
      if (!cloudRel._contextoValido(contexto, org)) return { ok: false, motivo: 'contexto_trocado' };
      if (rows && rows[0]) return { ok: true, row: rows[0], inserted: true };
      const atual = await cloudRel._lerAtualTab(tabela, org, legacy, select);
      return atual ? { ok: true, row: atual, inserted: false } : { ok: false, motivo: 'nao_encontrado_ou_sem_acesso' };
    } catch (e) { return cloudRel._falhaTipada(e); }
  },

  /* UPDATE condicional em UMA instrução SQL. Não há janela entre "ler" e
     "gravar": se outra pessoa avançou version, o PATCH afeta zero linhas. */
  _normalizarOperacao(operacao) {
    const id = String(operacao && operacao.id || '').toLowerCase();
    const checksum = String(operacao && operacao.checksum || '').toLowerCase();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id) ||
        !/^[0-9a-f]{64}$/.test(checksum)) return null;
    return { id, checksum };
  },
  _mesmoRecibo(row, operacao) {
    const op = cloudRel._normalizarOperacao(operacao);
    return !!(row && op && String(row.last_operation_id || '').toLowerCase() === op.id &&
      String(row.last_operation_checksum || '').toLowerCase() === op.checksum);
  },

  async _gravarAtomico(tabela, org, legacy, row, baseVersion, select, converter, operacao) {
    const contexto = cloudRel._capturarContexto();
    if (!contexto || !cloudRel._contextoValido(contexto, org)) return { ok: false, motivo: 'contexto_trocado' };
    const c = cloud.config();
    const versao = Number(baseVersion);
    const recibo = cloudRel._normalizarOperacao(operacao);
    row = Object.assign({}, row);
    if (recibo) {
      row.last_operation_id = recibo.id;
      row.last_operation_checksum = recibo.checksum;
    }
    if (!Number.isInteger(versao) || versao < 1) {
      const ins = await cloudRel._inserirSemSobrescrever(tabela, org, legacy, row, select);
      if (!cloudRel._contextoValido(contexto, org)) return { ok: false, motivo: 'contexto_trocado' };
      if (!ins.ok) return ins;
      if (ins.inserted) return { ok: true, row: ins.row };
      if (cloudRel._mesmoRecibo(ins.row, recibo)) {
        return { ok: true, row: ins.row, replayed: true };
      }
      return {
        ok: false, conflict: true,
        cloud: converter(ins.row),
        cloudVersion: Number(ins.row.version),
        cloudUpdatedAt: ins.row.updated_at,
        motivo: 'versao_base_ausente'
      };
    }

    const corpo = Object.assign({}, row);
    delete corpo.organization_id;
    delete corpo.legacy_id;
    delete corpo.version;
    try {
      const r = await fetch(c.url + '/rest/v1/' + tabela +
        '?organization_id=eq.' + encodeURIComponent(org) +
        '&legacy_id=eq.' + encodeURIComponent(legacy) +
        '&version=eq.' + versao + '&select=' + select, {
        method: 'PATCH',
        headers: Object.assign({}, cloud._headers(true), {
          'Content-Type': 'application/json', 'Prefer': 'return=representation'
        }),
        body: JSON.stringify(corpo)
      });
      if (!r.ok) {
        const t = await r.text().catch(() => '');
        /* Um registro pode ter sido finalizado entre a abertura e o save. O
           guard do banco responde 400; isso não é falha transitória para
           retentar eternamente. Releia a linha e transforme em conflito — a
           escolha local poderá virar adendo, sem reabrir o original. */
        if ([400, 409, 412].includes(r.status)) {
          const atual = await cloudRel._lerAtualTab(tabela, org, legacy, select);
          if (cloudRel._mesmoRecibo(atual, recibo)) {
            return { ok: true, row: atual, replayed: true };
          }
          if (atual) return {
            ok: false, conflict: true, cloud: converter(atual),
            cloudVersion: Number(atual.version), cloudUpdatedAt: atual.updated_at,
            motivo: atual.finalized_at ? 'registro_finalizado' : 'gravacao_rejeitada'
          };
        }
        return { ok: false, motivo: 'http ' + r.status + (t ? ' — ' + t.slice(0, 180) : '') };
      }
      const rows = await r.json().catch(() => []);
      if (!cloudRel._contextoValido(contexto, org)) return { ok: false, motivo: 'contexto_trocado' };
      if (rows && rows[0]) return { ok: true, row: rows[0] };

      const atual = await cloudRel._lerAtualTab(tabela, org, legacy, select);
      if (!atual) return { ok: false, motivo: 'nao_encontrado_ou_sem_acesso' };
      if (cloudRel._mesmoRecibo(atual, recibo)) {
        return { ok: true, row: atual, replayed: true };
      }
      return {
        ok: false, conflict: true,
        cloud: converter(atual),
        cloudVersion: Number(atual.version),
        cloudUpdatedAt: atual.updated_at,
        motivo: 'versao_divergente'
      };
    } catch (e) { return cloudRel._falhaTipada(e); }
  },

  _aplicarMetaLocal(mod, item, row, org) {
    if (!item || !row) return;
    if (org && org !== cloudRel._org()) return;
    const meta = {};
    if (row.id) meta._relId = row.id;
    if (row.encounter_id) meta._relEncounterId = row.encounter_id;
    const versao = Number(row.version);
    if (Number.isInteger(versao) && versao > 0) meta._relVersion = versao;
    if (row.updated_at) meta._relUpdatedAt = row.updated_at;
    if (row.updated_by) meta._relUpdatedBy = row.updated_by;
    if (org || row.organization_id) meta._relOrg = org || row.organization_id;
    if (mod === 'pacientes' && row.legacy_id) meta._relLegacy = row.legacy_id;
    Object.assign(item, meta);
    try {
      const lista = store.list(mod);
      const ix = lista.findIndex(x => x && x._id === item._id);
      if (ix >= 0) { Object.assign(lista[ix], meta); store.setList(mod, lista); }
    } catch (e) {}
  },

  /* Cache de ids resolvidos nesta sessão (evita GETs repetidos em auto-saves) */
  _cachePac: {}, _cacheEnc: {},

  _erroDependencia(res, dependencia) {
    const e = new Error((res && res.motivo) || dependencia + '_nao_confirmada');
    e.code = (res && res.code) || 'dependencia_nao_confirmada';
    e.status = Number(res && (res.status || res.statusCode)) ||
      Number((e.message.match(/http\s+(\d{3})\b/i) || [])[1]) || 0;
    return e;
  },
  _falhaDeEnvio(e, fallback) {
    return { ok: false, motivo: [e && e.code, e && e.message].filter(Boolean).join(' — ') || fallback,
      status: Number(e && e.status) || 0 };
  },

  /* id (uuid) de um paciente na nuvem pela chave de nome; cria minimamente se
     ainda não existir (para o agendamento/registro poder referenciá-lo). */
  /* O cadastro local já conhece a sua linha na nuvem? Um registro preso ao
     cadastro (por vínculo explícito) usa essa linha mesmo depois de o nome
     ser corrigido — a chave antiga de nome deixaria de achá-la e criaria um
     segundo paciente. Por nome só vale quando há UM cadastro com a chave. */
  _pacienteLocalNaNuvem(org, item, key) {
    try {
      const lista = store.list('pacientes') || [];
      const daOrg = p => p && p._relId && (!p._relOrg || p._relOrg === org);
      const ref = item && (item._patientRef || item._paciente_id);
      if (ref) {
        const p = lista.find(x => x && (x._id === ref || x._patientRef === ref));
        if (daOrg(p)) return p._relId;
      }
      if (!key) return null;
      const iguais = lista.filter(p => daOrg(p) &&
        (p._relLegacy === key || migracaoFase4._patKey(migracaoFase4._ident(p)) === key));
      return iguais.length === 1 ? iguais[0]._relId : null;
    } catch (e) { return null; }
  },

  async _garantirPaciente(org, item) {
    const id = migracaoFase4._ident(item);
    const key = migracaoFase4._patKey(id);
    if (!key) return null;
    const local = cloudRel._pacienteLocalNaNuvem(org, item, key);
    if (local) return local;
    const cacheKey = org + ':' + key;
    if (cloudRel._cachePac[cacheKey]) return cloudRel._cachePac[cacheKey];
    const existente = await cloudRel._lerAtualTab('patients', org, key, 'id,legacy_id,version');
    if (existente && existente.id) { cloudRel._cachePac[cacheKey] = existente.id; return existente.id; }
    /* id.nome extrai o NOME (texto) de qualquer módulo — na ficha de anestesia
       item.paciente é o OBJETO inteiro e não pode ir para a coluna nome. */
    const row = { organization_id: org, legacy_id: key, nome: id.nome || 'Sem nome',
      cpf: id.cpf || null, convenio: id.convenio || item.convenio || null, data: { origem: 'auto' } };
    const ret = await cloudRel._inserirSemSobrescrever('patients', org, key, row, 'id,legacy_id,version');
    let pid = ret && ret.ok && ret.row ? ret.row.id : null;
    /* O CPF JÁ TEM CADASTRO. A nuvem recusa um segundo paciente com o mesmo
       CPF (patient_identity_already_registered) — e com razão: é a mesma
       pessoa, cadastrada com outra grafia do nome. O registro passa a apontar
       para o cadastro que já existe, em vez de ficar preso para sempre na
       fila esperando um paciente que nunca vai ser criado. */
    if (!pid && id.cpf && /patient_identity_already_registered/.test(String((ret && (ret.motivo || ret.message)) || ''))) {
      pid = await cloudRel._pacientePorCpf(org, id.cpf);
    }
    if (!pid) throw cloudRel._erroDependencia(ret, 'paciente');
    if (org === cloudRel._org()) cloudRel._cachePac[cacheKey] = pid;
    return pid;
  },

  async _pacientePorCpf(org, cpf) {
    const d = String(cpf || '').replace(/\D/g, '');
    if (d.length !== 11) return null;
    const fmt = d.slice(0, 3) + '.' + d.slice(3, 6) + '.' + d.slice(6, 9) + '-' + d.slice(9);
    try {
      const c = cloud.config();
      const r = await fetch(c.url + '/rest/v1/patients?organization_id=eq.' + encodeURIComponent(org) +
        '&deleted_at=is.null&cpf=in.(' + encodeURIComponent('"' + d + '","' + fmt + '"') + ')&select=id&limit=2',
        { headers: cloud._headers(true) });
      if (!r.ok) return null;
      const rows = await r.json().catch(() => []);
      /* um só: dois cadastros com o mesmo CPF não se resolvem no escuro */
      return Array.isArray(rows) && rows.length === 1 ? rows[0].id : null;
    } catch (e) { return null; }
  },

  /* (18/12) a LINHA inteira do cadastro que tem este CPF na nuvem — só quando
     há exatamente uma. Serve para juntar o cadastro deste aparelho ao que já
     existe lá quando o outro nunca desceu para cá. */
  async _pacienteLinhaPorCpf(org, cpf) {
    const d = String(cpf || '').replace(/\D/g, '');
    if (d.length !== 11 || !org) return null;
    const fmt = d.slice(0, 3) + '.' + d.slice(3, 6) + '.' + d.slice(6, 9) + '-' + d.slice(9);
    try {
      const c = cloud.config();
      const r = await fetch(c.url + '/rest/v1/patients?organization_id=eq.' + encodeURIComponent(org) +
        '&deleted_at=is.null&cpf=in.(' + encodeURIComponent('"' + d + '","' + fmt + '"') + ')&select=' + cloudRel._SELECT + '&limit=2',
        { headers: cloud._headers(true) });
      if (!r.ok) return null;
      const rows = await r.json().catch(() => []);
      return Array.isArray(rows) && rows.length === 1 ? rows[0] : null;
    } catch (e) { return null; }
  },
  /* CPF JÁ CADASTRADO NA NUVEM, EM CADASTRO QUE NÃO ESTÁ AQUI (18/12).
     O conflito "patient_identity_already_registered" ficava parado para
     sempre: a junção automática só achava o outro cadastro se ele estivesse
     neste aparelho. Agora o cadastro da nuvem desce, os dois viram um só (o
     histórico é religado, nada é apagado) e o conflito se encerra. */
  async juntarCpfDaNuvem(local, conflictClientId) {
    try {
      if (!local || typeof pacientes === 'undefined' || !pacientes._juntarEm) return false;
      const d = String(local.cpf || '').replace(/\D/g, '');
      if (d.length !== 11) return false;
      const ctx = cloudRel._capturarContexto && cloudRel._capturarContexto();
      const org = (ctx && ctx.organizationId) || cloudRel._org();
      if (!org || !(await cloud._garantirToken())) return false;
      const row = await cloudRel._pacienteLinhaPorCpf(org, d);
      if (!row) return false;
      const meuLegacy = String(cloudRel.chaveLegada('pacientes', local) || local._id || '');
      if (row.legacy_id && String(row.legacy_id) === meuLegacy) return false;
      const daNuvem = cloudRel._rowParaItem(row, org);
      if (!daNuvem || !daNuvem._id || daNuvem._id === local._id) return false;
      if (!store.getById('pacientes', daNuvem._id)) {
        const lst = store.list('pacientes') || [];
        lst.unshift(daNuvem);
        store.setList('pacientes', lst);
      }
      pacientes._juntarEm(store.getById('pacientes', daNuvem._id) || daNuvem, local._id, local);
      if (conflictClientId) { try { cloudRel.resolverConflito(conflictClientId, 'merged', { juntadoEm: daNuvem._id, origem: 'cpf_na_nuvem' }); } catch (e) {} }
      try { toast('👥 O CPF de "' + (local.nome || '') + '" já era do cadastro "' + (daNuvem.nome || '') + '" na nuvem — os dois foram juntados num só. O histórico continua completo.', 'success'); } catch (e) {}
      try { pacientes.render(); } catch (e) {}
      return true;
    } catch (e) { return false; }
  },
  /* a faxina: os conflitos de paciente parados por CPF já cadastrado */
  async _juntarConflitosDeCpf() {
    if (typeof pacientes === 'undefined') return 0;
    const pend = cloudRel._conflitosLer().filter(x => x && x.status === 'pending' && !x.resolutionRequested && x.mod === 'pacientes' && x.proposed);
    let n = 0;
    for (const x of pend.slice(0, 10)) {
      const local = store.getById('pacientes', x.proposed._id) || x.proposed;
      const d = String(local.cpf || '').replace(/\D/g, '');
      if (d.length !== 11) continue;
      const outro = pacientes._cpfDeOutro(local.cpf, local._id);
      if (outro) { pacientes._juntarEm(outro, local._id, local); try { cloudRel.resolverConflito(x.clientId, 'merged', { juntadoEm: outro._id }); } catch (e) {} n++; continue; }
      /* só quando a nuvem não tem a versão deste cadastro (a recusa foi pelo CPF) */
      if (x.canonical && (x.canonical.nome || x.canonical._relVersion)) continue;
      if (await cloudRel.juntarCpfDaNuvem(local, x.clientId)) n++;
    }
    return n;
  },

  /* Chave (legacy_id) da linha que já guarda este cadastro na nuvem — só
     quando há exatamente uma; na dúvida devolve vazio e nada é desviado. */
  async _chaveDaLinha(org, filtro) {
    try {
      const c = cloud.config();
      const r = await fetch(c.url + '/rest/v1/patients?organization_id=eq.' + encodeURIComponent(org) +
        '&deleted_at=is.null&' + filtro + '&select=legacy_id&limit=2', { headers: cloud._headers(true) });
      if (!r.ok) return '';
      const rows = await r.json().catch(() => []);
      return Array.isArray(rows) && rows.length === 1 && rows[0] && rows[0].legacy_id ? String(rows[0].legacy_id) : '';
    } catch (e) { return ''; }
  },

  /* Grava paciente com compare-and-swap por version. */
  async enviarPaciente(item, opts = {}) {
    const contexto = cloudRel._capturarContexto();
    if (!contexto || !item) return { ok: false, motivo: 'offline' };
    if (!(await cloud._garantirToken())) return { ok: false, motivo: 'token' };
    const org = contexto.organizationId;
    if (!cloudRel._contextoValido(contexto, org)) return { ok: false, motivo: 'contexto_trocado' };
    if (item._relOrg && item._relOrg !== org) return { ok: false, motivo: 'outra_clinica', outraClinica: item._relOrg };
    const id = migracaoFase4._ident(item);
    /* NOME CORRIGIDO NÃO É OUTRO PACIENTE.
       A linha da nuvem continua endereçada pela chave com que nasceu. Usar a
       chave do nome NOVO não achava linha nenhuma: a correção nunca subia e
       os outros aparelhos seguiam vendo o nome antigo. */
    let key = item._relLegacy || '';
    if (!key && cloudRel._versao(item)) {
      if (item._relId) key = await cloudRel._chaveDaLinha(org, 'id=eq.' + encodeURIComponent(item._relId));
      if (!key && item._id) key = await cloudRel._chaveDaLinha(org, 'data->>_id=eq.' + encodeURIComponent(item._id));
    }
    if (!key) key = migracaoFase4._patKey(id);
    if (!key) return { ok: false, motivo: 'sem_nome' };

    const row = {
      organization_id: org, legacy_id: key,
      nome: item.nome || id.nome || 'Sem nome',
      cpf: id.cpf || item.cpf || null,
      nascimento: migracaoFase4._dataISO(item.nascimento),
      prontuario: item.prontuario || null,
      convenio: item.plano || item.convenio || null,
      telefone: item.telefone || null, email: item.email || null, sexo: item.sexo || null,
      data: cloudRel._dadosParaNuvem(item)
    };
    const res = await cloudRel._gravarAtomico('patients', org, key, row,
      cloudRel._versao(item), cloudRel._SELECT, r => cloudRel._rowParaItem(r, org), opts.operation);
    if (!cloudRel._contextoValido(contexto, org)) return { ok: false, motivo: 'contexto_trocado', remotoConfirmado: !!(res && res.ok) };
    if (res && res.ok) cloudRel._aplicarMetaLocal('pacientes', item, res.row, org);
    return res;
  },

  /* ---- AGENDA (appointments) — mesmo padrão, legacy_id = _id do compromisso ---- */
  _AG_SELECT: 'id,organization_id,legacy_id,status,scheduled_at,data,version,updated_by,updated_at,deleted_at,last_operation_id,last_operation_checksum',
  _rowParaAgenda(row, org) {
    const d = row.data;
    const base = (d && typeof d === 'object' && (d._id || d.paciente)) ? Object.assign({}, d) : {};
    if (!base._id) base._id = row.legacy_id || ('rel_ag_' + (row.id || '').toString().slice(0, 8));
    if (!base.status && row.status) base.status = row.status;
    if (!base.data && row.scheduled_at) base.data = String(row.scheduled_at).slice(0, 10);
    if (!base.hora && row.scheduled_at && String(row.scheduled_at).length >= 16) base.hora = String(row.scheduled_at).slice(11, 16);
    if (row.updated_at) base._relUpdatedAt = row.updated_at;
    if (row.version != null) base._relVersion = Number(row.version);
    if (row.updated_by) base._relUpdatedBy = row.updated_by;
    if (org || row.organization_id) base._relOrg = org || row.organization_id;
    return base;
  },
  async puxarAgenda() {
    const contexto = cloudRel._capturarContexto(); if (!contexto) return null;
    if (!(await cloud._garantirToken())) return null;
    const org = contexto.organizationId;
    if (!cloudRel._contextoValido(contexto, org)) return null;
    const c = cloud.config();
    try {
      const rows = await cloudRel._lerPaginado(c.url + '/rest/v1/appointments?organization_id=eq.' + org +
        '&deleted_at=is.null&select=' + cloudRel._AG_SELECT + '&order=scheduled_at.desc.nullslast,id.asc', contexto, org);
      if (!rows) return null;
      return rows.map(row => cloudRel._rowParaAgenda(row, org));
    } catch (e) { return null; }
  },
  async enviarAgenda(item, opts = {}) {
    const contexto = cloudRel._capturarContexto();
    if (!contexto || !item || !item._id) return { ok: false, motivo: 'offline' };
    if (!(await cloud._garantirToken())) return { ok: false, motivo: 'token' };
    const org = contexto.organizationId;
    if (!cloudRel._contextoValido(contexto, org)) return { ok: false, motivo: 'contexto_trocado' };
    if (item._relOrg && item._relOrg !== org) return { ok: false, motivo: 'outra_clinica', outraClinica: item._relOrg };
    const legacy = item._id;
    let patientId;
    try { patientId = await cloudRel._garantirPaciente(org, item); }
    catch (e) { return cloudRel._falhaDeEnvio(e, 'paciente_nao_confirmado'); }
    if (!cloudRel._contextoValido(contexto, org)) return { ok: false, motivo: 'contexto_trocado' };
    const hora = (item.hora && /^\d{1,2}:\d{2}/.test(item.hora)) ? item.hora : '09:00';
    const sched = migracaoFase4._dataISO(item.data) ? (item.data + 'T' + hora + ':00') : null;
    const row = {
      organization_id: org, legacy_id: legacy, patient_id: patientId,
      scheduled_at: sched, status: item.status || 'agendado', data: cloudRel._dadosParaNuvem(item)
    };
    const res = await cloudRel._gravarAtomico('appointments', org, legacy, row,
      cloudRel._versao(item), cloudRel._AG_SELECT, r => cloudRel._rowParaAgenda(r, org), opts.operation);
    if (!cloudRel._contextoValido(contexto, org)) return { ok: false, motivo: 'contexto_trocado', remotoConfirmado: !!(res && res.ok) };
    if (res && res.ok) cloudRel._aplicarMetaLocal('agenda', item, res.row, org);
    return res;
  },

  /* ===========================================================================
     MOTOR GENÉRICO DE REGISTROS (Fase 6) — demais módulos.
     legacy_id = _id do registro; identidade de paciente/encounter reaproveita
     EXATAMENTE a extração da migração, então um save ATUALIZA a mesma linha
     que a migração criou (idempotente, sem duplicar).
  =========================================================================== */
  MODOS: {
    pre:         { tabela: 'preanesthetic_assessments', enc: true,  finalizavel: true },
    consulta:    { tabela: 'consultations',             enc: true,  finalizavel: true },
    anestesia:   { tabela: 'anesthesia_records',        enc: true,  finalizavel: true },
    recuperacao: { tabela: 'recovery_records',          enc: true,  finalizavel: true },
    risco:       { tabela: 'risk_assessments',          enc: true,  finalizavel: true },
    termo:       { tabela: 'consents',                  enc: true,  finalizavel: true },
    prescricao:  { tabela: 'prescriptions',             enc: false, finalizavel: true },
    documentos:  { tabela: 'documents',                 enc: false, finalizavel: true },
    financeiro:  { tabela: 'finance_entries',           enc: true },
    fin_fechamentos: { tabela: 'cash_closings',          enc: false },
    orcamento:   { tabela: 'quotes',                    enc: false }
  },
  ehModuloRegistro(mod) { return !!cloudRel.MODOS[mod]; },
  suportaModulo(mod) { return mod === 'pacientes' || mod === 'agenda' || !!cloudRel.MODOS[mod]; },
  tabelaDoModulo(mod) {
    if (mod === 'pacientes') return 'patients';
    if (mod === 'agenda') return 'appointments';
    return cloudRel.MODOS[mod] ? cloudRel.MODOS[mod].tabela : null;
  },
  chaveLegada(mod, item) {
    if (!item) return '';
    if (mod === 'pacientes') {
      try { return migracaoFase4._patKey(migracaoFase4._ident(item)); } catch (e) { return ''; }
    }
    return item._id || '';
  },
  _REG_SELECT: 'id,organization_id,legacy_id,encounter_id,status,finalized_at,finalized_by,data,version,updated_by,updated_at,deleted_at,last_operation_id,last_operation_checksum',
  /* AS COLUNAS QUE A TABELA TEM.
     Lançamento financeiro e orçamento não se finalizam: `finance_entries` e
     `quotes` não têm `finalized_at`/`finalized_by`. Pedir essas colunas de
     volta fazia o servidor recusar a gravação INTEIRA ("column
     finance_entries.finalized_at does not exist", http 400) — e foi assim
     que 273 lançamentos ficaram dias sem subir, e o Financeiro também não
     descia de outros aparelhos. */
  _SEM_FINALIZACAO: ['finance_entries', 'quotes'],
  _regSelect(tabela) {
    return cloudRel._SEM_FINALIZACAO.indexOf(tabela) >= 0
      ? cloudRel._REG_SELECT.replace(',finalized_at,finalized_by', '')
      : cloudRel._REG_SELECT;
  },
  /* O MESMO registro SEM o campo `data` — que é o registro inteiro, com as
     imagens em base64 dentro. Ler só isto custa ~60 bytes por linha em vez de
     alguns KB, e é o que permite descobrir o que mudou sem baixar nada. */
  _REG_SELECT_LEVE: 'id,legacy_id,version,updated_by,updated_at',
  /* Quantos ids cabem num `id=in.(...)`. Uuid tem 36 caracteres; 80 deles dão
     uma URL de ~3 KB, folgada para qualquer servidor. */
  _LOTE_IDS: 80,

  /* Garante o encounter (paciente + data + procedimento) e devolve o uuid. */
  async _garantirEncounter(org, patientId, item) {
    const id = migracaoFase4._ident(item);
    const patKey = migracaoFase4._patKey(id);
    const encKey = migracaoFase4._encKey(patKey, item);
    if (!encKey) return null;
    const cacheKey = org + ':' + encKey;
    if (cloudRel._cacheEnc[cacheKey]) return cloudRel._cacheEnc[cacheKey];
    const ex = await cloudRel._lerAtualTab('encounters', org, encKey, 'id,legacy_id,version');
    if (ex && ex.id) { cloudRel._cacheEnc[cacheKey] = ex.id; return ex.id; }
    const row = {
      organization_id: org, legacy_id: encKey, patient_id: patientId || null,
      procedimento: (typeof item.procedimento === 'string' ? item.procedimento : (item.cirurgia || null)) || null,
      convenio: item.convenio || id.convenio || null,
      data_prevista: migracaoFase4._dataISO(item.data),
      status: 'ativo', data: { origem: 'fase6' }
    };
    const ret = await cloudRel._inserirSemSobrescrever('encounters', org, encKey, row, 'id,legacy_id,version');
    const eid = ret && ret.ok && ret.row ? ret.row.id : null;
    if (!eid) throw cloudRel._erroDependencia(ret, 'atendimento');
    if (org === cloudRel._org()) cloudRel._cacheEnc[cacheKey] = eid;
    return eid;
  },

  /* `org` carimba de QUAL CLÍNICA o registro veio. Sem isso, o registro é um
     órfão: o sistema só sabe que ele existe na nuvem, não em qual banco — e
     salvá-lo com outra clínica aberta o grava na clínica errada, no servidor.
     Ver a trava em `enviarRegistro`. */
  _rowParaRegistro(row, org) {
    const d = row.data;
    const base = (d && typeof d === 'object' && (d._id || d.nome || d.paciente || d.paciente_nome)) ? Object.assign({}, d) : {};
    if (!base._id) base._id = row.legacy_id || ('rel_' + (row.id || '').toString().slice(0, 8));
    if (row.id) base._relId = row.id;
    if (row.encounter_id) base._relEncounterId = row.encounter_id;
    if (row.finalized_at) {
      base._finalizado = true;
      base._finalizadoEm = base._finalizadoEm || row.finalized_at;
      if (row.finalized_by) base._finalizadoPor = row.finalized_by;
    }
    if (row.updated_at) base._relUpdatedAt = row.updated_at;
    if (row.version != null) base._relVersion = Number(row.version);
    if (row.updated_by) base._relUpdatedBy = row.updated_by;
    if (org) base._relOrg = org;
    else if (row.organization_id) base._relOrg = row.organization_id;
    return base;
  },

  /* MESCLA o que veio da nuvem com o que já existe no aparelho.
     Antes isto era só inserção: o registro que JÁ EXISTIA aqui era descartado,
     por mais novo que estivesse lá. Era por isso que o pré-lançamento não
     atravessava — o aparelho do médico já tinha a versão "rascunho" dela, e o
     "enviado" chegava e era jogado fora. O mesmo valia para qualquer correção
     feita no outro aparelho.
     Regra: vence o mais recente. Nunca sobrescreve um registro ABERTO na tela
     (seria puxar o tapete de quem está digitando). */
  _quando(x) {
    if (!x) return '';
    return String(x._relUpdatedAt || x._updatedAt || x.atualizado_em || x._createdAt || '');
  },
  /* Adiar a mesclagem só faz sentido para o que está SENDO EDITADO agora —
     sobrescrever o que a pessoa tem na tela seria apagar o que ela digitou.
     A varredura pegava `form [name="_id"]` da página inteira, e no app TODOS
     os módulos ficam no DOM o tempo todo, apenas escondidos. Bastava alguém
     ter aberto um registro uma vez para o id continuar no campo escondido
     daquele formulário — e daí em diante toda atualização vinda da clínica
     era adiada para sempre, calada. Era assim que um pré-lançamento enviado
     não chegava: chegava e era descartado na porta. */
  _abertoNaTela(id, mod) {
    try {
      if (!id) return false;
      const atual = (typeof state !== 'undefined' && state.currentModule) || '';
      if (mod && atual !== mod) return false;      /* módulo fechado não edita nada */
      const form = document.getElementById('form-' + (mod || atual));
      if (!form) return false;
      const el = form.querySelector('[name="_id"]');
      return !!el && el.value === id;
    } catch (e) { return false; }
  },
  mesclarLocal(mod, remotos) {
    const res = { novos: 0, atualizados: 0, iguais: 0, adiados: 0, naoCouberam: 0, gravou: true };
    if (!Array.isArray(remotos) || !remotos.length) return res;
    const orgAtiva = cloudRel._org();
    if (!orgAtiva || !contextoAba.operational()) { res.gravou = false; return res; }
    remotos = remotos.filter(x => x && x._relOrg === orgAtiva);
    if (!remotos.length) { res.gravou = false; return res; }
    if (typeof STORAGE !== 'undefined' && !STORAGE[mod]) return res;
    const locais = store.list(mod) || [];
    const ix = new Map();
    locais.forEach((x, i) => { if (x && x._id) ix.set(x._id, i); });
    const entraram = [];
    /* O que chega novo entra NA FRENTE. store.save corta a lista em
       HISTORY_MAX a partir do fim — jogado no fim, o que acabou de chegar da
       clínica seria justamente o primeiro a ser cortado na gravação seguinte. */
    const novos = [];
    remotos.forEach(item => {
      if (!item || !item._id) return;
      if (!ix.has(item._id)) { novos.push(item); entraram.push(item._id); res.novos++; return; }
      const i = ix.get(item._id);
      const local = locais[i];
      const vr = cloudRel._versao(item);
      const vl = cloudRel._versao(local);
      const remotoMaisNovo = vr && vl ? vr > vl
        : vr && !vl ? true
          : cloudRel._quando(item) > cloudRel._quando(local);
      if (!remotoMaisNovo) { res.iguais++; return; }
      /* Nunca apaga uma edição local ainda não confirmada. A versão remota
         será tratada como conflito; C2 a preserva também no servidor. */
      const localSemBase = !vl && !local._relUpdatedAt;
      if (cloudRel._abertoNaTela(item._id, mod) || cloudRel._temPendente(mod, item._id) || localSemBase) {
        /* CONFLITO PRESSUPÕE DIVERGÊNCIA.
           Isto preservava os dois lados sempre que a versão remota chegava mais
           nova com o registro aberto na tela — sem olhar se havia o que decidir.
           Retificar uma pré três vezes seguidas produzia três "conflitos
           preservados" cujo `changedFields` era `[]`: a nuvem e o aparelho
           tinham exatamente o mesmo conteúdo, e a janela pedia que se
           escolhesse entre uma coisa e ela mesma.
           Quando nada diverge não há escolha a fazer: fica a versão da nuvem,
           que é a que traz o carimbo de versão e o recibo. A proteção continua
           inteira para o caso que importa — havendo UM campo diferente, os dois
           lados são preservados como antes. */
        if (!cloudRel._camposDivergentes(local, item).length) {
          locais[i] = item; entraram.push(item._id); res.atualizados++;
          return;
        }
        cloudRel.registrarConflito(mod, local, item, { motivo: 'pull_com_edicao_local' });
        res.adiados++;
        return;
      }
      locais[i] = item; entraram.push(item._id); res.atualizados++;
    });
    if (!res.novos && !res.atualizados) return res;
    const final = novos.concat(locais);
    res.gravou = store.setList(mod, final) !== false;
    /* Confere o que ficou de fato gravado: sem espaço, o socorro poda a lista
       e o registro some sem ninguém avisar. Melhor contar do que supor. */
    try {
      const agora = new Set((store.list(mod) || []).map(x => x && x._id).filter(Boolean));
      res.naoCouberam = entraram.filter(id => !agora.has(id)).length;
    } catch (e) {}
    return res;
  },

  /* A JANELA DO APARELHO.
     O Financeiro tem anos de histórico na nuvem (a importação da conciliação
     traz ~10 mil lançamentos). O aparelho carrega só o que está em uso: o que
     é a partir do corte, e o que ainda não foi finalizado — qualquer que seja
     a data. O resto continua inteiro na nuvem e aparece quando se pede o
     período (financeiro.buscarNaNuvem). */
  JANELA: { financeiro: '2026-01-01' },
  dentroDaJanela(mod, it) {
    const corte = cloudRel.JANELA[mod];
    if (!corte || !it) return true;
    const d = String(it.data_proc || '').slice(0, 10);
    return !d || d >= corte || String(it.status || '') !== 'finalizado';
  },
  _filtroJanela(mod) {
    const corte = cloudRel.JANELA[mod];
    if (!corte) return '';
    return '&or=' + encodeURIComponent('(data->>data_proc.gte.' + corte + ',data->>data_proc.is.null,' +
      'data->>status.neq.finalizado,data->>status.is.null)');
  },
  async puxarModulo(mod, opts = {}) {
    const cfg = cloudRel.MODOS[mod]; if (!cfg) return null;
    const contexto = cloudRel._capturarContexto(); if (!contexto) return null;
    if (!(await cloud._garantirToken())) return null;
    const org = contexto.organizationId;
    if (!cloudRel._contextoValido(contexto, org)) return null;
    const c = cloud.config();
    try {
      /* `desde` transforma a leitura periódica em algo barato: só o que mudou
         depois da última passada. É o que permite sincronizar sozinho, de
         minuto em minuto, sem pesar na rede nem no aparelho. */
      const filtroData = opts.desde ? '&updated_at=gt.' + encodeURIComponent(opts.desde) : '';
      /* PAGINADO, COMO O ÍNDICE. Sem isto o PostgREST corta a resposta em
         `max-rows` (mil) e o resto some calado: com o acervo importado o
         Financeiro passou de mil lançamentos, e o aparelho ficava só com os
         mil alterados por último — o relatório de outubro saía faltando
         procedimentos e a tela dizia "de 1000 lançamentos". Ou vem tudo, ou
         devolve null: meia lista parece sincronização bem-sucedida.
         O desempate por id deixa a ordem estável entre as páginas, e o
         conjunto de ids descarta a linha repetida se algo mudar no meio. */
      const PASSO = 1000;
      const vistos = new Set();
      const out = [];
      for (let de = 0; ; de += PASSO) {
        const r = await fetch(c.url + '/rest/v1/' + cfg.tabela + '?organization_id=eq.' + org +
          '&deleted_at=is.null' + filtroData + cloudRel._filtroJanela(mod) + '&select=' + cloudRel._regSelect(cfg.tabela) +
          '&order=updated_at.desc,id.asc&limit=' + PASSO + '&offset=' + de,
          { headers: cloud._headers(true) });
        if (!r.ok) return null;
        const rows = await r.json();
        if (!cloudRel._contextoValido(contexto, org)) return null;
        if (!Array.isArray(rows)) return null;
        rows.forEach(row => {
          const k = row && row.id != null ? String(row.id) : '';
          if (k && vistos.has(k)) return;
          if (k) vistos.add(k);
          out.push(cloudRel._rowParaRegistro(row, org));
        });
        if (rows.length < PASSO) break;
        if (de > 200000) return null;   /* trava de segurança */
      }
      return out;
    } catch (e) { return null; }
  },

  /* Mesclar um módulo GASTANDO SÓ O QUE MUDOU.

     `puxarModulo(mod)` sem `desde` baixa o módulo INTEIRO — cada registro com
     o campo `data`, e é lá dentro que moram as imagens em base64. Servia para
     quem chama uma vez e vai embora; virou problema quando passou a rodar de
     novo e de novo: a fila de pré-lançamento roda a cada visita ao Painel, e
     `anestesia` é o módulo mais gordo do sistema. Cada visita pagava o acervo
     completo só para descobrir que nada tinha mudado.

     Aqui o índice vem primeiro (id, legacy_id, updated_at — alguns bytes por
     registro) e o conteúdo só dos que este aparelho não tem nesta versão.
     Passagem sem novidade custa o índice e nada mais.

     Devolve null quando a leitura falhou — meia mesclagem parece sucesso e
     esconde registro. */
  async puxarModuloIncremental(mod) {
    const cfg = cloudRel.MODOS[mod]; if (!cfg) return null;
    const contexto = cloudRel._capturarContexto(); if (!contexto) return null;
    const indice = await cloudRel.puxarIndiceModulo(mod);
    if (!indice || !cloudRel._contextoValido(contexto, contexto.organizationId)) return null;

    /* `_relUpdatedAt` é o carimbo da versão que veio da nuvem. Bate com o de
       lá: a cópia daqui É aquela versão. Edição local mexe em `_updatedAt`,
       não neste — trabalho daqui não faz rebaixar o que já se tinha. */
    const carimbo = new Map();
    try {
      (store.list(mod) || []).forEach(x => { if (x && x._id) carimbo.set(x._id, x._relUpdatedAt || ''); });
    } catch (e) {}
    /* ARQUIVADO aqui não desce de novo. Sem este filtro, tudo o que a pessoa
       tirou do aparelho para liberar espaço voltava a ser baixado em cada
       passagem — e descartado na chegada. O índice devolvido segue completo:
       quem precisa saber o que existe na clínica continua sabendo. */
    const precisam = indice
      .filter(r => carimbo.get(r._idLocal) !== r.updated_at)
      .filter(r => { try { return typeof arquivo === 'undefined' || !arquivo.estaArquivado(mod, r._idLocal); } catch (e) { return true; } })
      .map(r => r.id);

    let remotos = [];
    if (precisam.length) {
      remotos = await cloudRel.puxarPorIds(mod, precisam);
      if (!remotos || !cloudRel._contextoValido(contexto, contexto.organizationId)) return null;
    }
    const m = cloudRel.mesclarLocal(mod, remotos);
    return { indice, baixados: precisam.length, novos: m.novos, atualizados: m.atualizados, iguais: m.iguais, naoCouberam: m.naoCouberam };
  },

  /* O registro local que uma linha do índice representa. O índice não lê
     `data`, então a ponte é por id — e um registro antigo pode estar gravado
     aqui com o legacy ou com o `rel_` derivado do id do banco. */
  localDoIndice(mod, linha) {
    try {
      const ids = (linha && linha._idsPossiveis) || [linha && linha._idLocal];
      const lista = store.list(mod) || [];
      for (const id of ids) { if (!id) continue; const achou = lista.find(x => x && x._id === id); if (achou) return achou; }
    } catch (e) {}
    return null;
  },

  /* ==========================================================================
     LEITURA INCREMENTAL — o índice primeiro, o conteúdo só do que mudou

     Até esta versão, cada passagem baixava TODOS os registros do módulo POR
     INTEIRO — inclusive as imagens em base64 gravadas dentro deles. E isso
     roda a cada 10 minutos com o app aberto, a cada volta de foco, a cada
     login. Com quatro pessoas trabalhando, um acervo de 2 MB era baixado umas
     190 vezes por dia: ~420 MB/dia, ~8 GB/mês. O plano gratuito dá 5 GB.

     Agora são duas etapas. Primeiro o ÍNDICE (id, legacy_id, updated_at),
     que é minúsculo e diz exatamente o que existe e em que versão. Depois o
     CONTEÚDO, e só dos que mudaram. Sincronização com nada novo passa a
     custar alguns KB em vez de alguns MB.

     Por que não usar só o filtro `desde`, que já existia: porque duas coisas
     dependem de conhecer a lista COMPLETA do que está na nuvem — a remoção do
     que deixou de ser visível (visibilidade 'proprios') e a conferência do que
     foi arquivado. Com `desde` puro essas duas deixariam de funcionar em
     silêncio. O índice dá a lista completa e continua sendo barato.
  ========================================================================== */

  /* O _id local que uma linha da nuvem representa — a MESMA regra de
     _rowParaRegistro, mas sem precisar do `data`. Se as duas divergirem, o
     incremental deixa de reconhecer registros e volta a baixar tudo; por isso
     há teste amarrando as duas. */
  /* ==========================================================================
     ETAPA 4 — "VAZIO" E "NÃO CARREGADO" SÃO COISAS DIFERENTES

     O objetivo da etapa era tirar do cache local o posto de fonte da verdade.
     Reescrever as 159 leituras para irem à nuvem seria caro, arriscado num
     sistema em uso clínico — e, depois do Realtime e da escrita contínua,
     quase sem ganho: o cache já é mantido em dia por empurrão.

     O que SOBRAVA de perigoso no cache era outra coisa, e essa a gente viu
     acontecer: um aparelho que nunca sincronizou mostra tela vazia, e tela
     vazia é indistinguível de "não há nada". Foi assim que o painel da
     secretária pareceu funcionar enquanto nada chegava.

     Então o cache continua servindo de leitura — mas passa a saber DIZER que
     nunca falou com a clínica. É a diferença entre uma lista vazia e uma
     lista vazia que se explica.
  ========================================================================== */
  PUXOU_KEY: 'medsys.v7.rel.puxou',

  _puxouMapa() {
    try { return JSON.parse(localStorage.getItem(cloudRel.PUXOU_KEY) || '{}'); }
    catch (e) { return {}; }
  },
  marcarPuxado(mod) {
    try {
      const m = cloudRel._puxouMapa();
      m[mod] = new Date().toISOString();
      localStorage.setItem(cloudRel.PUXOU_KEY, JSON.stringify(m));
    } catch (e) {}
  },
  jaPuxou(mod) { return !!cloudRel._puxouMapa()[mod]; },
  quandoPuxou(mod) { return cloudRel._puxouMapa()[mod] || ''; },

  /* Texto para a tela quando a lista está vazia. Devolve '' quando o vazio é
     legítimo — nem toda lista vazia merece explicação, só a que pode estar
     mentindo. */
  porQueVazio(mod) {
    try {
      if (typeof demo !== 'undefined' && demo.ativo()) return '';
      /* O ACERVO EM QUARENTENA VEM ANTES DE TUDO.
         "Os registros estão zerados, e devia conter os registros feitos."
         Estavam lá — 187 deles —, guardados neste aparelho de antes da
         separação por clínica, invisíveis até alguém dizer de quem são. A
         sincronização tinha funcionado, então a tela concluía "vazio é vazio" e
         não dizia nada. Lista vazia com acervo em quarentena ao lado não é
         resposta: é a pergunta pendente, e ela tem de aparecer onde a pessoa
         estranha a ausência, não só numa janela que ela fechou. */
      try {
        const presos = cofre.legadoRegistros();
        if (presos > 0) return presos + ' registro(s) deste aparelho estão em quarentena, de antes da separação ' +
          'por clínica, e por isso não aparecem aqui. Resolva em Programador → Migração segura do legado.';
      } catch (e) {}
      if (!cloud.estaConfigurado()) return '';
      if (cloudRel.jaPuxou(mod)) return '';           /* falou com a clínica: vazio é vazio */
      const d = cloud.divergencia();
      if (d) return 'Este aparelho está no app como ' + d.app + ' e na nuvem como ' + d.nuvem +
                    ' — enquanto estiver assim nada é carregado.';
      if (!cloud.estaLogado()) return 'Este aparelho ainda não entrou na nuvem — o que a equipe lançou não chegou aqui.';
      if (!cloudRel._org() && cloudRel._semClinicaConfirmado())
        return 'Esta conta não está ligada a nenhuma clínica — nada sincroniza. O gestor resolve em Ajustes → Equipe da nuvem.';
      return 'Ainda não carreguei este módulo da clínica. Pode não estar vazio de verdade.';
    } catch (e) { return ''; }
  },

  _idLocalDaLinha(row) {
    if (!row) return '';
    return row.legacy_id || ('rel_' + String(row.id || '').slice(0, 8));
  },

  /* TODOS os _id que uma linha da nuvem pode representar.
     `_rowParaRegistro` usa `data._id` quando ele existe e só então cai no
     legacy_id — e o índice não lê `data`, justamente para ser barato. No
     caminho normal os dois coincidem (`enviarRegistro` grava
     `legacy_id = item._id`), mas basta uma linha com legacy_id nulo para
     divergirem. E divergir aqui não é detalhe: a limpeza de visibilidade
     apagaria do aparelho um registro que existe na nuvem.
     Por isso o conjunto guarda as duas formas. Errar para o lado de NÃO
     apagar custa uma passagem de convergência; errar para o outro custa o
     registro. */
  _idsPossiveisDaLinha(row) {
    if (!row) return [];
    const ids = [];
    if (row.legacy_id) ids.push(row.legacy_id);
    if (row.id) ids.push('rel_' + String(row.id).slice(0, 8));
    return ids;
  },

  async puxarIndiceModulo(mod) {
    const cfg = cloudRel.MODOS[mod]; if (!cfg) return null;
    const contexto = cloudRel._capturarContexto(); if (!contexto) return null;
    if (!(await cloud._garantirToken())) return null;
    const org = contexto.organizationId;
    if (!cloudRel._contextoValido(contexto, org)) return null;
    const c = cloud.config();
    /* PAGINADO, e não é detalhe: o PostgREST corta a resposta em `max-rows`
       (mil, por padrão) e o resto some calado. Um índice truncado diria que
       registros existentes não estão na nuvem desta clínica — e quem usa esse
       índice para decidir o que NÃO é daqui apagaria do aparelho tudo o que
       ficou além do corte. Índice incompleto é pior que índice nenhum, então
       ou vem inteiro, ou devolve null. */
    const PASSO = 1000;
    const out = [];
    try {
      for (let de = 0; ; de += PASSO) {
        const r = await fetch(c.url + '/rest/v1/' + cfg.tabela + '?organization_id=eq.' + org +
          '&deleted_at=is.null' + cloudRel._filtroJanela(mod) + '&select=' + cloudRel._REG_SELECT_LEVE +
          '&order=updated_at.desc&limit=' + PASSO + '&offset=' + de,
          { headers: cloud._headers(true) });
        if (!r.ok) return null;
        const rows = await r.json();
        if (!cloudRel._contextoValido(contexto, org)) return null;
        if (!Array.isArray(rows)) return null;
        rows.forEach(row => out.push({
          id: row.id, legacy_id: row.legacy_id, updated_at: row.updated_at,
          _idLocal: cloudRel._idLocalDaLinha(row),
          _idsPossiveis: cloudRel._idsPossiveisDaLinha(row)
        }));
        if (rows.length < PASSO) break;
        /* trava de segurança: acervo absurdo não vira laço infinito */
        if (de > 200000) return null;
      }
      return out;
    } catch (e) { return null; }
  },

  /* Conteúdo de ids específicos, em lotes. Devolve null se QUALQUER lote
     falhar: meia lista parece sincronização bem-sucedida e some registro sem
     ninguém perceber — prefiro não mesclar nada e tentar de novo depois. */
  /* Busca por LEGACY_ID — o `_id` que o aparelho conhece. `puxarPorIds` usa a
     chave do banco, que só quem leu o índice tem em mãos; quem parte de um
     registro daqui parte do legacy. */
  async puxarPorLegacy(mod, legacyIds) {
    const cfg = cloudRel.MODOS[mod]; if (!cfg) return null;
    if (!Array.isArray(legacyIds) || !legacyIds.length) return [];
    const contexto = cloudRel._capturarContexto(); if (!contexto) return null;
    if (!(await cloud._garantirToken())) return null;
    const org = contexto.organizationId;
    if (!cloudRel._contextoValido(contexto, org)) return null;
    const c = cloud.config();
    const out = [];
    for (let i = 0; i < legacyIds.length; i += cloudRel._LOTE_IDS) {
      const lote = legacyIds.slice(i, i + cloudRel._LOTE_IDS);
      try {
        const r = await fetch(c.url + '/rest/v1/' + cfg.tabela + '?organization_id=eq.' + org +
          '&deleted_at=is.null&legacy_id=in.(' + lote.map(encodeURIComponent).join(',') + ')' +
          '&select=' + cloudRel._regSelect(cfg.tabela),
          { headers: cloud._headers(true) });
        if (!r.ok) return null;
        const rows = await r.json();
        if (!cloudRel._contextoValido(contexto, org)) return null;
        if (!Array.isArray(rows)) return null;
        rows.forEach(row => out.push(cloudRel._rowParaRegistro(row, org)));
      } catch (e) { return null; }
    }
    return out;
  },

  async puxarPorIds(mod, ids) {
    const cfg = cloudRel.MODOS[mod]; if (!cfg) return null;
    if (!Array.isArray(ids) || !ids.length) return [];
    const contexto = cloudRel._capturarContexto(); if (!contexto) return null;
    if (!(await cloud._garantirToken())) return null;
    const org = contexto.organizationId;
    if (!cloudRel._contextoValido(contexto, org)) return null;
    const c = cloud.config();
    const out = [];
    for (let i = 0; i < ids.length; i += cloudRel._LOTE_IDS) {
      const lote = ids.slice(i, i + cloudRel._LOTE_IDS);
      try {
        const r = await fetch(c.url + '/rest/v1/' + cfg.tabela + '?organization_id=eq.' + org +
          '&deleted_at=is.null&id=in.(' + lote.map(encodeURIComponent).join(',') + ')' +
          '&select=' + cloudRel._regSelect(cfg.tabela),
          { headers: cloud._headers(true) });
        if (!r.ok) return null;
        const rows = await r.json();
        if (!cloudRel._contextoValido(contexto, org)) return null;
        if (!Array.isArray(rows)) return null;
        rows.forEach(row => out.push(cloudRel._rowParaRegistro(row, org)));
      } catch (e) { return null; }
    }
    return out;
  },

  /* ---- EMPURRÃO AUTOMÁTICO DOS PENDENTES ----
     Registro criado enquanto o aparelho NÃO conhecia a clínica (conta ainda
     não vinculada, rede fora, sessão vencida) fica só no aparelho: o espelho
     relacional só acontece no momento do salvar. Era por isso que o que a
     secretária salvava não aparecia para o gestor em outro computador — os
     dados nunca chegaram na clínica.
     Aqui, a cada entrada, o que nunca subiu é enviado em lotes pequenos,
     em silêncio. `_relUpdatedAt` é a marca de "já está na clínica". */
  async empurrarPendentes(opts = {}) {
    const contexto = cloudRel._capturarContexto(); if (!contexto) return null;
    if (!(await cloud._garantirToken())) return null;
    const org = contexto.organizationId;
    if (!cloudRel._contextoValido(contexto, org)) return null;
    const limite = opts.limite || 25;
    let enviados = 0, falhas = 0, restantes = 0;

    const pendentesDe = (lista) => (lista || []).filter(x => x && x._id && !x._relUpdatedAt);

    for (const p of pendentesDe(store.list('pacientes'))) {
      if (!cloudRel._contextoValido(contexto, org)) return { enviados, falhas, restantes, interrompido: true };
      if (enviados + falhas >= limite) { restantes++; continue; }
      if (cloudRel._envioAtivo('pacientes', p._id)) { restantes++; continue; }
      try {
        if (cloudRel._esperandoNovaTentativa('pacientes', p._id)) { restantes++; continue; }
        let r = await cloudRel.enviarPaciente(p);
        if (!cloudRel._contextoValido(contexto, org)) return { enviados, falhas, restantes, interrompido: true };
        if (r && !r.ok && r.conflict && r.cloud) r = await cloudRel._reconciliarJaExistente('pacientes', p, r, org);
        if (r && r.ok) { cloudRel._filaTirar('pacientes', p._id); cloudRel._semFalha('pacientes', p._id); enviados++; }
        else { cloudRel._filaPor('pacientes', p._id, (r && r.motivo) || 'rede'); cloudRel._anotarFalha('pacientes', p._id, r); falhas++; }
      }
      catch (e) { falhas++; }
    }
    for (const a of pendentesDe(store.list('agenda'))) {
      if (!cloudRel._contextoValido(contexto, org)) return { enviados, falhas, restantes, interrompido: true };
      if (enviados + falhas >= limite) { restantes++; continue; }
      if (cloudRel._envioAtivo('agenda', a._id)) { restantes++; continue; }
      try {
        if (cloudRel._esperandoNovaTentativa('agenda', a._id)) { restantes++; continue; }
        let r = await cloudRel.enviarAgenda(a);
        if (!cloudRel._contextoValido(contexto, org)) return { enviados, falhas, restantes, interrompido: true };
        if (r && !r.ok && r.conflict && r.cloud) r = await cloudRel._reconciliarJaExistente('agenda', a, r, org);
        if (r && r.ok) { cloudRel._filaTirar('agenda', a._id); cloudRel._semFalha('agenda', a._id); enviados++; }
        else { cloudRel._filaPor('agenda', a._id, (r && r.motivo) || 'rede'); cloudRel._anotarFalha('agenda', a._id, r); falhas++; }
      } catch (e) { falhas++; }
    }
    for (const mod of Object.keys(cloudRel.MODOS)) {
      for (const it of pendentesDe(store.list(mod))) {
        if (!cloudRel._contextoValido(contexto, org)) return { enviados, falhas, restantes, interrompido: true };
        if (enviados + falhas >= limite) { restantes++; continue; }
        if (cloudRel._envioAtivo(mod, it._id)) { restantes++; continue; }
        if (cloudRel._esperandoNovaTentativa(mod, it._id)) { restantes++; continue; }
        try {
          let r = await cloudRel.enviarRegistro(mod, it);
          if (!cloudRel._contextoValido(contexto, org)) return { enviados, falhas, restantes, interrompido: true };
          if (r && !r.ok && r.conflict && r.cloud) r = await cloudRel._reconciliarJaExistente(mod, it, r, org);
          if (r && r.ok) { cloudRel._semFalha(mod, it._id); enviados++; }
          else { cloudRel._anotarFalha(mod, it._id, r); falhas++; }
        }
        catch (e) { cloudRel._anotarFalha(mod, it._id, { motivo: (e && e.message) || 'erro' }); falhas++; }
      }
    }
    if (enviados && !opts.silent) toast('☁️ ' + enviados + ' registro(s) que faltavam foram para a clínica');
    cloudRel._ultimoEmpurrao = { enviados, falhas, restantes, em: Date.now() };
    return { enviados, falhas, restantes };
  },
  _ultimoEmpurrao: null,

  /* UM ITEM RECUSADO NÃO TRAVA A FILA INTEIRA.
     A rodada parava depois de 25 tentativas, contando as falhas — e tentava
     sempre os mesmos primeiros. Vinte e cinco recusados de forma permanente
     bastavam para que os outros 248 nunca fossem nem tentados: a faixa ficava
     dias em "273 aguardam recibo". Quem falhou espera 10 minutos fora da
     rodada, e o motivo fica anotado para "o que falta?" mostrar. */
  _falhas: new Map(),
  _chaveFalha(mod, id) { return String(mod) + ':' + String(id); },
  _anotarFalha(mod, id, r) {
    cloudRel._falhas.set(cloudRel._chaveFalha(mod, id), {
      mod, id, em: Date.now(), motivo: (r && (r.motivo || r.erro)) || 'recusado sem motivo', status: (r && r.status) || 0
    });
  },
  _semFalha(mod, id) { cloudRel._falhas.delete(cloudRel._chaveFalha(mod, id)); },
  _esperandoNovaTentativa(mod, id) {
    const f = cloudRel._falhas.get(cloudRel._chaveFalha(mod, id));
    return !!f && Date.now() - f.em < 600000;
  },
  resumoFalhas() {
    const por = {};
    cloudRel._falhas.forEach(f => { por[f.motivo] = (por[f.motivo] || 0) + 1; });
    return Object.keys(por).map(m => ({ motivo: m, n: por[m] })).sort((a, b) => b.n - a.n);
  },

  /* "JÁ EXISTE NA NUVEM" NÃO É FALHA.
     O registro subiu um dia, mas o recibo não ficou neste aparelho (a recusa de
     então, a quarentena, a troca de versão). Sem número de versão, o envio
     tenta CRIAR — e a nuvem responde que já existe. Era contado como falha,
     para sempre, e era exatamente o que segurava os 273 do Financeiro.
     • Mesmo conteúdo: é o recibo que faltava. Grava o carimbo e pronto.
     • Conteúdo diferente: as duas versões vão para o conflito preservado
       (evidência no servidor) e vale a MAIS RECENTE — a do aparelho, se foi
       editada depois, gravada por cima com a versão certa; senão a da nuvem.
       Documento finalizado na nuvem é o documento oficial: vale sempre ele. */
  async _reconciliarJaExistente(mod, item, r, org) {
    try {
      const nuvem = r.cloud;
      if (!nuvem || !cloudRel._contextoValido(cloudRel._capturarContexto(), org)) return r;
      const meta = { _relVersion: Number(r.cloudVersion || nuvem._relVersion) || nuvem._relVersion,
        _relUpdatedAt: r.cloudUpdatedAt || nuvem._relUpdatedAt, _relOrg: org };
      if (nuvem._relId) meta._relId = nuvem._relId;
      if (nuvem._relEncounterId) meta._relEncounterId = nuvem._relEncounterId;
      const gravarLocal = (obj) => {
        const lista = store.list(mod) || [];
        const ix = lista.findIndex(x => x && x._id === item._id);
        if (ix < 0) return false;
        lista[ix] = obj; store.setList(mod, lista); return true;
      };
      if (!cloudRel._camposDivergentes(item, nuvem).length) {
        gravarLocal(Object.assign({}, item, meta));
        return { ok: true, adotado: true };
      }
      const quandoLocal = String(item._updatedAt || item._createdAt || '');
      const quandoNuvem = String(meta._relUpdatedAt || '');
      const nuvemOficial = !!nuvem._finalizado;
      const venceLocal = !nuvemOficial && quandoLocal && quandoLocal > quandoNuvem;
      const conflito = cloudRel.registrarConflito(mod, item, nuvem, { motivo: 'reconciliacao_ja_existente' });
      if (conflito) cloudRel.resolverConflito(conflito.clientId, venceLocal ? 'local' : 'remote', null, { adiarEnvio: true });
      try { cloudRel.enviarDecisoes(); } catch (e) {}
      if (venceLocal) {
        const comBase = Object.assign({}, item, meta);
        gravarLocal(comBase);
        if (mod === 'pacientes') return await cloudRel.enviarPaciente(comBase);
        if (mod === 'agenda') return await cloudRel.enviarAgenda(comBase);
        return await cloudRel.enviarRegistro(mod, comBase);
      }
      gravarLocal(Object.assign({}, nuvem, { _id: item._id }, meta));
      return { ok: true, adotado: true, venceu: 'nuvem' };
    } catch (e) { return r; }
  },

  /* ENQUANTO ANDA, CONTINUA — EM SÉRIE.
     Cada rodada envia no máximo 15 ou 25 registros, e a sincronização
     periódica roda de 10 em 10 minutos. Com 271 atendimentos na fila isso dava
     umas três HORAS de relógio, no melhor caso, com a faixa dizendo "Enviando
     para a nuvem…" o tempo todo. Quem olha por cinco minutos conclui, com
     razão, que travou.

     Aqui as rodadas se encadeiam ENQUANTO houver progresso: continua em série,
     uma requisição por vez — o contrário da rajada que derrubou o servidor de
     manhã —, com uma pausa curta entre rodadas. Para no primeiro sinal de que
     não está mais adiantando: rodada sem nenhum envio, qualquer falha, troca de
     usuário, ou o teto de rodadas. Falha não é motivo para insistir: é motivo
     para parar e dizer. */
  async empurrarAteParar(opts = {}) {
    if (cloudRel._empurrando) return null;
    cloudRel._empurrando = true;
    const teto = Math.max(1, Number(opts.rodadas) || 20);
    const pausa = Math.max(0, opts.pausaMs == null ? 400 : Number(opts.pausaMs));
    let enviados = 0, falhas = 0, rodadas = 0, semEnvioAntes = false;
    try {
      const contexto = cloudRel._capturarContexto();
      if (!contexto) return null;
      for (let i = 0; i < teto; i++) {
        if (!cloudRel._contextoValido(contexto, contexto.organizationId)) break;
        const r = await cloudRel.empurrarPendentes(Object.assign({}, opts, { silent: true }));
        rodadas++;
        if (!r) break;
        enviados += r.enviados || 0;
        falhas += r.falhas || 0;
        /* quem falhou já fica fora das próximas rodadas por 10 min; enquanto
           os outros estiverem subindo, continua. Uma rodada só de recusas
           ganha UMA segunda chance — os recusados ficam de fora, então ela
           tenta os seguintes; duas seguidas sem nada subir, para. */
        if (!r.enviados) {
          if (r.falhas && r.restantes && !semEnvioAntes) { semEnvioAntes = true; continue; }
          break;
        }
        semEnvioAntes = false;
        if (pausa) await new Promise(res => setTimeout(res, pausa));
      }
    } catch (e) {
    } finally { cloudRel._empurrando = false; }
    const resumo = { enviados, falhas, rodadas };
    cloudRel._ultimoEmpurrao = Object.assign({}, cloudRel._ultimoEmpurrao || {}, resumo, { em: Date.now() });
    if (enviados && !opts.silent) toast('☁️ ' + enviados + ' registro(s) que faltavam foram para a clínica');
    return resumo;
  },
  _empurrando: false,

  /* ---- TRANSFERIR TUDO PARA A CLÍNICA (organização) ----
     Envia todos os registros carregados nesta sessão para a organização atual, em
     lote. Serve para "mudar o banco de casa": ao criar/entrar numa clínica,
     leva o histórico junto. É idempotente (upsert por legacy_id) e não apaga
     nada — o que já estiver lá é atualizado. */
  async enviarTudoParaClinica(opts = {}) {
    const contexto = cloudRel._capturarContexto();
    if (!contexto) { toast('Conecte-se à nuvem primeiro', 'warn'); return null; }
    if (!(await cloud._garantirToken())) { toast(cloud.motivoSemToken(), 'warn'); return null; }
    const org = contexto.organizationId;
    if (!cloudRel._contextoValido(contexto, org)) return null;
    const mods = Object.keys(cloudRel.MODOS);
    const total = mods.reduce((s, m) => s + (store.list(m) || []).length, 0) + (store.list('pacientes') || []).length;
    if (!total) { toast('Não há registros carregados nesta sessão para enviar.', 'warn'); return null; }
    if (!opts.silent && !confirm('Enviar ' + total + ' registro(s) carregado(s) nesta sessão para a sua clínica na nuvem?\n\nNada é apagado e versões remotas mais novas não são sobrescritas silenciosamente.')) return null;
    const prog = (t) => { const el = document.getElementById('clinica-envio-prog'); if (el) el.textContent = t; };
    let ok = 0, falhou = 0, feitos = 0;
    /* pacientes primeiro (os registros se penduram neles) */
    for (const p of (store.list('pacientes') || [])) {
      if (!cloudRel._contextoValido(contexto, org)) return { ok, falhou, interrompido: true };
      feitos++; prog('⏳ ' + feitos + '/' + total + ' — pacientes');
      try { const r = await cloudRel.enviarPaciente(p); (r && r.ok) ? ok++ : falhou++; } catch (e) { falhou++; }
    }
    for (const mod of mods) {
      const lst = store.list(mod) || [];
      for (const item of lst) {
        if (!cloudRel._contextoValido(contexto, org)) return { ok, falhou, interrompido: true };
        feitos++; prog('⏳ ' + feitos + '/' + total + ' — ' + mod);
        if (!item || !item._id) { falhou++; continue; }
        try { const r = await cloudRel.enviarRegistro(mod, item); (r && r.ok) ? ok++ : falhou++; } catch (e) { falhou++; }
      }
    }
    prog('');
    toast('🏥 Transferência concluída — ' + ok + ' registro(s) na clínica' + (falhou ? ' · ' + falhou + ' falhou(aram)' : ''), falhou ? 'warn' : 'success');
    return { ok, falhou };
  },

  async enviarRegistro(mod, item, opts = {}) {
    const cfg = cloudRel.MODOS[mod];
    if (!cfg) return { ok: false, motivo: 'mod' };
    const contexto = cloudRel._capturarContexto();
    if (!contexto || !item || !item._id) return { ok: false, motivo: 'offline' };
    if (!(await cloud._garantirToken())) return { ok: false, motivo: 'token' };
    const org = contexto.organizationId;
    if (!cloudRel._contextoValido(contexto, org)) return { ok: false, motivo: 'contexto_trocado' };
    /* O REGISTRO NÃO MUDA DE CLÍNICA.

       `organization_id` da linha era sempre a clínica ABERTA AGORA, nunca a do
       registro. Um registro da clínica A que estivesse no aparelho ia para a
       clínica B no servidor no instante em que alguém o salvasse com B aberta.
       Não é um problema de gaveta: a gaveta protege a tela, e isto escreve no
       banco. O prontuário de um paciente de uma clínica passava a existir
       dentro de outra.

       Com o carimbo `_relOrg`, o registro diz de onde é, e a gravação recusa.
       Registro criado aqui (sem carimbo) é desta clínica e segue normalmente —
       é ele que recebe o carimbo ao subir pela primeira vez. */
    if (item._relOrg && item._relOrg !== org) {
      return { ok: false, motivo: 'outra_clinica', outraClinica: item._relOrg };
    }
    let preparo = null;
    try {
      preparo = await prontuario.prepararParaNuvem(mod, item, { organizationId: org });
    } catch (e) {
      return Object.assign(cloudRel._falhaDeEnvio(e, 'anexo'), {
        detalhe: e && e.message || 'falha ao preparar anexo'
      });
    }
    if (!cloudRel._contextoValido(contexto, org)) return { ok: false, motivo: 'contexto_trocado' };
    const legacy = item._id;
    let patientId, encounterId = null;
    try {
      patientId = await cloudRel._garantirPaciente(org, item);
      if (!cloudRel._contextoValido(contexto, org)) return { ok: false, motivo: 'contexto_trocado' };
      if (cfg.enc) encounterId = await cloudRel._garantirEncounter(org, patientId, item);
    } catch (e) { return cloudRel._falhaDeEnvio(e, 'dependencia_nao_confirmada'); }
    if (!cloudRel._contextoValido(contexto, org)) return { ok: false, motivo: 'contexto_trocado' };
    if (preparo.contexto && !prontuario._contextoAindaAtivo(preparo.contexto)) {
      return { ok: false, motivo: 'contexto_trocado' };
    }
    const row = { organization_id: org, legacy_id: legacy, patient_id: patientId,
      data: preparo.dados };
    if (cfg.tabela !== 'quotes') row.encounter_id = encounterId;   // quotes não usa encounter aqui
    /* O carimbo canônico de finalização vive em colunas do banco. Sem isto o
       trigger via apenas data._finalizado e uma edição posterior ainda podia
       atravessar como se a linha continuasse rascunho. */
    if (cfg.finalizavel) {
      row.status = item._finalizado ? 'finalized' : (item.status || 'draft');
      if (item._finalizado) row.finalized_at = item._finalizadoEm || new Date().toISOString();
    }
    const res = await cloudRel._gravarAtomico(cfg.tabela, org, legacy, row,
      cloudRel._versao(item), cloudRel._regSelect(cfg.tabela), r => cloudRel._rowParaRegistro(r, org), opts.operation);
    if (!cloudRel._contextoValido(contexto, org)) {
      return { ok: false, motivo: 'contexto_trocado_apos_confirmacao', remotoConfirmado: !!(res && res.ok) };
    }
    if (res && res.ok) {
      /* A gravação pode ter terminado exatamente enquanto alguém saiu e outra
         pessoa entrou neste computador. O servidor recebeu a identidade
         original; o cache da sessão nova não recebe nem o recibo nem a
         limpeza do binário da anterior. */
      if (preparo.contexto && !prontuario._contextoAindaAtivo(preparo.contexto)) {
        return { ok: false, motivo: 'contexto_trocado_apos_confirmacao', remotoConfirmado: true };
      }
      cloudRel._aplicarMetaLocal(mod, item, res.row, org);
      prontuario.confirmarNaNuvem(mod, item, preparo);
      try {
        await cloudRel.registrarAnexos(mod, item, {
          contexto: preparo.contexto, organizationId: org, patientId, encounterId
        });
      } catch (e) {}
    }
    return res;
  },

  /* ==========================================================================
     CONFLITOS DURÁVEIS

     O modal não é armazenamento. Antes, "Decidir depois" fechava a única
     cópia organizada do conflito e um reload apagava o contexto. Agora os dois
     lados ficam em memória e em `sync_conflicts`; só a decisão muda o status.
     Indisponibilidade confirmada permite um snapshot cifrado do conflito
     ainda não recebido pelo servidor. O recibo remove essa cópia offline.
  ========================================================================== */
  CONFLITOS_KEY: 'medsys.v7.rel.conflitos',
  _conflitosMemoria: [], _contextoConflitos: null,
  _persistenciasConflitos: new Map(),
  _clone(v) {
    try { return JSON.parse(JSON.stringify(v == null ? {} : v)); }
    catch (e) { return Object.assign({}, v || {}); }
  },
  _donoConflitos() {
    try { const s = cloud.session(); return (s && s.user && s.user.id) || ''; }
    catch (e) { return ''; }
  },
  _conflitosTodos() {
    if (!contextoAba.operational()) { cloudRel._limparConflitosMemoria(); return []; }
    if (!contextoAba.corresponde(cloudRel._contextoConflitos)) {
      cloudRel._limparConflitosMemoria(); cloudRel._contextoConflitos = contextoAba.capturar();
    }
    return cloudRel._conflitosMemoria;
  },
  _conflitosGravar(a) {
    cloudRel._conflitosTodos();
    if (!contextoAba.corresponde(cloudRel._contextoConflitos)) return false;
    cloudRel._conflitosMemoria = (a || []).filter(x => x && x.organizationId === cloudRel._org());
    return true;
  },
  _limparConflitosMemoria() {
    cloudRel._conflitosMemoria = []; cloudRel._contextoConflitos = null;
    cloudRel._persistenciasConflitos.clear();
  },
  _persistirConflitoOffline(entry, contexto, opts = {}) {
    if (!entry || (entry.synced && !opts.resolutionOnly) || !contextoAba.corresponde(contexto)) return Promise.resolve(false);
    /* Uma decisão ainda não confirmada é uma intenção; as versões clínicas
       já recebidas pelo servidor não precisam ser copiadas de volta ao disco. */
    const payload = opts.resolutionOnly ? {
      clientId: entry.clientId, ownerId: entry.ownerId, organizationId: entry.organizationId,
      mod: entry.mod, tabela: entry.tabela, legacyId: entry.legacyId, operation: entry.operation,
      status: 'pending', synced: true, serverId: entry.serverId,
      resolutionRequested: cloudRel._clone(entry.resolutionRequested), snapshotType: 'resolution'
    } : cloudRel._clone(entry);
    let escrita;
    try { escrita = filaCifrada.salvarSnapshot('conflicts', entry.clientId, payload); }
    catch (e) { escrita = Promise.reject(e); }
    const tarefa = Promise.resolve(escrita).then(res => {
      if (contextoAba.corresponde(contexto)) entry.offlineDurable = !!(res && res.durable);
      return !!(res && res.durable);
    }).catch(() => {
      if (contextoAba.corresponde(contexto)) {
        entry.offlineDurable = false;
        try { toast('O conflito está apenas em memória: o cofre offline não confirmou proteção.', 'warn'); } catch (e) {}
      }
      return false;
    });
    cloudRel._persistenciasConflitos.set(entry.clientId, tarefa);
    return tarefa;
  },
  async _removerConflitoOffline(clientId, contexto) {
    if (!contextoAba.corresponde(contexto)) return false;
    try {
      /* Tombstone monotônico impede uma cifragem em voo de recriar o payload
         depois do recibo. A evidência canônica já pertence ao servidor. */
      await filaCifrada.removerSnapshot('conflicts', clientId);
      if (!contextoAba.corresponde(contexto)) return false;
      cloudRel._persistenciasConflitos.delete(clientId);
      return true;
    } catch (e) { return false; }
  },
  async restaurarConflitosOffline() {
    if (!contextoAba.operational()) return 0;
    const contexto = contextoAba.capturar();
    cloudRel._conflitosTodos();
    const snapshots = await filaCifrada.listarSnapshots('conflicts');
    if (!contextoAba.corresponde(contexto)) return 0;
    let restaurados = 0;
    for (const snap of snapshots || []) {
      const entry = snap && snap.payload;
      if (!entry || entry.clientId !== snap.key || entry.organizationId !== contexto.organizationId ||
          entry.ownerId !== contexto.userId) continue;
      const lista = cloudRel._conflitosTodos();
      if (lista.some(x => x.clientId === entry.clientId)) continue;
      entry.offlineDurable = true; lista.push(entry); restaurados++;
    }
    try { nuvemEstado.renderMenu(); } catch (e) {}
    return restaurados;
  },
  _conflitosLer() {
    const dono = cloudRel._donoConflitos();
    /* Computador compartilhado: sem uma sessão Supabase identificável, não
       mostramos nem permitimos decidir conflito algum. O gestor pode ver os
       conflitos da organização porque a própria RLS lhe dá esse papel; os
       demais veem somente os que criaram. */
    if (!dono) return [];
    let gestor = false;
    try { gestor = (auth.usuarioAtual() || {}).role === 'gestor'; } catch (e) {}
    return cloudRel._conflitosTodos().filter(x => x && (x.ownerId === dono || (gestor && x.serverVisible)));
  },
  conflitosPendentes() { return cloudRel._conflitosLer().filter(x => x.status === 'pending').length; },
  /* O QUE A TELA MOSTRA É O QUE ESPERA DECISÃO. Para a segurança, a decisão
     só vale com o recibo da nuvem (conflitosPendentes continua contando-a);
     mas mostrar na tela o que a regra da última edição já decidiu fazia o
     número CRESCER justamente enquanto os conflitos eram resolvidos: 29,
     depois 98. */
  conflitosAguardandoDecisao() { return cloudRel._conflitosLer().filter(x => x.status === 'pending' && !x.resolutionRequested).length; },
  _conflitoSalvar(entry) {
    const a = cloudRel._conflitosTodos();
    const i = a.findIndex(x => x && x.clientId === entry.clientId);
    if (i >= 0) a[i] = entry; else a.push(entry);
    cloudRel._conflitosGravar(a);
    if (!entry.synced && typeof navigator !== 'undefined' && navigator.onLine === false) {
      cloudRel._persistirConflitoOffline(entry, contextoAba.capturar());
    } else if (entry.resolutionRequested && typeof navigator !== 'undefined' && navigator.onLine === false) {
      cloudRel._persistirConflitoOffline(entry, contextoAba.capturar(), { resolutionOnly: true });
    }
    try { nuvemEstado.renderMenu(); } catch (e) {}
    try { syncStatus.refresh(); } catch (e) {}
  },
  _conflitoRemover(clientId) {
    cloudRel._conflitosGravar(cloudRel._conflitosTodos().filter(x => x && x.clientId !== clientId));
    cloudRel._removerConflitoOffline(clientId, contextoAba.capturar());
    try { nuvemEstado.renderMenu(); } catch (e) {}
  },
  _hashConflito(v) {
    let s = ''; try { s = JSON.stringify(v || {}); } catch (e) { s = String(v || ''); }
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    return (h >>> 0).toString(36) + ':' + s.length;
  },
  /* Os campos que de fato divergem entre duas versões do mesmo registro.
     Os técnicos (`_*`) ficam de fora de propósito: são carimbos de transporte
     — versão, recibo, hora do servidor —, e duas cópias do mesmo conteúdo
     clínico diferem neles o tempo todo sem que nada tenha mudado.
     Esta é a MESMA conta que descreve o conflito (`changedFields`) e que decide
     se existe conflito; serem a mesma função é o que impede uma janela pedindo
     escolha entre duas versões idênticas. */
  _camposDivergentes(a, b) {
    /* Vazio é vazio: campo ausente, null, '' , [] e {} não são uma "versão
       diferente". A linha que volta da nuvem traz colunas que o aparelho nunca
       escreveu (vazias) e números onde o formulário guardou texto — sem esta
       régua, o eco do próprio salvamento virava "outra pessoa alterou". */
    const norm = v => {
      if (v == null || v === '') return '';
      if (Array.isArray(v)) return v.length ? JSON.stringify(v) : '';
      if (typeof v === 'object') return Object.keys(v).length ? JSON.stringify(v) : '';
      if (typeof v === 'number' || typeof v === 'boolean') return String(v);
      return String(v);
    };
    return Array.from(new Set(Object.keys(a || {}).concat(Object.keys(b || {}))))
      .filter(k => k[0] !== '_' && norm(a && a[k]) !== norm(b && b[k]));
  },
  registrarConflito(mod, local, nuvem, opts = {}) {
    try {
      const tabela = opts.tabela || cloudRel.tabelaDoModulo(mod) || 'drafts';
      const legacy = opts.legacyId || cloudRel.chaveLegada(mod, local) || (local && (local.id || local._id));
      if (!mod || !tabela || !legacy) return null;
      const ownerId = cloudRel._donoConflitos();
      const baseVersion = opts.baseVersion || (tabela === 'drafts' && local && local._draftVersion) || cloudRel._versao(local) || null;
      const serverVersion = opts.serverVersion || (tabela === 'drafts' && nuvem && nuvem._draftVersion) || cloudRel._versao(nuvem) || null;
      const operation = opts.operation || 'upsert';
      /* A IMPRESSÃO DIGITAL É O CONTEÚDO. Antes ela levava também os carimbos
         técnicos (versão, hora do servidor): o MESMO conflito, a cada nova
         tentativa de envio, ganhava impressão nova e virava outro registro —
         e outra chamada à nuvem. Foram mais de mil num dia. Agora, mesmo
         registro com o mesmo conteúdo dos dois lados é o mesmo conflito: só
         se atualiza o que já existe, sem nova chamada. */
      const conteudo = o => { const x = {}; Object.keys(o || {}).sort().forEach(k => { if (k[0] !== '_') x[k] = o[k]; }); return x; };
      const fingerprint = [mod, tabela, legacy, operation,
        cloudRel._hashConflito(conteudo(local)), cloudRel._hashConflito(conteudo(nuvem))].join('|');
      const existente = cloudRel._conflitosLer().find(x => x.status === 'pending' && !x.resolutionRequested &&
        (x.fingerprint === fingerprint || (x.mod === mod && x.legacyId === String(legacy) && x.operation === operation &&
          cloudRel._hashConflito(conteudo(x.proposed)) === cloudRel._hashConflito(conteudo(local)) &&
          cloudRel._hashConflito(conteudo(x.canonical)) === cloudRel._hashConflito(conteudo(nuvem)))));
      if (existente) {
        existente.serverVersion = serverVersion || existente.serverVersion;
        existente.canonical = cloudRel._clone(nuvem); existente.fingerprint = fingerprint;
        existente.metadata = Object.assign({}, existente.metadata || {}, { cloudUpdatedAt: opts.cloudUpdatedAt || (nuvem && nuvem._relUpdatedAt) || (existente.metadata || {}).cloudUpdatedAt || null });
        cloudRel._conflitoSalvar(existente);
        if (!existente.synced) cloudRel._enviarConflito(existente);
        return existente;
      }
      /* RASCUNHO DA TELA: UM CONFLITO POR FICHA. O texto em edição muda a
         cada pausa na digitação; com a impressão digital pelo conteúdo, cada
         pausa virava um conflito novo ("uma infinidade" ao corrigir uma ficha
         finalizada). Enquanto o conflito daquela tela está aberto, ele só
         passa a mostrar a última edição — vale a última edição. A evidência já
         enviada ao servidor continua lá, intacta. */
      /* exceção: digitação DEPOIS de resolver um conflito é um conflito novo —
         o antigo está sendo encerrado e levaria o texto junto */
      if (tabela === 'drafts' && opts.motivo !== 'digitacao_posterior_ao_conflito') {
        const aberto = cloudRel._conflitosLer().find(x => x.status === 'pending' && !x.resolutionRequested &&
          x.mod === mod && x.tabela === 'drafts' && x.legacyId === String(legacy) && x.operation === operation);
        if (aberto) {
          aberto.proposed = cloudRel._clone(local); aberto.canonical = cloudRel._clone(nuvem);
          aberto.baseVersion = baseVersion || aberto.baseVersion; aberto.serverVersion = serverVersion || aberto.serverVersion;
          aberto.fingerprint = fingerprint;
          aberto.metadata = Object.assign({}, aberto.metadata || {}, { changedFields: cloudRel._camposDivergentes(local, nuvem),
            atualizadoEm: new Date().toISOString(), atualizacoes: Number((aberto.metadata || {}).atualizacoes || 0) + 1 });
          cloudRel._conflitoSalvar(aberto);
          if (!aberto.synced) cloudRel._enviarConflito(aberto);
          return aberto;
        }
      }
      const changedFields = cloudRel._camposDivergentes(local, nuvem);
      const entry = {
        clientId: utils.uid(), ownerId,
        organizationId: opts.organizationId || (local && local._relOrg) || (nuvem && nuvem._relOrg) || cloudRel._org() || null,
        mod, tabela, legacyId: String(legacy), operation,
        baseVersion, serverVersion,
        proposed: cloudRel._clone(local), canonical: cloudRel._clone(nuvem),
        metadata: { cloudUpdatedAt: opts.cloudUpdatedAt || (nuvem && nuvem._relUpdatedAt) || null,
          motivo: opts.motivo || 'versao_divergente',
          proposedBy: ownerId, canonicalBy: (nuvem && nuvem._relUpdatedBy) || null,
          receivedAt: new Date().toISOString(), changedFields,
          draftModule: tabela === 'drafts' ? (opts.draftModule || (String(legacy).startsWith('live_') ? 'live:' + mod : mod)) : null,
          /* `cash_closings` usa a permissão pública `financeiro` no banco,
             mas conserva a chave técnica local para repintar a coleção certa. */
          clientModule: mod === 'fin_fechamentos' ? mod : null },
        status: 'pending', createdAt: new Date().toISOString(), synced: false,
        fingerprint
      };
      cloudRel._conflitoSalvar(entry);       // memória primeiro; servidor é a evidência online
      cloudRel._enviarConflito(entry);
      return entry;
    } catch (e) { return null; }
  },
  async _enviarConflito(entry) {
    if (!entry || !cloudRel.disponivel()) return false;
    const contexto = cloudRel._capturarContexto();
    if (!contexto) return false;
    if (!(await cloud._garantirToken())) return false;
    const org = contexto.organizationId;
    if (!cloudRel._contextoValido(contexto, org)) return false;
    if (!org || (entry.organizationId && entry.organizationId !== org)) return false;
    entry.organizationId = org;
    const c = cloud.config();
    const row = {
      organization_id: org,
      client_conflict_id: entry.clientId,
      module: entry.tabela === 'cash_closings' ? 'financeiro' : entry.mod,
      table_name: entry.tabela,
      record_legacy_id: entry.legacyId,
      operation: entry.operation,
      base_version: entry.baseVersion,
      server_version: entry.serverVersion,
      proposed_data: cloudRel._dadosParaNuvem(entry.proposed),
      canonical_data: cloudRel._dadosParaNuvem(entry.canonical),
      metadata: entry.metadata || {}
    };
    try {
      const r = await fetch(c.url + '/rest/v1/sync_conflicts?on_conflict=organization_id,client_conflict_id&select=id,status', {
        method: 'POST',
        headers: Object.assign({}, cloud._headers(true), {
          'Content-Type': 'application/json', 'Prefer': 'resolution=ignore-duplicates,return=representation'
        }),
        body: JSON.stringify([row])
      });
      if (!r.ok) {
        if (persistenciaCloudFirst.indisponivel({ status: r.status })) {
          await cloudRel._persistirConflitoOffline(entry, contexto);
        }
        return false;
      }
      const rows = await r.json().catch(() => []);
      if (!cloudRel._contextoValido(contexto, org)) return false;
      let confirmado = rows && rows[0] ? rows[0] : null;
      /* `ignore-duplicates` devolve lista vazia quando a primeira tentativa
         chegou ao banco, mas a resposta se perdeu. Antes isso era marcado
         como sincronizado sem confirmar que a evidência realmente existia.
         A releitura transforma a retentativa em recibo idempotente. */
      if (!confirmado) {
        const q = await fetch(c.url + '/rest/v1/sync_conflicts?organization_id=eq.' + encodeURIComponent(org) +
          '&client_conflict_id=eq.' + encodeURIComponent(entry.clientId) + '&select=id,status',
          { headers: cloud._headers(true) });
        if (!q.ok) {
          if (persistenciaCloudFirst.indisponivel({ status: q.status })) {
            await cloudRel._persistirConflitoOffline(entry, contexto);
          }
          return false;
        }
        const existentes = await q.json().catch(() => []);
        if (!cloudRel._contextoValido(contexto, org)) return false;
        confirmado = existentes && existentes[0] ? existentes[0] : null;
      }
      if (!confirmado) return false;
      entry.synced = true;
      entry.serverId = confirmado.id;
      await cloudRel._removerConflitoOffline(entry.clientId, contexto);
      if (!cloudRel._contextoValido(contexto, org)) return false;
      if (confirmado.status && confirmado.status !== 'pending') {
        cloudRel._conflitoRemover(entry.clientId);
        return true;
      }
      cloudRel._conflitoSalvar(entry);
      if (entry.resolutionRequested || entry.status !== 'pending') return cloudRel._resolverConflitoServidor(entry);
      return true;
    } catch (e) {
      if (persistenciaCloudFirst.indisponivel(null, e)) await cloudRel._persistirConflitoOffline(entry, contexto);
      return false;
    }
  },
  async _resolverConflitoServidor(entry) {
    if (!entry || !entry.synced || (!entry.resolutionRequested && entry.status === 'pending') || !cloudRel.disponivel()) return false;
    const contexto = cloudRel._capturarContexto();
    if (!contexto) return false;
    if (!(await cloud._garantirToken())) return false;
    const org = contexto.organizationId;
    if (!cloudRel._contextoValido(contexto, org) || entry.organizationId !== org) return false;
    const decisao = entry.resolutionRequested || { status: entry.status, resolution: entry.resolution || {} };
    const c = cloud.config();
    try {
      const r = await fetch(c.url + '/rest/v1/sync_conflicts?organization_id=eq.' + encodeURIComponent(org) +
        '&client_conflict_id=eq.' + encodeURIComponent(entry.clientId) + '&status=eq.pending&select=id,status', {
        method: 'PATCH',
        headers: Object.assign({}, cloud._headers(true), { 'Content-Type': 'application/json', 'Prefer': 'return=representation' }),
        body: JSON.stringify({ status: decisao.status, resolution: decisao.resolution || {} })
      });
      if (!r.ok) {
        if (persistenciaCloudFirst.indisponivel({ status: r.status })) {
          await cloudRel._persistirConflitoOffline(entry, contexto, { resolutionOnly: true });
        }
        return false;
      }
      const alteradas = await r.json().catch(() => []);
      if (!cloudRel._contextoValido(contexto, org)) return false;
      let confirmado = !!(alteradas && alteradas[0] && alteradas[0].status !== 'pending');
      /* Zero linhas pode significar que outro aparelho já resolveu. Só
         removemos a cópia local depois de confirmar que a evidência existe no
         servidor e já não está pendente. Falha/RLS nunca vira perda local. */
      if (!confirmado) {
        const q = await fetch(c.url + '/rest/v1/sync_conflicts?organization_id=eq.' + encodeURIComponent(org) +
          '&client_conflict_id=eq.' + encodeURIComponent(entry.clientId) + '&select=id,status',
          { headers: cloud._headers(true) });
        if (q.ok) {
          const rows = await q.json().catch(() => []);
          if (!cloudRel._contextoValido(contexto, org)) return false;
          confirmado = !!(rows && rows[0] && rows[0].status !== 'pending');
        } else if (persistenciaCloudFirst.indisponivel({ status: q.status })) {
          await cloudRel._persistirConflitoOffline(entry, contexto, { resolutionOnly: true });
        }
      }
      if (!confirmado) return false;
      cloudRel._conflitoRemover(entry.clientId); // evidência permanece no servidor
      return true;
    } catch (e) {
      if (persistenciaCloudFirst.indisponivel(null, e)) {
        await cloudRel._persistirConflitoOffline(entry, contexto, { resolutionOnly: true });
      }
      return false;
    }
  },
  resolverConflito(clientId, escolha, dados, opts) {
    const entry = cloudRel._conflitosLer().find(x => x && x.clientId === clientId);
    const org = contextoAba.organizationId();
    if (!entry || !org || entry.organizationId !== org) return false;
    const mapa = { local: 'resolved_local', remote: 'resolved_remote', merged: 'resolved_merged' };
    entry.resolutionRequested = {
      status: mapa[escolha] || escolha || 'resolved_merged',
      resolution: { escolha: escolha || 'merged', dados: cloudRel._clone(dados || {}), em: new Date().toISOString() }
    };
    cloudRel._conflitoSalvar(entry);
    /* A decisão já está gravada aqui. `adiarEnvio` serve à resolução em massa:
       mandar o recibo de cada uma no mesmo instante é o que produz a rajada
       (uma requisição por conflito, centenas ao mesmo tempo). Quem adia fica
       responsável por chamar `enviarDecisoes`, e, se a aba fechar antes, a
       drenagem normal do sync envia — a decisão não se perde. */
    if (opts && opts.adiarEnvio) return true;
    if (entry.synced) cloudRel._resolverConflitoServidor(entry);
    else cloudRel._enviarConflito(entry);
    return true;
  },
  /* ---- LIMPEZA DO QUE NUNCA FOI CONFLITO ----
     Os defeitos de laço fabricaram centenas de "conflitos preservados" cujo
     `changedFields` é VAZIO: nuvem e aparelho com exatamente o mesmo conteúdo.
     Abrir 764 janelas para escolher entre uma coisa e ela mesma não é decisão,
     é castigo — e enquanto a lista estiver cheia de ruído, um conflito de
     verdade fica invisível no meio dela.
     Esta limpeza toca SOMENTE os que não têm campo divergente, e a divergência
     é RECALCULADA aqui, não lida do que ficou gravado: se o registro mudou
     depois, ele não entra. Havendo um campo diferente, o item permanece
     esperando decisão, como antes. A escolha aplicada é 'remote', que é a
     versão que traz o carimbo de versão — a mesma saída dos consertos de pull. */
  conflitosSemDivergencia() {
    return cloudRel._conflitosLer().filter(x =>
      x && x.status === 'pending' && !x.resolutionRequested &&
      x.operation !== 'delete' && x.operation !== 'draft_delete' &&
      !cloudRel._camposDivergentes(x.proposed, x.canonical).length);
  },
  /* UM CONFLITO POR REGISTRO.
     Os laços de salvamento automático deixaram dezenas de conflitos para o
     MESMO documento, um por pausa na digitação — cada um uma fotografia
     intermediária do mesmo texto. Só a mais recente importa: ela contém tudo
     o que veio antes. As anteriores recebem a decisão "fica a da nuvem", que
     não altera dado nenhum (é só o registro da decisão; as duas versões seguem
     preservadas no servidor). A mais recente de cada registro continua na
     lista para ele decidir. Exclusões nunca entram aqui. */
  consolidarPorRegistro() {
    const pend = cloudRel._conflitosLer().filter(x => x && x.status === 'pending' && !x.resolutionRequested &&
      x.operation !== 'delete' && x.operation !== 'draft_delete');
    const grupos = new Map();
    pend.forEach(x => {
      /* só fotografias do MESMO autor se consolidam: edição de outra pessoa
         no mesmo registro não some sem ser vista */
      const k = [x.mod, x.tabela, x.legacyId, x.ownerId || (x.metadata && x.metadata.proposedBy) || ''].join('|');
      if (!grupos.has(k)) grupos.set(k, []);
      grupos.get(k).push(x);
    });
    let n = 0;
    grupos.forEach(lista => {
      if (lista.length < 2) return;
      lista.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
      lista.slice(1).forEach(x => { if (cloudRel.resolverConflito(x.clientId, 'remote', null, { adiarEnvio: true })) n++; });
    });
    if (n) cloudRel.enviarDecisoes();
    return n;
  },
  limparConflitosSemDivergencia() {
    const alvo = cloudRel.conflitosSemDivergencia();
    let n = 0;
    /* Grava TODAS as decisões primeiro, sem rede. 774 sobras viram 774
       gravações locais instantâneas — e nenhuma requisição ainda. */
    alvo.forEach(x => { if (cloudRel.resolverConflito(x.clientId, 'remote', null, { adiarEnvio: true })) n++; });
    if (n) cloudRel.enviarDecisoes();
    return n;
  },
  /* OS RECIBOS, UM DE CADA VEZ.
     A versão anterior disparava uma requisição por conflito dentro de um
     forEach sem espera: centenas de PATCH simultâneos no mesmo segundo. Num
     banco pequeno isso é um pico de CPU que derruba o projeto inteiro — e
     derrubou. Aqui vai em série, com uma pausa curta entre lotes, porque esta
     limpeza não tem urgência nenhuma: o resultado que o usuário vê já está
     gravado no aparelho. Chamada concorrente não acontece: a segunda sai. */
  async enviarDecisoes(opts = {}) {
    if (cloudRel._enviandoDecisoes) return 0;
    const limite = Math.max(1, Number(opts.limite) || 400);
    const pausa = Math.max(0, opts.pausaMs == null ? 120 : Number(opts.pausaMs));
    const espera = Math.max(1000, opts.esperaMs == null ? 20000 : Number(opts.esperaMs));
    /* Requisição que nunca responde não pode travar a fila para sempre. Sem
       este teto, uma conexão pendurada deixaria `_enviandoDecisoes` em true
       pelo resto da sessão e nenhum recibo subiria mais — e a decisão, que é o
       que importa, já está gravada no aparelho. Ela segue viva em segundo
       plano; nós só paramos de esperar. */
    const comTeto = (p) => Promise.race([
      Promise.resolve(p).catch(() => false),
      new Promise(r => setTimeout(() => r(false), espera))
    ]);
    cloudRel._enviandoDecisoes = true;
    let enviados = 0;
    try {
      const contexto = cloudRel._capturarContexto();
      if (!contexto) return 0;
      const pendentes = cloudRel._conflitosLer()
        .filter(x => x && x.status === 'pending' && x.resolutionRequested)
        .slice(0, limite);
      for (let i = 0; i < pendentes.length; i++) {
        if (!cloudRel._contextoValido(contexto, contexto.organizationId)) break;
        const entry = pendentes[i];
        const ok = await comTeto(entry.synced
          ? cloudRel._resolverConflitoServidor(entry)
          : cloudRel._enviarConflito(entry));
        if (ok) enviados++;
        if (pausa && i % 5 === 4) await new Promise(r => setTimeout(r, pausa));
      }
    } catch (e) {
    } finally { cloudRel._enviandoDecisoes = false; }
    return enviados;
  },
  _enviandoDecisoes: false,

  _conflitoDaLinha(row) {
    if (!row || !row.client_conflict_id) return null;
    const metadata = cloudRel._clone(row.metadata);
    const modCliente = row.table_name === 'cash_closings' && metadata.clientModule === 'fin_fechamentos'
      ? 'fin_fechamentos' : row.module;
    return {
      clientId: row.client_conflict_id, ownerId: row.created_by || '',
      organizationId: row.organization_id, mod: modCliente,
      tabela: row.table_name, legacyId: row.record_legacy_id,
      operation: row.operation || 'upsert', baseVersion: row.base_version,
      serverVersion: row.server_version,
      proposed: cloudRel._clone(row.proposed_data), canonical: cloudRel._clone(row.canonical_data),
      metadata, status: row.status || 'pending',
      resolution: cloudRel._clone(row.resolution), createdAt: row.created_at,
      synced: true, serverId: row.id, serverVisible: true,
      fingerprint: [row.module, row.table_name, row.record_legacy_id, row.operation || 'upsert',
        row.base_version || '', row.server_version || '', cloudRel._hashConflito(row.proposed_data),
        cloudRel._hashConflito(row.canonical_data)].join('|')
    };
  },
  receberConflitoLinha(row) {
    const entry = cloudRel._conflitoDaLinha(row);
    if (!entry) return false;
    const org = cloudRel._org();
    if (!org || entry.organizationId !== org) return false;
    if (entry.status !== 'pending') {
      cloudRel._conflitoRemover(entry.clientId);
      return true;
    }
    const local = cloudRel._conflitosTodos().find(x => x.clientId === entry.clientId);
    if (local && local.resolutionRequested) entry.resolutionRequested = local.resolutionRequested;
    cloudRel._conflitoSalvar(entry);
    if (!entry.resolutionRequested) cloudRel._removerConflitoOffline(entry.clientId, contextoAba.capturar());
    return true;
  },
  async puxarConflitos() {
    if (!cloudRel.disponivel()) return 0;
    const contexto = cloudRel._capturarContexto();
    if (!contexto) return 0;
    if (!(await cloud._garantirToken())) return 0;
    const org = contexto.organizationId;
    if (!cloudRel._contextoValido(contexto, org)) return 0;
    const c = cloud.config();
    try {
      /* A RLS entrega somente os conflitos do próprio usuário ou, para o
         gestor, os da organização. Não há filtro apenas local que possa
         ampliar esse alcance. */
      const r = await fetch(c.url + '/rest/v1/sync_conflicts?organization_id=eq.' + encodeURIComponent(org) +
        '&status=eq.pending&select=id,organization_id,client_conflict_id,module,table_name,record_legacy_id,' +
        'operation,base_version,server_version,proposed_data,canonical_data,metadata,status,resolution,' +
        'created_by,created_at&order=created_at.asc&limit=1000', { headers: cloud._headers(true) });
      if (!r.ok) return 0;
      const rows = await r.json().catch(() => []);
      if (!cloudRel._contextoValido(contexto, org)) return 0;
      let recebidos = 0;
      (Array.isArray(rows) ? rows : []).filter(row => row && row.organization_id === org)
        .forEach(row => { if (cloudRel.receberConflitoLinha(row)) recebidos++; });
      return recebidos;
    } catch (e) { return 0; }
  },
  async drenarConflitos() {
    if (!cloudRel.disponivel()) return null;
    const contexto = cloudRel._capturarContexto();
    if (!contexto) return null;
    try { await cloudRel.restaurarConflitosOffline(); } catch (e) {}
    if (!cloudRel._contextoValido(contexto, contexto.organizationId)) return null;
    let enviados = 0;
    for (const entry of cloudRel._conflitosLer().slice(0, 40)) {
      if (!cloudRel._contextoValido(contexto, contexto.organizationId)) return null;
      const ok = entry.synced
        ? (entry.status === 'pending' ? true : await cloudRel._resolverConflitoServidor(entry))
        : await cloudRel._enviarConflito(entry);
      if (ok) enviados++;
    }
    if (!cloudRel._contextoValido(contexto, contexto.organizationId)) return null;
    const recebidos = await cloudRel.puxarConflitos();
    if (!cloudRel._contextoValido(contexto, contexto.organizationId)) return null;
    let automaticos = 0;
    try { automaticos = await cloudRel.resolverPelaUltimaEdicao(); } catch (e) {}
    if (!cloudRel._contextoValido(contexto, contexto.organizationId)) return null;
    return { enviados, recebidos, automaticos, pendentes: cloudRel.conflitosPendentes() };
  },
  /* A ÚLTIMA EDIÇÃO VALE — SEM PERGUNTAR.
     Regra do consultório: entre duas versões do mesmo registro, fica a
     editada por último. Os conflitos deixam de esperar por uma escolha:
       • registro: a mais recente vence. Se é a deste aparelho, ela sobe por
         cima da versão atual da nuvem; se é a da nuvem, ela é adotada aqui
         (a menos que o aparelho tenha algo ainda mais novo, que então sobe).
         Registro FINALIZADO na nuvem não é sobrescrito: o documento assinado
         fica, e mudanças nele só entram por retificação;
       • rascunho de edição ao vivo (inclusive de outro usuário): é digitação
         em andamento, não o documento — o aviso é arquivado;
       • exclusão continua pedindo confirmação: apagar não se decide sozinho.
     Nada é apagado: as duas versões seguem preservadas no servidor. */
  _quando(o) {
    return Date.parse(o && (o._updatedAt || o._relUpdatedAt || o._createdAt) || '') || 0;
  },
  async resolverPelaUltimaEdicao(opts = {}) {
    if (cloudRel._resolvendoUltima) return 0;
    const contexto = cloudRel._capturarContexto();
    if (!contexto) return 0;
    cloudRel._resolvendoUltima = true;
    let n = 0;
    /* A FILA ANDA. Antes, cada rodada pegava sempre os 60 PRIMEIROS: quem a
       regra não podia decidir (ex.: exclusão mais nova que a nuvem) ficava na
       frente para sempre, e os de trás nunca eram alcançados — os conflitos
       se acumulavam às centenas. Quem já foi tentado nesta sessão sem decisão
       vai para o fim; a rodada seguinte pega os próximos. */
    /* E NÃO INSISTE. Quem já foi tentado sem decisão espera 15 min; um
       registro cuja gravação a nuvem recusou de novo espera 30 min. Sem
       isso, cada rodada reenviava os mesmos registros — e cada recusa virava
       mais um conflito e mais chamadas. */
    if (!(cloudRel._tentadosUltima instanceof Map)) cloudRel._tentadosUltima = cloudRel._esperaLer('t');
    if (!(cloudRel._recusados instanceof Map)) cloudRel._recusados = cloudRel._esperaLer('r');
    const tentados = cloudRel._tentadosUltima, recusados = cloudRel._recusados, agora = Date.now();
    const esperando = x => (agora - (tentados.get(x.clientId) || 0)) < 15 * 60e3 ||
      (agora - (recusados.get(x.mod + '|' + x.legacyId) || 0)) < 30 * 60e3;
    try {
      const pend = cloudRel._conflitosLer().filter(x => x && x.status === 'pending' && !x.resolutionRequested &&
        x.organizationId === contexto.organizationId && !esperando(x)).slice(0, Number(opts.limite) || 60);
      for (const e of pend) {
        if (!cloudRel._contextoValido(contexto, contexto.organizationId)) break;
        let ok = false;
        try { ok = await cloudRel._decidirPelaUltima(e, contexto); } catch (er) {}
        if (ok) { n++; tentados.delete(e.clientId); } else tentados.set(e.clientId, Date.now());
      }
      cloudRel._esperaGravar();
      if (n) { try { cloudRel.enviarDecisoes(); } catch (e) {} }
      /* consulta sem majoração: normaliza o lançamento que venceu */
      if (n) { try { if (typeof fin !== 'undefined' && fin.repararMajoracaoDeConsulta) fin.repararMajoracaoDeConsulta(); } catch (e) {} }
    } finally { cloudRel._resolvendoUltima = false; }
    return n;
  },
  /* POR QUE NÃO DECIDIU — o Diagnóstico mostra o motivo de cada conflito que
     ficou (código curto, sem dado clínico). */
  MOTIVOS_NAO_DECIDIDO: {
    exclusao_mais_nova: 'exclusão é a mais nova (apagar nunca é automático)',
    sem_dados: 'registro ausente neste aparelho',
    nuvem_recusou: 'a nuvem recusou a gravação',
    retificacao_falhou: 'retificação do finalizado não pôde ser gravada',
    contexto_trocado: 'trocou de clínica/usuário no meio',
    erro: 'erro inesperado'
  },
  _motivoNaoDecidido(e, codigo) {
    try {
      if (!(cloudRel._motivos instanceof Map)) cloudRel._motivos = new Map();
      if (e && e.clientId) { if (codigo) cloudRel._motivos.set(e.clientId, codigo); else cloudRel._motivos.delete(e.clientId); }
    } catch (er) {}
  },
  async _decidirPelaUltima(e, contexto) {
    let ok = false;
    cloudRel._motivoNaoDecidido(e, null);   /* o motivo é o desta tentativa */
    try { ok = await cloudRel._decidirPelaUltimaInterno(e, contexto); }
    catch (er) { cloudRel._motivoNaoDecidido(e, 'erro'); return false; }
    if (ok) cloudRel._motivoNaoDecidido(e, null);
    else if (e && e.clientId && !(cloudRel._motivos instanceof Map && cloudRel._motivos.has(e.clientId))) cloudRel._motivoNaoDecidido(e, 'nuvem_recusou');
    return ok;
  },
  /* campos de assinatura/identidade do profissional: o banco não aceita
     retificá-los — a assinatura que vale é a do documento finalizado */
  _campoDeAssinatura(k) {
    return /^(assinatura|data_assinatura|sig_|signature|carimbo|crm|rqe|anestesiologista|_profissional)/i.test(String(k)) || /dataurl$/i.test(String(k));
  },
  async _decidirPelaUltimaInterno(e, contexto) {
    if (!e) return false;
    const auto = { automatico: 'ultima_edicao' };
    /* EXCLUSÃO TAMBÉM SEGUE A ÚLTIMA MODIFICAÇÃO.
       O item mudou na nuvem depois do pedido de exclusão deste aparelho: a
       mudança da nuvem é a mais recente, e ela fica — sem pergunta. Documento
       finalizado nem pode ser excluído. Só pergunta quando a exclusão é que é
       a mais nova: apagar não se desfaz, então isso nunca é automático. */
    if (e.operation === 'delete' || e.operation === 'draft_delete') {
      const tPedido = Date.parse(e.createdAt || '') || 0;
      const tNuvem = Date.parse((e.metadata && e.metadata.cloudUpdatedAt) || (e.canonical && e.canonical._relUpdatedAt) || '') || 0;
      const permanente = e.operation === 'delete' && e.canonical && e.canonical._finalizado;
      if (!permanente && tPedido && tNuvem && tPedido > tNuvem) { cloudRel._motivoNaoDecidido(e, 'exclusao_mais_nova'); return false; }
      if (e.tabela !== 'drafts' && e.canonical && e.mod && typeof store !== 'undefined') {
        const lista = store.list(e.mod) || [];
        const i = lista.findIndex(x => x && x._id === e.canonical._id);
        if (i >= 0) lista[i] = e.canonical; else lista.unshift(e.canonical);
        store.setList(e.mod, lista);
      }
      return cloudRel.resolverConflito(e.clientId, 'remote', auto, { adiarEnvio: true });
    }
    if (e.tabela === 'drafts') {
      return cloudRel.resolverConflito(e.clientId, 'merged', Object.assign({ arquivado: true }, auto), { adiarEnvio: true });
    }
    const mod = e.mod;
    let local = e.proposed;
    const nuvem = e.canonical || {};
    if (!mod || !local || typeof store === 'undefined') { cloudRel._motivoNaoDecidido(e, 'sem_dados'); return false; }
    /* Lançamento de CONSULTA com majoração: vale a última edição, como em
       tudo; depois a correção "consulta sem majoração"
       (fin.repararMajoracaoDeConsulta) normaliza o vencedor — sem descartar
       um "recebido" nem um valor corrigido de nenhum dos lados. */
    /* finalizado na nuvem: a assinatura que vale é a da nuvem — campos de
       assinatura/profissional da versão daqui não entram na retificação */
    /* (só com a nuvem COM conteúdo: com a casca vazia, o que vale é o daqui) */
    if (nuvem._finalizado && !cloudRel._semConteudo(nuvem)) {
      const l2 = Object.assign({}, local);
      Object.keys(nuvem).forEach(k => { if (cloudRel._campoDeAssinatura(k)) l2[k] = nuvem[k]; });
      /* assinatura que só existe aqui não entra na comparação nem na
         retificação (o banco recusa) — o registro guardado não é alterado */
      Object.keys(l2).forEach(k => { if (cloudRel._campoDeAssinatura(k) && !(k in nuvem)) delete l2[k]; });
      local = l2;
    }
    const lista = store.list(mod) || [];
    const ix = lista.findIndex(x => x && x._id === local._id);
    const atual = ix >= 0 ? lista[ix] : null;
    /* A nuvem às vezes devolve o conflito sem o conteúdo do registro. Sem
       nada do lado de lá, não há o que comparar: vale o que está aqui. */
    const nuvemVazia = cloudRel._semConteudo(nuvem);
    const tNuvem = nuvemVazia ? 0 : (Date.parse((e.metadata && e.metadata.cloudUpdatedAt) || nuvem._relUpdatedAt || '') ||
      cloudRel._quando(nuvem));
    const tAqui = Math.max(cloudRel._quando(local), cloudRel._quando(atual));
    /* finalizado na nuvem e a edição daqui é a mais nova: vira retificação
       (o original assinado não se reescreve), sem pergunta */
    if (nuvem._finalizado && !nuvemVazia && tAqui > tNuvem && cloudRel._temDiferenca(local, nuvem)) {
      try {
        const original = Object.assign({}, nuvem, { _id: local._id });
        const porAdendo = new Map();
        (nuvem._adendos || []).concat(local._adendos || []).forEach(a => { if (a && a.id) porAdendo.set(a.id, a); });
        if (porAdendo.size) original._adendos = Array.from(porAdendo.values());
        if (ix >= 0) lista[ix] = original; else lista.unshift(original);
        store.setList(mod, lista);
        adendos.salvarComoCorrecao(mod, original, local);
        return cloudRel.resolverConflito(e.clientId, 'merged', Object.assign({ como: 'adendo' }, auto), { adiarEnvio: true });
      } catch (er) { cloudRel._motivoNaoDecidido(e, 'retificacao_falhou'); return false; }
    }
    if (!nuvemVazia && (nuvem._finalizado || tNuvem >= tAqui)) {
      if (!atual || cloudRel._quando(atual) <= tNuvem || nuvem._finalizado) {
        const item = Object.assign({}, nuvem, { _id: local._id });
        if (ix >= 0) lista[ix] = item; else lista.unshift(item);
        store.setList(mod, lista);
      }
      return cloudRel.resolverConflito(e.clientId, 'remote',
        Object.assign({ version: nuvem._relVersion }, auto), { adiarEnvio: true });
    }
    const base = atual && cloudRel._quando(atual) >= cloudRel._quando(local) ? atual : local;
    /* sobe por cima da versão ATUAL da nuvem — sem ela a gravação é recusada
       e o mesmo conflito voltava a cada tentativa */
    const versao = await cloudRel._versaoNaNuvem(mod, base, contexto, nuvem._relVersion || e.serverVersion);
    if (!cloudRel._contextoValido(contexto, contexto.organizationId)) { cloudRel._motivoNaoDecidido(e, 'contexto_trocado'); return false; }
    const envio = Object.assign({}, base, {
      _relVersion: versao || undefined, _relUpdatedAt: nuvem._relUpdatedAt || (e.metadata && e.metadata.cloudUpdatedAt) || '',
      _relUpdatedBy: nuvem._relUpdatedBy || '', _relOrg: nuvem._relOrg || base._relOrg
    });
    if (ix >= 0) { lista[ix] = envio; store.setList(mod, lista); }
    const r = await persistenciaCloudFirst.salvar(mod, envio, { decisaoDeConflito: true });
    if (!cloudRel._contextoValido(contexto, contexto.organizationId)) { cloudRel._motivoNaoDecidido(e, 'contexto_trocado'); return false; }
    if (r && (r.ok || r.remoteConfirmed || r.queued)) {
      return cloudRel.resolverConflito(e.clientId, 'local',
        Object.assign({ version: r.row && r.row.version }, auto), { adiarEnvio: true });
    }
    if (r && r.conflict && nuvemVazia) {
      const novo = cloudRel._salvarComoNovo(mod, base);
      if (novo) return cloudRel.resolverConflito(e.clientId, 'local', Object.assign({ comoNovo: novo._id }, auto), { adiarEnvio: true });
    }
    if (r && r.conflict && r.conflictClientId && r.conflictClientId !== e.clientId) {
      /* a nuvem recusou de novo: este fica decidido, o novo segue a mesma
         regra — mas só daqui a 30 min, para não virar laço */
      try { (cloudRel._recusados || (cloudRel._recusados = new Map())).set(e.mod + '|' + e.legacyId, Date.now()); cloudRel._esperaGravar(); } catch (er) {}
      return cloudRel.resolverConflito(e.clientId, 'local', Object.assign({ novoConflito: r.conflictClientId }, auto), { adiarEnvio: true });
    }
    return false;
  },
  /* registro sem nenhum campo clínico (só os técnicos, "_…") */
  _semConteudo(o) {
    return !o || !Object.keys(o).some(k => k[0] !== '_' && o[k] != null && o[k] !== '' &&
      !(typeof o[k] === 'object' && !Object.keys(o[k]).length));
  },
  _temDiferenca(a, b) {
    const val = v => (v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));
    const ks = new Set(Object.keys(a || {}).concat(Object.keys(b || {})).filter(k => k[0] !== '_'));
    return Array.from(ks).some(k => val(a && a[k]) !== val(b && b[k]));
  },
  /* A NUVEM TEM SÓ A CASCA. A linha existe, sem conteúdo clínico, e recusa
     a gravação por cima; usar "o da nuvem" apagaria o atendimento. O que está
     aqui sobe como registro NOVO, com tudo, e a casca fica para trás. */
  _salvarComoNovo(mod, local) {
    try {
      const novo = JSON.parse(JSON.stringify(local || {}));
      Object.keys(novo).forEach(k => { if (k === '_id' || k.indexOf('_rel') === 0) delete novo[k]; });
      novo._updatedAt = new Date().toISOString();
      const salvo = store.save(mod, novo);
      if (salvo && salvo._id && local && local._id && salvo._id !== local._id) {
        store.setList(mod, (store.list(mod) || []).filter(x => x && x._id !== local._id));
      }
      return salvo || null;
    } catch (e) { return null; }
  },
  /* versão atual da linha na nuvem: a que veio no conflito, ou relida agora */
  async _versaoNaNuvem(mod, item, contexto, conhecida) {
    const v = Number(conhecida);
    if (Number.isInteger(v) && v > 0) return v;
    try {
      const tab = cloudRel.tabelaDoModulo(mod);
      const legacy = cloudRel.chaveLegada(mod, item);
      if (!tab || !legacy || !contexto) return null;
      const atual = await cloudRel._lerAtualTab(tab, contexto.organizationId, legacy, 'id,version,updated_at');
      const n = Number(atual && atual.version);
      return Number.isInteger(n) && n > 0 ? n : null;
    } catch (e) { return null; }
  },
  /* Conflito que aparece durante o trabalho não abre janela: entra na regra
     da última edição em segundo plano; o que ela não decidir fica na lista
     ("N conflitos preservados"), para ver quando quiser. */
  _agendarResolucao(opts) {
    if (cloudRel._resolucaoAgendada) return;
    const lote = opts && opts.lote;
    cloudRel._resolucaoAgendada = setTimeout(async () => {
      cloudRel._resolucaoAgendada = null;
      let n = 0;
      /* o que não é decisão de ninguém sai sozinho, sem tela: igual dos dois
         lados, e as fotografias intermediárias do mesmo documento */
      try { cloudRel.limparConflitosSemDivergencia(); } catch (e) {}
      try { cloudRel.consolidarPorRegistro(); } catch (e) {}
      try { await cloudRel._juntarConflitosDeCpf(); } catch (e) {}
      try { n = await cloudRel.resolverPelaUltimaEdicao(lote ? { limite: lote } : {}); } catch (e) {}
      try { syncStatus.refresh(); nuvemEstado.renderMenu(); } catch (e) {}
    }, 1500);
  },
  /* FAXINA EM SEGUNDO PLANO. Enquanto houver conflito esperando, a regra da
     última edição roda de minuto em minuto, em lotes, sem janela e sem botão.
     Cada lote vai em série (enviarDecisoes já espaça os recibos). */
  /* as esperas sobrevivem a recarregar a página (e valem para todas as abas) */
  ESPERA_KEY: 'medsys.v7.conflitos.espera',
  _esperaLer(tipo) {
    try {
      const o = JSON.parse(localStorage.getItem(cloudRel.ESPERA_KEY) || '{}')[tipo] || {};
      const lim = Date.now() - 60 * 60e3;
      return new Map(Object.keys(o).filter(k => o[k] > lim).map(k => [k, o[k]]));
    } catch (e) { return new Map(); }
  },
  _esperaGravar() {
    try {
      const lim = Date.now() - 60 * 60e3, obj = m => { const o = {}; (m || new Map()).forEach((v, k) => { if (v > lim) o[k] = v; }); return o; };
      localStorage.setItem(cloudRel.ESPERA_KEY, JSON.stringify({ t: obj(cloudRel._tentadosUltima), r: obj(cloudRel._recusados) }));
    } catch (e) {}
  },
  /* uma aba só faz a faxina de cada vez */
  _souLiderFaxina() {
    try {
      const k = 'medsys.v7.conflitos.lider', agora = Date.now();
      if (!cloudRel._abaId) cloudRel._abaId = Math.random().toString(36).slice(2);
      const l = JSON.parse(localStorage.getItem(k) || 'null');
      if (l && l.aba !== cloudRel._abaId && agora - l.em < 150000) return false;
      localStorage.setItem(k, JSON.stringify({ aba: cloudRel._abaId, em: agora }));
      return true;
    } catch (e) { return true; }
  },
  iniciarFaxinaConflitos() {
    if (cloudRel._faxina) return;
    const rodar = () => {
      try { if (cloudRel.conflitosAguardandoDecisao() > 0 && cloudRel._souLiderFaxina()) cloudRel._agendarResolucao({ lote: 20 }); } catch (e) {}
    };
    cloudRel._faxina = setInterval(rodar, 60000);
    setTimeout(rodar, 15000);
  },
  /* de onde vieram: por módulo, por dia e pelos campos que divergem — só
     contagens e nomes de campo, nada do conteúdo */
  resumoConflitos() {
    const pend = cloudRel._conflitosLer().filter(x => x && x.status === 'pending' && !x.resolutionRequested);
    const porMod = {}, porDia = {}, porCampo = {}, porOperacao = {}, porMotivo = {};
    let semDiferenca = 0;
    pend.forEach(x => {
      const m = x.mod || x.tabela || '?'; porMod[m] = (porMod[m] || 0) + 1;
      const d = String(x.createdAt || '').slice(0, 10) || '?'; porDia[d] = (porDia[d] || 0) + 1;
      const op = x.operation || 'upsert'; porOperacao[op] = (porOperacao[op] || 0) + 1;
      const mo = (x.metadata && x.metadata.motivo) || '?'; porMotivo[mo] = (porMotivo[mo] || 0) + 1;
      const cs = (x.metadata && x.metadata.changedFields) || [];
      if (!cs.length) semDiferenca++;
      cs.forEach(c => { porCampo[c] = (porCampo[c] || 0) + 1; });
    });
    const registros = new Set(pend.map(x => x.mod + '|' + x.legacyId)).size;
    /* por que a regra automática não decidiu cada um */
    const porBloqueio = {};
    pend.forEach(x => {
      const c = (cloudRel._motivos instanceof Map && cloudRel._motivos.get(x.clientId)) || 'ainda_nao_tentado';
      const rot = (cloudRel.MOTIVOS_NAO_DECIDIDO[c]) || (c === 'ainda_nao_tentado' ? 'na fila (ainda não tentado)' : c);
      porBloqueio[rot] = (porBloqueio[rot] || 0) + 1;
    });
    return { total: pend.length, registros, porMod, porDia, porCampo, porOperacao, porMotivo, porBloqueio, semDiferenca };
  },
  async abrirConflitosPendentes() {
    /* A última edição vale: o que a regra decide não chega a virar pergunta. */
    let auto = 0;
    try { auto = await cloudRel.resolverPelaUltimaEdicao(); } catch (e) {}
    if (auto) { try { toast('✅ ' + auto + ' conflito(s) resolvido(s) pela última edição', 'success'); } catch (e) {} }
    /* Sobra sem divergência não pede escolha de ninguém: sai antes da lista. */
    try { cloudRel.limparConflitosSemDivergencia(); } catch (e) {}
    let consolidados = 0;
    try { consolidados = cloudRel.consolidarPorRegistro(); } catch (e) {}
    if (consolidados) { try { toast('🧹 ' + consolidados + ' versões intermediárias do mesmo documento arquivadas — fica a mais recente de cada um para você decidir', 'info'); } catch (e) {} }
    const todos = cloudRel._conflitosLer().filter(x => x.status === 'pending');
    /* O que JÁ FOI DECIDIDO não volta para a fila de decisão. A decisão está
       gravada; falta só o recibo da nuvem. Mostrá-los junto com os outros era
       pedir a mesma escolha duas vezes e fazer a limpeza parecer que não
       funcionou. */
    const lista = todos.filter(x => !x.resolutionRequested);
    const decididos = todos.length - lista.length;
    const notaDecididos = decididos
      ? '<div style="background:#eef6ee;border:1px solid #bcd9bc;color:#2f5130;border-radius:8px;padding:9px 11px;font-size:.82rem;margin:0 0 10px">' +
        '<b>' + decididos + ' já decidido(s).</b> A escolha está gravada neste aparelho e sobe aos poucos, para não sobrecarregar o servidor. ' +
        'Não precisa decidir de novo nem ficar nesta tela.</div>' : '';
    if (!lista.length) {
      if (decididos) modal.open('Conflitos', notaDecididos +
        '<p style="font-size:.86rem;color:var(--text-soft)">Nada mais aguarda decisão sua.</p>',
        '<button class="btn" onclick="modal.close()">Fechar</button>');
      else toast('Não há conflitos pendentes.');
      return;
    }
    const vazios = cloudRel.conflitosSemDivergencia().length;
    const aviso = vazios ? '<div style="background:#fff4e5;border:1px solid #f0c890;color:#6f4617;border-radius:8px;padding:9px 11px;font-size:.82rem;margin:0 0 10px">' +
      '<b>' + vazios + ' destes ' + lista.length + ' não têm nenhum campo divergente.</b> São sobra dos laços já consertados: ' +
      'a nuvem e este aparelho têm o mesmo conteúdo, e não há o que escolher. Limpá-los deixa à vista o que de fato precisa de decisão.' +
      '<div style="margin-top:7px"><button class="btn btn-sm btn-primary" onclick="cloudRel._limparVaziosEReabrir()">🧹 Limpar os ' + vazios + ' sem divergência</button></div></div>' : '';
    const corpo = notaDecididos + aviso +
      '<p style="font-size:.86rem;color:var(--text-soft)">As duas versões estão preservadas. Abra cada item e escolha com calma.</p>' +
      '<div style="max-height:55vh;overflow:auto">' + lista.map(x =>
        '<button class="btn" style="display:flex;width:100%;justify-content:space-between;margin:5px 0" onclick="cloudRel._abrirConflito(' + utils.jsArg(x.clientId) + ')">' +
        '<span>⚠️ ' + utils.escapeHTML(x.mod) + ' · ' + utils.escapeHTML(x.operation === 'delete' || x.operation === 'draft_delete' ? 'exclusão' : 'edição') + '</span>' +
        '<small>' + utils.escapeHTML(utils.formatarDataHora(x.createdAt)) + '</small></button>').join('') + '</div>';
    modal.open('Conflitos preservados (' + lista.length + ')', corpo, '<button class="btn" onclick="modal.close()">Fechar</button>');
  },
  _limparVaziosEReabrir() {
    const n = cloudRel.limparConflitosSemDivergencia();
    toast(n ? '🧹 ' + n + ' conflito(s) sem divergência resolvidos pela versão da nuvem — a confirmação sobe aos poucos' : 'Nada a limpar.', n ? 'success' : 'info');
    try { modal.close(); } catch (e) {}
    try { cloudRel.abrirConflitosPendentes(); } catch (e) {}
  },
  _abrirConflito(clientId, perguntar = false) {
    const achado = cloudRel._conflitosLer().find(x => x.clientId === clientId && x.status === 'pending');
    if (!achado) { cloudRel.abrirConflitosPendentes(); return; }
    const e = perguntar ? Object.assign({}, achado, { _perguntar: true }) : achado;
    if ((e.operation === 'delete' || e.operation === 'draft_delete') && !e._perguntar) {
      /* a regra da última modificação decide primeiro; só sobra pergunta
         quando a exclusão daqui é a mais nova */
      const contexto = cloudRel._capturarContexto();
      Promise.resolve(contexto ? cloudRel._decidirPelaUltima(e, contexto) : false).then(ok => {
        if (ok) {
          try { modal.close(); } catch (er) {}
          try { toast('✅ Mantida a versão da nuvem — é a modificação mais recente', 'success'); } catch (er) {}
          try { cloudRel.enviarDecisoes(); } catch (er) {}
        } else cloudRel._abrirConflito(e.clientId, true);
      }).catch(() => cloudRel._abrirConflito(clientId, true));
      return;
    }
    if (e.operation === 'delete' || e.operation === 'draft_delete') {
      const permanente = e.operation === 'delete' && e.canonical && e.canonical._finalizado;
      /* o que é, de quem, e duas saídas que não se confundem */
      const c = e.canonical || {};
      const quem = utils.escapeHTML(String(c.nome || c.paciente_nome || (c.paciente && c.paciente.nome) || c.label || e.legacyId || 'item'));
      modal.open('⚠️ Excluir ou manter?',
        '<p><b>' + quem + '</b> · ' + utils.escapeHTML(String(e.mod || '')) + '</p><p>' + (permanente
          ? 'Este documento foi finalizado e é permanente: não pode ser excluído. Correções são feitas por adendo.'
          : 'Este aparelho pediu para excluir este item depois da última mudança feita nele na nuvem. Excluir não tem volta — confirme:') + '</p>',
        (permanente ? '' : '<button class="btn btn-danger" onclick="cloudRel._conflitoConfirmarExclusao(' + utils.jsArg(e.clientId) + ')">🗑️ Excluir mesmo assim</button>') +
        '<button class="btn" onclick="cloudRel._conflitoCancelarExclusao(' + utils.jsArg(e.clientId) + ')">✅ Manter (não excluir)</button>' +
        '<button class="btn btn-ghost" onclick="modal.close()">Decidir depois</button>');
      return;
    }
    if (e.tabela === 'drafts') {
      if (e.metadata && String(e.metadata.draftModule || '').startsWith('live:')) {
        cloudRel._abrirConflitoEdicaoViva(e); return;
      }
      modal.open('📝 Conflito de rascunho preservado',
        '<p>As duas versões foram mantidas em abas separadas; nenhuma digitação foi descartada.</p>',
        '<button class="btn btn-primary" onclick="cloudRel.resolverConflito(' + utils.jsArg(e.clientId) + ',\'merged\');modal.close()">Entendi</button>');
      return;
    }
    modal.close();
    if (e.mod === 'pacientes') pacientes._resolverConflito(e.proposed, e.canonical, e.metadata.cloudUpdatedAt, e.clientId, { interativo: true });
    else if (e.mod === 'agenda') agenda._resolverConflito(e.proposed, e.canonical, e.metadata.cloudUpdatedAt, e.clientId, { interativo: true });
    else cloudRel._resolverConflitoRegistro(e.mod, e.proposed, e.canonical, e.metadata.cloudUpdatedAt, e.clientId, { interativo: true });
  },
  _abrirConflitoEdicaoViva(entry) {
    const contexto = contextoAba.capturar();
    if (!contextoAba.corresponde(contexto) || entry.organizationId !== contexto.organizationId) return;
    modal.open('⚠️ Duas edições do formulário preservadas',
      '<div id="live-draft-conflict-review"></div>', '');
    const corpo = document.getElementById('live-draft-conflict-review');
    if (!corpo) return;
    const texto = document.createElement('p');
    texto.textContent = 'Escolha a versão de recuperação. A digitação posterior continua protegida, e a decisão só termina após confirmação da nuvem.';
    corpo.appendChild(texto);
    /* SÓ O QUE DIFERE, EM PORTUGUÊS. Mostrar as duas versões como JSON cru
       obrigava a caçar, entre dezenas de linhas técnicas, os dois ou três
       campos que mudaram. A tabela mostra só esses, com o nome do campo. */
    const a = (entry.proposed && entry.proposed.dados) || {}, b = (entry.canonical && entry.canonical.dados) || {};
    const vazio = v => v == null || v === '' || (Array.isArray(v) && !v.length);
    const txt = v => vazio(v) ? '—' : (typeof v === 'object' ? JSON.stringify(v) : String(v));
    const chaves = Array.from(new Set(Object.keys(a).concat(Object.keys(b))))
      .filter(k => k[0] !== '_' && k !== 'id' && txt(a[k]) !== txt(b[k]));
    const rotulo = k => { try { return adendos._rotuloCampo(k); } catch (e) { return k; } };
    if (!chaves.length) {
      const p = document.createElement('p'); p.textContent = 'As duas versões têm o mesmo conteúdo — pode escolher qualquer uma.'; corpo.appendChild(p);
    } else {
      const tab = document.createElement('table'); tab.className = 'dash-detail-table'; tab.style.margin = '6px 0 12px';
      const cab = document.createElement('tr');
      ['Campo', 'Sua edição', 'Versão da nuvem'].forEach(t => { const th = document.createElement('th'); th.textContent = t; cab.appendChild(th); });
      tab.appendChild(cab);
      chaves.forEach(k => {
        const tr = document.createElement('tr');
        [rotulo(k), txt(a[k]), txt(b[k])].forEach((t, i) => {
          const td = document.createElement('td'); td.textContent = t;
          if (i === 0) td.style.fontWeight = '600';
          tr.appendChild(td);
        });
        tab.appendChild(tr);
      });
      corpo.appendChild(tab);
    }
    for (const [escolha, titulo] of [['local', 'Preservar minha edição na nuvem'], ['remote', 'Usar a versão da nuvem']]) {
      const btn = document.createElement('button'); btn.type = 'button'; btn.className = 'btn'; btn.textContent = titulo;
      btn.addEventListener('click', async () => {
        if (!contextoAba.corresponde(contexto)) return;
        btn.disabled = true;
        try {
          const ok = await cloudRel._resolverConflitoEdicaoViva(entry.clientId, escolha, contexto);
          if (ok && contextoAba.corresponde(contexto)) { modal.close(); toast('✅ Conflito resolvido', 'success'); }
          else if (contextoAba.corresponde(contexto)) {
            toast('Não resolvido: ' + (cloudRel._motivoResolucao || 'a nuvem não confirmou') + '. As duas versões continuam guardadas.', 'warn');
          }
        } catch (e) {
          if (contextoAba.corresponde(contexto)) {
            toast('A nuvem não confirmou a escolha; as versões continuam preservadas.', 'warn');
          }
        } finally { if (contextoAba.corresponde(contexto)) btn.disabled = false; }
      });
      corpo.appendChild(btn);
    }
    /* saída que nunca falha: o aviso some, as duas versões ficam guardadas */
    const sair = document.createElement('button'); sair.type = 'button'; sair.className = 'btn';
    sair.textContent = 'Fechar este aviso (as duas versões ficam guardadas)';
    sair.addEventListener('click', () => {
      if (!contextoAba.corresponde(contexto)) return;
      cloudRel.resolverConflito(entry.clientId, 'merged', { arquivado: true });
      modal.close(); toast('Aviso fechado — as duas versões continuam guardadas na nuvem.');
    });
    corpo.appendChild(sair);
  },
  /* O BOTÃO TEM DE FAZER ALGUMA COISA — OU DIZER POR QUE NÃO.
     Esta resolução desistia em silêncio em vários pontos: conflito trazido da
     nuvem sem o número de versão, versão que mudou de novo no meio da escolha.
     Na tela, era um botão morto. Agora a versão que falta é lida da nuvem, a
     escolha "minha edição" grava por cima com a versão atual (é o que foi
     escolhido), e toda desistência devolve o motivo para a janela mostrar. */
  _motivoResolucao: '',
  async _resolverConflitoEdicaoViva(clientId, escolha, contextoEsperado) {
    cloudRel._motivoResolucao = '';
    const falha = (m) => { cloudRel._motivoResolucao = m; return false; };
    const contexto = contextoEsperado || cloudRel._capturarContexto();
    const entry = cloudRel._conflitosLer().find(x => x.clientId === clientId && x.status === 'pending');
    if (!entry) return falha('este conflito já foi resolvido');
    if (!contexto || !cloudRel._contextoValido(contexto, entry.organizationId)) return falha('a clínica ou o usuário mudou nesta aba');
    if (entry.ownerId && entry.ownerId !== contexto.userId) return falha('este rascunho é de outro usuário');
    if (!entry.metadata || entry.metadata.draftModule !== 'live:' + entry.mod) return falha('conflito sem o módulo do rascunho');
    if (escolha !== 'local' && escolha !== 'remote') return falha('escolha inválida');
    if (!Number.isInteger(Number(entry.serverVersion)) || Number(entry.serverVersion) < 1) {
      try {
        const atual = await rascunhosSync._lerAtual(entry.metadata.draftModule, entry.legacyId,
          contexto.organizationId, contexto.userId, contexto);
        if (atual && Number(atual.version) >= 1) entry.serverVersion = Number(atual.version);
      } catch (e) {}
      if (!Number.isInteger(Number(entry.serverVersion)) || Number(entry.serverVersion) < 1) {
        return falha('não consegui ler a versão da nuvem — confira a internet e tente de novo');
      }
    }
    let escolhida;
    if (escolha === 'local') {
      let payload = Object.assign({}, cloudRel._clone(entry.proposed), {
        id: entry.legacyId, _draftVersion: Number(entry.serverVersion), _draftOrg: contexto.organizationId
      });
      let res = await rascunhosSync.gravarUnico(entry.metadata.draftModule, payload, contexto);
      if (!cloudRel._contextoValido(contexto, entry.organizationId)) return falha('a clínica ou o usuário mudou nesta aba');
      /* a versão andou enquanto se escolhia: quem escolheu "minha edição"
         quer a sua por cima — uma nova tentativa com a versão atual */
      if (res && !res.remoteConfirmed && res.linha && Number(res.linha.version) >= 1) {
        payload = Object.assign({}, payload, { _draftVersion: Number(res.linha.version) });
        res = await rascunhosSync.gravarUnico(entry.metadata.draftModule, payload, contexto);
        if (!cloudRel._contextoValido(contexto, entry.organizationId)) return falha('a clínica ou o usuário mudou nesta aba');
      }
      if (!res || !res.remoteConfirmed) {
        if (res && res.indisponivel) return falha('sem conexão com a nuvem agora');
        if (res && res.linha) {
          const novo = cloudRel.registrarConflito(entry.mod, payload, rascunhosSync._daLinha(res.linha, contexto.organizationId),
            { tabela: 'drafts', legacyId: entry.legacyId, draftModule: entry.metadata.draftModule,
              operation: 'draft_upsert', motivo: 'rascunho_mudou_durante_resolucao' });
          try { realtime._avisarConflito(entry.mod, novo, contexto); } catch (e) {}
        }
        return falha('a nuvem mudou de novo durante a escolha');
      }
      escolhida = rascunhosSync._daLinha(res.linha, contexto.organizationId);
    } else {
      const linha = await rascunhosSync._lerAtual(entry.metadata.draftModule, entry.legacyId,
        contexto.organizationId, contexto.userId, contexto);
      if (!cloudRel._contextoValido(contexto, entry.organizationId)) return falha('a clínica ou o usuário mudou nesta aba');
      if (!linha) {
        /* a versão da nuvem já não existe (rascunho fechado): ficar com a
           nuvem é não ter nada a aplicar — só registrar a decisão */
        return cloudRel.resolverConflito(clientId, 'remote', { semVersaoNaNuvem: true });
      }
      escolhida = rascunhosSync._daLinha(linha, contexto.organizationId);
    }
    const adotada = await edicaoViva.adotarVersaoConflito(entry.mod, escolhida, contexto, { proposto: entry.proposed });
    if (!cloudRel._contextoValido(contexto, entry.organizationId)) return falha('a clínica ou o usuário mudou nesta aba');
    if (!adotada || !adotada.ok) {
      /* fora do formulário: a escolha vale na nuvem e o registro da decisão basta */
      return cloudRel.resolverConflito(clientId, escolha, { version: escolhida._draftVersion });
    }
    if (!adotada.laterEditingPreserved) {
      await edicaoViva.aguardarPersistencia(entry.mod);
      if (!cloudRel._contextoValido(contexto, entry.organizationId)) return false;
    }
    return cloudRel.resolverConflito(clientId, escolha, { version: escolhida._draftVersion,
      preservedLaterEditing: !!adotada.laterEditingPreserved });
  },
  async _conflitoConfirmarExclusao(clientId) {
    const e = cloudRel._conflitosLer().find(x => x.clientId === clientId);
    if (!e) return;
    const contexto = cloudRel._capturarContexto();
    if (!contexto || (e.organizationId && e.organizationId !== contexto.organizationId)) {
      toast('A clínica mudou. Reabra o conflito na clínica correta.', 'warn'); return;
    }
    modal.close();
    if (e.tabela === 'drafts') {
      const ok = await rascunhosSync.apagar(e.mod, e.legacyId, e.serverVersion,
        { naoRegistrar: true, contexto, organizationId: e.organizationId });
      if (!cloudRel._contextoValido(contexto, contexto.organizationId)) return;
      if (ok) { cloudRel.resolverConflito(clientId, 'local'); toast('Rascunho excluído da nuvem'); }
      else toast('A exclusão mudou novamente; o conflito continua preservado.', 'warn');
      return;
    }
    const r = await cloudRel.apagarNaClinica(e.tabela, e.legacyId, {
      baseVersion: e.serverVersion, organizationId: e.organizationId, mod: e.mod,
      parentConflictClientId: clientId
    });
    if (r && r.ok) { cloudRel.resolverConflito(clientId, 'local'); toast('Exclusão confirmada na nuvem'); }
    else if (r && r.conflict && r.conflictClientId && r.conflictClientId !== clientId) {
      cloudRel.resolverConflito(clientId, 'local', { novoConflito: r.conflictClientId });
      toast('O registro mudou novamente; um novo conflito foi preservado.', 'warn');
    } else toast('O registro mudou novamente; o conflito continua preservado.', 'warn');
  },
  _conflitoCancelarExclusao(clientId) {
    const e = cloudRel._conflitosLer().find(x => x.clientId === clientId);
    if (!e) return;
    modal.close();
    if (e.tabela !== 'drafts' && e.canonical && e.mod) {
      const lista = store.list(e.mod); const i = lista.findIndex(x => x && x._id === e.canonical._id);
      if (i >= 0) lista[i] = e.canonical; else lista.unshift(e.canonical);
      store.setList(e.mod, lista);
    }
    cloudRel.resolverConflito(clientId, 'remote');
    toast('Versão da nuvem mantida');
  },

  /* Espelho chamado pelo store.save (best-effort, em segundo plano) */
  /* ==========================================================================
     FILA DURÁVEL DO CANAL RELACIONAL

     Havia dois caminhos para a nuvem e só um era confiável. O `cloud` (backup
     pessoal, tabela `documentos`) sempre teve fila com dedup e retentativa. O
     `cloudRel` — que é o canal que COMPARTILHA entre os aparelhos da clínica —
     disparava e esquecia:

         cloudRel.enviarRegistro(mod, item).then(...).catch(() => {});

     Sem org, sem rede, com token vencido ou com o RLS recusando, a promessa
     morria no catch vazio. O registro ficava no aparelho sem `_relUpdatedAt` e
     ninguém sabia. Era assim que um pré-lançamento "enviado" nunca chegava ao
     médico: o canal confiável era o que não compartilha.

     A fila guarda o ID, não o registro. Na hora de drenar, relê do `store` —
     assim o que sobe é sempre a versão mais nova, e a fila cabe em poucos KB
     mesmo com centenas de itens pendentes.
  ========================================================================== */
  FILA_KEY: 'medsys.v7.rel.fila',
  MAX_FILA: 2000,

  _donoFila() { try { return contextoAba.donoFila(); } catch (e) { return null; } },
  _mesmoDonoFila(item, dono) {
    return !!item && !!dono && item.organizationId === dono.organizationId &&
      item.userId === dono.userId && item.deviceId === dono.deviceId;
  },
  _filaTodas(chave) {
    try {
      const q = JSON.parse(localStorage.getItem(chave) || '[]');
      return Array.isArray(q) ? q : [];
    } catch (e) { return []; }
  },
  _recusarAtualizacaoFila(chave, motivo, contexto) {
    if (contexto && !contextoAba.corresponde(contexto)) return false;
    cloudRel._ultimoMotivo = motivo;
    cloudRel._ultimoErroFila = { chave, motivo, timestamp: Date.now() };
    if (contexto && contextoAba.corresponde(contexto)) {
      const mensagem = motivo === 'fila_legada_cheia'
        ? 'A fila antiga atingiu o limite. A nova pendência não foi protegida; as anteriores foram mantidas. Aguarde a sincronização antes de continuar.'
        : motivo === 'fila_legada_invalida'
          ? 'A fila antiga não pôde ser validada. Nenhuma pendência foi descartada; peça suporte antes de continuar.'
          : 'Não foi possível atualizar a fila antiga neste aparelho. A nova pendência não foi protegida; as anteriores continuam preservadas.';
      try { toast(mensagem, 'error'); } catch (e) {}
      try { syncStatus.cloudState('error'); syncStatus.refresh(); } catch (e) {}
    }
    return false;
  },
  _filaMesclarDono(chave, q, ordemInicio) {
    const dono = cloudRel._donoFila();
    if (!dono) { cloudRel._ultimoMotivo = 'contexto não confirmado'; return false; }
    const contexto = (() => { try { return contextoAba.capturar(); } catch (e) { return null; } })();
    let anteriores;
    try {
      anteriores = JSON.parse(localStorage.getItem(chave) || '[]');
      if (!Array.isArray(anteriores) || !Array.isArray(q)) throw new Error('formato inválido');
    } catch (e) { return cloudRel._recusarAtualizacaoFila(chave, 'fila_legada_invalida', contexto); }
    const outras = anteriores.filter(x => !cloudRel._mesmoDonoFila(x, dono));
    const antigas = anteriores.filter(x => cloudRel._mesmoDonoFila(x, dono));
    const identidade = x => {
      const modulo = chave === cloudRel.FILA_DEL_KEY ? x && x.tabela : x && x.mod;
      return modulo && x.id ? JSON.stringify([String(modulo), String(x.id)]) : null;
    };
    if (q.some(x => !identidade(x))) return cloudRel._recusarAtualizacaoFila(chave, 'fila_legada_invalida', contexto);
    const proprias = q.map(x => Object.assign({}, x, {
      organizationId: dono.organizationId, userId: dono.userId,
      deviceId: dono.deviceId, tabId: x.tabId || dono.tabId
    }));
    const chavesAntigas = new Set(antigas.map(identidade));
    const chavesNovas = new Set(proprias.map(identidade));
    const adicionou = Array.from(chavesNovas).some(id => !chavesAntigas.has(id));
    /* Nunca corte a fila. Legado acima do teto pode ser atualizado/drenado;
       uma nova identidade só entra se o conjunto final couber no limite. */
    if (adicionou && chavesNovas.size > cloudRel.MAX_FILA) {
      return cloudRel._recusarAtualizacaoFila(chave, 'fila_legada_cheia', contexto);
    }
    if (contexto && !contextoAba.corresponde(contexto)) return false;
    try {
      localStorage.setItem(chave, JSON.stringify(outras.concat(proprias)));
      cloudRel._ultimoErroFila = null;
      return true;
    } catch (e) { return cloudRel._recusarAtualizacaoFila(chave, 'fila_legada_armazenamento', contexto); }
  },
  _filaLer() {
    const dono = cloudRel._donoFila();
    if (!dono) return [];
    return cloudRel._filaTodas(cloudRel.FILA_KEY).filter(x => cloudRel._mesmoDonoFila(x, dono));
  },
  _filaGravar(q) {
    return cloudRel._filaMesclarDono(cloudRel.FILA_KEY, q, false);
  },
  filaBloqueadas() {
    const dono = cloudRel._donoFila();
    return cloudRel._filaTodas(cloudRel.FILA_KEY).filter(x => !cloudRel._mesmoDonoFila(x, dono)).length;
  },
  filaPendentes() { return cloudRel._filaLer().length; },

  /* Uma entrada por documento: o que importa é que ELE suba, não quantas vezes
     foi editado enquanto estava offline. */
  _filaPor(mod, id, motivo) {
    if (!mod || !id) return false;
    const dono = cloudRel._donoFila();
    if (!dono) { cloudRel._ultimoMotivo = 'contexto não confirmado'; return false; }
    const q = cloudRel._filaLer().filter(x => !(x.mod === mod && x.id === id));
    const antes = cloudRel._filaLer().find(x => x.mod === mod && x.id === id);
    q.push({ mod: mod, id: id, ts: Date.now(),
             tentativas: ((antes && antes.tentativas) || 0) + 1, motivo: motivo || '',
             organizationId: dono.organizationId, userId: dono.userId,
             deviceId: dono.deviceId, tabId: dono.tabId });
    const persistiu = cloudRel._filaGravar(q);
    if (!persistiu) return false;
    /* O motivo vale desde a PRIMEIRA falha, não só depois de drenar: é ele que
       transforma "1 registro aguardando envio" em "1 registro aguardando envio
       · org" — a diferença entre um número e uma explicação. */
    if (motivo) cloudRel._ultimoMotivo = motivo;
    try { ui.repintarNuvemAtual(); } catch (e) {}
    try { syncStatus.refresh(); } catch (e) {}
    return true;
  },
  _filaTirar(mod, id) {
    const persistiu = cloudRel._filaGravar(cloudRel._filaLer().filter(x => !(x.mod === mod && x.id === id)));
    try { syncStatus.refresh(); } catch (e) {}
    try { ui.repintarNuvemAtual(); } catch (e) {}
    return persistiu;
  },

  /* Drena a fila. Só uma execução por vez; falha mantém na fila e conta a
     tentativa, com o motivo, para a tela poder dizer por que parou. */
  async drenarFila(opts = {}) {
    if (cloudRel._drenando) return null;
    const contexto = cloudRel._capturarContexto();
    if (!contexto) return null;
    const q = cloudRel._filaLer();
    if (!q.length) return { enviados: 0, restantes: 0 };
    cloudRel._drenando = true;
    let enviados = 0, ultimoMotivo = '';
    try {
      if (!(await cloud._garantirToken())) { cloudRel._ultimoMotivo = 'token'; return null; }
      const limite = opts.limite || 40;
      for (const it of q.slice(0, limite)) {
        if (!cloudRel._contextoValido(contexto, contexto.organizationId)) break;
        if (cloudRel._envioAtivo(it.mod, it.id)) continue;
        let rec = null;
        try { rec = store.getById(it.mod, it.id); } catch (e) {}
        /* Sumiu do aparelho (apagado, arquivado): não há o que subir. */
        if (!rec) { cloudRel._filaTirar(it.mod, it.id); continue; }
        let r = null;
        /* A agenda tem envio próprio: além do `data`, ela grava as colunas
           scheduled_at e status, que são o que ordena e filtra a lista do
           lado do servidor. Usar enviarRegistro aqui as deixaria em branco. */
        try {
          r = it.mod === 'agenda'
            ? await cloudRel.enviarAgenda(rec)
            : it.mod === 'pacientes'
              ? await cloudRel.enviarPaciente(rec)
              : await cloudRel.enviarRegistro(it.mod, rec);
        } catch (e) { r = null; }
        if (!cloudRel._contextoValido(contexto, contexto.organizationId)) break;
        if (r && r.ok) {
          cloudRel._filaTirar(it.mod, it.id);
          enviados++;
        } else if (r && r.conflict) {
          /* Conflito não é falha de entrega: sai da fila e vira decisão de
             quem está na frente do aparelho. */
          cloudRel._filaTirar(it.mod, it.id);
          try {
            if (it.mod === 'agenda') agenda._resolverConflito(rec, r.cloud, r.cloudUpdatedAt);
            else if (it.mod === 'pacientes') pacientes._resolverConflito(rec, r.cloud, r.cloudUpdatedAt);
            else cloudRel._resolverConflitoRegistro(it.mod, rec, r.cloud, r.cloudUpdatedAt);
          } catch (e) {}
        } else {
          ultimoMotivo = (r && r.motivo) || 'rede';
          cloudRel._filaPor(it.mod, it.id, ultimoMotivo);
        }
      }
    } finally {
      cloudRel._drenando = false;
      if (ultimoMotivo) cloudRel._ultimoMotivo = ultimoMotivo;
      else if (enviados) cloudRel._ultimoMotivo = '';
    }
    return { enviados: enviados, restantes: cloudRel.filaPendentes() };
  },

  /* ---- APAGAR NA CLÍNICA ----
     Excluir era um ato só local: `store.delete` e pronto. O registro
     continuava na clínica, e o próximo aparelho a sincronizar o trazia de
     volta — um compromisso cancelado reaparecendo na agenda do outro. O
     banco já tem `deleted_at` e todas as leituras filtram por ele; faltava
     alguém escrever.

     A exclusão não cabe na fila normal: ela relê o registro do aparelho para
     subir a versão mais nova, e um registro apagado não está mais lá. Por
     isso uma fila própria, que guarda só a chave. */
  FILA_DEL_KEY: 'medsys.v7.rel.fila_del',
  _filaDelLer() {
    const dono = cloudRel._donoFila();
    if (!dono) return [];
    return cloudRel._filaTodas(cloudRel.FILA_DEL_KEY).filter(x => cloudRel._mesmoDonoFila(x, dono));
  },
  _filaDelGravar(q) { return cloudRel._filaMesclarDono(cloudRel.FILA_DEL_KEY, q, true); },
  _filaDelPor(tabela, id, ctx = {}) {
    if (!tabela || !id) return false;
    const dono = cloudRel._donoFila();
    if (!dono) { cloudRel._ultimoMotivo = 'contexto não confirmado'; return false; }
    const orgPedido = ctx.organizationId || ctx._relOrg || null;
    if (orgPedido && orgPedido !== dono.organizationId) { cloudRel._ultimoMotivo = 'outra_clinica'; return false; }
    const anterior = cloudRel._filaDelLer().find(x => x.tabela === tabela && x.id === id);
    const q = cloudRel._filaDelLer().filter(x => !(x.tabela === tabela && x.id === id));
    q.push({
      tabela, id,
      baseVersion: cloudRel._versao({ _relVersion: ctx.baseVersion || ctx._relVersion }) ||
        (anterior && anterior.baseVersion) || null,
      organizationId: dono.organizationId,
      userId: dono.userId,
      deviceId: dono.deviceId,
      tabId: dono.tabId,
      mod: ctx.mod || (anterior && anterior.mod) || null,
      parentConflictClientId: ctx.parentConflictClientId || (anterior && anterior.parentConflictClientId) || null,
      tentativas: ((anterior && anterior.tentativas) || 0) + 1,
      em: new Date().toISOString()
    });
    return cloudRel._filaDelGravar(q);
  },
  _filaDelTirar(tabela, id) {
    return cloudRel._filaDelGravar(cloudRel._filaDelLer().filter(x => !(x.tabela === tabela && x.id === id)));
  },
  _selectConflito(mod) {
    if (mod === 'pacientes') return cloudRel._SELECT;
    if (mod === 'agenda') return cloudRel._AG_SELECT;
    if (cloudRel.MODOS[mod]) return cloudRel._regSelect(cloudRel.MODOS[mod].tabela);
    return 'id,organization_id,legacy_id,data,version,updated_by,updated_at,deleted_at,last_operation_id,last_operation_checksum';
  },
  _itemDaLinha(mod, row, org) {
    if (!row) return null;
    if (mod === 'pacientes') return cloudRel._rowParaItem(row, org);
    if (mod === 'agenda') return cloudRel._rowParaAgenda(row, org);
    if (cloudRel.MODOS[mod]) return cloudRel._rowParaRegistro(row, org);
    return row;
  },
  async apagarNaClinica(tabela, legacyId, ctx = {}) {
    if (!tabela || !legacyId) return { ok: false, motivo: 'chave' };
    const contexto = cloudRel._capturarContexto();
    const filaLegada = () => { if (!ctx.semFilaLegada) cloudRel._filaDelPor(tabela, legacyId, ctx); };
    if (!contexto) { filaLegada(); return { ok: false, motivo: 'offline' }; }
    const org = contexto.organizationId;
    /* Toda retentativa conserva o destino capturado. Se a aba trocar enquanto
       a requisição está em voo, `_filaDelPor` recusa gravá-la na nova clínica. */
    const filaCtx = Object.assign({}, ctx, {
      organizationId: ctx.organizationId || ctx._relOrg || org
    });
    if (!cloudRel.disponivel()) { if (!ctx.semFilaLegada) cloudRel._filaDelPor(tabela, legacyId, filaCtx); return { ok: false, motivo: 'offline' }; }
    if (!(await cloud._garantirToken())) { if (!ctx.semFilaLegada) cloudRel._filaDelPor(tabela, legacyId, filaCtx); return { ok: false, motivo: 'token' }; }
    if (!cloudRel._contextoValido(contexto, org)) return { ok: false, motivo: 'contexto_trocado' };
    if ((ctx.organizationId || ctx._relOrg) && (ctx.organizationId || ctx._relOrg) !== org) {
      filaLegada();
      return { ok: false, motivo: 'outra_clinica' };
    }
    const baseVersion = cloudRel._versao({ _relVersion: ctx.baseVersion || ctx._relVersion });
    const sel = cloudRel._selectConflito(ctx.mod);
    const recibo = cloudRel._normalizarOperacao(ctx.operation);
    const jaConfirmada = atual => !!(atual && atual.deleted_at && cloudRel._mesmoRecibo(atual, recibo));
    const conflitoDe = (atual, motivo) => {
      const canonical = cloudRel._itemDaLinha(ctx.mod, atual, org) || atual;
      let salvo = null;
      if (!ctx.naoRegistrar) {
        const modConflito = ctx.mod || (tabela === 'patients' ? 'pacientes' : tabela === 'appointments' ? 'agenda' :
          Object.keys(cloudRel.MODOS).find(m => cloudRel.MODOS[m].tabela === tabela));
        salvo = cloudRel.registrarConflito(modConflito, {
          _id: legacyId, _deleteRequested: true, _relVersion: baseVersion, _relOrg: org
        }, canonical, {
          tabela, legacyId, organizationId: org, operation: 'delete',
          baseVersion, serverVersion: atual && atual.version, motivo
        });
        /* O pedido sai da fila de transporte e passa para a fila de decisão.
           Repeti-lo a cada minuto só recriaria o mesmo conflito. */
        cloudRel._filaDelTirar(tabela, legacyId);
      }
      return { ok: false, conflict: true, cloud: canonical,
        cloudVersion: atual && Number(atual.version),
        conflictClientId: salvo && salvo.clientId, motivo };
    };
    try {
      const c = cloud.config();
      /* Sem versão-base não há autorização para apagar uma linha já existente:
         ela pode ter sido criada/alterada noutro aparelho. Ausência remota,
         porém, significa que o delete local já convergiu. */
      if (!baseVersion) {
        const atualSemBase = await cloudRel._lerAtualTab(tabela, org, legacyId, sel);
        if (!cloudRel._contextoValido(contexto, org)) return { ok: false, motivo: 'contexto_trocado' };
        if (!atualSemBase) { cloudRel._filaDelTirar(tabela, legacyId); return { ok: true, ausente: true }; }
        if (jaConfirmada(atualSemBase)) {
          cloudRel._filaDelTirar(tabela, legacyId);
          return { ok: true, row: atualSemBase, replayed: true };
        }
        return conflitoDe(atualSemBase, 'versao_base_ausente');
      }
      const corpo = { deleted_at: new Date().toISOString() };
      if (recibo) {
        corpo.last_operation_id = recibo.id;
        corpo.last_operation_checksum = recibo.checksum;
      }
      const r = await fetch(c.url + '/rest/v1/' + tabela + '?organization_id=eq.' + org +
        '&legacy_id=eq.' + encodeURIComponent(legacyId) + '&version=eq.' + baseVersion + '&select=' + sel,
        { method: 'PATCH',
          headers: Object.assign({}, cloud._headers(true), { 'Content-Type': 'application/json', 'Prefer': 'return=representation' }),
          body: JSON.stringify(corpo) });
      if (!r.ok) {
        /* Imutabilidade e outra rejeição concorrente não melhoram com retry
           cego. Se a linha ainda existe, preserva-se como conflito. */
        if ([400, 409, 412].includes(r.status)) {
          const rejeitado = await cloudRel._lerAtualTab(tabela, org, legacyId, sel);
          if (!cloudRel._contextoValido(contexto, org)) return { ok: false, motivo: 'contexto_trocado' };
          if (jaConfirmada(rejeitado)) {
            cloudRel._filaDelTirar(tabela, legacyId);
            return { ok: true, row: rejeitado, replayed: true };
          }
          if (rejeitado) return conflitoDe(rejeitado,
            rejeitado.finalized_at ? 'registro_finalizado' : 'exclusao_rejeitada');
        }
        if (!ctx.semFilaLegada) cloudRel._filaDelPor(tabela, legacyId, filaCtx);
        return { ok: false, motivo: 'http ' + r.status };
      }
      const rows = await cloudRel._linhasValidas(r);
      if (!cloudRel._contextoValido(contexto, org)) return { ok: false, motivo: 'contexto_trocado', remotoConfirmado: !!(rows && rows[0]) };
      if (rows && rows[0]) { cloudRel._filaDelTirar(tabela, legacyId); return { ok: true, row: rows[0] }; }
      const atual = await cloudRel._lerAtualTab(tabela, org, legacyId, sel);
      if (!cloudRel._contextoValido(contexto, org)) return { ok: false, motivo: 'contexto_trocado' };
      if (!atual) { cloudRel._filaDelTirar(tabela, legacyId); return { ok: true, ausente: true }; }
      if (jaConfirmada(atual)) {
        cloudRel._filaDelTirar(tabela, legacyId);
        return { ok: true, row: atual, replayed: true };
      }
      return conflitoDe(atual, 'versao_divergente');
    } catch (e) {
      if (!ctx.semFilaLegada) cloudRel._filaDelPor(tabela, legacyId, filaCtx);
      return cloudRel._falhaTipada(e);
    }
  },
  async restaurarNaClinica(tabela, legacyId, item, ctx = {}) {
    if (!tabela || !legacyId || !item) return { ok: false, motivo: 'chave' };
    const contexto = cloudRel._capturarContexto();
    if (!contexto) return { ok: false, motivo: 'offline' };
    const org = contexto.organizationId;
    if ((ctx.organizationId || item._relOrg) && (ctx.organizationId || item._relOrg) !== org) {
      return { ok: false, motivo: 'outra_clinica' };
    }
    if (!cloudRel.disponivel()) return { ok: false, motivo: 'offline' };
    if (!(await cloud._garantirToken())) return { ok: false, motivo: 'token' };
    if (!cloudRel._contextoValido(contexto, org)) return { ok: false, motivo: 'contexto_trocado' };
    const mod = ctx.mod || (tabela === 'patients' ? 'pacientes' : tabela === 'appointments' ? 'agenda' :
      Object.keys(cloudRel.MODOS).find(m => cloudRel.MODOS[m].tabela === tabela));
    if (!mod || !cloudRel.suportaModulo(mod)) return { ok: false, motivo: 'mod' };
    const sel = cloudRel._selectConflito(mod);
    const recibo = cloudRel._normalizarOperacao(ctx.operation);
    const baseVersion = cloudRel._versao({ _relVersion: ctx.baseVersion || item._relVersion });
    const conflitoDe = (atual, motivo) => {
      const canonical = cloudRel._itemDaLinha(mod, atual, org) || atual;
      const salvo = cloudRel.registrarConflito(mod,
        Object.assign({}, item, { _restoreRequested: true, _relVersion: baseVersion, _relOrg: org }),
        canonical, {
          tabela, legacyId, organizationId: org, operation: 'restore',
          baseVersion, serverVersion: atual && atual.version, motivo
        });
      return { ok: false, conflict: true, cloud: canonical,
        cloudVersion: atual && Number(atual.version),
        conflictClientId: salvo && salvo.clientId, motivo };
    };
    try {
      const atual = await cloudRel._lerAtualTab(tabela, org, legacyId, sel);
      if (!cloudRel._contextoValido(contexto, org)) return { ok: false, motivo: 'contexto_trocado' };

      /* Um registro criado e apagado antes do primeiro recibo pode nunca ter
         existido remotamente. Nesse caso restaurar significa inserir o
         snapshot, ainda com CAS/idempotência do caminho normal. */
      if (!atual) {
        const novo = cloudRel._clone(item);
        delete novo._relVersion; delete novo._relUpdatedAt; delete novo._relUpdatedBy;
        novo._relOrg = org;
        const opts = { operation: ctx.operation };
        let criado;
        if (mod === 'pacientes') criado = await cloudRel.enviarPaciente(novo, opts);
        else if (mod === 'agenda') criado = await cloudRel.enviarAgenda(novo, opts);
        else criado = await cloudRel.enviarRegistro(mod, novo, opts);
        return criado;
      }
      if (!atual.deleted_at) {
        if (cloudRel._mesmoRecibo(atual, recibo)) return { ok: true, row: atual, replayed: true };
        return conflitoDe(atual, 'registro_ja_ativo');
      }
      if (!baseVersion) return conflitoDe(atual, 'versao_base_ausente');

      const corpo = { deleted_at: null };
      if (recibo) {
        corpo.last_operation_id = recibo.id;
        corpo.last_operation_checksum = recibo.checksum;
      }
      const c = cloud.config();
      const r = await fetch(c.url + '/rest/v1/' + tabela +
        '?organization_id=eq.' + encodeURIComponent(org) +
        '&legacy_id=eq.' + encodeURIComponent(legacyId) +
        '&version=eq.' + baseVersion + '&deleted_at=not.is.null&select=' + sel, {
        method: 'PATCH',
        headers: Object.assign({}, cloud._headers(true), {
          'Content-Type': 'application/json', 'Prefer': 'return=representation'
        }),
        body: JSON.stringify(corpo)
      });
      if (!r.ok) {
        if ([400, 409, 412].includes(r.status)) {
          const rejeitado = await cloudRel._lerAtualTab(tabela, org, legacyId, sel);
          if (!cloudRel._contextoValido(contexto, org)) return { ok: false, motivo: 'contexto_trocado' };
          if (rejeitado && !rejeitado.deleted_at && cloudRel._mesmoRecibo(rejeitado, recibo)) {
            return { ok: true, row: rejeitado, replayed: true };
          }
          if (rejeitado) return conflitoDe(rejeitado, 'restauracao_rejeitada');
        }
        return { ok: false, motivo: 'http ' + r.status };
      }
      const rows = await cloudRel._linhasValidas(r);
      if (!cloudRel._contextoValido(contexto, org)) {
        return { ok: false, motivo: 'contexto_trocado', remotoConfirmado: !!(rows && rows[0]) };
      }
      if (rows && rows[0]) {
        cloudRel._aplicarMetaLocal(mod, item, rows[0], org);
        return { ok: true, row: rows[0] };
      }
      const mudou = await cloudRel._lerAtualTab(tabela, org, legacyId, sel);
      if (!cloudRel._contextoValido(contexto, org)) return { ok: false, motivo: 'contexto_trocado' };
      if (mudou && !mudou.deleted_at && cloudRel._mesmoRecibo(mudou, recibo)) {
        cloudRel._aplicarMetaLocal(mod, item, mudou, org);
        return { ok: true, row: mudou, replayed: true };
      }
      return mudou ? conflitoDe(mudou, 'versao_divergente') : { ok: false, motivo: 'nao_encontrado_ou_sem_acesso' };
    } catch (e) { return cloudRel._falhaTipada(e); }
  },
  async drenarFilaDel() {
    const contexto = cloudRel._capturarContexto();
    if (!contexto) return null;
    const q = cloudRel._filaDelLer();
    if (!q.length) return { enviados: 0 };
    let n = 0;
    for (const it of q.slice(0, 40)) {
      if (!cloudRel._contextoValido(contexto, contexto.organizationId)) break;
      const r = await cloudRel.apagarNaClinica(it.tabela, it.id, it);
      if (!cloudRel._contextoValido(contexto, contexto.organizationId)) break;
      if (r && r.ok) {
        n++;
        if (it.parentConflictClientId) cloudRel.resolverConflito(it.parentConflictClientId, 'local', { filaOffline: true });
      } else if (r && r.conflict) {
        if (it.parentConflictClientId && r.conflictClientId && r.conflictClientId !== it.parentConflictClientId) {
          cloudRel.resolverConflito(it.parentConflictClientId, 'local', { novoConflito: r.conflictClientId });
        }
        cloudRel._ultimoMotivo = 'conflito de exclusão';
      }
    }
    return { enviados: n, restantes: cloudRel._filaDelLer().length };
  },

  /* Um mesmo formulário pode salvar por clique, autosave e mudança de estado
     quase ao mesmo tempo. Serializar por registro evita que o próprio aparelho
     crie dois INSERTs concorrentes e interprete o segundo como conflito. */
  _enviosAtivos: Object.create(null),
  _reenvios: Object.create(null),
  _chaveEnvio(mod, id) {
    const d = cloudRel._donoFila() || {};
    return [d.organizationId || '-', d.userId || '-', d.deviceId || '-', d.tabId || '-', mod || '', id || ''].join(':');
  },
  _envioAtivo(mod, id) { return cloudRel._enviosAtivos[cloudRel._chaveEnvio(mod, id)] || null; },
  _temPendente(mod, id) {
    const cifrada = (() => {
      try { return typeof persistenciaCloudFirst !== 'undefined' && persistenciaCloudFirst.temPendente(mod, id); }
      catch (e) { return false; }
    })();
    return !!cloudRel._envioAtivo(mod, id) || cifrada ||
      cloudRel._filaLer().some(x => x.mod === mod && x.id === id);
  },
  async esperarEnvio(mod, id) {
    const chave = cloudRel._chaveEnvio(mod, id);
    let ultimo = null;
    /* O finally pode iniciar uma rodada coalescida; acompanha até estabilizar. */
    while (cloudRel._enviosAtivos[chave]) {
      const atual = cloudRel._enviosAtivos[chave];
      try { ultimo = await atual; } catch (e) { ultimo = { ok: false, motivo: e.message || 'rede' }; }
      if (cloudRel._enviosAtivos[chave] === atual) break;
    }
    return ultimo;
  },

  /* Ponto único usado pelo store: qualquer módulo compartilhado entra na
     fila relacional quando a confirmação não chega. */
  mirror(mod, item) {
    if (!cloudRel.suportaModulo(mod) || !item || !item._id) return;
    const contexto = (() => { try { return contextoAba.capturar(); } catch (e) { return null; } })();
    if (!contexto || !contextoAba.operational()) return;
    const id = item._id;
    const chave = cloudRel._chaveEnvio(mod, id);
    if (cloudRel._enviosAtivos[chave]) {
      cloudRel._reenvios[chave] = true;
      return cloudRel._enviosAtivos[chave];
    }
    let envio;
    try {
      envio = persistenciaCloudFirst.salvar(mod, item);
      const acompanhado = Promise.resolve(envio).then(res => {
        if (!contextoAba.corresponde(contexto)) return { ok: false, motivo: 'contexto_trocado', remotoConfirmado: !!(res && res.ok) };
        const temReenvio = !!cloudRel._reenvios[chave];
        if (res && res.conflict) {
          if (!temReenvio && !res.conflictPreserved) {
            cloudRel._filaTirar(mod, id);
            const localAtual = store.getById(mod, id) || item;
            if (mod === 'pacientes') pacientes._resolverConflito(localAtual, res.cloud, res.cloudUpdatedAt);
            else if (mod === 'agenda') agenda._resolverConflito(localAtual, res.cloud, res.cloudUpdatedAt);
            else cloudRel._resolverConflitoRegistro(mod, localAtual, res.cloud, res.cloudUpdatedAt);
          }
        } else if (res && res.ok) {
          if (!temReenvio) cloudRel._filaTirar(mod, id); // limpa somente legado
        }
        return res;
      }).catch(e => {
        if (!contextoAba.corresponde(contexto)) return { ok: false, motivo: 'contexto_trocado' };
        try { syncStatus.cloudState('error'); } catch (er) {}
        return { ok: false, motivo: (e && e.message) || 'rede' };
      }).finally(() => {
        delete cloudRel._enviosAtivos[chave];
        const reenvio = !!cloudRel._reenvios[chave];
        delete cloudRel._reenvios[chave];
        if (reenvio && contextoAba.corresponde(contexto)) {
          const maisNovo = store.getById(mod, id);
          if (maisNovo) cloudRel.mirror(mod, maisNovo);
        }
      });
      cloudRel._enviosAtivos[chave] = acompanhado;
      return acompanhado;
    } catch (e) {
      try { syncStatus.cloudState('error'); } catch (er) {}
      return Promise.resolve({ ok: false, motivo: (e && e.message) || 'motor_indisponivel', durable: false });
    }
  },

  async remover(mod, item, opts = {}) {
    if (!cloudRel.suportaModulo(mod) || !item) return { ok: false, motivo: 'mod' };
    const tabela = cloudRel.tabelaDoModulo(mod);
    const legacy = cloudRel.chaveLegada(mod, item);
    if (!tabela || !legacy) return { ok: false, motivo: 'chave' };
    const donoInicial = cloudRel._donoFila();
    const orgInicial = item._relOrg || (donoInicial && donoInicial.organizationId) || null;
    const filaInicial = {
      baseVersion: cloudRel._versao(item), organizationId: orgInicial, mod
    };
    /* O pedido de exclusão nasce durável ANTES do primeiro await. Se a pessoa
       sair ou trocar de clínica enquanto o PATCH está em voo, a intenção não
       desaparece junto com a sessão; sucesso/conflicto é quem a retira. */
    cloudRel._filaDelPor(tabela, legacy, filaInicial);
    if (opts.somenteFila) {
      return { ok: false, motivo: 'fila' };
    }
    /* Salvar e apagar em seguida é comum na agenda. Aguarda o INSERT/PATCH já
       em voo para não concluir "ausente" e deixar aquela gravação ressuscitar
       o registro logo depois. */
    const envio = cloudRel._envioAtivo(mod, item._id);
    let confirmado = null;
    if (envio) confirmado = await cloudRel.esperarEnvio(mod, item._id);
    const row = confirmado && confirmado.row;
    const filaFinal = {
      baseVersion: cloudRel._versao(item) || (row && row.version),
      organizationId: orgInicial || (row && row.organization_id), mod
    };
    /* Se o save em voo acabou de devolver a versão inicial, atualiza a fila
       antes do PATCH. Sem isso uma queda neste ponto transformaria o delete
       válido em conflito por "versão-base ausente" na próxima abertura. */
    cloudRel._filaDelPor(tabela, legacy, filaFinal);
    return cloudRel.apagarNaClinica(tabela, legacy, filaFinal);
  },

  mirrorRegistro(mod, item) {
    return cloudRel.mirror(mod, item);
  },

  /* Metadados vêm do REGISTRO confirmado, nunca do formulário global que pode
     já estar exibindo outro paciente. INSERT-only e idempotente: uma resposta
     perdida não duplica nem altera a autoria do upload original. */
  async registrarAnexos(mod, item, opts = {}) {
    try {
      if (typeof prontuario === 'undefined' || !item) return false;
      const docs = prontuario._anexosDo(item).map(x => x.doc).filter(d => d && d.storage_path);
      if (!docs.length || !cloudRel.disponivel()) return false;
      const org = opts.organizationId || item._relOrg || await cloudRel._orgAsync();
      const ctx = opts.contexto || await prontuario._contextoUpload(org);
      if (!org || org !== ctx.organizationId || !prontuario._contextoAindaAtivo(ctx)) return false;
      /* Só o autor do caminho registra o metadado. Referências herdadas de
         outro usuário já foram registradas por quem fez o upload. */
      const proprios = docs.filter(d => prontuario._pathValido(d.storage_path, ctx, true));
      if (!proprios.length) return true;
      const patientId = opts.patientId !== undefined ? opts.patientId : await cloudRel._garantirPaciente(org, item);
      let encId = opts.encounterId !== undefined ? opts.encounterId : null;
      const cfg = cloudRel.MODOS[mod];
      if (opts.encounterId === undefined && cfg && cfg.enc) {
        try { encId = await cloudRel._garantirEncounter(org, patientId, item); } catch (e) {}
      }
      if (!prontuario._contextoAindaAtivo(ctx)) return false;
      const rows = proprios.map(d => ({
        organization_id: org, patient_id: patientId || null, encounter_id: encId || null,
        module: mod, storage_path: d.storage_path,
        filename: d.nome || null, mime_type: prontuario._mime(d),
        size: d.tamanho || null, hash: d.hash || null
      }));
      const r = await fetch(ctx.url + '/rest/v1/attachments?on_conflict=organization_id,storage_path', {
        method: 'POST',
        headers: Object.assign({}, prontuario._headersContexto(ctx), {
          'Prefer': 'resolution=ignore-duplicates,return=minimal'
        }),
        body: JSON.stringify(rows)
      });
      return !!(r.ok && prontuario._contextoAindaAtivo(ctx));
    } catch (e) { return false; }
  },

  /* Pull automático 1x/sessão por módulo, ao abrir */
  _puxados: {},
  async autoPullModulo(mod) {
    if (!cloudRel.MODOS[mod] || cloudRel._puxados[mod]) return;
    const contexto = cloudRel._capturarContexto(); if (!contexto) return;
    cloudRel._puxados[mod] = true;

    /* ETAPA 1 — o índice. Barato, e diz tudo o que existe lá. */
    const indiceCompleto = await cloudRel.puxarIndiceModulo(mod);
    if (!indiceCompleto || !cloudRel._contextoValido(contexto, contexto.organizationId)) {
      cloudRel._puxados[mod] = false; return;
    }
    /* A lista COMPLETA do que a nuvem devolve, guardada antes de qualquer
       filtro: é ela que diz o que continua visível para este usuário. Usar a
       lista filtrada aqui apagaria do aparelho tudo o que não foi baixado
       nesta passagem — ou seja, quase tudo. */
    const idsRemotos = new Set();
    indiceCompleto.forEach(r => (r._idsPossiveis || [r._idLocal]).forEach(id => { if (id) idsRemotos.add(id); }));
    /* O índice não lê `data`, e é de lá que sai o _id quando o registro tem um
       (`_rowParaRegistro` só cai no legacy_id se `data._id` não existir). No
       caminho normal os dois são o mesmo — `enviarRegistro` grava
       `legacy_id = item._id`. Mas se UMA linha vier sem legacy_id, o índice
       deixa de conseguir afirmar qual registro do aparelho ela representa.
       Nesse caso a limpeza de visibilidade não roda: convergir um pouco mais
       tarde custa nada, apagar um registro que existe na nuvem custa o
       registro. */
    const indicePodeIdentificarTudo = indiceCompleto.every(r => !!r.legacy_id);
    /* registros ARQUIVADOS neste aparelho não voltam pelo pull. Filtrar AQUI,
       e não depois, é o que evita baixar de novo o que seria descartado — era
       assim que os 80 arquivados desta conta vinham junto em toda passagem. */
    let indice = indiceCompleto;
    try {
      if (typeof arquivo !== 'undefined') indice = indice.filter(r => !arquivo.estaArquivado(mod, r._idLocal));
    } catch (e) {}

    /* ETAPA 2 — o conteúdo, só do que este aparelho ainda não tem nesta
       versão. `_relUpdatedAt` é o carimbo da versão que veio da nuvem: se ele
       bate com o de lá, a cópia daqui É aquela versão e não há o que baixar.
       Editar o registro aqui mexe em `_updatedAt`, não neste — então trabalho
       local não faz o aparelho rebaixar o que já tinha. */
    const carimboLocal = new Map();
    try {
      (store.list(mod) || []).forEach(x => {
        if (x && x._id) carimboLocal.set(x._id, x._relUpdatedAt || '');
      });
    } catch (e) {}
    const precisam = indice
      .filter(r => carimboLocal.get(r._idLocal) !== r.updated_at)
      .map(r => r.id);

    let remotos = [];
    if (precisam.length) {
      remotos = await cloudRel.puxarPorIds(mod, precisam);
      /* Falhou o conteúdo: não mescla nada e não reconcilia nada. Sair aqui
         mantém o aparelho na versão anterior, que é íntegra — meia
         sincronização seria pior que nenhuma. */
      if (!remotos || !cloudRel._contextoValido(contexto, contexto.organizationId)) { cloudRel._puxados[mod] = false; return; }
      try { if (typeof arquivo !== 'undefined') remotos = remotos.filter(r => !arquivo.estaArquivado(mod, r._id)); } catch (e) {}
    }
    /* Aqui morava a falha do pré-lançamento: quando o registro JÁ EXISTIA neste
       aparelho, só o carimbo _relUpdatedAt era copiado e o conteúdo da nuvem ia
       fora. Ou seja: o aparelho do médico tinha a versão "rascunho" dela, o
       "enviado" chegava e era descartado — e nenhum botão de atualizar
       resolvia, porque todo caminho passava por aqui. */
    if (!cloudRel._contextoValido(contexto, contexto.organizationId)) { cloudRel._puxados[mod] = false; return; }
    const m = cloudRel.mesclarLocal(mod, remotos);
    const locais = store.list(mod);
    const novos = m.novos + m.atualizados;
    /* Visibilidade 'proprios' (migração 0008): a RLS já devolve só o que este
       usuário pode ver — então o que veio da nuvem um dia (_relUpdatedAt) e
       NÃO voltou agora deixou de ser visível (registro de outro anestesista
       puxado antes da mudança). Remove do aparelho para convergir. Itens
       criados aqui e ainda não espelhados (sem _relUpdatedAt) ficam. */
    /* REGISTRO QUE DIZ ESTAR NA NUVEM, MAS NÃO ESTÁ NA NUVEM DESTA CLÍNICA.

       `_relUpdatedAt` é o carimbo de que o registro foi espelhado no banco.
       Se ele existe e o registro NÃO aparece no índice desta organização, uma
       de duas: ou ele foi removido de lá, ou ele nunca foi daqui — foi
       espelhado na clínica de outra pessoa e veio parar nesta gaveta.

       O segundo caso é justamente o estrago que a migração antiga fez ao
       adivinhar de quem era o acervo do aparelho. Não basta parar de
       adivinhar: o que já foi carimbado errado continua aqui, aparecendo como
       se fosse desta clínica — e, pior, uma edição o empurraria para dentro
       dela na nuvem.

       Sai da gaveta. Não é perda: o registro continua inteiro na nuvem da
       clínica dele. O que foi criado aqui e ainda não subiu não tem
       `_relUpdatedAt` e nunca é tocado — trabalho não sincronizado jamais é
       apagado por esta regra. */
    let removidos = 0;
    try {
      if (indicePodeIdentificarTudo) {
        /* idsRemotos vem do ÍNDICE COMPLETO, não do que foi baixado agora.
           Com a leitura incremental, `remotos` traz só o que mudou — usá-lo
           aqui apagaria do aparelho todo registro que continuou igual. */
        for (let i = locais.length - 1; i >= 0; i--) {
          const x = locais[i];
          /* fora da janela do aparelho não aparece no índice, e não é por ser de outra clínica */
          if (x && x._relUpdatedAt && x._id && !idsRemotos.has(x._id) && !cloudRel._temPendente(mod, x._id) &&
              cloudRel.dentroDaJanela(mod, x)) {
            locais.splice(i, 1); removidos++;
          }
        }
      }
    } catch (e) {}
    if (removidos) {
      try { toast('🧹 ' + removidos + ' registro(s) que não são desta clínica saíram deste aparelho (continuam na clínica de origem)', 'warn'); } catch (e) {}
    }
    if (removidos) store.setList(mod, locais);      /* a mescla já gravou o que trouxe */
    /* Chegou até aqui: a clínica respondeu por este módulo. É o carimbo que
       separa "não tem registro" de "ainda não carregou" — ver `jaPuxou`. */
    cloudRel.marcarPuxado(mod);
    if (novos) {
      /* trouxe coisa nova: o que está na tela precisa refletir isso */
      try { if (typeof preLanc !== 'undefined' && preLanc.MODS.indexOf(mod) >= 0) preLanc.renderFila(); } catch (e) {}
    }
  },

  /* Conflito genérico de registro (modal comparando campos simples) */
  _repintarAposConflito(mod) {
    try {
      /* Fechamentos são uma coleção própria na nuvem, mas aparecem dentro do
         Financeiro. A chave técnica nunca deve ser passada a `ui.navegar`. */
      if (mod === 'fin_fechamentos') {
        if (state.currentModule === 'financeiro' && typeof financeiro !== 'undefined') financeiro.render();
        return;
      }
      if (state.currentModule === mod) ui.navegar(mod);
    } catch (e) {}
  },
  _resolverConflitoRegistro(mod, local, nuvem, cloudUpdatedAt, conflictClientId, opts = {}) {
    if (!opts.interativo) {
      try { if (!conflictClientId) cloudRel.registrarConflito(mod, local, nuvem, { cloudUpdatedAt }); } catch (e) {}
      cloudRel._agendarResolucao();
      return;
    }
    const simples = (o) => Object.keys(o || {}).filter(k => k[0] !== '_' && (o[k] == null || typeof o[k] !== 'object'));
    const chaves = Array.from(new Set(simples(local).concat(simples(nuvem))));
    const val = (o, k) => (o && o[k] != null ? String(o[k]) : '');
    const linhas = chaves.filter(k => val(local, k) !== val(nuvem, k)).slice(0, 12)
      .map(k => '<tr><td>' + utils.escapeHTML(k) + '</td><td>' + utils.escapeHTML(val(local, k) || '—') +
        '</td><td>' + utils.escapeHTML(val(nuvem, k) || '—') + '</td></tr>').join('');
    const salvo = conflictClientId ? { clientId: conflictClientId }
      : cloudRel.registrarConflito(mod, local, nuvem, { cloudUpdatedAt });
    cloudRel._conflito = { mod, local, nuvem, cloudUpdatedAt,
      conflictClientId: salvo && salvo.clientId };
    const finalizado = !!(nuvem && nuvem._finalizado);
    const rotuloModulo = mod === 'fin_fechamentos' ? 'fechamento de caixa' : mod;
    modal.open('⚠️ Conflito de edição — ' + rotuloModulo,
      '<p style="margin:0 0 10px;font-size:.88rem">' + (finalizado
        ? 'Este registro foi <strong>finalizado na nuvem</strong> enquanto você editava. O original agora é permanente; suas mudanças podem ser preservadas como adendo.'
        : 'Este registro foi <strong>alterado na nuvem</strong> por outra pessoa/aparelho enquanto você editava. Nada foi sobrescrito ainda.') + '</p>' +
      (linhas ? '<table class="fase4-tab"><thead><tr><th>Campo</th><th>O seu</th><th>Da nuvem</th></tr></thead><tbody>' + linhas + '</tbody></table>'
              : '<p style="font-size:.82rem;color:var(--text-mute)">As diferenças estão em campos internos.</p>'),
      '<button class="btn btn-primary" onclick="cloudRel._conflitoManter()">' + (finalizado ? 'Salvar minhas mudanças como adendo' : 'Manter o meu') + '</button>' +
      '<button class="btn" onclick="cloudRel._conflitoUsarNuvem()">Usar o da nuvem</button>' +
      '<button class="btn btn-ghost" onclick="modal.close()">Decidir depois</button>');
  },
  _recusaPorFinalizado(r) {
    const m = String((r && (r.motivo || r.message || r.erro)) || '').toLowerCase();
    return /finalizad|imut[aá]vel|immutable|assinado|use um adendo/.test(m);
  },
  _motivoLegivel(r) {
    const m = String((r && (r.motivo || r.message || r.erro)) || '').trim();
    if (!m) return 'sem motivo informado';
    if (/^http 40[13]|permiss|forbidden|unauthori|row-level/i.test(m)) return 'sem permissão para alterar este registro';
    if (/operacao_anterior_pendente/.test(m)) return 'há uma gravação anterior deste registro ainda sem recibo';
    if (/contexto_trocado/.test(m)) return 'a conta ou a clínica ativa mudou no meio da gravação';
    if (/token/.test(m)) return 'a sessão da nuvem expirou — entre de novo';
    if (/patient_identity_already_registered|23505/.test(m)) return 'este CPF já pertence a outro cadastro da clínica — provavelmente o mesmo paciente cadastrado duas vezes';
    return m.slice(0, 120);
  },
  _rotuloConflito(cf) {
    const l = (cf && cf.local) || {};
    const nome = String(l.nome || l.paciente || l.paciente_nome || '').trim();
    return (cf && cf.mod ? cf.mod : 'registro') + (nome ? ' de ' + nome : '');
  },
  _conflitoManter() {
    const cf = cloudRel._conflito; if (!cf) { modal.close(); return; } modal.close();
    const contexto = cloudRel._capturarContexto();
    if (!contexto || (cf.local && cf.local._relOrg && cf.local._relOrg !== contexto.organizationId)) {
      cloudRel._conflito = null; return;
    }
    if (cf.nuvem && cf.nuvem._finalizado) {
      /* Finalização ganha da edição concorrente, mas não apaga o que a outra
         pessoa digitou: primeiro restaura o canônico, depois anexa o diff. */
      const lst = store.list(cf.mod); const ix = lst.findIndex(x => x._id === cf.local._id);
      const original = Object.assign({}, cf.nuvem, { _id: cf.local._id });
      const porAdendo = new Map();
      ((cf.nuvem && cf.nuvem._adendos) || []).concat((cf.local && cf.local._adendos) || [])
        .forEach(a => { if (a && a.id) porAdendo.set(a.id, a); });
      if (porAdendo.size) original._adendos = Array.from(porAdendo.values());
      if (ix >= 0) lst[ix] = original; else lst.unshift(original);
      store.setList(cf.mod, lst);
      adendos.salvarComoCorrecao(cf.mod, original, cf.local);
      if (cf.conflictClientId) cloudRel.resolverConflito(cf.conflictClientId, 'merged', { como: 'adendo' });
      cloudRel._repintarAposConflito(cf.mod);
      cloudRel._conflito = null;
      return;
    }
    const nv = cf.nuvem || {};
    /* escolher "manter o meu" é a última modificação: se a nuvem andar de
       novo no meio do caminho, a regra automática continua do lado dela */
    cf.local._updatedAt = new Date().toISOString();
    cloudRel._versaoNaNuvem(cf.mod, cf.local, contexto, nv._relVersion).then(versao => {
    if (!cloudRel._contextoValido(contexto, contexto.organizationId)) return null;
    cf.local._relVersion = versao || undefined;
    cf.local._relUpdatedAt = nv._relUpdatedAt || cf.cloudUpdatedAt;
    cf.local._relUpdatedBy = nv._relUpdatedBy || '';
    cf.local._relOrg = nv._relOrg || cf.local._relOrg;
    const lst = store.list(cf.mod); const ix = lst.findIndex(x => x._id === cf.local._id);
    if (ix >= 0) {
      Object.assign(lst[ix], {
        _relVersion: cf.local._relVersion, _relUpdatedAt: cf.local._relUpdatedAt,
        _relUpdatedBy: cf.local._relUpdatedBy, _relOrg: cf.local._relOrg
      });
      store.setList(cf.mod, lst);
    }
    return persistenciaCloudFirst.salvar(cf.mod, cf.local, { decisaoDeConflito: true });
    }).then(r => {
      if (!r) return;
      if (!cloudRel._contextoValido(contexto, contexto.organizationId)) return;
      if (r && r.ok) {
        if (cf.conflictClientId) cloudRel.resolverConflito(cf.conflictClientId, 'local', { version: r.row && r.row.version });
        toast('✅ Sua versão foi mantida na nuvem');
      }
      else if (r && r.conflict && cloudRel._semConteudo(nv)) {
        const novo = cloudRel._salvarComoNovo(cf.mod, cf.local);
        if (novo) {
          if (cf.conflictClientId) cloudRel.resolverConflito(cf.conflictClientId, 'local', { comoNovo: novo._id });
          toast('✅ Sua versão foi guardada na nuvem como registro novo — a nuvem só tinha uma linha vazia', 'success');
        } else toast('Não consegui gravar sua versão agora; ela continua guardada neste aparelho.', 'warn');
      }
      else if (r && r.conflict) {
        /* a nuvem andou de novo: ESTE conflito está decidido (a escolha dele é
           a última edição); a nova divergência segue a mesma regra em segundo
           plano, sem reabrir a janela. Antes, quando o cofre já tinha
           preservado a nova divergência, o conflito antigo ficava pendurado
           na lista — o contador não descia por mais que se tocasse nele. */
        if (cf.conflictClientId) cloudRel.resolverConflito(cf.conflictClientId, 'local', { novoConflito: true });
        if (!r.conflictPreserved) cloudRel._resolverConflitoRegistro(cf.mod, cf.local, r.cloud, r.cloudUpdatedAt);
        toast('✅ Sua versão vale — a nuvem mudou de novo e ela está sendo regravada por cima', 'success');
      }
      else if (r && r.queued) toast('Sem conexão — sua escolha ficou protegida e será enviada automaticamente.', 'warn');
      else if (r && cloudRel._recusaPorFinalizado(r)) {
        /* a nuvem diz que o registro já é definitivo: a versão dele vira
           retificação (adendo), que é o caminho que o servidor aceita */
        const original = Object.assign({}, nv, { _id: cf.local._id, _finalizado: true });
        try {
          adendos.salvarComoCorrecao(cf.mod, original, cf.local);
          if (cf.conflictClientId) cloudRel.resolverConflito(cf.conflictClientId, 'merged', { como: 'adendo' });
          toast('✅ O registro já estava finalizado na nuvem — sua versão foi salva como retificação', 'success');
        } catch (e) {
          toast('O registro está finalizado na nuvem e a retificação não pôde ser criada agora; sua versão continua neste aparelho.', 'warn');
        }
      }
      else if (cf.mod === 'pacientes' && typeof pacientes !== 'undefined' && pacientes._recusaCpfJuntar &&
               pacientes._recusaCpfJuntar(r, cf.local, cf.conflictClientId)) { /* juntado ao cadastro do CPF */ }
      else toast('A nuvem recusou a gravação de ' + cloudRel._rotuloConflito(cf) + ' (' +
        cloudRel._motivoLegivel(r) + '). Sua versão continua guardada neste aparelho e o conflito segue na lista.', 'warn');
    });
    cloudRel._repintarAposConflito(cf.mod);
    cloudRel._conflito = null;
  },
  _conflitoUsarNuvem() {
    const cf = cloudRel._conflito; if (!cf) { modal.close(); return; } modal.close();
    const lst = store.list(cf.mod); const ix = lst.findIndex(x => x._id === cf.local._id);
    const item = Object.assign({}, cf.nuvem, { _id: cf.local._id });
    if (ix >= 0) lst[ix] = item; else lst.unshift(item);
    store.setList(cf.mod, lst);
    if (cf.conflictClientId) cloudRel.resolverConflito(cf.conflictClientId, 'remote', { version: cf.nuvem._relVersion });
    cloudRel._repintarAposConflito(cf.mod);
    toast('Versão da nuvem adotada nesta sessão');
    cloudRel._conflito = null;
  }
};

/* As chaves destes índices incluem identidade do paciente/caso. A memória
   também pertence à sessão, inclusive quando outro usuário entra na mesma
   clínica sem recarregar o documento. */
try {
  contextoAba.aoMudar(() => {
    cloudRel._cachePac = {};
    cloudRel._cacheEnc = {};
  });
} catch (e) {}

/* FIM DA PERSISTÊNCIA RELACIONAL */
