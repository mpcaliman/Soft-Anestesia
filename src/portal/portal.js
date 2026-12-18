'use strict';
/* ============================================================================
   PORTAL DO PACIENTE (portal.html) — link geral da clínica, sem login.
   Fala só com a função `portal` do servidor da clínica. Nada do sistema
   interno é carregado aqui: o paciente vê só os horários livres, os próprios
   agendamentos e os documentos enviados a ele.
   Link: portal.html#o=<id da clínica>&p=<projeto Supabase>
============================================================================ */
(function () {
  const app = document.getElementById('pt-app');
  const params = new URLSearchParams(String(location.hash || '').replace(/^#/, ''));
  const ORG = String(params.get('o') || '').toLowerCase();
  const PROJ = String(params.get('p') || '').toLowerCase();
  const OK_LINK = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(ORG) && /^[a-z0-9]{20}$/.test(PROJ);
  const URL_FN = 'https://' + PROJ + '.supabase.co/functions/v1/portal?op=';
  const estado = { cfg: null, sessao: '', area: null };

  /* ---------- utilidades de tela (sempre textContent; nada de HTML do servidor) */
  function el(tag, props, ...filhos) {
    const e = document.createElement(tag);
    Object.entries(props || {}).forEach(([k, v]) => {
      if (k === 'class') e.className = v;
      else if (k === 'text') e.textContent = v;
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else if (v === true) e.setAttribute(k, '');
      else if (v !== false && v != null) e.setAttribute(k, v);
    });
    filhos.flat().forEach(f => { if (f != null) e.appendChild(typeof f === 'string' ? document.createTextNode(f) : f); });
    return e;
  }
  const tela = (...filhos) => { app.textContent = ''; filhos.flat().forEach(f => f && app.appendChild(f)); window.scrollTo(0, 0); };
  const card = (titulo, ...filhos) => el('section', { class: 'pt-card' }, titulo ? el('h2', { text: titulo }) : null, ...filhos);
  const botao = (txt, fn, cls) => el('button', { type: 'button', class: 'pt-btn' + (cls ? ' ' + cls : ''), onclick: fn }, txt);
  const voltar = (fn) => el('button', { type: 'button', class: 'pt-voltar', onclick: fn }, '← Voltar');
  const msg = (cls, txt) => el('div', { class: cls, text: txt });
  const digitos = v => String(v || '').replace(/\D+/g, '');
  const dataBR = iso => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || ''); return m ? m[3] + '/' + m[2] + '/' + m[1] : iso; };
  const SEMANA = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
  const diaSemana = iso => SEMANA[new Date(iso + 'T12:00:00Z').getUTCDay()];
  /* depois de agendar (ou entrar na espera): onde é, que a equipe avisa pelo
     WhatsApp e com quem falar em caso de dúvida */
  function blocoInfo(local, endereco) {
    const partes = [];
    if (local || endereco) {
      const mapa = endereco ? el('a', { href: 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent((local ? local + ', ' : '') + endereco), target: '_blank', rel: 'noopener', class: 'pt-link' }, '🗺️ Ver no mapa') : null;
      partes.push(el('p', { class: 'pt-info' }, el('b', { text: '📍 Local: ' }), (local || '') + (local && endereco ? ' — ' : '') + (endereco || ''), mapa ? ' ' : '', mapa));
    }
    partes.push(el('p', { class: 'pt-info', text: '📲 ' + T('aviso_whatsapp') }));
    const ct = String(estado.cfg && estado.cfg.contato || '').trim();
    let d = digitos(ct); if (d.length === 10 || d.length === 11) d = '55' + d;
    partes.push(el('p', { class: 'pt-info' }, '💬 ' + T('duvidas').replace(/[.:]\s*$/, '') + (ct ? ': ' : '.'),
      ct ? (d.length >= 12 ? el('a', { href: 'https://wa.me/' + d, target: '_blank', rel: 'noopener', class: 'pt-link' }, ct) : el('b', { text: ct })) : null));
    return el('div', { class: 'pt-infos' }, ...partes);
  }
  /* obrig = campo obrigatório: ganha um * vermelho no rótulo */
  /* TEXTOS DO PORTAL: a clínica edita em Paciente conectado → ✏️ Textos (0041).
     Vazio = estes padrões. (Os mesmos padrões estão em portal-paciente.js.) */
  const PADRAO = {
    boas_vindas_titulo: 'Que bom ter você aqui! 😊',
    boas_vindas: 'Para mostrar os horários disponíveis, precisamos só do CPF e da data de nascimento do paciente.',
    escolha_titulo: 'Escolha o melhor dia e horário para você',
    cadastro_intro: 'Falta só um pequeno cadastro para garantirmos o seu horário — leva menos de 2 minutos. Precisamos dos seus dados para identificar você e, se for o caso, o seu plano de saúde.',
    espera_intro: 'Deixe o seu cadastro: assim que abrir uma vaga, a clínica chama você pelo celular.',
    final_obrigado: 'Obrigado pela confiança!',
    aviso_whatsapp: 'Mais informações serão dadas por nossa equipe pelo WhatsApp. Fique atento!',
    duvidas: 'Dificuldades e dúvidas? Entre em contato com a nossa equipe',
    pesquisa: 'Autorizo, de forma opcional, que os meus dados de saúde deste atendimento sejam usados em pesquisas e publicações científicas da equipe, sempre de forma ANÔNIMA — sem nome, CPF, imagem ou qualquer dado que permita me identificar. Posso retirar esta autorização a qualquer momento, falando com a clínica. Não autorizar não muda em nada o meu atendimento.'
  };
  const T = k => { const t = (estado.cfg && estado.cfg.textos) || {}; return (typeof t[k] === 'string' && t[k].trim()) ? t[k] : PADRAO[k]; };
  function campo(rotulo, input, obrig) {
    const lab = el('label', { text: rotulo });
    if (obrig) lab.appendChild(el('span', { class: 'pt-obrig', text: ' *', 'aria-hidden': 'true' }));
    return el('div', { class: 'pt-campo' }, lab, input);
  }
  function cpfValido(v) {
    const d = digitos(v);
    if (d.length !== 11 || /^(\d)\1{10}$/.test(d)) return false;
    const dv = n => { let s = 0; for (let i = 0; i < n; i++) s += +d[i] * (n + 1 - i); const r = (s * 10) % 11; return r === 10 ? 0 : r; };
    return dv(9) === +d[9] && dv(10) === +d[10];
  }
  const hojeISO = () => { const h = new Date(); return h.getFullYear() + '-' + String(h.getMonth() + 1).padStart(2, '0') + '-' + String(h.getDate()).padStart(2, '0'); };
  /* no iPhone, tocar no campo de data e fechar grava a data de HOJE: tratamos como não preenchida */
  const nascValida = v => { const i = idade(v); return i != null && i >= 0 && i <= 130 && String(v) < hojeISO(); };
  function idade(nasc) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(nasc || ''); if (!m) return null;
    const h = new Date(); let i = h.getFullYear() - +m[1];
    if (h.getMonth() + 1 < +m[2] || (h.getMonth() + 1 === +m[2] && h.getDate() < +m[3])) i--;
    return i;
  }
  const PLANOS = ['Unimed', 'Bradesco Saúde', 'Saúde Caixa', 'Cassi', 'Postal Saúde', 'Amil'];
  /* CARTEIRINHA POR FOTO (opção A, 10/12): a leitura acontece NO APARELHO do
     paciente (Tesseract, servido pelo próprio site, dentro de um worker); a
     imagem não vai a serviço nenhum de fora — só segue como anexo do pedido,
     igual aos outros documentos, e a equipe confere. */
  let ocrPromessa = null;
  function carregarOcr() {
    if (window.Tesseract) return Promise.resolve(window.Tesseract);
    if (ocrPromessa) return ocrPromessa;
    ocrPromessa = new Promise((ok, falha) => {
      const sc = document.createElement('script');
      sc.src = 'vendor/tesseract/tesseract.min.js';
      sc.onload = () => window.Tesseract ? ok(window.Tesseract) : falha(new Error('leitor indisponível'));
      sc.onerror = () => { ocrPromessa = null; falha(new Error('leitor indisponível')); };
      document.head.appendChild(sc);
    });
    return ocrPromessa;
  }
  /* reduz a foto (celular tira 12 MP) para a leitura ficar rápida */
  async function fotoReduzida(arq) {
    try {
      const bmp = await createImageBitmap(arq);
      const k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
      const c = document.createElement('canvas'); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
      c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
      return await new Promise(ok => c.toBlob(b => ok(b || arq), 'image/jpeg', 0.9));
    } catch (e) { return arq; }
  }
  const OPERADORAS = [[/unimed/i, 'Unimed'], [/bradesco/i, 'Bradesco Saúde'], [/caixa|sa[uú]de\s*caixa/i, 'Saúde Caixa'], [/cassi/i, 'Cassi'],
    [/postal/i, 'Postal Saúde'], [/amil/i, 'Amil'], [/sul\s*am[eé]rica/i, 'SulAmérica'], [/hapvida/i, 'Hapvida'], [/notre\s*dame|intermédica|intermedica/i, 'NotreDame Intermédica'],
    [/geap/i, 'GEAP'], [/petrobras|saúde petrobras/i, 'Saúde Petrobras'], [/planserv/i, 'Planserv'], [/porto\s*seguro/i, 'Porto Saúde']];
  /* do texto lido: o número mais longo (8 a 24 dígitos, com espaços/pontos/traços) e a operadora */
  function extrairCarteirinha(texto) {
    const t = String(texto || '');
    let numero = '';
    (t.match(/\d[\d .\-\/]{6,34}\d/g) || []).forEach(m => {
      const d = m.replace(/\D/g, '');
      if (d.length >= 8 && d.length <= 24 && d.length > numero.replace(/\D/g, '').length) numero = m.replace(/\s{2,}/g, ' ').trim();
    });
    const op = OPERADORAS.find(([re]) => re.test(t));
    return { numero, operadora: op ? op[1] : '', acomodacao: acomodacaoDoTexto(t), validade: validadeDoTexto(t), produto: produtoDoTexto(t) };
  }
  /* ACOMODAÇÃO do plano (18/12): apartamento / apto / individual / privativo
     → apartamento; enfermaria / coletiva(o) → enfermaria. Procura primeiro
     perto de "acomodação" / "padrão" / "quarto"; não achando, no cartão
     inteiro (aí só apartamento/apto/privativo/enfermaria). */
  function acomodacaoDoTexto(texto) {
    const t = String(texto || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    const classe = x => /\bapartamento|\bapto\b|\bindividual|\bprivativ/.test(x) ? 'apartamento' : /\benfermaria|\bcoletiv/.test(x) ? 'enfermaria' : '';
    const m = /(?:acomoda|padrao|quarto)[^\n]{0,40}/.exec(t);
    if (m && classe(m[0])) return classe(m[0]);
    /* fora do campo de acomodação, "individual"/"coletivo" costuma ser o TIPO
       DE CONTRATO (plano individual, coletivo empresarial) — não vale */
    return /\bapartamento|\bapto\b|\bprivativ/.test(t) ? 'apartamento' : /\benfermaria/.test(t) ? 'enfermaria' : '';
  }
  /* validade: dd/mm/aaaa ou mm/aaaa depois de "validade" / "válido até" */
  function validadeDoTexto(texto) {
    const m = /(?:validade|v[aá]lid[oa]\s*at[eé]|vencimento)[^\d\n]{0,15}((?:\d{2}\/)?\d{2}\/\d{4})/i.exec(String(texto || ''));
    return m ? m[1] : '';
  }
  /* produto / plano escrito no cartão ("Plano: …", "Produto: …") */
  function produtoDoTexto(texto) {
    const m = /(?:produto|plano)\s*[:\-]\s*([^\n]{3,40})/i.exec(String(texto || ''));
    return m ? m[1].replace(/\s{2,}/g, ' ').trim() : '';
  }
  async function lerCarteirinha(arq) {
    const T = await carregarOcr();
    const w = await T.createWorker('por', 1, { workerPath: 'vendor/tesseract/worker.min.js', corePath: 'vendor/tesseract/tesseract-core-lstm.wasm.js',
      langPath: 'vendor/tesseract/lang', workerBlobURL: false, gzip: true, cacheMethod: 'none' });
    try { const r = await w.recognize(await fotoReduzida(arq)); return extrairCarteirinha(r && r.data && r.data.text); }
    finally { try { await w.terminate(); } catch (e) {} }
  }
  /* celular: (73) 99999-9999 enquanto digita */
  /* (18/12) quem digita +55 73 99999-9999 (ou o celular preenche assim)
     perdia as 2 últimas casas: a máscara guardava só 11 dígitos. Agora o
     00/+55/0 da frente sai e o número fica inteiro: DDD + número. */
  const normCel = v => { let d = digitos(v); if (d.length > 11 && d.slice(0, 2) === '00') d = d.slice(2); if (d.length >= 12 && d.slice(0, 2) === '55') d = d.slice(2); if ((d.length === 11 || d.length === 12) && d[0] === '0') d = d.slice(1); return d; };
  const celValido = v => { const d = normCel(v); return d[0] !== '0' && ((d.length === 11 && d[2] === '9') || (d.length === 10 && /[2-8]/.test(d[2]))); };
  function celParcial(v) {
    const bruto = String(v || ''); let d = digitos(bruto).slice(0, 13);
    if (/^\s*\+/.test(bruto) && d.length < 12) return d ? '+' + d : '+';
    d = normCel(d).slice(0, 11);
    return d.length <= 2 ? (d ? '(' + d : '') : '(' + d.slice(0, 2) + ') ' + (d.length <= 6 ? d.slice(2) : d.slice(2, d.length - 4) + '-' + d.slice(-4));
  }
  function mascaraCel(input) {
    input.addEventListener('input', () => { input.value = celParcial(input.value); });
    return input;
  }
  /* carteirinha Unimed no formato da própria carteirinha: 0286.250100120600-4 */
  const fmtUnimed = v => { const d = digitos(v).slice(0, 17); if (d.length <= 4) return d; if (d.length <= 16) return d.slice(0, 4) + '.' + d.slice(4); return d.slice(0, 4) + '.' + d.slice(4, 16) + '-' + d.slice(16); };
  /* DATA DIGITADA (pedido dele, 10/12): dd/mm/aaaa com as barras automáticas e o
     teclado numérico, em vez do calendário do celular. .iso devolve AAAA-MM-DD
     (ou '' se a data não existir); colar AAAA-MM-DD também funciona. */
  function campoData() {
    const i = el('input', { type: 'text', inputmode: 'numeric', autocomplete: 'bday', maxlength: '10', placeholder: 'dd/mm/aaaa' });
    Object.defineProperty(i, 'iso', {
      get() { const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(i.value); if (!m) return '';
        const iso = m[3] + '-' + m[2] + '-' + m[1], dt = new Date(iso + 'T12:00:00Z');
        return !isNaN(dt) && dt.toISOString().slice(0, 10) === iso ? iso : ''; },
      set(v) { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v || '')); i.value = m ? m[3] + '/' + m[2] + '/' + m[1] : ''; }
    });
    i.addEventListener('input', () => {
      if (/^\d{4}-\d{2}-\d{2}$/.test(i.value)) { i.iso = i.value; return; }
      const d = digitos(i.value).slice(0, 8);
      i.value = d.length <= 2 ? d : d.length <= 4 ? d.slice(0, 2) + '/' + d.slice(2) : d.slice(0, 2) + '/' + d.slice(2, 4) + '/' + d.slice(4);
    });
    return i;
  }
  function mascaraCpf(input) {
    input.addEventListener('input', () => {
      const d = digitos(input.value).slice(0, 11);
      input.value = d.replace(/(\d{3})(\d)/, '$1.$2').replace(/(\d{3})\.(\d{3})(\d)/, '$1.$2.$3').replace(/(\d{3})-?(\d{1,2})$/, '$1-$2');
    });
    return input;
  }
  const b64DeArquivo = (arq) => new Promise((ok, falha) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1] || ''); r.onerror = falha; r.readAsDataURL(arq); });
  function baixar(base64, nome) {
    const bin = atob(base64), u = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    const url = URL.createObjectURL(new Blob([u], { type: 'application/pdf' }));
    const a = el('a', { href: url, download: nome }); document.body.appendChild(a); a.click();
    setTimeout(() => { a.remove(); URL.revokeObjectURL(url); }, 2000);
  }

  async function chamar(op, corpo) {
    let r, d;
    try {
      r = await fetch(URL_FN + op, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(Object.assign({ org: ORG }, corpo || {})) });
      d = await r.json().catch(() => ({}));
    } catch (e) { throw new Error('Sem conexão com a clínica. Confira a internet e tente de novo.'); }
    if (!r.ok) throw Object.assign(new Error((d && d.erro) || 'Não foi possível concluir agora.'), { restrito: !!(d && d.restrito), marcadas: d && d.conflito && Array.isArray(d.marcadas) ? d.marcadas : null });
    return d;
  }

  /* ---------- início */
  async function iniciar() {
    if (!OK_LINK) { tela(card('Link inválido', msg('pt-erro', 'Este link está incompleto. Peça à clínica um novo link.'))); return; }
    try { estado.cfg = await chamar('config'); } catch (e) { tela(card('Portal do paciente', msg('pt-erro', e.message), botao('Tentar de novo', iniciar))); return; }
    if (estado.cfg.clinica) { document.getElementById('pt-clinica').textContent = estado.cfg.clinica; document.title = estado.cfg.clinica; }
    if (estado.cfg.logo && /^data:image\/(png|jpeg|webp);base64,/.test(estado.cfg.logo)) {
      const topo = document.getElementById('pt-clinica');
      if (topo && topo.parentNode && !document.getElementById('pt-logo')) {
        const img = el('img', { id: 'pt-logo', class: 'pt-logo', alt: '' });
        img.src = estado.cfg.logo;
        topo.parentNode.insertBefore(img, topo);
      }
    }
    inicio();
  }
  function inicio() {
    const ativo = estado.cfg && estado.cfg.ativo;
    tela(card('Como podemos ajudar?', el('div', { class: 'pt-menu' },
      ativo ? botao('📅 Agendar consulta', agendarTipo) : msg('pt-aviso', 'O agendamento pelo site está pausado. Para marcar, fale com a clínica.'),
      /* (18/12) cada botão abre direto o que o paciente pediu; o antigo
         "Meus agendamentos e termo" levava todos à mesma tela e confundia */
      botao('🔁 Remarcar', () => entrar('remarcar'), 'pt-sec'),
      botao('❌ Desmarcar', () => entrar('desmarcar'), 'pt-sec'),
      botao('✍️ Assinar termo de consentimento', () => entrar('termo'), 'pt-sec'))));
  }

  /* ---------- AGENDAR ---------- */
  const ag = { tipo: '', dias: [], data: '', hora: '', local: '', espera: false, cpf: '', nasc: '' };
  /* o paciente diz o motivo: pré-anestésico (vai operar) ou consulta */
  const ROTULO = { pre: '🩺 Pré-anestésico — vou fazer uma cirurgia', consulta: '💬 Consulta', dor: '💬 Consulta de dor' };
  const rotuloDe = t => ROTULO[t.k] || t.rot;
  function agendarTipo() {
    const tipos = (estado.cfg.tipos || []);
    ag.espera = false;
    tela(voltar(inicio), card('O que você precisa?', el('p', { class: 'pt-meta', text: 'Escolha o tipo de atendimento.' }),
      el('div', { class: 'pt-menu' }, tipos.map(t => botao(rotuloDe(t), () => { ag.tipo = t.k; identificar(); }, 'pt-sec')))));
  }
  /* CPF + nascimento ANTES dos horários: quem a clínica bloqueou não vê vaga */
  function identificar() {
    const cpf = mascaraCpf(el('input', { type: 'text', inputmode: 'numeric', maxlength: '14' }));
    const nasc = campoData();
    if (ag.cpf) cpf.value = ag.cpf; if (ag.nasc) nasc.iso = ag.nasc;
    const erro = msg('pt-erro pt-oculto', '');
    const btn = botao('Continuar', seguir);
    const pronto = () => { btn.disabled = !(cpfValido(cpf.value) && !!nasc.iso); };
    [cpf, nasc].forEach(i => { i.addEventListener('input', pronto); i.addEventListener('change', pronto); });
    pronto();
    async function seguir() {
      erro.classList.add('pt-oculto');
      if (!nascValida(nasc.iso)) { erro.textContent = 'Confira a data de nascimento do paciente (ela não pode ser hoje nem no futuro).'; erro.classList.remove('pt-oculto'); nasc.focus(); return; }
      btn.disabled = true;
      try {
        const lib = await chamar('liberar', { cpf: cpf.value, nascimento: nasc.iso });
        /* paciente já conhecido: dados parcialmente ocultos para confirmar ou corrigir */
        ag.cadastro = (lib && lib.cadastro) || null;
        ag.cpf = cpf.value; ag.nasc = nasc.iso; agendarHorario();
      } catch (e) {
        if (e.restrito) { restrito(e.message); return; }
        erro.textContent = e.message; erro.classList.remove('pt-oculto'); pronto();
      }
    }
    tela(voltar(agendarTipo), card(T('boas_vindas_titulo'), el('p', { class: 'pt-meta', text: T('boas_vindas') }),
      campo('CPF do paciente', cpf, true), campo('Data de nascimento', nasc, true), erro), btn);
  }
  function restrito(texto) {
    ag.cpf = ''; ag.nasc = '';
    tela(voltar(inicio), card('Fale com a secretaria', msg('pt-aviso', texto || 'Para agendar, entre em contato com a secretaria da clínica.')));
  }
  function botaoEspera() {
    return botao('📋 Entrar na lista de espera', () => { ag.espera = true; ag.data = ''; ag.hora = ''; ag.local = ''; agendarDados(); }, 'pt-sec');
  }
  async function agendarHorario() {
    tela(voltar(inicio), card('Escolha o dia e o horário', el('p', { class: 'pt-carregando', text: 'Buscando horários livres…' })));
    try { ag.dias = (await chamar('horarios', { tipo: ag.tipo, cpf: ag.cpf, nascimento: ag.nasc })).dias || []; }
    catch (e) { if (e.restrito) { restrito(e.message); return; } tela(voltar(inicio), card('Escolha o dia e o horário', msg('pt-erro', e.message))); return; }
    if (!ag.dias.length) {
      tela(voltar(identificar), card('Sem vaga no momento', msg('pt-aviso', 'Não há horários livres agora. Entre na lista de espera: a clínica chama você assim que abrir uma vaga.'), botaoEspera()));
      return;
    }
    ag.data = ag.data && ag.dias.some(d => d.data === ag.data) ? ag.data : ag.dias[0].data;
    const linhaDias = el('div', { class: 'pt-dias' });
    const grade = el('div', { class: 'pt-horas' });
    const continuar = botao('Continuar', conferirMarcadas);
    continuar.disabled = !ag.hora;
    function pintar() {
      linhaDias.textContent = ''; grade.textContent = '';
      ag.dias.forEach(d => linhaDias.appendChild(el('button', { type: 'button', class: 'pt-dia' + (d.data === ag.data ? ' pt-sel' : ''), onclick: () => { ag.data = d.data; ag.hora = ''; continuar.disabled = true; pintar(); } },
        el('small', { text: diaSemana(d.data) }), dataBR(d.data).slice(0, 5))));
      (ag.dias.find(d => d.data === ag.data) || { horarios: [] }).horarios.forEach(h => grade.appendChild(el('button', { type: 'button', class: 'pt-hora' + (h.hora === ag.hora ? ' pt-sel' : ''),
        onclick: () => { ag.hora = h.hora; ag.local = h.local || ''; ag.endereco = h.endereco || ''; continuar.disabled = false; pintar(); } }, h.hora)));
    }
    pintar();
    tela(voltar(identificar), card(T('escolha_titulo'), linhaDias, grade), continuar,
      card('Nenhum horário serve?', el('p', { class: 'pt-meta', text: 'Entre na lista de espera com os seus dados — a clínica chama você se abrir uma vaga antes.' }), botaoEspera()));
  }
  /* JÁ TEM CONSULTA MARCADA (mesmo CPF + nascimento): mostra as duas datas e
     pergunta — manter a anterior ou ficar com a nova. Ficando com a nova, a
     anterior é desmarcada ao confirmar, e o horário dela volta a ficar livre. */
  async function conferirMarcadas() {
    ag.substituir = [];
    let ms = [];
    try { ms = (await chamar('marcadas', { cpf: ag.cpf, nascimento: ag.nasc })).marcadas || []; }
    catch (e) { if (e.restrito) { restrito(e.message); return; } ms = []; }
    if (!ms.length) { agendarDados(); return; }
    avisoMarcada(ms, () => { ag.substituir = ms.map(m => m.id); agendarDados(); }, agendarHorario);
  }
  function avisoMarcada(ms, ficarComNova, aoVoltar) {
    const quando = (d, h, local, tipo) => dataBR(d) + ' (' + diaSemana(d) + ') às ' + h + (local ? ', ' + local : '') + (tipo ? ' · ' + tipo : '');
    const presas = ms.filter(m => !m.podeAlterar);
    const manter = botao('📌 Manter a anterior', () => {
      ag.hora = ''; ag.substituir = [];
      tela(card('Sua consulta continua marcada ✅',
        ...ms.map(m => msg('pt-ok', quando(m.data, m.hora, m.local, m.tipo) + (m.protocolo ? ' — protocolo ' + m.protocolo : ''))),
        el('p', { class: 'pt-meta', text: 'Nada foi alterado. A nova data não foi marcada.' }), blocoInfo(ms[0].local || '', '')),
      botao('Voltar ao início', inicio, 'pt-sec'));
    });
    const nova = botao('🔁 Ficar com a data nova', ficarComNova, 'pt-sec');
    tela(voltar(aoVoltar),
      card('⚠️ Você já tem consulta marcada',
        msg('pt-aviso', ms.length > 1 ? 'Encontramos estas consultas marcadas com o seu CPF:' : 'Encontramos uma consulta marcada com o seu CPF:'),
        ...ms.map(m => el('div', { class: 'pt-item' }, el('b', { text: '📅 Já marcada: ' }), quando(m.data, m.hora, m.local, m.tipo))),
        el('div', { class: 'pt-item' }, el('b', { text: '🆕 Data nova: ' }), quando(ag.data, ag.hora, ag.local, '')),
        presas.length ? msg('pt-erro', 'A consulta de ' + presas.map(m => dataBR(m.data) + ' às ' + m.hora).join(', ') +
          ' está perto demais para ser trocada pelo site' + (estado.cfg.prazoAlteracaoH ? ' (prazo de ' + estado.cfg.prazoAlteracaoH + ' h)' : '') + '. Para trocar, fale com a clínica.')
          : el('p', { class: 'pt-meta', text: 'Ficando com a data nova, a consulta anterior é desmarcada e o horário dela fica livre para outro paciente.' })),
      manter, presas.length ? null : nova);
  }
  function agendarDados() {
    const f = {
      nome: el('input', { type: 'text', autocomplete: 'name', maxlength: '120' }),
      cpf: mascaraCpf(el('input', { type: 'text', inputmode: 'numeric', autocomplete: 'off', maxlength: '14' })),
      nascimento: campoData(),
      celular: mascaraCel(el('input', { type: 'tel', inputmode: 'numeric', autocomplete: 'tel', maxlength: '20', placeholder: '(73) 99999-9999' })),
      pagamento: el('select', {}, el('option', { value: '', text: '— escolha —' }), el('option', { value: 'particular', text: 'Particular' }),
        ...PLANOS.map(p => el('option', { value: p, text: p })), el('option', { value: 'outro', text: 'Outro plano de saúde' })),
      plano: el('input', { type: 'text', maxlength: '80' }), carteirinha: el('input', { type: 'text', maxlength: '40' }),
      fotoCart: el('input', { type: 'file', accept: 'image/*', capture: 'environment', class: 'pt-oculto' }),
      especial: el('input', { type: 'checkbox' }),
      respNome: el('input', { type: 'text', maxlength: '120' }),
      respCpf: mascaraCpf(el('input', { type: 'text', inputmode: 'numeric', maxlength: '14' })),
      lgpd: el('input', { type: 'checkbox' }),
      anexos: el('input', { type: 'file', accept: 'image/*,application/pdf', multiple: true }),
      cirurgia: el('input', { type: 'checkbox' }),
      naoPesquisa: el('input', { type: 'checkbox' }),
      acomodacao: el('select', {}, el('option', { value: '', text: '— escolha —' }), el('option', { value: 'apartamento', text: '🏨 Apartamento' }),
        el('option', { value: 'enfermaria', text: '🛏️ Enfermaria' }), el('option', { value: 'nao_sei', text: 'Não sei' })),
      site: el('input', { type: 'text', tabindex: '-1', autocomplete: 'off', class: 'pt-oculto', 'aria-hidden': 'true' })
    };
    if (ag.cpf) f.cpf.value = ag.cpf;
    /* JÁ CONHECIDO: nome e plano preenchidos; celular e carteirinha aparecem
       parcialmente ocultos — se estiver certo, segue; se não, ✏️ Corrigir */
    const conhecido = ag.cadastro && ag.cpf && digitos(f.cpf.value) === digitos(ag.cpf) ? ag.cadastro : null;
    let salvoCel = false, salvoCart = false;
    if (conhecido) {
      f.nome.value = conhecido.nome || '';
      if (conhecido.pagamento === 'plano' && conhecido.plano) {
        if (PLANOS.indexOf(conhecido.plano) >= 0) f.pagamento.value = conhecido.plano; else { f.pagamento.value = 'outro'; f.plano.value = conhecido.plano; }
      } else if (conhecido.pagamento === 'particular') f.pagamento.value = 'particular';
      if (conhecido.celular) { salvoCel = true; f.celular.value = conhecido.celular; f.celular.readOnly = true; }
      if (conhecido.carteirinha && conhecido.pagamento === 'plano') { salvoCart = true; f.carteirinha.value = conhecido.carteirinha; f.carteirinha.readOnly = true; }
    }
    const corrigir = (inp, qual) => el('button', { type: 'button', class: 'pt-corrigir', onclick: () => {
      if (qual === 'cel') salvoCel = false; else salvoCart = false;
      inp.readOnly = false; inp.value = ''; inp.focus(); } }, '✏️ Corrigir');
    if (ag.nasc) f.nascimento.iso = ag.nasc;
    /* particular não tem carteirinha; plano da lista pede só a carteirinha; "Outro" pede também o nome */
    const ehPlano = () => !!f.pagamento.value && f.pagamento.value !== 'particular';
    const nomePlano = () => f.pagamento.value === 'outro' ? f.plano.value.trim() : (ehPlano() ? f.pagamento.value : '');
    const campoNomePlano = campo('Nome do plano', f.plano, true);
    /* carteirinha: digitar OU tirar foto (a leitura preenche; se não ler, a foto vai e a equipe confere) */
    let fotoCarteirinha = null;
    let lidoDaFoto = { acomodacao: '', validade: '', produto: '' };
    const estadoFoto = el('p', { class: 'pt-meta pt-oculto' });
    const btnFoto = el('button', { type: 'button', class: 'pt-btn pt-sec pt-foto', onclick: () => f.fotoCart.click() }, '📷 Enviar foto da carteirinha (em vez de digitar)');
    f.fotoCart.addEventListener('change', async () => {
      const arq = f.fotoCart.files && f.fotoCart.files[0]; if (!arq) return;
      if (arq.size > 15 * 1024 * 1024) { estadoFoto.textContent = 'Foto muito grande. Tente outra.'; estadoFoto.classList.remove('pt-oculto'); return; }
      fotoCarteirinha = arq;
      try { const red = await fotoReduzida(arq); fotoCarteirinha = red; fotoCarteirinha.name = 'Carteirinha do plano.jpg'; } catch (e) {}
      btnFoto.textContent = '📷 Trocar a foto da carteirinha';
      estadoFoto.textContent = '🔎 Lendo a carteirinha… (no seu aparelho; pode levar alguns segundos)'; estadoFoto.classList.remove('pt-oculto');
      atualizar();
      try {
        const r = await lerCarteirinha(arq);
        if (r.numero && !f.carteirinha.value.trim()) f.carteirinha.value = (r.operadora === 'Unimed' || f.pagamento.value === 'Unimed') && digitos(r.numero).length >= 16 ? fmtUnimed(r.numero) : r.numero;
        if (r.operadora && (!f.pagamento.value || f.pagamento.value === 'particular')) {
          if (PLANOS.indexOf(r.operadora) >= 0) f.pagamento.value = r.operadora; else { f.pagamento.value = 'outro'; if (!f.plano.value.trim()) f.plano.value = r.operadora; }
        }
        lidoDaFoto = { acomodacao: r.acomodacao || '', validade: r.validade || '', produto: r.produto || '' };
        if (r.acomodacao && (!f.acomodacao.value || f.acomodacao.value === 'nao_sei')) f.acomodacao.value = r.acomodacao;
        const extras = [r.acomodacao ? 'acomodação: ' + r.acomodacao : '', r.validade ? 'validade ' + r.validade : ''].filter(Boolean).join(' · ');
        estadoFoto.textContent = r.numero ? '✅ Lemos: ' + (r.operadora ? r.operadora + ' · ' : '') + 'nº ' + r.numero + (extras ? ' · ' + extras : '') + '. Confira e corrija se precisar — a foto também vai para a equipe.'
          : '📎 Não deu para ler o número, mas tudo bem: a foto vai junto e a nossa equipe confere. Se preferir, digite.';
      } catch (e) {
        estadoFoto.textContent = '📎 Foto recebida. A nossa equipe confere a carteirinha pela imagem. Se preferir, digite o número.';
      }
      atualizar();
    });
    const campoCart = campo('Número da carteirinha', f.carteirinha, true);
    if (salvoCart) { const b = corrigir(f.carteirinha, 'cart'); b.addEventListener('click', () => b.remove()); campoCart.appendChild(b); }
    /* (18/12) acomodação do plano perguntada direto (a foto, se vier, já marca) */
    const blocoPlano = el('div', { class: 'pt-oculto' }, campoNomePlano, campoCart, btnFoto, f.fotoCart, estadoFoto,
      campo('Acomodação do seu plano', f.acomodacao, false));
    const campoCel = campo('Celular (WhatsApp)', f.celular, true);
    if (salvoCel) { const b = corrigir(f.celular, 'cel'); b.addEventListener('click', () => b.remove()); campoCel.appendChild(b); }
    /* trocou CPF ou nascimento: os dados guardados não são mais desta pessoa */
    const esquecer = () => {
      if (salvoCel) { salvoCel = false; f.celular.readOnly = false; f.celular.value = ''; const b = campoCel.querySelector('.pt-corrigir'); if (b) b.remove(); }
      if (salvoCart) { salvoCart = false; f.carteirinha.readOnly = false; f.carteirinha.value = ''; const b = campoCart.querySelector('.pt-corrigir'); if (b) b.remove(); }
    };
    f.cpf.addEventListener('input', () => { if (conhecido && digitos(f.cpf.value) !== digitos(ag.cpf)) esquecer(); });
    f.nascimento.addEventListener('input', () => { if (conhecido && f.nascimento.iso !== ag.nasc) esquecer(); });
    /* com Unimed, a carteirinha vai sendo formatada com ponto e traço ao digitar */
    f.carteirinha.addEventListener('input', () => { if (!f.carteirinha.readOnly && f.pagamento.value === 'Unimed') f.carteirinha.value = fmtUnimed(f.carteirinha.value); });
    /* trocou de plano: a carteirinha guardada não serve mais */
    f.pagamento.addEventListener('change', () => {
      if (salvoCart && nomePlano() !== (conhecido && conhecido.plano)) { salvoCart = false; f.carteirinha.readOnly = false; f.carteirinha.value = ''; const b = campoCart.querySelector('.pt-corrigir'); if (b) b.remove(); }
    });
    const blocoResp = el('div', { class: 'pt-oculto' }, msg('pt-aviso', 'Paciente menor de 18 anos ou que precisa de responsável: informe o responsável.'),
      campo('Nome completo do responsável', f.respNome, true), campo('CPF do responsável', f.respCpf, true));
    const erro = msg('pt-erro pt-oculto', '');
    const rotBtn = ag.espera ? 'Entrar na lista de espera' : 'Agendar';
    /* o botão fica sempre tocável: se faltar algo, ele diz o quê e marca o campo em vermelho */
    const btn = botao(rotBtn, enviar);
    let tentou = false;
    function precisaResp() { const i = idade(f.nascimento.iso); return f.especial.checked || (i != null && i < 18); }
    function faltando() {
      const cel = digitos(f.celular.value), l = [];
      if (f.nome.value.trim().split(/\s+/).length < 2) l.push([f.nome, 'Nome completo (nome e sobrenome)']);
      if (!cpfValido(f.cpf.value)) l.push([f.cpf, 'CPF válido']);
      if (!nascValida(f.nascimento.iso)) l.push([f.nascimento, 'Data de nascimento (não pode ser hoje nem no futuro)']);
      if (!salvoCel && !celValido(cel)) l.push([f.celular, 'Celular com DDD (sem o +55), por exemplo (73) 99999-9999']);
      if (!f.pagamento.value) l.push([f.pagamento, 'Plano de saúde ou particular']);
      if (f.pagamento.value === 'outro' && !f.plano.value.trim()) l.push([f.plano, 'Nome do plano']);
      if (ehPlano() && !salvoCart && !f.carteirinha.value.trim() && !fotoCarteirinha) l.push([f.carteirinha, 'Número da carteirinha (ou a foto)']);
      if (precisaResp() && f.respNome.value.trim().split(/\s+/).length < 2) l.push([f.respNome, 'Nome completo do responsável']);
      if (precisaResp() && !cpfValido(f.respCpf.value)) l.push([f.respCpf, 'CPF do responsável']);
      if (!f.lgpd.checked) l.push([f.lgpd, 'Aceite da LGPD (marque a caixa no final)']);
      return l;
    }
    const valido = () => !faltando().length;
    function atualizar() {
      blocoPlano.classList.toggle('pt-oculto', !ehPlano());
      campoNomePlano.classList.toggle('pt-oculto', f.pagamento.value !== 'outro');
      blocoResp.classList.toggle('pt-oculto', !precisaResp());
      const falta = faltando(), campos = falta.map(x => x[0]);
      Object.values(f).forEach(i => { const alvo = i.type === 'checkbox' ? i.parentNode : i; if (alvo && alvo.classList) alvo.classList.toggle('pt-falta', tentou && campos.indexOf(i) >= 0); });
      btn.classList.toggle('pt-incompleto', !!falta.length);
      if (tentou && !falta.length) erro.classList.add('pt-oculto');
      else if (tentou) erro.textContent = 'Falta preencher: ' + falta.map(x => x[1]).join(' · ');
    }
    Object.values(f).forEach(i => { i.addEventListener('input', atualizar); i.addEventListener('change', atualizar); });
    async function enviar() {
      const falta = faltando();
      if (falta.length) {
        tentou = true; atualizar(); erro.classList.remove('pt-oculto');
        try { falta[0][0].scrollIntoView({ block: 'center', behavior: 'smooth' }); falta[0][0].focus({ preventScroll: true }); } catch (e) {}
        return;
      }
      btn.disabled = true; btn.textContent = ag.espera ? 'Enviando…' : 'Agendando…'; erro.classList.add('pt-oculto');
      try {
        const dados = { tipo: ag.tipo, nome: f.nome.value, cpf: f.cpf.value, nascimento: f.nascimento.iso,
          celular: salvoCel ? '' : normCel(f.celular.value), usar_celular_salvo: salvoCel,
          pagamento: ehPlano() ? 'plano' : 'particular', plano: nomePlano(), carteirinha: ehPlano() && !salvoCart ? f.carteirinha.value : '', usar_carteirinha_salva: !!(ehPlano() && salvoCart),
          carteirinha_foto: !!(ehPlano() && fotoCarteirinha), especial: f.especial.checked,
          acomodacao: ehPlano() && (f.acomodacao.value === 'apartamento' || f.acomodacao.value === 'enfermaria') ? f.acomodacao.value : '', carteirinha_validade: ehPlano() && fotoCarteirinha ? lidoDaFoto.validade : '',
          carteirinha_produto: ehPlano() && fotoCarteirinha ? lidoDaFoto.produto : '',
          responsavel_nome: f.respNome.value, responsavel_cpf: f.respCpf.value, lgpd: f.lgpd.checked, pesquisa: f.lgpd.checked && !f.naoPesquisa.checked, site: f.site.value };
        const dadosEspera = Object.assign({}, dados);
        const r = ag.espera ? await chamar('espera', Object.assign(dados, { cirurgia_proxima_semana: f.cirurgia.checked }))
          : await chamar('agendar', Object.assign(dados, { data: ag.data, hora: ag.hora },
            ag.substituir && ag.substituir.length ? { decisao: 'nova', substituir: ag.substituir } : {}));
        const arquivos = (ehPlano() && fotoCarteirinha ? [fotoCarteirinha] : []).concat(Array.from(f.anexos.files || [])).slice(0, 5);
        const res = ag.espera ? card('Pronto! Você está na lista de espera ✅',
          msg('pt-ok', 'Recebemos o seu cadastro. Assim que abrir uma vaga, a clínica chama você pelo celular' + (f.cirurgia.checked ? ' — e já sabemos que a sua cirurgia está prevista para a próxima semana.' : '.')), blocoInfo('', '')) : card(r.status === 'confirmado' ? 'Tudo certo! Sua consulta está marcada ✅' : 'Tudo certo! Recebemos o seu pedido ✅',
          msg('pt-ok', (r.status === 'confirmado' ? 'Sua consulta está confirmada' : 'O seu horário está reservado e a clínica vai confirmar em breve') + ': ' + dataBR(r.data) + ' às ' + r.hora + (r.local ? ', ' + r.local : '') + '. ' + T('final_obrigado')),
          Array.isArray(r.trocadas) && r.trocadas.length ? msg('pt-aviso', '🔁 Consulta anterior desmarcada: ' + r.trocadas.map(m => dataBR(m.data) + ' às ' + m.hora).join(', ') + '. O horário dela ficou livre.') : null,
          blocoInfo(r.local || ag.local || '', r.endereco || ag.endereco || ''),
          el('p', { class: 'pt-meta', text: 'Protocolo: ' + r.protocolo }),
          el('p', { class: 'pt-meta', text: 'Para remarcar, desmarcar ou assinar o termo, volte a este mesmo link e entre com CPF e data de nascimento.' }),
          ag.espera ? null : querMaisCedo(dadosEspera));
        ag.substituir = [];
        const prog = el('p', { class: 'pt-meta' });
        tela(res, prog, botao('Voltar ao início', inicio, 'pt-sec'));
        for (let i = 0; i < arquivos.length; i++) {
          prog.textContent = 'Enviando documento ' + (i + 1) + ' de ' + arquivos.length + '…';
          try {
            if (arquivos[i].size > 5 * 1024 * 1024) { prog.textContent = arquivos[i].name + ': maior que 5 MB, não enviado.'; continue; }
            await chamar('anexo', { protocolo: r.protocolo, token: r.anexoToken, nome: arquivos[i].name, arquivo: await b64DeArquivo(arquivos[i]) });
          } catch (e) { prog.textContent = arquivos[i].name + ': ' + e.message; }
        }
        if (arquivos.length) prog.textContent = '📎 Documentos enviados.';
      } catch (e) {
        if (e.restrito) { restrito(e.message); return; }
        btn.textContent = rotBtn; btn.disabled = false; atualizar();
        /* o CPF do cadastro tem consulta marcada (ou mudou desde a escolha da data) */
        if (e.marcadas && e.marcadas.length) {
          avisoMarcada(e.marcadas, () => { ag.substituir = e.marcadas.map(m => m.id); mostrarFormulario(); enviar(); }, mostrarFormulario);
          return;
        }
        erro.textContent = e.message; erro.classList.remove('pt-oculto');
        if (!ag.espera && /ocupado|disponível/.test(e.message)) { ag.hora = ''; setTimeout(agendarHorario, 1800); }
      }
    }
    const tipoEsc = (estado.cfg.tipos || []).find(t => t.k === ag.tipo);
    const cabeca = ag.espera
      ? [msg('pt-aviso', '📋 Lista de espera' + (tipoEsc ? ' — ' + rotuloDe(tipoEsc) : '') + '. ' + T('espera_intro')),
        el('label', { class: 'pt-check pt-destaque' }, f.cirurgia, el('span', { text: '🗓️ Minha cirurgia está prevista para a próxima semana' }))]
      : [msg('pt-ok', '🎉 Ótima escolha! ' + dataBR(ag.data) + ' às ' + ag.hora + (ag.local ? ', ' + ag.local : '') + (ag.endereco ? ' (' + ag.endereco + ')' : '') + (tipoEsc ? ' · ' + rotuloDe(tipoEsc) : '') + '.'),
        el('p', { class: 'pt-meta', text: T('cadastro_intro') })];
    if (conhecido) cabeca.push(msg('pt-ok', '👋 Que bom ver você de novo, ' + String(conhecido.nome || '').split(' ')[0] + '! Já preenchemos com os seus dados — confira e, se algo mudou, toque em ✏️ Corrigir.'));
    const mostrarFormulario = () => tela(voltar(ag.espera ? agendarTipo : agendarHorario),
      card(ag.espera ? 'Seu cadastro' : 'Falta pouco! Seu cadastro', ...cabeca,
        el('p', { class: 'pt-meta', text: 'Campos com * são obrigatórios.' }),
        campo('Nome completo', f.nome, true), campo('CPF', f.cpf, true), campo('Data de nascimento', f.nascimento, true), campoCel,
        campo('Plano de saúde ou particular', f.pagamento, true), blocoPlano,
        el('label', { class: 'pt-check' }, f.especial, el('span', { text: 'Paciente com necessidades especiais / precisa de responsável' })), blocoResp, f.site),
      card('Documentos (opcional)', el('p', { class: 'pt-meta', text: 'Foto ou PDF de CNH, RG e carteirinha do plano — até 5 arquivos de 5 MB.' }), f.anexos),
      /* (18/12) LGPD e pesquisa no MESMO aceite: os dois textos na caixa que
         rola; no fim dela, o "não autorizo" da pesquisa (desmarcado) */
      card('Proteção de dados (LGPD) e pesquisa', el('div', { class: 'pt-lgpd' },
          el('div', { text: estado.cfg.lgpd || 'Seus dados (nome, CPF, nascimento, celular, plano e documentos enviados) serão usados exclusivamente pela clínica para agendar e realizar o seu atendimento, guardados com segurança e não compartilhados com terceiros, exceto quando exigido por lei ou pelo seu plano de saúde.' }),
          el('div', { class: 'pt-pesquisa' }, el('b', { text: '🔬 Pesquisa científica' }), el('div', { text: T('pesquisa') }),
            el('label', { class: 'pt-check pt-nao-pesquisa' }, f.naoPesquisa, el('span', { text: 'Não autorizo o uso dos meus dados em pesquisa científica.' })))),
        el('label', { class: 'pt-check' }, f.lgpd, el('span', { text: 'Li e concordo com o tratamento dos meus dados conforme a LGPD e com a pesquisa científica descrita acima.' }), el('span', { class: 'pt-obrig', text: ' *' }))),
      erro, btn);
    mostrarFormulario();
  }

  /* (18/12) já agendou, mas quer uma data mais próxima: entra também na
     lista de espera com os mesmos dados; a consulta marcada continua valendo */
  function querMaisCedo(dados) {
    const box = el('div', { class: 'pt-item' });
    const b = botao('📋 Quero uma data mais próxima: me avise se abrir vaga', async () => {
      b.disabled = true; b.textContent = 'Enviando…';
      try {
        await chamar('espera', Object.assign({}, dados, { cirurgia_proxima_semana: false }));
        box.textContent = ''; box.appendChild(msg('pt-ok', '✅ Você também está na lista de espera. Se abrir uma vaga antes, a clínica chama você pelo celular — a consulta marcada continua valendo.'));
      } catch (e) { b.disabled = false; b.textContent = '📋 Quero uma data mais próxima: me avise se abrir vaga'; box.appendChild(msg('pt-erro', e.message)); }
    }, 'pt-sec');
    box.appendChild(b);
    return box;
  }

  /* ---------- ENTRAR (CPF + nascimento) ---------- */
  function entrar(modo) {
    estado.modo = modo === 'remarcar' || modo === 'desmarcar' || modo === 'termo' ? modo : 'termo';
    const cpf = mascaraCpf(el('input', { type: 'text', inputmode: 'numeric', maxlength: '14' }));
    const nasc = campoData();
    const erro = msg('pt-erro pt-oculto', '');
    const btn = botao('Entrar', async () => {
      btn.disabled = true; erro.classList.add('pt-oculto');
      try { const r = await chamar('entrar', { cpf: cpf.value, nascimento: nasc.iso }); estado.sessao = r.sessao; estado.area = r; area(true); }
      catch (e) { erro.textContent = e.message; erro.classList.remove('pt-oculto'); btn.disabled = false; }
    });
    const atualizar = () => { btn.disabled = !(cpfValido(cpf.value) && !!nasc.iso); };
    [cpf, nasc].forEach(i => { i.addEventListener('input', atualizar); i.addEventListener('change', atualizar); });
    atualizar();
    tela(voltar(inicio), card('Identifique-se', el('p', { class: 'pt-meta', text: 'Informe o CPF e a data de nascimento do paciente.' }),
      campo('CPF do paciente', cpf), campo('Data de nascimento', nasc), erro, btn));
  }
  async function recarregarArea() {
    try { estado.area = Object.assign({ sessao: estado.sessao }, await chamar('meus', { sessao: estado.sessao })); area(); }
    catch (e) { estado.sessao = ''; entrar(); }
  }
  /* ÁREA DO PACIENTE por assunto: Remarcar, Desmarcar ou Termo. Com uma
     coisa só a fazer, vai direto (direto = true só logo depois de entrar). */
  function area(direto) {
    direto = direto === true;
    const a = estado.area || {}, modo = estado.modo || 'termo';
    const STATUS = { aguardando: 'aguardando confirmação da clínica', confirmado: 'confirmado' };
    const todos = a.agendamentos || [];
    const inicioBtn = botao('Voltar ao início', () => { estado.sessao = ''; inicio(); }, 'pt-sec');
    const ola = card('Olá' + (a.primeiroNome ? ', ' + a.primeiroNome : '') + '!');
    const sair = voltar(() => { estado.sessao = ''; inicio(); });
    const prazo = el('span', { class: 'pt-meta', text: 'Alterações só com a clínica (prazo de ' + (a.prazoAlteracaoH || 0) + ' h).' });
    const linhaAg = (p, acao) => el('div', { class: 'pt-item' },
      el('b', { text: dataBR(p.data) + ' às ' + p.hora + ' — ' + p.tipo }),
      el('span', { class: 'pt-meta', text: (p.local ? p.local + ' · ' : '') + (STATUS[p.status] || p.status) }), el('br'),
      p.podeAlterar ? acao : prazo);
    if (modo === 'remarcar') {
      const ags = todos.filter(p => !p.espera);
      const podem = ags.filter(p => p.podeAlterar);
      if (direto && ags.length === 1 && podem.length === 1) { remarcar(podem[0]); return; }
      tela(sair, ola, card('Remarcar', ags.length ? ags.map(p => linhaAg(p, botao('🔁 Remarcar este', () => remarcar(p), 'pt-sec pt-peq')))
        : msg('pt-aviso', 'Você não tem consulta marcada. Para marcar, volte ao início e toque em 📅 Agendar consulta.')), inicioBtn);
      return;
    }
    if (modo === 'desmarcar') {
      const podem = todos.filter(p => p.espera || p.podeAlterar);
      if (direto && todos.length === 1 && podem.length === 1) { desmarcar(podem[0]); return; }
      tela(sair, ola, card('Desmarcar', todos.length ? todos.map(p => p.espera ? el('div', { class: 'pt-item' },
          el('b', { text: '📋 Lista de espera — ' + p.tipo }),
          el('span', { class: 'pt-meta', text: (p.cirurgiaProximaSemana ? '🗓️ cirurgia prevista para a próxima semana · ' : '') + 'a clínica chama você quando abrir uma vaga' }), el('br'),
          botao('Sair da lista de espera', () => desmarcar(p), 'pt-perigo pt-peq'))
        : linhaAg(p, botao('❌ Desmarcar esta', () => desmarcar(p), 'pt-perigo pt-peq')))
        : msg('pt-aviso', 'Você não tem consulta marcada nem está na lista de espera.')), inicioBtn);
      return;
    }
    const docs = a.documentos || [];
    const pend = docs.filter(d => d.tipo === 'tcle' && !d.assinado);
    if (direto && pend.length === 1) { abrirTermo(pend[0]); return; }
    tela(sair, ola, card('Termo de consentimento', docs.length ? docs.map(d => el('div', { class: 'pt-item' },
      el('b', { text: d.titulo }),
      el('span', { class: 'pt-meta', text: d.assinado ? 'assinado ✅' : d.tipo === 'tcle' ? 'aguardando a sua assinatura' : 'disponível' }), el('br'),
      d.tipo === 'tcle' && !d.assinado ? botao('✍️ Ler e assinar', () => abrirTermo(d), 'pt-peq') : botao('⬇️ Baixar', () => baixarDoc(d), 'pt-sec pt-peq')))
      : el('p', { class: 'pt-meta', text: 'Nenhum termo para assinar no momento. Quando a clínica enviar, ele aparece aqui.' })), inicioBtn);
  }
  async function remarcar(p) {
    tela(voltar(area), card('Remarcar', el('p', { class: 'pt-carregando', text: 'Buscando horários livres…' })));
    let dias = [];
    const tipoK = (estado.cfg.tipos || []).find(t => t.rot === p.tipo) || (estado.cfg.tipos || [])[0];
    try { dias = (await chamar('horarios', { tipo: tipoK ? tipoK.k : '', sessao: estado.sessao })).dias || []; }
    catch (e) { if (e.restrito) { restrito(e.message); return; } tela(voltar(area), card('Remarcar', msg('pt-erro', e.message))); return; }
    if (!dias.length) { tela(voltar(area), card('Remarcar', msg('pt-aviso', 'Não há horários livres no momento.'))); return; }
    let data = dias[0].data, hora = '';
    const linha = el('div', { class: 'pt-dias' }), grade = el('div', { class: 'pt-horas' });
    const erro = msg('pt-erro pt-oculto', '');
    const ok = botao('Confirmar novo horário', async () => {
      ok.disabled = true;
      try { await chamar('remarcar', { sessao: estado.sessao, id: p.id, data, hora }); await recarregarArea(); }
      catch (e) { erro.textContent = e.message; erro.classList.remove('pt-oculto'); ok.disabled = false; }
    });
    ok.disabled = true;
    function pintar() {
      linha.textContent = ''; grade.textContent = '';
      dias.forEach(d => linha.appendChild(el('button', { type: 'button', class: 'pt-dia' + (d.data === data ? ' pt-sel' : ''), onclick: () => { data = d.data; hora = ''; ok.disabled = true; pintar(); } },
        el('small', { text: diaSemana(d.data) }), dataBR(d.data).slice(0, 5))));
      (dias.find(d => d.data === data) || { horarios: [] }).horarios.forEach(h => grade.appendChild(el('button', { type: 'button', class: 'pt-hora' + (h.hora === hora ? ' pt-sel' : ''), onclick: () => { hora = h.hora; ok.disabled = false; pintar(); } }, h.hora)));
    }
    pintar();
    tela(voltar(area), card('Remarcar', msg('pt-aviso', 'Atual: ' + dataBR(p.data) + ' às ' + p.hora), linha, grade), erro, ok);
  }
  function desmarcar(p) {
    const motivo = el('input', { type: 'text', maxlength: '200', placeholder: 'opcional' });
    const erro = msg('pt-erro pt-oculto', '');
    const btn = botao(p.espera ? 'Sim, sair da lista' : 'Sim, desmarcar', async () => {
      btn.disabled = true;
      try { await chamar('desmarcar', { sessao: estado.sessao, id: p.id, motivo: motivo.value }); await recarregarArea(); }
      catch (e) { erro.textContent = e.message; erro.classList.remove('pt-oculto'); btn.disabled = false; }
    }, 'pt-perigo');
    tela(voltar(area), card(p.espera ? 'Sair da lista de espera' : 'Desmarcar consulta', msg('pt-aviso', p.espera ? 'Tem certeza que quer sair da lista de espera?' : 'Tem certeza que quer desmarcar a consulta de ' + dataBR(p.data) + ' às ' + p.hora + '?'),
      campo('Motivo', motivo), erro, btn));
  }
  async function baixarDoc(d) {
    try { const r = await chamar('documento', { sessao: estado.sessao, id: d.id }); baixar(r.pdf, (d.titulo || 'documento').replace(/[^\w\-]+/g, '_') + (r.assinado ? '_assinado' : '') + '.pdf'); }
    catch (e) { alert(e.message); }
  }

  /* ---------- TERMO: ler o PDF e escolher como assinar ---------- */
  let pdfjs = null;
  async function renderizarPdf(base64, host, aoFim) {
    host.textContent = 'Abrindo o termo…';
    if (!pdfjs) { const base = new URL('vendor/pdfjs/', location.href).href; pdfjs = await import(base + 'pdf.min.mjs'); pdfjs.GlobalWorkerOptions.workerSrc = base + 'pdf.worker.min.mjs'; }
    const bin = atob(base64), u = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    const doc = await pdfjs.getDocument({ data: u, isEvalSupported: false }).promise;
    host.textContent = '';
    for (let n = 1; n <= doc.numPages; n++) {
      const pag = await doc.getPage(n);
      const vp = pag.getViewport({ scale: 1.6 });
      const c = el('canvas'); c.width = vp.width; c.height = vp.height;
      host.appendChild(c);
      await pag.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
    }
    const verFim = () => { if (host.scrollTop + host.clientHeight >= host.scrollHeight - 30) { aoFim(); host.removeEventListener('scroll', verFim); } };
    host.addEventListener('scroll', verFim); setTimeout(verFim, 300);
  }
  async function abrirTermo(d) {
    tela(voltar(area), card(d.titulo, el('p', { class: 'pt-carregando', text: 'Abrindo o termo…' })));
    let r;
    try { r = await chamar('documento', { sessao: estado.sessao, id: d.id }); } catch (e) { tela(voltar(area), card(d.titulo, msg('pt-erro', e.message))); return; }
    const visor = el('div', { class: 'pt-pdf' });
    const leu = el('input', { type: 'checkbox', disabled: true });
    const dica = el('p', { class: 'pt-meta', text: 'Role o termo até o fim para continuar.' });
    const opcoes = el('div', { class: 'pt-menu pt-oculto' },
      botao('✍️ Assinar aqui (desenho + selfie)', () => assinarSoft(d, r.hash)),
      botao('🏛️ Assinar pelo gov.br', () => assinarGov(d, r.pdf), 'pt-sec'));
    leu.addEventListener('change', () => opcoes.classList.toggle('pt-oculto', !leu.checked));
    tela(voltar(area), card(d.titulo, visor, dica, el('label', { class: 'pt-check' }, leu, el('span', { text: 'Li, compreendi e concordo com este termo.' }))), opcoes);
    try { await renderizarPdf(r.pdf, visor, () => { leu.disabled = false; dica.textContent = 'Marque a caixa abaixo para escolher como assinar.'; }); }
    catch (e) { visor.textContent = 'Não foi possível mostrar o termo aqui. '; visor.appendChild(botao('⬇️ Baixar para ler', () => baixar(r.pdf, 'termo.pdf'), 'pt-sec pt-peq')); leu.disabled = false; }
  }
  function quadroAssinatura() {
    const c = el('canvas', { class: 'pt-quadro' });
    let ctx = null, desenhando = false, tracos = 0;
    const ajustar = () => { const r = c.getBoundingClientRect(); const dpr = window.devicePixelRatio || 1; c.width = Math.round(r.width * dpr); c.height = Math.round(r.height * dpr);
      ctx = c.getContext('2d'); ctx.scale(dpr, dpr); ctx.lineWidth = 2.4; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = '#111'; tracos = 0; };
    const pos = e => { const r = c.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
    c.addEventListener('pointerdown', e => { if (!ctx) ajustar(); desenhando = true; c.setPointerCapture(e.pointerId); const [x, y] = pos(e); ctx.beginPath(); ctx.moveTo(x, y); e.preventDefault(); });
    c.addEventListener('pointermove', e => { if (!desenhando) return; const [x, y] = pos(e); ctx.lineTo(x, y); ctx.stroke(); tracos++; e.preventDefault(); });
    ['pointerup', 'pointercancel'].forEach(t => c.addEventListener(t, () => { desenhando = false; c.dispatchEvent(new Event('assinou')); }));
    return { c, limpar: () => ajustar(), vazio: () => tracos < 8, png: () => c.toDataURL('image/png').split(',')[1], preparar: ajustar };
  }
  function reduzirFoto(arq) {
    return new Promise((ok, falha) => {
      const url = URL.createObjectURL(arq), img = new Image();
      img.onload = () => { const max = 1024, esc = Math.min(1, max / Math.max(img.width, img.height)); const c = document.createElement('canvas');
        c.width = Math.round(img.width * esc); c.height = Math.round(img.height * esc); c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url); ok(c.toDataURL('image/jpeg', 0.82)); };
      img.onerror = () => { URL.revokeObjectURL(url); falha(new Error('Não consegui ler a foto. Tire de novo.')); };
      img.src = url;
    });
  }
  function assinarSoft(d, hash) {
    const q = quadroAssinatura();
    const nome = el('input', { type: 'text', maxlength: '120', autocomplete: 'name' });
    /* QUEM ASSINA: o próprio paciente, ou um terceiro / responsável (paciente
       com dificuldade com o celular, menor de idade…) que se identifica aqui */
    const euMesmo = el('input', { type: 'radio', name: 'pt-quem', value: 'paciente' });
    const terceiro = el('input', { type: 'radio', name: 'pt-quem', value: 'terceiro' });
    const respCpf = mascaraCpf(el('input', { type: 'text', inputmode: 'numeric', maxlength: '14' }));
    const tNasc = campoData();
    const vinculo = el('input', { type: 'text', maxlength: '60', placeholder: 'Ex.: filha, esposo, mãe, cuidadora' });
    const blocoResp = el('div', { class: 'pt-oculto pt-terceiro' },
      el('p', { class: 'pt-meta', text: 'Preencha com os SEUS dados (de quem está assinando pelo paciente).' }),
      campo('CPF de quem assina', respCpf, true), campo('Data de nascimento de quem assina', tNasc, true),
      campo('Grau de parentesco / vínculo com o paciente', vinculo, true));
    const sug = d.responsavel && d.responsavel.nome ? d.responsavel : null;
    if (sug) { terceiro.checked = true; nome.value = sug.nome; vinculo.value = sug.vinculo || ''; } else euMesmo.checked = true;
    const foto = el('input', { type: 'file', accept: 'image/*', capture: 'user' });
    const previa = el('img', { class: 'pt-selfie pt-oculto', alt: 'Selfie' });
    let selfie = '';
    const erro = msg('pt-erro pt-oculto', '');
    const btn = botao('Assinar', enviar); btn.disabled = true;
    const ehTerceiro = () => terceiro.checked;
    const atualizar = () => { blocoResp.classList.toggle('pt-oculto', !ehTerceiro());
      rotNome.textContent = ehTerceiro() ? 'Seu nome completo (de quem assina)' : 'Nome completo do paciente';
      btn.disabled = q.vazio() || !selfie || nome.value.trim().split(/\s+/).length < 2 ||
        (ehTerceiro() && (!cpfValido(respCpf.value) || !tNasc.iso || vinculo.value.replace(/[^A-Za-zÀ-ÿ]/g, '').length < 3)); };
    const campoNome = campo('Nome completo do paciente', nome, true), rotNome = campoNome.querySelector('label').firstChild;
    [nome, euMesmo, terceiro, respCpf, tNasc, vinculo].forEach(i => { i.addEventListener('input', atualizar); i.addEventListener('change', atualizar); });
    q.c.addEventListener('assinou', atualizar);
    try { atualizar(); } catch (e) {}
    foto.addEventListener('change', async () => {
      const arq = foto.files && foto.files[0]; if (!arq) return;
      try { selfie = await reduzirFoto(arq); previa.src = selfie; previa.classList.remove('pt-oculto'); } catch (e) { selfie = ''; erro.textContent = e.message; erro.classList.remove('pt-oculto'); }
      atualizar();
    });
    async function enviar() {
      btn.disabled = true; btn.textContent = 'Assinando…'; erro.classList.add('pt-oculto');
      try {
        const r = await chamar('assinar', { sessao: estado.sessao, id: d.id, hash_visto: hash, concordo: true, nome: nome.value,
          quem: ehTerceiro() ? 'terceiro' : 'paciente', responsavel: ehTerceiro(), responsavel_cpf: ehTerceiro() ? respCpf.value : '',
          terceiro_nascimento: ehTerceiro() ? tNasc.iso : '', vinculo: ehTerceiro() ? vinculo.value : '', assinatura: q.png(), selfie: selfie.split(',')[1] });
        tela(card('Termo assinado ✅', msg('pt-ok', 'Assinatura registrada. Código de verificação: ' + r.codigo),
          botao('⬇️ Baixar minha cópia', () => baixar(r.pdf, 'termo_assinado_' + r.codigo + '.pdf')),
          el('p'), botao('Voltar', recarregarArea, 'pt-sec')));
      } catch (e) { erro.textContent = e.message; erro.classList.remove('pt-oculto'); btn.textContent = 'Assinar'; atualizar(); }
    }
    tela(voltar(() => abrirTermo(d)),
      card('1. Assine no quadro', q.c, botao('Limpar', () => { q.limpar(); atualizar(); }, 'pt-sec pt-peq')),
      card('2. Quem assina',
        el('label', { class: 'pt-check' }, euMesmo, el('span', { text: '✍️ Eu mesmo (sou o paciente)' })),
        el('label', { class: 'pt-check' }, terceiro, el('span', { text: '👥 Terceiro / responsável — vou assinar pelo paciente' })),
        campoNome, blocoResp),
      card('3. Selfie de confirmação', el('p', { class: 'pt-meta', text: 'Tire uma foto do rosto de quem está assinando. A foto fica guardada só como comprovação desta assinatura e não aparece no documento.' }), foto, previa),
      erro, btn);
    setTimeout(q.preparar, 50);
  }
  function assinarGov(d, pdf) {
    const arq = el('input', { type: 'file', accept: 'application/pdf' });
    const erro = msg('pt-erro pt-oculto', '');
    const btn = botao('Enviar o termo assinado', async () => {
      const f = arq.files && arq.files[0]; if (!f) return;
      btn.disabled = true; btn.textContent = 'Enviando…';
      try { await chamar('govbr', { sessao: estado.sessao, id: d.id, pdf: await b64DeArquivo(f) });
        tela(card('Termo recebido ✅', msg('pt-ok', 'Recebemos o termo assinado pelo gov.br.'), botao('Voltar', recarregarArea, 'pt-sec'))); }
      catch (e) { erro.textContent = e.message; erro.classList.remove('pt-oculto'); btn.disabled = false; btn.textContent = 'Enviar o termo assinado'; }
    });
    btn.disabled = true;
    arq.addEventListener('change', () => { btn.disabled = !(arq.files && arq.files[0]); });
    tela(voltar(() => abrirTermo(d)), card('Assinar pelo gov.br',
      el('p', { text: '1. Baixe o termo.' }), botao('⬇️ Baixar o termo', () => baixar(pdf, 'termo.pdf'), 'pt-sec'),
      el('p', { text: '2. Abra o assinador do gov.br, entre com a sua conta (nível prata ou ouro) e assine o arquivo baixado.' }),
      el('a', { class: 'pt-btn pt-sec', href: 'https://assinador.iti.br/', target: '_blank', rel: 'noopener noreferrer' }, '🏛️ Abrir o assinador gov.br'),
      el('p', { text: '3. Envie aqui o arquivo assinado que o gov.br gerou.' }), arq, erro, el('p'), btn));
  }

  iniciar();
})();
