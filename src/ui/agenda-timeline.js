(function(){
  /* ==========================================================================
     AGENDA EM VISÃO ÚNICA (pedido dele, 03/12).
     Uma tela só no lugar de "Linha do dia" + calendário mensal + lista:
       • Hoje · Semana · Quinzena · Mês, com ‹ › e "Hoje";
       • Hoje: linha do horário com faixa automática (do primeiro ao último
         compromisso, com folga) e zoom; horários sobrepostos lado a lado;
       • Semana / Quinzena: uma coluna por dia; Mês: calendário com até 3
         nomes por dia (+N) — tocar no dia abre o Hoje dele;
       • cada compromisso numa linha curta ("16:20 · Nadir B. · Consulta ●");
         passar o mouse (ou tocar, no celular) abre o balão com os detalhes e
         as ações; clicar no nome abre para editar;
       • a lista detalhada saiu da tela: abre pelos relatórios do período.
  ========================================================================== */
  function esc(s){ return String(s == null ? '' : s).replace(/[<>&"']/g, function(c){ return {'<':'&lt;','>':'&gt;','&':'&amp;','"':'&quot;',"'":'&#39;'}[c]; }); }
  var KEY = 'medsys.v7.agenda.visao';
  var card, ref, modo, zoom, abertoId = null, online = true, carregandoPortal = false, emLista = true;
  var ZOOM = [34, 52, 80];
  var DIAS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
  function hojeISO(){
    try { return utils.hojeISO(); } catch(e){ var d=new Date(); return iso(d); }
  }
  function iso(d){ return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0'); }
  function dataDe(s){ var p = String(s).split('-'); return new Date(+p[0], +p[1]-1, +p[2]); }
  function somaDias(s, n){ var d = dataDe(s); d.setDate(d.getDate()+n); return iso(d); }
  function lerPref(){ try { var x = JSON.parse(localStorage.getItem(KEY) || '{}'); return x && typeof x === 'object' ? x : {}; } catch(e){ return {}; } }
  function gravarPref(){ try { localStorage.setItem(KEY, JSON.stringify({ modo: modo, zoom: zoom, online: online, lista: emLista })); } catch(e){} }
  (function(){ var p = lerPref(); online = p.online !== false; emLista = p.lista !== false; modo = ['dia','semana','quinzena','mes'].indexOf(p.modo) >= 0 ? p.modo : 'dia'; zoom = [0,1,2].indexOf(p.zoom) >= 0 ? p.zoom : 1; })();

  /* período do modo a partir da data de referência */
  function periodo(){
    if (!ref) ref = hojeISO();
    if (modo === 'dia') return { de: ref, ate: ref };
    var d = dataDe(ref);
    if (modo === 'mes') {
      var ini = new Date(d.getFullYear(), d.getMonth(), 1), fim = new Date(d.getFullYear(), d.getMonth()+1, 0);
      return { de: iso(ini), ate: iso(fim) };
    }
    var dow = (d.getDay() + 6) % 7;            /* semana começa na segunda */
    var seg = somaDias(ref, -dow);
    return { de: seg, ate: somaDias(seg, modo === 'semana' ? 6 : 13) };
  }
  function itensDe(de, ate){
    var l = [];
    /* desmarcado não ocupa a tela: fica só no relatório ❌ Cancelados */
    try { l = (store.list('agenda') || []).filter(function(a){ return a && a.data && a.data >= de && a.data <= ate && !/cancel/i.test(String(a.status || '')); }); } catch(e){}
    return l.sort(function(a, b){ return ((a.data||'') + ' ' + (a.hora||'99')).localeCompare((b.data||'') + ' ' + (b.hora||'99')); });
  }
  /* AGENDA DO SISTEMA + AGENDA ONLINE NA MESMA TELA: os horários livres e os
     bloqueados do portal entram entre os compromissos (os marcados pelo portal
     já são compromissos, com 🌐). Tocar num deles abre as opções. */
  function slotsDe(de, ate){
    if (!online || !window.portalPaciente) return [];
    var c = null; try { c = portalPaciente.cfg(); } catch(e){}
    if (!c) {
      if (!carregandoPortal) {
        carregandoPortal = true;
        try { Promise.resolve(portalPaciente.carregarConfig()).then(function(){ if (portalPaciente.cfg()) render(); }).catch(function(){}); } catch(e){}
      }
      return [];
    }
    try { return portalPaciente.slotsPeriodo(de, ate) || []; } catch(e){ return []; }
  }
  function slotHTML(sl, cls, estilo){
    var ic = sl.estado === 'bloqueado' ? '🚫' : '🟢';
    return '<div class="'+cls+' agv-slot slot-'+esc(sl.estado)+'" data-agv-slot="'+esc(sl.data+'|'+sl.hora+'|'+sl.estado)+'"'+(estilo ? ' style="'+estilo+'"' : '')
      + ' title="'+(sl.estado === 'bloqueado' ? 'Bloqueado no portal' : 'Livre para o paciente marcar pelo portal')+(sl.local ? ' · '+esc(sl.local) : '')+'">'
      + ic+' <b>'+esc(sl.hora)+'</b> <small>'+(sl.estado === 'bloqueado' ? 'bloqueado' : 'livre online')+(sl.extra ? ' ➕' : '')+'</small></div>';
  }
  /* HOJE EM LISTA (pedido dele, 10/12): nome completo e, um abaixo do outro,
     o plano (ou Particular) e a idade — tirados do cadastro do paciente */
  function cadastros(){
    var porRef = {}, porNome = {};
    try { (store.listaLeitura ? store.listaLeitura('pacientes') : store.list('pacientes') || []).forEach(function(p){
      if (!p) return;
      if (p._id) porRef[p._id] = p;
      var n = normNome(p.nome); if (n && !porNome[n]) porNome[n] = p;
    }); } catch(e){}
    return { porRef: porRef, porNome: porNome };
  }
  function normNome(n){ try { return utils.semAcento(String(n || '')).toLowerCase().replace(/\s+/g, ' ').trim(); } catch(e){ return String(n || '').toLowerCase().trim(); } }
  function idadeDe(nasc, naData){
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(nasc || '')); if (!m) return '';
    var d = naData ? dataDe(naData) : new Date();
    var anos = d.getFullYear() - (+m[1]);
    if (d.getMonth() + 1 < +m[2] || (d.getMonth() + 1 === +m[2] && d.getDate() < +m[3])) anos--;
    if (anos < 0) return '';
    if (anos === 0) { var meses = (d.getFullYear() - (+m[1])) * 12 + (d.getMonth() + 1 - (+m[2])) - (d.getDate() < +m[3] ? 1 : 0); return Math.max(0, meses) + (meses === 1 ? ' mês' : ' meses'); }
    return anos + (anos === 1 ? ' ano' : ' anos');
  }
  /* TCLE do paciente no item da agenda (procedimento): ✅ assinado · ⏳ aguardando · 💾 gravado · — sem termo */
  function seloTcleItem(a){
    try {
      if (!a || !a.paciente) return '';
      var tc = portalPaciente.tcleDoPaciente(a.paciente);
      var proc = !!a.procedimento || /cirurg|anest|procedim|pr[eé]/i.test(String(a.tipo || ''));
      if (!tc) return proc ? '<div class="agv-li-linha"><small style="color:var(--text-mute)">TCLE —</small></div>' : '';
      return '<div class="agv-li-linha">' + portalPaciente.seloTcleHTML(tc.termo) + '</div>';
    } catch(e){ return ''; }
  }
  function itemLista(a, cad){
    var p = (a._patientRef && cad.porRef[a._patientRef]) || cad.porNome[normNome(a.paciente)] || null;
    var plano = String(a.convenio || (p && (p.plano || p.convenio)) || '').trim();
    var idade = idadeDe((p && p.nascimento) || (a._portal && a._portal.nascimento) || a.nascimento, a.data);
    return '<div class="agv-li agv-item st-'+esc(st(a))+'" data-agv-id="'+esc(a._id)+'">'
      + '<div class="agv-li-hora"><span class="agv-ponto st-'+esc(st(a))+'"></span><b>'+esc(a.hora || '—')+'</b></div>'
      + '<div class="agv-li-corpo">'
      + '<div class="agv-li-nome">'+(a._origemPortal ? '<span title="Marcado pelo portal (online)">🌐</span> ' : '')+(a.paciente ? agendaView.marcas(a) : '')+esc(a.paciente || a.tipo || 'Compromisso')+'</div>'
      + '<div class="agv-li-linha">'+(plano ? esc(plano) : '<span class="agv-li-falta">plano não informado</span>')+'</div>'
      + '<div class="agv-li-linha">'+(idade ? esc(idade) : '<span class="agv-li-falta">idade não informada</span>')+(tipoCurto(a) ? ' · <small>'+esc(tipoCurto(a))+'</small>' : '')+(st(a) !== 'agendado' ? ' · <small>'+esc(st(a))+'</small>' : '')+'</div>'
      + seloTcleItem(a)
      + '</div></div>';
  }
  function renderLista(body, itens, slots){
    var cad = cadastros();
    var opDia = (online && window.portalPaciente && portalPaciente.cfg()) ? '<div class="agv-online-dia"><small>🟢 livre no portal · 🚫 bloqueado · 🌐 marcado pelo portal</small> <button type="button" class="btn btn-xs" data-agv-portal-dia="'+esc(ref)+'">🌐 Dia no portal: bloquear / liberar extra</button></div>' : '';
    var tudo = itens.map(function(a){ return { h: a.hora || '00:00', html: itemLista(a, cad) }; })
      .concat((slots || []).map(function(x){ return { h: x.hora, html: slotHTML(x, 'agv-li agv-li-slot', '') }; }))
      .sort(function(x, y){ return x.h.localeCompare(y.h); });
    body.innerHTML = opDia + (tudo.length ? '<div class="agv-lista">' + tudo.map(function(x){ return x.html; }).join('') + '</div>'
      : '<div class="ag-tl-vazio">Sem compromissos neste dia.</div>');
  }
  function nomeCurto(n){
    var p = String(n || '').trim().split(/\s+/).filter(Boolean);
    if (p.length <= 2) return p.join(' ');
    return p[0] + ' ' + p[1].charAt(0) + '.' + (p.length > 2 ? ' ' + p[p.length-1] : '');
  }
  function tipoCurto(a){
    try { return agendaView.tipoTexto(a) || a.tipo || ''; } catch(e){ return a.tipo || ''; }
  }
  function st(a){ return String(a.status || 'agendado').toLowerCase(); }
  function linha(a, comHora){
    return '<span class="agv-ponto st-'+esc(st(a))+'"></span>'
      + (comHora && a.hora ? '<b>'+esc(a.hora)+'</b> · ' : '')
      + '<span onclick="agenda.editar('+utils.jsArg(a._id||'')+')" class="agv-nome">'+(a._origemPortal ? '<span title="Marcado pelo portal (online)">🌐</span> ' : '')+(a.paciente ? agendaView.marcas(a) : '')+esc(nomeCurto(a.paciente||a.tipo||'Compromisso'))+'</span>'
      + (tipoCurto(a) ? ' <small>· '+esc(tipoCurto(a))+'</small>' : '');
  }

  function ensureCard(){
    if (card && document.body.contains(card)) return card;
    var contador = document.getElementById('ag-contador');
    if (!contador) return null;
    card = document.createElement('div');
    card.className = 'card no-collapse ag-timeline-card';
    card.id = 'ag-visao';
    card.innerHTML = '<div class="card-header no-collapse"><div class="ag-tl-head">'
      + '<div class="agv-modos">'
      + '<button type="button" class="btn btn-sm" data-agv-modo="dia" onclick="agTimeline.modo(\'dia\')">Hoje</button>'
      + '<button type="button" class="btn btn-sm" data-agv-modo="semana" onclick="agTimeline.modo(\'semana\')">Semana</button>'
      + '<button type="button" class="btn btn-sm" data-agv-modo="quinzena" onclick="agTimeline.modo(\'quinzena\')">Quinzena</button>'
      + '<button type="button" class="btn btn-sm" data-agv-modo="mes" onclick="agTimeline.modo(\'mes\')">Mês</button>'
      + '</div>'
      + '<div class="ag-tl-nav">'
      + '<button type="button" class="btn btn-sm" onclick="agTimeline.mudarDia(-1)" title="Anterior">‹</button>'
      + '<span class="ag-tl-dia" id="ag-tl-dia">—</span>'
      + '<button type="button" class="btn btn-sm" onclick="agTimeline.mudarDia(1)" title="Próximo">›</button>'
      + '<button type="button" class="btn btn-sm" onclick="agTimeline.hoje()">Hoje</button>'
      + '</div>'
      + '<button type="button" class="btn btn-sm" id="agv-lista" onclick="agTimeline.lista()" title="Hoje em lista (nome completo, plano e idade) ou em linha do tempo">☰ Lista</button>'
      + '<button type="button" class="btn btn-sm" id="agv-online" onclick="agTimeline.online()" title="Mostrar ou esconder, entre os compromissos, os horários livres e bloqueados da agenda online (portal)">🌐 Online</button>'
      + '<div class="agv-zoom" id="agv-zoom">'
      + '<button type="button" class="btn btn-sm" onclick="agTimeline.zoom(-1)" title="Diminuir">−</button>'
      + '<button type="button" class="btn btn-sm" onclick="agTimeline.zoom(1)" title="Ampliar">+</button>'
      + '</div></div></div>'
      + '<div class="card-body" id="ag-tl-body"></div>'
      + '<div class="agv-relatorios" id="agv-relatorios"><span>Relatórios do período:</span>'
      + '<button type="button" class="btn btn-xs" onclick="agTimeline.relatorio(\'todos\')">📋 Todos</button>'
      + '<button type="button" class="btn btn-xs" onclick="agTimeline.relatorio(\'agendado\')">⏳ A confirmar</button>'
      + '<button type="button" class="btn btn-xs" onclick="agTimeline.relatorio(\'confirmado\')">✅ Confirmados</button>'
      + '<button type="button" class="btn btn-xs" onclick="agTimeline.relatorio(\'cancelado\')">❌ Cancelados</button>'
      + '<button type="button" class="btn btn-xs" onclick="agTimeline.relatorio(\'whatsapp\')">📲 Respostas do WhatsApp</button>'
      + '</div>';
    contador.parentNode.insertBefore(card, contador.nextSibling);
    /* o balão flutua sobre a página (fora do quadro), para não ser cortado pela borda */
    var velho = document.getElementById('agv-pop'); if (velho && velho.parentNode) velho.parentNode.removeChild(velho);
    var popEl = document.createElement('div'); popEl.className = 'agv-pop'; popEl.id = 'agv-pop'; popEl.style.display = 'none';
    document.body.appendChild(popEl);
    popEl.addEventListener('click', function(ev){ if (ev.target.closest && ev.target.closest('button')) setTimeout(esconderBalao, 0); });
    popEl.addEventListener('mouseleave', function(ev){ if (temHover && !(ev.relatedTarget && card.contains(ev.relatedTarget))) esconderBalao(); });
    window.addEventListener('scroll', function(){ if (abertoId && temHover) esconderBalao(); }, true);
    /* balão: passar o mouse (computador) ou tocar (celular) */
    var body = card.querySelector('#ag-tl-body');
    var temHover = false;
    try { temHover = window.matchMedia('(hover: hover)').matches; } catch(e){}
    body.addEventListener('mouseover', function(ev){
      if (!temHover) return;
      var el = ev.target.closest ? ev.target.closest('[data-agv-id]') : null;
      if (el) mostrarBalao(el.getAttribute('data-agv-id'), el);
    });
    body.addEventListener('click', function(ev){
      if (temHover) return;
      var el = ev.target.closest ? ev.target.closest('[data-agv-id]') : null;
      if (!el) return;
      var id = el.getAttribute('data-agv-id');
      if (abertoId !== id) { ev.stopPropagation(); ev.preventDefault(); mostrarBalao(id, el); }
    }, true);
    body.addEventListener('click', function(ev){
      var sl = ev.target.closest ? ev.target.closest('[data-agv-slot]') : null;
      if (sl) { var p = sl.getAttribute('data-agv-slot').split('|'); try { portalPaciente.opcoesNaAgenda(p[0], p[1], p[2]); } catch(e){} return; }
      var od = ev.target.closest ? ev.target.closest('[data-agv-portal-dia]') : null;
      if (od) { try { portalPaciente.opcoesNaAgenda(od.getAttribute('data-agv-portal-dia'), '', ''); } catch(e){} return; }
      var d = ev.target.closest ? ev.target.closest('[data-agv-dia]') : null;
      if (d && !(ev.target.closest && ev.target.closest('[data-agv-id]'))) { ref = d.getAttribute('data-agv-dia'); modo = 'dia'; gravarPref(); render(); }
    });
    card.addEventListener('mouseleave', function(ev){ if (temHover && !(ev.relatedTarget && ev.relatedTarget.closest && ev.relatedTarget.closest('#agv-pop'))) esconderBalao(); });
    document.addEventListener('click', function(ev){
      if (!abertoId) return;
      if (ev.target.closest && (ev.target.closest('#agv-pop') || ev.target.closest('[data-agv-id]'))) return;
      esconderBalao();
    });
    return card;
  }

  function mostrarBalao(id, el){
    var a = null;
    try { a = store.getById('agenda', id); } catch(e){}
    var pop = document.getElementById('agv-pop');
    if (!a || !pop || !card) return;
    abertoId = id;
    var det = function(r, v){ return v ? '<div><small>'+esc(r)+'</small> '+esc(v)+'</div>' : ''; };
    var wa = '';
    try { wa = agendaView.waSelo(a).replace(/^<br>/, ''); } catch(e){}
    var podeConf = !a.status || a.status === 'agendado';
    pop.innerHTML = '<div class="agv-pop-cab"><b>'+esc(a.hora || '')+' · '+(a.paciente ? agendaView.marcas(a) : '')+esc(a.paciente || a.tipo || 'Compromisso')+'</b>'
      + '<span class="status-pill '+esc(st(a))+'">'+esc(st(a))+'</span></div>'
      + det('Data', (function(){ try { return utils.formatarData(a.data); } catch(e){ return a.data; } })())
      + det('Tipo', tipoCurto(a)) + det('Procedimento', a.procedimento) + det('Profissional', a.cirurgiao)
      + det('Local', a.local) + det('Convênio', a.convenio) + (wa ? '<div>'+wa+'</div>' : '')
      + (function(){ try { var tc = a.paciente && portalPaciente.tcleDoPaciente(a.paciente); if (!tc) return '<div><small>TCLE</small> —</div>';
          return '<div><small>TCLE</small> ' + portalPaciente.htmlTcleLinha(tc.termo) + '</div>'; } catch(e){ return ''; } })()
      + '<div class="agv-pop-acoes">'
      + '<button type="button" class="btn btn-xs btn-success" onclick="agenda.atender('+utils.jsArg(a._id||'')+')">▶ Atender</button>'
      + (a.paciente ? '<button type="button" class="btn btn-xs" onclick="agenda.tcle('+utils.jsArg(a._id||'')+')" title="Abrir o termo de consentimento (TCLE) deste paciente">📝 TCLE</button>' : '')
      + '<button type="button" class="btn btn-xs" onclick="agenda.editar('+utils.jsArg(a._id||'')+')">✏️ Editar</button>'
      + (podeConf ? '<button type="button" class="btn btn-xs btn-primary" onclick="agenda.confirmar('+utils.jsArg(a._id||'')+')">✓ Confirmar</button>' : '')
      + '<button type="button" class="btn btn-xs" onclick="msgProntas.escolher('+utils.jsArg(a._id||'')+')" title="Confirmação, lembrete, remarcar, desmarcação ou mensagem pronta pelo WhatsApp">💬 Mensagem</button>'
      + (st(a) === 'faltou'
        ? '<button type="button" class="btn btn-xs" onclick="agenda.faltou('+utils.jsArg(a._id||'')+', true)" title="Marcou falta por engano? Volta ao status anterior">↩ Desfazer falta</button>'
        : (st(a) !== 'cancelado' && st(a) !== 'realizado' ? '<button type="button" class="btn btn-xs btn-warning" onclick="agenda.faltou('+utils.jsArg(a._id||'')+')" title="O paciente não veio: conta nas bolinhas (vermelha 1, roxa 2+)">🚫 Faltou</button>' : ''))
      + '<button type="button" class="btn btn-xs btn-danger" onclick="agenda.excluir('+utils.jsArg(a._id||'')+')">🗑 Excluir</button>'
      + '</div>';
    pop.style.display = 'block';
    /* posição na tela: abaixo do item; se não couber, acima; nunca sai da janela */
    var re = el.getBoundingClientRect(), vw = window.innerWidth || 1024, vh = window.innerHeight || 768;
    var pw = pop.offsetWidth || 290, ph = pop.offsetHeight || 200;
    var left = Math.min(Math.max(8, re.left), Math.max(8, vw - pw - 8));
    var top = re.bottom + 4;
    if (top + ph > vh - 8) top = re.top - ph - 4 >= 8 ? re.top - ph - 4 : Math.max(8, vh - ph - 8);
    pop.style.left = left + 'px';
    pop.style.top = top + 'px';
  }
  function esconderBalao(){ abertoId = null; var p = document.getElementById('agv-pop'); if (p) { p.style.display = 'none'; p.textContent = ''; } }

  /* HOJE: faixa automática e colunas para quem se sobrepõe */
  function renderDia(body, itens, slots){
    slots = slots || [];
    var com = itens.filter(function(a){ return a.hora; }).concat(slots.map(function(x){ return { _slot: x, hora: x.hora }; }));
    var sem = itens.filter(function(a){ return !a.hora; });
    var opDia = (online && window.portalPaciente && portalPaciente.cfg()) ? '<div class="agv-online-dia"><small>🟢 livre no portal · 🚫 bloqueado · 🌐 marcado pelo portal</small> <button type="button" class="btn btn-xs" data-agv-portal-dia="'+esc(ref)+'">🌐 Dia no portal: bloquear / liberar extra</button></div>' : '';
    var semHTML = sem.length ? '<div class="agv-semhora"><small>Sem hora:</small> ' + sem.map(function(a){ return '<span class="agv-item" data-agv-id="'+esc(a._id)+'">'+linha(a, false)+'</span>'; }).join(' ') + '</div>' : '';
    if (!com.length) { body.innerHTML = opDia + semHTML + '<div class="ag-tl-vazio">Sem compromissos com horário neste dia.</div>'; return; }
    var min = function(a){ var p = a.hora.split(':'); return (+p[0])*60 + (+p[1]||0); };
    com.sort(function(a, b){ return min(a) - min(b); });
    var mins = com.map(min);
    var hIni = Math.max(0, Math.floor((Math.min.apply(null, mins) - 30) / 60));
    var hFim = Math.min(24, Math.ceil((Math.max.apply(null, mins) + 60) / 60));
    if (hFim - hIni < 3) hFim = Math.min(24, hIni + 3);
    var px = ZOOM[zoom], altura = (hFim - hIni) * px;
    var DUR = 30, altMin = 24;
    /* raias: quem começa antes de a raia anterior terminar vai ao lado */
    var raias = [], pos = com.map(function(a){
      var ini = min(a), r = 0;
      while (raias[r] != null && raias[r] > ini) r++;
      raias[r] = ini + Math.max(DUR, Math.ceil(altMin / px * 60));
      return { a: a, ini: ini, raia: r };
    });
    var nRaias = Math.max(1, raias.length);
    var col = '', grid = '';
    for (var h = hIni; h < hFim; h++) col += '<span style="height:'+px+'px">'+String(h).padStart(2,'0')+':00</span>';
    for (var g = 1; g < (hFim - hIni); g++) grid += '<div class="ag-tl-gridline" style="top:'+(g*px)+'px"></div>';
    var w = 100 / nRaias;
    var blocos = pos.map(function(p){
      var top = (p.ini / 60 - hIni) * px;
      if (p.a._slot) return slotHTML(p.a._slot, 'ag-tl-bloco', 'top:'+top.toFixed(1)+'px;left:calc('+(p.raia*w).toFixed(2)+'% + 6px);width:calc('+w.toFixed(2)+'% - 8px)');
      return '<div class="ag-tl-bloco agv-bloco st-'+esc(st(p.a))+'" data-agv-id="'+esc(p.a._id)+'" style="top:'+top.toFixed(1)+'px;left:calc('+(p.raia*w).toFixed(2)+'% + 6px);width:calc('+w.toFixed(2)+'% - 8px)">'
        + '<div class="tlb-pac">'+linha(p.a, true)+'</div></div>';
    }).join('');
    var agora = '';
    if (ref === hojeISO()) {
      var n = new Date(), topN = ((n.getHours() - hIni) + n.getMinutes()/60) * px;
      if (topN >= 0 && topN <= altura) agora = '<div class="ag-tl-agora" style="top:'+topN.toFixed(1)+'px"></div>';
    }
    body.innerHTML = opDia + semHTML + '<div class="ag-tl" style="height:'+altura+'px"><div class="ag-tl-horas">'+col+'</div>'
      + '<div class="ag-tl-track">'+grid+blocos+agora+'</div></div>';
  }
  function renderColunas(body, per, itens, slots){
    slots = slots || [];
    var dias = [], d = per.de;
    while (d <= per.ate) { dias.push(d); d = somaDias(d, 1); }
    var hoje = hojeISO();
    body.innerHTML = '<div class="agv-colunas" style="grid-template-columns:repeat('+(modo === 'semana' ? 7 : 7)+',minmax(0,1fr))">'
      + dias.map(function(dia){
        var dd = dataDe(dia), l = itens.filter(function(a){ return a.data === dia; });
        var tudo = l.map(function(a){ return { h: a.hora || '99', html: '<div class="agv-item" data-agv-id="'+esc(a._id)+'">'+linha(a, true)+'</div>' }; })
          .concat(slots.filter(function(x){ return x.data === dia; }).map(function(x){ return { h: x.hora, html: slotHTML(x, 'agv-item', '') }; }))
          .sort(function(a, b){ return a.h.localeCompare(b.h); });
        return '<div class="agv-col'+(dia === hoje ? ' agv-hoje' : '')+'"><div class="agv-col-cab" data-agv-dia="'+dia+'">'+DIAS[dd.getDay()]+' '+String(dd.getDate()).padStart(2,'0')+'</div>'
          + (tudo.length ? tudo.map(function(x){ return x.html; }).join('') : '<div class="agv-vazio">—</div>')
          + '</div>';
      }).join('') + '</div>';
  }
  function renderMes(body, per, itens, slots){
    slots = slots || [];
    var ini = dataDe(per.de), fim = dataDe(per.ate), hoje = hojeISO();
    var cel = '';
    for (var i = 0; i < ini.getDay(); i++) cel += '<div class="agv-mes-cel agv-fora"></div>';
    for (var dia = 1; dia <= fim.getDate(); dia++) {
      var s = iso(new Date(ini.getFullYear(), ini.getMonth(), dia));
      var l = itens.filter(function(a){ return a.data === s; });
      /* no celular os nomes não cabem: o dia mostra quantas marcações tem */
      var qtd = l.length ? '<div class="agv-mes-qtd" title="'+l.length+' marcaç'+(l.length > 1 ? 'ões' : 'ão')+'">'+l.length+'</div>' : '';
      cel += '<div class="agv-mes-cel'+(s === hoje ? ' agv-hoje' : '')+(l.length ? ' agv-tem' : '')+'" data-agv-dia="'+s+'"><div class="agv-mes-num">'+dia+'</div>'+qtd
        + l.slice(0, 3).map(function(a){ return '<div class="agv-item" data-agv-id="'+esc(a._id)+'">'+linha(a, true)+'</div>'; }).join('')
        + (l.length > 3 ? '<div class="agv-mais">+'+(l.length - 3)+'</div>' : '')
        + (function(){ var nl = slots.filter(function(x){ return x.data === s && x.estado === 'livre'; }).length; return nl ? '<div class="agv-mais agv-livres" title="Horários livres no portal">🟢 '+nl+' livre'+(nl > 1 ? 's' : '')+' online</div>' : ''; })()
        + '</div>';
    }
    body.innerHTML = '<div class="agv-mes-cab">'+DIAS.map(function(x){ return '<span>'+x+'</span>'; }).join('')+'</div><div class="agv-mes">'+cel+'</div>';
  }

  function rotulo(per){
    var f = function(s, o){ return dataDe(s).toLocaleDateString('pt-BR', o); };
    if (modo === 'dia') return f(per.de, { weekday:'short', day:'2-digit', month:'short' });
    if (modo === 'mes') { var t = f(per.de, { month:'long', year:'numeric' }); return t.charAt(0).toUpperCase() + t.slice(1); }
    return f(per.de, { day:'2-digit', month:'short' }) + ' – ' + f(per.ate, { day:'2-digit', month:'short' });
  }
  function render(){
    var c = ensureCard(); if (!c) return;
    esconderBalao();
    var per = periodo();
    var lbl = document.getElementById('ag-tl-dia'); if (lbl) lbl.textContent = rotulo(per);
    c.querySelectorAll('[data-agv-modo]').forEach(function(b){ b.classList.toggle('btn-primary', b.getAttribute('data-agv-modo') === modo); });
    var z = document.getElementById('agv-zoom'); if (z) z.style.display = modo === 'dia' && !emLista ? '' : 'none';
    var bl = document.getElementById('agv-lista'); if (bl) { bl.style.display = modo === 'dia' ? '' : 'none'; bl.classList.toggle('btn-primary', emLista); bl.textContent = emLista ? '☰ Lista' : '🕒 Linha do tempo'; }
    var body = document.getElementById('ag-tl-body');
    var itens = itensDe(per.de, per.ate), slots = slotsDe(per.de, per.ate);
    var bo = document.getElementById('agv-online'); if (bo) bo.classList.toggle('btn-primary', online);
    if (modo === 'dia' && emLista) renderLista(body, itens, slots);
    else if (modo === 'dia') renderDia(body, itens, slots);
    else if (modo === 'mes') renderMes(body, per, itens, slots);
    else renderColunas(body, per, itens, slots);
    /* o calendário antigo e a lista fixa saem da tela principal */
    var cal = document.querySelector('.ag-cal-card'); if (cal) cal.style.display = 'none';
    var rel = document.getElementById('ag-relatorio'); if (rel && !rel.getAttribute('data-aberto')) rel.style.display = 'none';
  }
  function relatorio(tipo){
    var per = periodo();
    var set = function(id, v){ var el = document.getElementById(id); if (el) el.value = v; };
    set('ag-f-de', per.de); set('ag-f-ate', per.ate); set('ag-f-tipo', ''); set('ag-f-busca', '');
    set('ag-f-status', ['agendado','confirmado','cancelado','realizado'].indexOf(tipo) >= 0 ? tipo : '');
    try { agendaView._soWhatsapp = tipo === 'whatsapp'; } catch(e){}
    var rel = document.getElementById('ag-relatorio');
    if (rel) { rel.style.display = ''; rel.setAttribute('data-aberto', '1'); }
    var t = document.getElementById('ag-relatorio-titulo');
    if (t) t.textContent = (({ todos: '📋 Todos os compromissos', agendado: '⏳ A confirmar', confirmado: '✅ Confirmados', realizado: '✔️ Realizados', cancelado: '❌ Cancelados', whatsapp: '📲 Respostas do WhatsApp' })[tipo] || '📋 Compromissos') + ' · ' + rotulo(per);
    try { agenda.render(); } catch(e){}
    setTimeout(function(){ if (rel && rel.scrollIntoView) rel.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, 60);
  }
  function fecharRelatorio(){
    var rel = document.getElementById('ag-relatorio');
    if (rel) { rel.style.display = 'none'; rel.removeAttribute('data-aberto'); }
    try { agendaView._soWhatsapp = false; } catch(e){}
  }
  window.agTimeline = {
    mudarDia: function(delta){
      if (!ref) ref = hojeISO();
      if (modo === 'mes') { var d = dataDe(ref); ref = iso(new Date(d.getFullYear(), d.getMonth() + delta, 1)); }
      else ref = somaDias(ref, delta * (modo === 'semana' ? 7 : modo === 'quinzena' ? 14 : 1));
      render();
    },
    hoje: function(){ ref = hojeISO(); render(); },
    modo: function(m){ if (['dia','semana','quinzena','mes'].indexOf(m) < 0) return; modo = m; gravarPref(); render(); },
    lista: function(v){ emLista = typeof v === 'boolean' ? v : !emLista; gravarPref(); render(); },
    online: function(v){ online = typeof v === 'boolean' ? v : !online; gravarPref(); render(); },
    zoom: function(d){ zoom = Math.max(0, Math.min(ZOOM.length - 1, zoom + d)); gravarPref(); render(); },
    irPara: function(dia, m){ ref = dia || hojeISO(); if (m) modo = m; render(); },
    relatorio: relatorio, fecharRelatorio: fecharRelatorio,
    periodo: periodo, estado: function(){ return { modo: modo, zoom: zoom, ref: ref || hojeISO() }; },
    render: render
  };
  window.addEventListener('hashchange', function(){
    var mod = (location.hash||'').replace('#','').split('/')[0];
    if (mod === 'agenda') setTimeout(render, 80);
  });
  if (document.readyState !== 'loading') setTimeout(render, 400);
  else document.addEventListener('DOMContentLoaded', function(){ setTimeout(render, 400); });
  /* re-renderiza quando um compromisso é salvo (formulário da agenda) */
  document.addEventListener('submit', function(e){
    if (e.target && e.target.id === 'form-agenda') setTimeout(render, 300);
  }, true);
})();

/* FIM DA LINHA DO TEMPO DA AGENDA */
