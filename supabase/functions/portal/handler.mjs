// ============================================================================
// Soft Anestesia — Edge Function do PORTAL DO PACIENTE
// ----------------------------------------------------------------------------
// A página pública (portal.html, link geral da clínica, sem login) fala SÓ
// com esta função. Regras:
//   * O paciente vê apenas os horários LIVRES — nada de nomes, nada de
//     horário ocupado, nada de outro paciente.
//   * Para remarcar, desmarcar e ver/assinar documentos ele informa CPF +
//     data de nascimento; o CPF é guardado como hash (sha256 com a clínica).
//     Cinco erros seguidos bloqueiam por 30 minutos (por CPF e por rede).
//   * Do documento ele vê só o PDF final que a clínica enviou. Assinatura no
//     Soft = assinatura desenhada + selfie + hash do PDF visto; o PDF assinado
//     ganha uma página com a assinatura desenhada, o hash e a menção à selfie
//     (a foto fica guardada, não vai no PDF). Ou gov.br: ele envia o PDF que
//     assinou no assinador do governo.
//   * Ninguém grava direto no banco: tudo passa por aqui (service role).
// Rotas (POST, corpo JSON, ?op=):
//   públicas: config, horarios, marcadas, agendar, anexo, entrar, meus, remarcar,
//             desmarcar, documento, assinar, govbr
//   da equipe (login): staff_documento, staff_arquivo
// Sem dependências: o comportamento é testável em Node.
// ============================================================================

const HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Cache-Control': 'no-store',
  'Content-Type': 'application/json; charset=utf-8',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: HEADERS });
const texto = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const digitos = (v) => String(v == null ? '' : v).replace(/\D+/g, '');
/* celular (18/12): tira 00/+55/0 da frente; fica DDD + número. Celular
   válido = 11 dígitos com o 9 depois do DDD, ou fixo de 10 dígitos. */
export const normCel = (v) => { let d = digitos(v); if (d.length > 11 && d.slice(0, 2) === '00') d = d.slice(2); if (d.length >= 12 && d.slice(0, 2) === '55') d = d.slice(2); if ((d.length === 11 || d.length === 12) && d[0] === '0') d = d.slice(1); return d; };
export const celValido = (v) => { const d = normCel(v); return d[0] !== '0' && ((d.length === 11 && d[2] === '9') || (d.length === 10 && /[2-8]/.test(d[2]))); };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TZ = '-03:00';                       /* Brasília, sem horário de verão */
const MIN = 60e3, HORA = 3600e3, DIA = 864e5;
const ATIVOS = ['aguardando', 'confirmado'];
const MAX_TENTATIVAS = 5, BLOQUEIO_MIN = 30;

const hex = (buf) => Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
export async function sha256(data) {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  return hex(await crypto.subtle.digest('SHA-256', bytes));
}
function aleatorio(n) {
  const b = new Uint8Array(n); crypto.getRandomValues(b);
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function protocolo() {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', b = new Uint8Array(8); crypto.getRandomValues(b);
  return Array.from(b, x => A[x % A.length]).join('');
}
const b64 = (bytes) => { let s = ''; const u = new Uint8Array(bytes); for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); };
function deB64(s) {
  const limpo = String(s || '').replace(/^data:[^,]*,/, '');
  if (!/^[A-Za-z0-9+/=\s]*$/.test(limpo)) return null;
  try { const bin = atob(limpo.replace(/\s+/g, '')); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u; } catch (_) { return null; }
}
const comeca = (u, ...sig) => sig.every((v, i) => u[i] === v);
export function tipoDoArquivo(u) {
  if (!u || u.length < 12) return '';
  if (comeca(u, 0x25, 0x50, 0x44, 0x46)) return 'application/pdf';
  if (comeca(u, 0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (comeca(u, 0x89, 0x50, 0x4e, 0x47)) return 'image/png';
  if (comeca(u, 0x52, 0x49, 0x46, 0x46) && u[8] === 0x57 && u[9] === 0x45) return 'image/webp';
  if (u[4] === 0x66 && u[5] === 0x74 && u[6] === 0x79 && u[7] === 0x70) return 'image/heic';
  return '';
}

export function cpfValido(v) {
  const d = digitos(v);
  if (d.length !== 11 || /^(\d)\1{10}$/.test(d)) return false;
  const dv = (n) => { let s = 0; for (let i = 0; i < n; i++) s += +d[i] * (n + 1 - i); const r = (s * 10) % 11; return r === 10 ? 0 : r; };
  return dv(9) === +d[9] && dv(10) === +d[10];
}
export function idadeEm(nascISO, agoraMs) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(nascISO || ''));
  if (!m) return null;
  const hoje = new Date(agoraMs - 3 * HORA);
  let idade = hoje.getUTCFullYear() - +m[1];
  if (hoje.getUTCMonth() + 1 < +m[2] || (hoje.getUTCMonth() + 1 === +m[2] && hoje.getUTCDate() < +m[3])) idade--;
  return idade;
}
const dataValida = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s + 'T12:00:00Z')) && new Date(s + 'T12:00:00Z').toISOString().slice(0, 10) === s;
const instante = (data, hora) => Date.parse(data + 'T' + hora + ':00' + TZ);
const doDia = (ms) => new Date(ms - 3 * HORA).toISOString().slice(0, 10);
const daHora = (ms) => new Date(ms - 3 * HORA).toISOString().slice(11, 16);
const minutos = (h) => { const m = /^(\d{2}):(\d{2})$/.exec(String(h || '')); return m ? (+m[1]) * 60 + (+m[2]) : null; };
const hhmm = (min) => String(Math.floor(min / 60)).padStart(2, '0') + ':' + String(min % 60).padStart(2, '0');

/* HORÁRIOS LIVRES: das regras da clínica, menos bloqueios, menos ocupados,
   respeitando a antecedência mínima e a janela de dias. */
/* COMPROMISSO DA AGENDA → INTERVALO OCUPADO.
   O app grava `scheduled_at` com a hora da parede e sem fuso ("08:00"), que o
   banco guarda como 08:00 UTC — três horas antes da consulta real. Lido como
   instante, o compromisso das 08:00 ocupava as 05:00 e o horário continuava
   livre no portal. A hora certa é a da própria Agenda (data + hora em
   `data`), sempre no fuso da clínica; `scheduled_at` só entra sem elas,
   relido como hora da parede. */
export function ocupacaoDaAgenda(row) {
  if (!row) return null;
  if (/cancel/i.test(String(row.status || ''))) return null;
  const d = (row.data && typeof row.data === 'object') ? row.data : {};
  const s = String(row.scheduled_at || '');
  const dia = /^\d{4}-\d{2}-\d{2}$/.test(String(d.data || '')) ? String(d.data) : s.slice(0, 10);
  const mh = /^(\d{1,2}):(\d{2})/.exec(String(d.hora || '')) || /^(\d{2}):(\d{2})/.exec(s.slice(11, 16));
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dia) || !mh) return null;
  const ini = Date.parse(dia + 'T' + mh[1].padStart(2, '0') + ':' + mh[2] + ':00' + TZ);
  if (!Number.isFinite(ini)) return null;
  const dur = Math.max(5, Math.min(24 * 60, Number(d.duracao) || 30));
  return { inicio: new Date(ini).toISOString(), fim: new Date(ini + dur * 60e3).toISOString() };
}

/* TEXTOS DO PORTAL (0041): só as chaves conhecidas, só texto, tamanho limitado.
   Vazio = o portal usa o texto padrão dele. */
const CHAVES_TEXTO = ['boas_vindas_titulo', 'boas_vindas', 'escolha_titulo', 'cadastro_intro', 'espera_intro', 'final_obrigado',
  'aviso_whatsapp', 'duvidas', 'pesquisa', 'contato'];
export function textosDe(cfg) {
  const t = (cfg && cfg.textos && typeof cfg.textos === 'object') ? cfg.textos : {};
  const out = {};
  CHAVES_TEXTO.forEach(k => { if (typeof t[k] === 'string' && t[k].trim()) out[k] = texto(t[k], k === 'pesquisa' ? 1500 : 600); });
  const end = {};
  if (t.enderecos && typeof t.enderecos === 'object') Object.keys(t.enderecos).slice(0, 30).forEach(l => {
    if (typeof t.enderecos[l] === 'string' && t.enderecos[l].trim()) end[texto(l, 120).toLowerCase()] = texto(t.enderecos[l], 200);
  });
  out.enderecos = end;
  return out;
}
const enderecoDo = (cfg, r) => texto(r && r.endereco, 200) || (textosDe(cfg).enderecos[texto(r && r.local, 120).toLowerCase()] || '');

/* TEMPO DO SLOT: cada faixa pode ter um tempo por tipo de consulta
   (r.slots = { pre: 20, dor: 60 }) ou um tempo único (r.slot, nas liberações
   extras); sem isso vale a duração do tipo. A consulta ocupa o slot. */
export function duracaoSlot(r, tipo) {
  const k = tipo && tipo.k;
  const v = Number(r && r.slots && typeof r.slots === 'object' ? r.slots[k] : 0) || Number(r && r.slot) || Number(tipo && tipo.duracao) || 30;
  return Math.max(5, Math.min(240, Math.round(v)));
}
/* BLOQUEIO EM GRUPO: além do dia ("2026-12-20") e do horário ("2026-12-20 08:00"),
   um período do dia ("2026-12-20 08:00-10:00") bloqueia todo slot que o toque. */
export function periodosBloqueados(bloqueios) {
  const out = {};
  (bloqueios || []).forEach(x => {
    const m = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})-(\d{2}:\d{2})$/.exec(String(x));
    if (!m) return;
    const a = minutos(m[2]), b = minutos(m[3]);
    if (a == null || b == null || a >= b) return;
    (out[m[1]] = out[m[1]] || []).push([a, b]);
  });
  return out;
}

export function gerarHorarios(cfg, ocupados, agoraMs, tipoK) {
  const tipos = Array.isArray(cfg && cfg.tipos) ? cfg.tipos : [];
  const tipo = tipos.find(t => t && t.k === tipoK);
  if (!tipo) return [];
  const ini = agoraMs + (Number(cfg.antecedencia_h) || 0) * HORA;
  const fimJanela = agoraMs + (Number(cfg.janela_dias) || 60) * DIA;
  const bloqueios = new Set((cfg.bloqueios || []).map(String));
  const periodos = periodosBloqueados(cfg.bloqueios);
  const regras = (cfg.regras || []).filter(r => r && (Array.isArray(r.dias) || Array.isArray(r.datas)) && (!Array.isArray(r.tipos) || !r.tipos.length || r.tipos.includes(tipoK)));
  const occ = (ocupados || []).map(o => [Date.parse(o.inicio), Date.parse(o.fim)]).filter(x => x[0] < x[1]);
  const dias = [];
  for (let d = doDia(agoraMs), n = 0; n <= 366; n++) {
    const base = Date.parse(d + 'T12:00:00Z');
    if (base - 12 * HORA > fimJanela) break;
    if (!bloqueios.has(d)) {
      const dow = new Date(base).getUTCDay();
      const lista = [];
      for (const r of regras) {
        /* regra com datas = liberação só naqueles dias; senão vale a regra geral da semana */
        if (Array.isArray(r.datas) && r.datas.length ? !r.datas.includes(d) : !(Array.isArray(r.dias) && r.dias.includes(dow))) continue;
        const a = minutos(r.inicio), b = minutos(r.fim);
        if (a == null || b == null) continue;
        const dur = duracaoSlot(r, tipo);
        for (let m = a; m + dur <= b; m += dur) {
          if (bloqueios.has(d + ' ' + hhmm(m))) continue;      /* horário bloqueado pela equipe */
          if ((periodos[d] || []).some(([p1, p2]) => m < p2 && m + dur > p1)) continue;   /* período bloqueado */
          const t = instante(d, hhmm(m));
          if (t < ini || t > fimJanela) continue;
          const tf = t + dur * MIN;
          if (occ.some(([o1, o2]) => t < o2 && tf > o1)) continue;
          if (!lista.some(x => x.hora === hhmm(m))) lista.push({ hora: hhmm(m), dur, local: texto(r.local, 120), endereco: enderecoDo(cfg, r) });
        }
      }
      lista.sort((x, y) => x.hora.localeCompare(y.hora));
      if (lista.length) dias.push({ data: d, horarios: lista });
    }
    d = new Date(base + DIA).toISOString().slice(0, 10);
  }
  return dias;
}

/* os dados que o paciente informa ao agendar — todos obrigatórios */
export function validarPaciente(c, agoraMs) {
  c = c || {};
  const faltam = [];
  const nome = texto(c.nome, 120);
  const cpf = digitos(c.cpf);
  const nascimento = texto(c.nascimento, 10);
  const celular = normCel(c.celular);
  const pagamento = c.pagamento === 'plano' ? 'plano' : c.pagamento === 'particular' ? 'particular' : '';
  const plano = texto(c.plano, 80), carteirinha = texto(c.carteirinha, 40);
  const especial = c.especial === true;
  const respNome = texto(c.responsavel_nome, 120), respCpf = digitos(c.responsavel_cpf);
  if (nome.split(' ').filter(Boolean).length < 2) faltam.push('nome completo');
  if (!cpfValido(cpf)) faltam.push('CPF válido');
  const idade = dataValida(nascimento) ? idadeEm(nascimento, agoraMs) : null;
  if (idade == null || idade < 0 || idade > 130) faltam.push('data de nascimento');
  if (!celValido(celular)) faltam.push('celular com DDD (sem o +55)');
  if (!pagamento) faltam.push('plano de saúde ou particular');
  if (pagamento === 'plano' && !plano) faltam.push('nome do plano');
  /* carteirinha por foto: o paciente pode mandar a foto (anexo) em vez de digitar */
  const carteirinhaFoto = pagamento === 'plano' && !carteirinha && c.carteirinha_foto === true;
  if (pagamento === 'plano' && !carteirinha && !carteirinhaFoto) faltam.push('número da carteirinha (ou a foto)');
  const precisaResp = especial || (idade != null && idade < 18);
  if (precisaResp && respNome.split(' ').filter(Boolean).length < 2) faltam.push('nome completo do responsável');
  if (precisaResp && !cpfValido(respCpf)) faltam.push('CPF válido do responsável');
  if (c.lgpd !== true) faltam.push('aceite da LGPD');
  if (faltam.length) return { erro: 'Faltam: ' + faltam.join(', ') + '.' };
  return { nome, cpf, nascimento, celular, pagamento, plano: pagamento === 'plano' ? plano : '', carteirinha: pagamento === 'plano' ? carteirinha : '',
    especial, responsavel: precisaResp ? { nome: respNome, cpf: respCpf } : null, idade,
    /* autorização OPCIONAL para pesquisa científica anônima (separada da LGPD) */
    pesquisa: c.pesquisa === true, carteirinhaFoto,
    /* lidos da FOTO da carteirinha no aparelho do paciente (opcionais): a
       acomodação do plano, a validade e o produto — vão para o cadastro */
    acomodacao: pagamento === 'plano' && (c.acomodacao === 'apartamento' || c.acomodacao === 'enfermaria') ? c.acomodacao : '',
    carteirinhaValidade: pagamento === 'plano' && /^(\d{2}\/)?\d{2}\/\d{4}$/.test(texto(c.carteirinha_validade, 10)) ? texto(c.carteirinha_validade, 10) : '',
    carteirinhaProduto: pagamento === 'plano' ? texto(c.carteirinha_produto, 60) : '' };
}
const primeiroNome = (n) => texto(String(n || '').split(' ')[0], 40);
const cpfMascarado = (d) => (d = digitos(d)).length === 11 ? '***.' + d.slice(3, 6) + '.' + d.slice(6, 9) + '-**' : '';

/* db: ver index.ts; storage: put(path, bytes, tipo), get(path) → bytes;
   pdf: assinar(pdfBytes, info) → bytes */
export function createPortalHandler({ env, getUser, db, storage, pdf, agora = () => Date.now() }) {
  const ipDe = (req) => texto(String(req.headers.get('x-forwarded-for') || req.headers.get('cf-connecting-ip') || '').split(',')[0], 64);
  const cpfHash = (org, cpf) => sha256(String(org).toLowerCase() + ':' + digitos(cpf));
  const chave = async (pref, org, valor) => pref + ':' + await sha256(String(org).toLowerCase() + '|' + pref + '|' + valor);

  async function bloqueado(org, chaves) {
    const desde = new Date(agora() - BLOQUEIO_MIN * MIN).toISOString();
    for (const k of chaves) if ((await db.falhas(org, k, desde)) >= MAX_TENTATIVAS) return true;
    return false;
  }
  async function sessaoValida(org, token) {
    if (!/^[A-Za-z0-9_-]{20,64}$/.test(String(token || ''))) return null;
    const s = await db.sessao(await sha256(String(token)));
    if (!s || String(s.organization_id).toLowerCase() !== org || Date.parse(s.expira_em) < agora()) return null;
    return s;
  }
  /* BLOQUEIO DA CLÍNICA: o cadastro com "agendamento bloqueado" vira hash
     (CPF, ou nome + nascimento) em portal_config.restritos. O paciente assim
     não vê horário nenhum — só o recado para falar com a secretaria. */
  const MSG_RESTRITO = 'Para agendar, entre em contato com a secretaria da clínica.';
  const nomeNorm = n => String(n || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
  async function restrito(org, cfg, cpf, nome, nasc) {
    const lst = Array.isArray(cfg && cfg.restritos) ? cfg.restritos : [];
    if (!lst.length) return false;
    if (cpfValido(digitos(cpf)) && lst.includes(await cpfHash(org, cpf))) return true;
    if (nome && dataValida(nasc) && lst.includes(await sha256(String(org).toLowerCase() + ':n:' + nomeNorm(nome) + '|' + nasc))) return true;
    return false;
  }
  const recusaRestrito = () => json({ erro: MSG_RESTRITO, restrito: true }, 403);
  /* PACIENTE JÁ CONHECIDO (0042): o mais recente entre o cadastro da clínica
     e o último pedido feito no portal por este CPF + nascimento */
  async function dadosConhecidos(org, cpf, nasc) {
    if (!cpfValido(digitos(cpf)) || !dataValida(nasc)) return null;
    const h = await cpfHash(org, cpf);
    let cad = null, ped = null;
    try { cad = db.cadastro ? await db.cadastro(org, h, nasc) : null; } catch (e) { cad = null; }
    try { ped = (await db.pedidosDaPessoa(org, h, nasc)).filter(p => p && p.paciente).sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')))[0] || null; } catch (e) { ped = null; }
    const deCad = cad && cad.dados ? { nome: cad.dados.nome, celular: cad.dados.celular, pagamento: cad.dados.pagamento, plano: cad.dados.plano, carteirinha: cad.dados.carteirinha, em: cad.updated_at } : null;
    const dePed = ped ? { nome: ped.paciente.nome, celular: ped.paciente.celular, pagamento: ped.paciente.pagamento, plano: ped.paciente.plano, carteirinha: ped.paciente.carteirinha, em: ped.created_at } : null;
    const d = deCad && dePed ? (String(dePed.em || '') > String(deCad.em || '') ? dePed : deCad) : (deCad || dePed);
    if (!d || !texto(d.nome, 120)) return null;
    const pag = d.pagamento === 'plano' || (d.plano && !/particular/i.test(String(d.plano))) ? 'plano' : 'particular';
    return { nome: texto(d.nome, 120), celular: normCel(d.celular).slice(0, 11), pagamento: pag, plano: pag === 'plano' ? texto(d.plano, 80) : '',
      carteirinha: pag === 'plano' ? texto(d.carteirinha, 40) : '' };
  }
  /* ao paciente, só parcialmente: celular e carteirinha com os 4 últimos dígitos */
  const mascaraCel = d => d.length >= 10 ? '(' + d.slice(0, 2) + ') •••••-' + d.slice(-4) : '';
  const mascaraCart = c => { const d = String(c || '').replace(/\s+/g, ''); return d.length >= 5 ? '••••' + d.slice(-4) : ''; };
  /* agendar/entrar na espera "com os dados de sempre": completa o que o paciente confirmou sem corrigir */
  async function completarConhecidos(c) {
    if (c.usar_celular_salvo !== true && c.usar_carteirinha_salva !== true) return c;
    const d = await dadosConhecidos(c.org, c.cpf, texto(c.nascimento, 10));
    if (!d) return c;
    const out = Object.assign({}, c);
    if (c.usar_celular_salvo === true && !digitos(c.celular)) out.celular = d.celular;
    if (c.usar_carteirinha_salva === true && !texto(c.carteirinha, 40) && c.pagamento === 'plano') out.carteirinha = d.carteirinha;
    return out;
  }
  async function configAtiva(org) {
    const c = await db.config(org);
    return c && c.ativo ? c : null;
  }
  async function livres(org, cfg, tipoK, ignorarId) {
    const de = new Date(agora()).toISOString(), ate = new Date(agora() + ((Number(cfg.janela_dias) || 60) + 1) * DIA).toISOString();
    const occ = (await db.ocupados(org, de, ate)).filter(o => !ignorarId || o.id !== ignorarId);
    return gerarHorarios(cfg, occ, agora(), tipoK);
  }
  const dentro = (dias, data, hora) => dias.some(d => d.data === data && d.horarios.some(h => h.hora === hora));
  const tipoDe = (cfg, k) => (cfg.tipos || []).find(t => t && t.k === k);
  const resumoPedido = (p, cfg) => {
    if (p.status === 'espera') {
      const t0 = tipoDe(cfg || {}, p.tipo);
      return { id: p.id, protocolo: p.protocolo, tipo: (t0 && t0.rot) || p.tipo, data: '', hora: '', local: '', status: 'espera', espera: true,
        cirurgiaProximaSemana: !!(p.paciente && p.paciente.cirurgia_proxima_semana), podeAlterar: false, podeSair: true };
    }
    const ini = Date.parse(p.inicio);
    const prazo = (Number(cfg && cfg.prazo_alteracao_h) || 0) * HORA;
    const t = tipoDe(cfg || {}, p.tipo);
    return { id: p.id, protocolo: p.protocolo, tipo: (t && t.rot) || p.tipo, data: doDia(ini), hora: daHora(ini), local: p.local || '',
      status: p.status, podeAlterar: ATIVOS.includes(p.status) && ini - agora() >= prazo };
  };
  /* responsavel: nome e vínculo do responsável que a equipe anotou no termo —
     o portal já abre "Terceiro / responsável" com eles preenchidos */
  const resumoDoc = (d) => {
    const sug = d.status === 'pendente' && d.evidencias && d.evidencias.responsavel_sugerido;
    return { id: d.id, tipo: d.tipo, titulo: d.titulo, status: d.status, assinado: d.status === 'assinado' || d.status === 'assinado_govbr',
      responsavel: sug && sug.nome ? { nome: texto(sug.nome, 120), vinculo: texto(sug.vinculo, 60) } : null };
  };

  /* CONSULTA JÁ MARCADA PELO MESMO CPF + nascimento: o paciente escolhe entre
     manter a anterior ou ficar com a nova — a anterior é desmarcada e o
     horário dela volta a ficar livre */
  async function marcadasDe(org, cpfH, nasc) {
    return (await db.pedidosDaPessoa(org, cpfH, nasc)).filter(p => ATIVOS.includes(p.status) && p.inicio && Date.parse(p.inicio) > agora())
      .sort((a, b) => String(a.inicio).localeCompare(String(b.inicio)));
  }
  const resumoMarcada = (p, cfg) => { const r = resumoPedido(p, cfg); return { id: r.id, protocolo: r.protocolo, tipo: r.tipo, data: r.data, hora: r.hora, local: r.local, podeAlterar: r.podeAlterar }; };

  async function meus(org, s) {
    const cfg = await db.config(org) || {};
    const peds = (await db.pedidosDaPessoa(org, s.cpf_hash, s.nascimento))
      .filter(p => p.status === 'espera' || (ATIVOS.includes(p.status) && Date.parse(p.fim) > agora() - DIA));
    /* SÓ O TERMO: o paciente nunca vê pré, consulta, receita ou qualquer
       outra parte do prontuário pelo portal — apenas o TCLE para assinar */
    const docs = (await db.documentosDaPessoa(org, s.cpf_hash, s.nascimento)).filter(d => d.status !== 'cancelado' && d.tipo === 'tcle');
    const nome = (peds[0] && primeiroNome(peds[0].paciente && peds[0].paciente.nome)) || (docs[0] && docs[0].primeiro_nome) || '';
    return { primeiroNome: nome, agendamentos: peds.map(p => resumoPedido(p, cfg)), documentos: docs.map(resumoDoc), prazoAlteracaoH: Number(cfg.prazo_alteracao_h) || 0 };
  }

  const PUBLICAS = {
    async config(c) {
      const bruta = await db.config(c.org);
      /* nome e logo da clínica aparecem mesmo com o agendamento pausado */
      const logo = bruta && typeof bruta.logo === 'string' && /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(bruta.logo) && bruta.logo.length <= 200000 ? bruta.logo : '';
      const cfg = bruta && bruta.ativo ? bruta : null;
      if (!cfg) return json({ ativo: false, clinica: texto(bruta && bruta.nome_exibicao, 120) || '', logo });
      return json({ ativo: true, logo, clinica: texto(cfg.nome_exibicao, 120) || 'Agendamento', tipos: (cfg.tipos || []).map(t => ({ k: t.k, rot: texto(t.rot, 60), duracao: Number(t.duracao) || 30 })),
        lgpd: texto(cfg.lgpd_texto, 6000), prazoAlteracaoH: Number(cfg.prazo_alteracao_h) || 0,
        textos: (() => { const t = textosDe(cfg); delete t.enderecos; return t; })(),
        contato: textosDe(cfg).contato || texto(((cfg.regras || []).find(r => r && r.contato) || {}).contato, 40) || '' });
    },
    /* primeiro passo do agendamento: CPF + nascimento antes de qualquer horário */
    async liberar(c, req) {
      const cfg = await configAtiva(c.org);
      if (!cfg) return json({ erro: 'O agendamento online desta clínica não está ativo.' }, 404);
      const kIp = await chave('li', c.org, ipDe(req));
      if (await bloqueado(c.org, [kIp])) return json({ erro: 'Muitas tentativas. Aguarde 30 minutos e tente de novo.' }, 429);
      if (!cpfValido(digitos(c.cpf)) || !dataValida(texto(c.nascimento, 10))) {
        await db.registrarTentativa(c.org, kIp, true);
        return json({ erro: 'Confira o CPF e a data de nascimento.' }, 400);
      }
      if (await restrito(c.org, cfg, c.cpf)) { await db.registrarTentativa(c.org, kIp, false); return recusaRestrito(); }
      /* quem testa muitos CPFs pelo mesmo aparelho para de receber dados (20/h) */
      const kCon = await chave('lc', c.org, ipDe(req));
      if ((await db.falhas(c.org, kCon, new Date(agora() - HORA).toISOString(), true)) >= 20) return json({ ok: true });
      const d = await dadosConhecidos(c.org, c.cpf, texto(c.nascimento, 10));
      if (!d) return json({ ok: true });
      await db.registrarTentativa(c.org, kCon, false);
      return json({ ok: true, cadastro: { nome: d.nome, pagamento: d.pagamento, plano: d.plano, celular: mascaraCel(d.celular), carteirinha: mascaraCart(d.carteirinha) } });
    },
    async horarios(c) {
      const cfg = await configAtiva(c.org);
      if (!cfg) return json({ erro: 'O agendamento online desta clínica não está ativo.' }, 404);
      if (!tipoDe(cfg, c.tipo)) return json({ erro: 'Tipo de consulta inválido.' }, 400);
      if (c.sessao) {          /* remarcar: quem já entrou com CPF + nascimento */
        const s = await sessaoValida(c.org, c.sessao);
        if (!s) return json({ erro: 'Sessão encerrada. Entre de novo com CPF e data de nascimento.' }, 401);
        if ((cfg.restritos || []).includes(s.cpf_hash)) return recusaRestrito();
      } else {
        if (!cpfValido(digitos(c.cpf)) || !dataValida(texto(c.nascimento, 10))) return json({ erro: 'Informe CPF e data de nascimento para ver os horários.' }, 400);
        if (await restrito(c.org, cfg, c.cpf)) return recusaRestrito();
      }
      return json({ dias: await livres(c.org, cfg, c.tipo) });
    },
    /* ao escolher a data: já existe consulta marcada com este CPF + nascimento? */
    async marcadas(c, req) {
      const cfg = await configAtiva(c.org);
      if (!cfg) return json({ erro: 'O agendamento online desta clínica não está ativo.' }, 404);
      if (!cpfValido(digitos(c.cpf)) || !dataValida(texto(c.nascimento, 10))) return json({ erro: 'Confira o CPF e a data de nascimento.' }, 400);
      if (await restrito(c.org, cfg, c.cpf)) return recusaRestrito();
      const kIp = await chave('mc', c.org, ipDe(req));
      if ((await db.falhas(c.org, kIp, new Date(agora() - HORA).toISOString(), true)) >= 30) return json({ erro: 'Muitas tentativas. Aguarde e tente de novo.' }, 429);
      await db.registrarTentativa(c.org, kIp, false);
      const ms = await marcadasDe(c.org, await cpfHash(c.org, c.cpf), texto(c.nascimento, 10));
      return json({ marcadas: ms.map(p => resumoMarcada(p, cfg)), prazoAlteracaoH: Number(cfg.prazo_alteracao_h) || 0 });
    },
    async agendar(c, req) {
      if (texto(c.site, 10)) return json({ ok: true, protocolo: 'OK' });       /* armadilha para robôs */
      const cfg = await configAtiva(c.org);
      if (!cfg) return json({ erro: 'O agendamento online desta clínica não está ativo.' }, 404);
      const t = tipoDe(cfg, c.tipo);
      if (!t) return json({ erro: 'Tipo de consulta inválido.' }, 400);
      c = await completarConhecidos(c);
      const v = validarPaciente(c, agora());
      if (v.erro) return json({ erro: v.erro }, 400);
      if (await restrito(c.org, cfg, v.cpf, v.nome, v.nascimento)) return recusaRestrito();
      const data = texto(c.data, 10), hora = texto(c.hora, 5);
      const kIp = await chave('ag', c.org, ipDe(req)), kCpf = await chave('ac', c.org, v.cpf);
      const hora1 = new Date(agora() - HORA).toISOString(), dia1 = new Date(agora() - DIA).toISOString();
      if ((await db.falhas(c.org, kIp, hora1, true)) >= 10 || (await db.falhas(c.org, kCpf, dia1, true)) >= 3)
        return json({ erro: 'Muitos agendamentos seguidos. Tente mais tarde ou fale com a clínica.' }, 429);
      const dias = await livres(c.org, cfg, c.tipo);
      if (!dentro(dias, data, hora)) return json({ erro: 'Este horário não está mais disponível. Escolha outro.' }, 409);
      const slot = dias.find(d => d.data === data).horarios.find(h => h.hora === hora);
      const ini = instante(data, hora), dur = Number(slot.dur) || Math.max(10, Number(t.duracao) || 30);
      /* JÁ TEM CONSULTA MARCADA: sem a escolha "ficar com a nova", nada é marcado */
      const chP = await cpfHash(c.org, v.cpf);
      const anteriores = await marcadasDe(c.org, chP, v.nascimento);
      if (anteriores.length) {
        const ids = Array.isArray(c.substituir) ? c.substituir.map(x => texto(x, 36)) : [];
        if (c.decisao !== 'nova' || !anteriores.every(p => ids.includes(p.id)))
          return json({ erro: 'Você já tem consulta marcada. Escolha se mantém a anterior ou fica com a nova data.', conflito: true, marcadas: anteriores.map(p => resumoMarcada(p, cfg)) }, 409);
        const presa = anteriores.find(p => !resumoPedido(p, cfg).podeAlterar);
        if (presa) { const r0 = resumoPedido(presa, cfg);
          return json({ erro: 'A consulta de ' + r0.data.split('-').reverse().join('/') + ' às ' + r0.hora + ' não pode mais ser trocada pelo site (prazo de ' + (Number(cfg.prazo_alteracao_h) || 0) + ' h). Fale com a clínica.' }, 409); }
      }
      const anexoToken = aleatorio(24);
      const deQuando = p => { const r0 = resumoPedido(p, cfg); return r0.data.split('-').reverse().join('/') + ' às ' + r0.hora + ' (protocolo ' + p.protocolo + ')'; };
      const linha = {
        organization_id: c.org, protocolo: protocolo(), tipo: t.k, inicio: new Date(ini).toISOString(), fim: new Date(ini + dur * MIN).toISOString(),
        local: slot.local || null, status: cfg.confirmacao === 'auto' ? 'confirmado' : 'aguardando',
        cpf_hash: await cpfHash(c.org, v.cpf), nascimento: v.nascimento,
        paciente: { nome: v.nome, cpf: v.cpf, nascimento: v.nascimento, celular: v.celular, pagamento: v.pagamento, plano: v.plano, carteirinha: v.carteirinha,
          especial: v.especial, responsavel: v.responsavel, pesquisa: v.pesquisa, pesquisa_em: v.pesquisa ? new Date(agora()).toISOString() : null, carteirinha_por_foto: v.carteirinhaFoto,
          acomodacao: v.acomodacao || undefined, carteirinha_validade: v.carteirinhaValidade || undefined, carteirinha_produto: v.carteirinhaProduto || undefined,
          substitui: anteriores.length ? anteriores.map(deQuando).join('; ') : undefined },
        lgpd_aceite_em: new Date(agora()).toISOString(), lgpd_texto_hash: cfg.lgpd_texto ? await sha256(String(cfg.lgpd_texto)) : null,
        anexo_token_hash: await sha256(anexoToken),
      };
      await db.registrarTentativa(c.org, kIp, false); await db.registrarTentativa(c.org, kCpf, false);
      let r;
      try { r = await db.inserirPedido(linha); }
      catch (e) { if (e && e.code === '23505') return json({ erro: 'Este horário acabou de ser ocupado. Escolha outro.' }, 409); throw e; }
      /* ficou com a nova: a anterior é desmarcada (a Agenda libera o horário) */
      const trocadas = [];
      for (const p of anteriores) {
        const em = new Date(agora()).toISOString();
        const hist = Array.isArray(p.alteracoes) ? p.alteracoes.slice(-20) : [];
        hist.push({ acao: 'trocou', de: p.inicio, para: linha.inicio, protocolo_novo: linha.protocolo,
          motivo: 'trocou pela nova data ' + data.split('-').reverse().join('/') + ' às ' + hora + ' (protocolo ' + linha.protocolo + ')', em });
        await db.atualizarPedido(p.id, { status: 'cancelado_paciente', alteracoes: hist, processado_em: null, updated_at: em });
        trocadas.push(resumoMarcada(p, cfg));
      }
      return json({ ok: true, id: r.id, protocolo: linha.protocolo, status: linha.status, anexoToken, data, hora, local: linha.local || '', endereco: slot.endereco || '', trocadas });
    },
    /* LISTA DE ESPERA: sem horário livre, o paciente deixa os mesmos dados
       obrigatórios e diz se a cirurgia está prevista para a próxima semana */
    async espera(c, req) {
      if (texto(c.site, 10)) return json({ ok: true, protocolo: 'OK' });
      const cfg = await configAtiva(c.org);
      if (!cfg) return json({ erro: 'O agendamento online desta clínica não está ativo.' }, 404);
      const t = tipoDe(cfg, c.tipo);
      if (!t) return json({ erro: 'Tipo de consulta inválido.' }, 400);
      c = await completarConhecidos(c);
      const v = validarPaciente(c, agora());
      if (v.erro) return json({ erro: v.erro }, 400);
      if (await restrito(c.org, cfg, v.cpf, v.nome, v.nascimento)) return recusaRestrito();
      const kIp = await chave('ag', c.org, ipDe(req)), kCpf = await chave('ac', c.org, v.cpf);
      const hora1 = new Date(agora() - HORA).toISOString(), dia1 = new Date(agora() - DIA).toISOString();
      if ((await db.falhas(c.org, kIp, hora1, true)) >= 10 || (await db.falhas(c.org, kCpf, dia1, true)) >= 3)
        return json({ erro: 'Muitos pedidos seguidos. Tente mais tarde ou fale com a clínica.' }, 429);
      const ch = await cpfHash(c.org, v.cpf);
      const daPessoa = await db.pedidosDaPessoa(c.org, ch, v.nascimento);
      const ja = daPessoa.find(p => p.status === 'espera' && p.tipo === t.k);
      if (ja) return json({ erro: 'Você já está na lista de espera (protocolo ' + ja.protocolo + '). A clínica vai chamar assim que abrir uma vaga.' }, 409);
      /* (18/12) já tem consulta marcada: a espera é para ANTECIPAR — a equipe
         vê a data atual e, ao marcar a nova, desmarca a anterior */
      const marcada = daPessoa.filter(p => ATIVOS.includes(p.status) && p.inicio && Date.parse(p.inicio) > agora())
        .sort((a, b) => Date.parse(a.inicio) - Date.parse(b.inicio))[0] || null;
      const anexoToken = aleatorio(24);
      const linha = {
        organization_id: c.org, protocolo: protocolo(), tipo: t.k, inicio: null, fim: null, local: null, status: 'espera',
        cpf_hash: ch, nascimento: v.nascimento,
        paciente: { nome: v.nome, cpf: v.cpf, nascimento: v.nascimento, celular: v.celular, pagamento: v.pagamento, plano: v.plano, carteirinha: v.carteirinha,
          especial: v.especial, responsavel: v.responsavel, cirurgia_proxima_semana: c.cirurgia_proxima_semana === true,
          pesquisa: v.pesquisa, pesquisa_em: v.pesquisa ? new Date(agora()).toISOString() : null, carteirinha_por_foto: v.carteirinhaFoto,
          acomodacao: v.acomodacao || undefined, carteirinha_validade: v.carteirinhaValidade || undefined, carteirinha_produto: v.carteirinhaProduto || undefined,
          antecipar: marcada ? { id: marcada.id, protocolo: marcada.protocolo, data: doDia(Date.parse(marcada.inicio)), hora: daHora(Date.parse(marcada.inicio)) } : undefined },
        lgpd_aceite_em: new Date(agora()).toISOString(), lgpd_texto_hash: cfg.lgpd_texto ? await sha256(String(cfg.lgpd_texto)) : null,
        anexo_token_hash: await sha256(anexoToken),
      };
      await db.registrarTentativa(c.org, kIp, false); await db.registrarTentativa(c.org, kCpf, false);
      const r = await db.inserirPedido(linha);
      return json({ ok: true, id: r.id, protocolo: linha.protocolo, status: 'espera', anexoToken });
    },
    async anexo(c) {
      const p = await db.pedidoPorProtocolo(c.org, texto(c.protocolo, 12));
      if (!p || !p.anexo_token_hash || p.anexo_token_hash !== await sha256(String(c.token || ''))) return json({ erro: 'Envio não autorizado.' }, 403);
      if (agora() - Date.parse(p.created_at) > HORA) return json({ erro: 'O prazo para anexar terminou. Leve os documentos no dia.' }, 403);
      const lista = Array.isArray(p.anexos) ? p.anexos : [];
      if (lista.length >= 5) return json({ erro: 'Máximo de 5 arquivos.' }, 400);
      const bytes = deB64(c.arquivo);
      if (!bytes || !bytes.length) return json({ erro: 'Arquivo inválido.' }, 400);
      if (bytes.length > 5 * 1024 * 1024) return json({ erro: 'Arquivo maior que 5 MB.' }, 413);
      const tipo = tipoDoArquivo(bytes);
      if (!tipo) return json({ erro: 'Envie foto (JPG, PNG, HEIC) ou PDF.' }, 400);
      const ext = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/heic': 'heic' }[tipo];
      const path = c.org + '/pedidos/' + p.id + '/' + (lista.length + 1) + '.' + ext;
      await storage.put(path, bytes, tipo);
      lista.push({ path, nome: texto(c.nome, 80) || ('documento ' + (lista.length + 1)), tipo, tamanho: bytes.length, em: new Date(agora()).toISOString() });
      await db.atualizarPedido(p.id, { anexos: lista, processado_em: null, updated_at: new Date(agora()).toISOString() });
      return json({ ok: true, total: lista.length });
    },
    async entrar(c, req) {
      const cpf = digitos(c.cpf), nasc = texto(c.nascimento, 10);
      const kIp = await chave('en', c.org, ipDe(req));
      const ch = cpfValido(cpf) ? await cpfHash(c.org, cpf) : null;
      const kCpf = ch ? 'ec:' + ch : null;
      if (await bloqueado(c.org, [kIp].concat(kCpf ? [kCpf] : []))) return json({ erro: 'Muitas tentativas. Aguarde 30 minutos e tente de novo.' }, 429);
      if (!ch || !dataValida(nasc)) { await db.registrarTentativa(c.org, kIp, true); return json({ erro: 'CPF ou data de nascimento inválidos.' }, 400); }
      const peds = await db.pedidosDaPessoa(c.org, ch, nasc), docs = (await db.documentosDaPessoa(c.org, ch, nasc)).filter(d => d && d.tipo === 'tcle' && d.status !== 'cancelado');
      if (!peds.length && !docs.length) {
        await db.registrarTentativa(c.org, kIp, true); await db.registrarTentativa(c.org, kCpf, true);
        return json({ erro: 'Não encontramos agendamento ou documento com esses dados.' }, 404);
      }
      const token = aleatorio(32);
      await db.criarSessao({ token_hash: await sha256(token), organization_id: c.org, cpf_hash: ch, nascimento: nasc, expira_em: new Date(agora() + 30 * MIN).toISOString() });
      return json(Object.assign({ ok: true, sessao: token }, await meus(c.org, { cpf_hash: ch, nascimento: nasc })));
    },
    async meus(c) {
      const s = await sessaoValida(c.org, c.sessao);
      if (!s) return json({ erro: 'Sessão encerrada. Entre de novo com CPF e data de nascimento.' }, 401);
      return json(await meus(c.org, s));
    },
    async remarcar(c) { return alterar(c, 'remarcar'); },
    async desmarcar(c) { return alterar(c, 'desmarcar'); },
    async documento(c) {
      const s = await sessaoValida(c.org, c.sessao);
      if (!s) return json({ erro: 'Sessão encerrada. Entre de novo com CPF e data de nascimento.' }, 401);
      const d = await db.documento(texto(c.id, 36));
      if (!doPaciente(d, c.org, s) || d.status === 'cancelado' || d.tipo !== 'tcle') return json({ erro: 'Documento não encontrado.' }, 404);
      const assinado = (d.status === 'assinado' || d.status === 'assinado_govbr') && d.assinado_path;
      const bytes = await storage.get(assinado ? d.assinado_path : d.pdf_path);
      return json({ id: d.id, titulo: d.titulo, tipo: d.tipo, status: d.status, assinado: !!assinado, hash: d.pdf_hash, pdf: b64(bytes) });
    },
    async assinar(c, req) {
      const s = await sessaoValida(c.org, c.sessao);
      if (!s) return json({ erro: 'Sessão encerrada. Entre de novo com CPF e data de nascimento.' }, 401);
      const d = await db.documento(texto(c.id, 36));
      if (!doPaciente(d, c.org, s) || d.tipo !== 'tcle') return json({ erro: 'Documento não encontrado.' }, 404);
      if (d.status !== 'pendente') return json({ erro: 'Este termo já foi assinado.' }, 409);
      if (c.concordo !== true) return json({ erro: 'Marque "Li, compreendi e concordo".' }, 400);
      if (c.hash_visto !== d.pdf_hash) return json({ erro: 'O termo mudou. Abra de novo antes de assinar.' }, 409);
      /* a folha de assinatura usa a fonte padrão do PDF (Latin-1): emoji e
         outros símbolos sairiam como erro na hora de gerar o arquivo */
      const latin1 = (t) => String(t || '').replace(/[^\x20-\x7E\u00A0-\u00FF]/g, '').replace(/\s+/g, ' ').trim();
      const nome = latin1(texto(c.nome, 120));
      if (nome.split(' ').filter(Boolean).length < 2) return json({ erro: 'Digite o nome completo de quem assina.' }, 400);
      /* quem assina: o próprio paciente, ou um terceiro / responsável que se
         identifica no portal (nome, CPF, nascimento e vínculo escrito por ele) */
      const terceiro = c.quem === 'terceiro';
      const resp = terceiro || c.responsavel === true;
      const respCpf = digitos(c.responsavel_cpf);
      if (resp && !cpfValido(respCpf)) return json({ erro: terceiro ? 'CPF de quem assina inválido.' : 'CPF do responsável inválido.' }, 400);
      const tNasc = terceiro ? texto(c.terceiro_nascimento, 10) : '';
      const vinculo = terceiro ? latin1(texto(c.vinculo, 60)) : '';
      if (terceiro && (!dataValida(tNasc) || Date.parse(tNasc + 'T12:00:00Z') > agora())) return json({ erro: 'Data de nascimento de quem assina inválida.' }, 400);
      if (terceiro && vinculo.replace(/[^A-Za-zÀ-ÿ]/g, '').length < 3) return json({ erro: 'Escreva o grau de parentesco ou o vínculo com o paciente.' }, 400);
      const papel = terceiro ? 'Terceiro / responsável' : (resp ? 'Responsável legal' : 'Paciente');
      const assin = deB64(c.assinatura), selfie = deB64(c.selfie);
      if (!assin || tipoDoArquivo(assin) !== 'image/png' || assin.length > 400 * 1024) return json({ erro: 'Assinatura inválida. Assine de novo no quadro.' }, 400);
      if (!selfie || !/^image\/(jpeg|png)$/.test(tipoDoArquivo(selfie)) || selfie.length > 3 * 1024 * 1024) return json({ erro: 'Selfie inválida. Tire a foto de novo.' }, 400);
      const quando = new Date(agora()).toISOString();
      const hAssin = await sha256(assin), hSelfie = await sha256(selfie);
      const hashAssinatura = await sha256([d.pdf_hash, hAssin, hSelfie, nome, quando].join('|'));
      const codigo = hashAssinatura.slice(0, 10).toUpperCase();
      const base = c.org + '/docs/' + d.id;
      await storage.put(base + '-assinatura.png', assin, 'image/png');
      await storage.put(base + '-selfie.' + (tipoDoArquivo(selfie) === 'image/png' ? 'png' : 'jpg'), selfie, tipoDoArquivo(selfie));
      const original = await storage.get(d.pdf_path);
      const assinado = await pdf.assinar(original, { assinaturaPng: assin, nome, papel,
        cpf: cpfMascarado(resp ? respCpf : ''), nascimento: tNasc ? tNasc.split('-').reverse().join('/') : '', vinculo, quando, pdfHash: d.pdf_hash, hashAssinatura, codigo, selfieRegistro: codigo });
      await storage.put(base + '-assinado.pdf', assinado, 'application/pdf');
      await db.atualizarDocumento(d.id, { status: 'assinado', metodo: 'soft', assinado_path: base + '-assinado.pdf', assinado_em: quando, processado_em: null,
        evidencias: { em: quando, nome, papel: terceiro ? 'terceiro' : (resp ? 'responsavel' : 'paciente'), responsavel_cpf_hash: resp ? await sha256(respCpf) : null,
          vinculo: vinculo || null, terceiro_nascimento: tNasc || null,
          pdf_hash_visto: c.hash_visto, hash_assinatura: hashAssinatura, codigo, assinatura_sha256: hAssin, selfie_sha256: hSelfie,
          assinatura_path: base + '-assinatura.png', selfie_path: base + '-selfie.' + (tipoDoArquivo(selfie) === 'image/png' ? 'png' : 'jpg'),
          rede_hash: await sha256(c.org + '|' + ipDe(req)), navegador: texto(req.headers.get('user-agent'), 200) } });
      return json({ ok: true, codigo, pdf: b64(assinado) });
    },
    async govbr(c, req) {
      const s = await sessaoValida(c.org, c.sessao);
      if (!s) return json({ erro: 'Sessão encerrada. Entre de novo com CPF e data de nascimento.' }, 401);
      const d = await db.documento(texto(c.id, 36));
      if (!doPaciente(d, c.org, s) || d.tipo !== 'tcle') return json({ erro: 'Documento não encontrado.' }, 404);
      if (d.status !== 'pendente') return json({ erro: 'Este termo já foi assinado.' }, 409);
      const bytes = deB64(c.pdf);
      if (!bytes || tipoDoArquivo(bytes) !== 'application/pdf' || bytes.length > 8 * 1024 * 1024) return json({ erro: 'Envie o PDF assinado (até 8 MB).' }, 400);
      const conteudo = new TextDecoder('latin1').decode(bytes);
      if (!/\/ByteRange/.test(conteudo) || !/\/Sig\b|\/Type\s*\/Sig/.test(conteudo)) return json({ erro: 'Este PDF não tem assinatura digital. Assine no gov.br e envie o arquivo que ele gerar.' }, 400);
      const quando = new Date(agora()).toISOString();
      const path = c.org + '/docs/' + d.id + '-govbr.pdf';
      await storage.put(path, bytes, 'application/pdf');
      await db.atualizarDocumento(d.id, { status: 'assinado_govbr', metodo: 'govbr', assinado_path: path, assinado_em: quando, processado_em: null,
        evidencias: { em: quando, arquivo_sha256: await sha256(bytes), conferir: 'validar.iti.gov.br', rede_hash: await sha256(c.org + '|' + ipDe(req)) } });
      return json({ ok: true });
    },
  };
  function doPaciente(d, org, s) {
    return !!d && String(d.organization_id).toLowerCase() === org && d.cpf_hash === s.cpf_hash && String(d.nascimento).slice(0, 10) === String(s.nascimento).slice(0, 10);
  }
  async function alterar(c, acao) {
    const s = await sessaoValida(c.org, c.sessao);
    if (!s) return json({ erro: 'Sessão encerrada. Entre de novo com CPF e data de nascimento.' }, 401);
    const cfg = await db.config(c.org) || {};
    const p = await db.pedido(texto(c.id, 36));
    if (!p || String(p.organization_id).toLowerCase() !== c.org || p.cpf_hash !== s.cpf_hash || String(p.nascimento).slice(0, 10) !== String(s.nascimento).slice(0, 10))
      return json({ erro: 'Agendamento não encontrado.' }, 404);
    const r = resumoPedido(p, cfg);
    if (p.status === 'espera' && acao === 'desmarcar') {
      const h0 = Array.isArray(p.alteracoes) ? p.alteracoes.slice(-20) : [];
      h0.push({ acao: 'saiu_da_espera', motivo: texto(c.motivo, 200), em: new Date(agora()).toISOString() });
      await db.atualizarPedido(p.id, { status: 'cancelado_paciente', alteracoes: h0, processado_em: null, updated_at: new Date(agora()).toISOString() });
      return json({ ok: true });
    }
    if (!r.podeAlterar) return json({ erro: 'Este agendamento não pode mais ser alterado pelo site (prazo de ' + (Number(cfg.prazo_alteracao_h) || 0) + ' h). Fale com a clínica.' }, 409);
    const hist = Array.isArray(p.alteracoes) ? p.alteracoes.slice(-20) : [];
    const em = new Date(agora()).toISOString();
    if (acao === 'desmarcar') {
      hist.push({ acao: 'desmarcou', de: p.inicio, motivo: texto(c.motivo, 200), em });
      await db.atualizarPedido(p.id, { status: 'cancelado_paciente', alteracoes: hist, processado_em: null, updated_at: em });
      return json({ ok: true });
    }
    if (!cfg.ativo) return json({ erro: 'O agendamento online está pausado. Fale com a clínica.' }, 409);
    if (await restrito(c.org, cfg, (p.paciente || {}).cpf, (p.paciente || {}).nome, (p.paciente || {}).nascimento)) return recusaRestrito();
    const data = texto(c.data, 10), hora = texto(c.hora, 5);
    const dias = await livres(c.org, cfg, p.tipo, p.id);
    if (!dentro(dias, data, hora)) return json({ erro: 'Este horário não está mais disponível. Escolha outro.' }, 409);
    const t = tipoDe(cfg, p.tipo) || { duracao: 30 };
    const slot = dias.find(d => d.data === data).horarios.find(h => h.hora === hora);
    const ini = instante(data, hora), dur = Number(slot.dur) || Math.max(10, Number(t.duracao) || 30);
    hist.push({ acao: 'remarcou', de: p.inicio, para: new Date(ini).toISOString(), em });
    try {
      await db.atualizarPedido(p.id, { inicio: new Date(ini).toISOString(), fim: new Date(ini + dur * MIN).toISOString(), local: slot.local || p.local,
        status: cfg.confirmacao === 'auto' ? 'confirmado' : 'aguardando', alteracoes: hist, processado_em: null, updated_at: em });
    } catch (e) { if (e && e.code === '23505') return json({ erro: 'Este horário acabou de ser ocupado. Escolha outro.' }, 409); throw e; }
    return json({ ok: true, data, hora });
  }

  const usuarioDe = async (req) => {
    const jwt = String(req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '').trim();
    if (!jwt) return null;
    try { return await getUser(jwt); } catch (_) { return null; }
  };
  const DA_EQUIPE = {
    async staff_documento(c, u) {
      const v = { cpf: digitos(c.cpf), nascimento: texto(c.nascimento, 10) };
      if (!cpfValido(v.cpf)) return json({ erro: 'CPF do paciente inválido — confira o cadastro.' }, 400);
      if (!dataValida(v.nascimento)) return json({ erro: 'Data de nascimento do paciente inválida — confira o cadastro.' }, 400);
      /* o portal recebe só o termo de consentimento — nada mais do prontuário */
      if (c.tipo !== 'tcle') return json({ erro: 'O portal do paciente recebe só o termo de consentimento (TCLE).' }, 400);
      const tipo = 'tcle';
      const bytes = deB64(c.pdf);
      if (!bytes || tipoDoArquivo(bytes) !== 'application/pdf' || bytes.length > 8 * 1024 * 1024) return json({ erro: 'PDF inválido.' }, 400);
      const ref = texto(c.ref, 120) || null;
      const sug = c.responsavel && typeof c.responsavel === 'object' ? { nome: texto(c.responsavel.nome, 120), vinculo: texto(c.responsavel.vinculo, 60) } : null;
      if (ref && tipo === 'tcle') await db.cancelarDocumentosRef(c.org, ref);
      const id = crypto.randomUUID();
      const path = c.org + '/docs/' + id + '.pdf';
      await storage.put(path, bytes, 'application/pdf');
      await db.inserirDocumento({ id, organization_id: c.org, tipo, titulo: texto(c.titulo, 120) || (tipo === 'tcle' ? 'Termo de consentimento' : 'Documento'),
        ref, cpf_hash: await cpfHash(c.org, v.cpf), nascimento: v.nascimento, primeiro_nome: primeiroNome(c.nome),
        pdf_path: path, pdf_hash: await sha256(bytes), status: tipo === 'tcle' ? 'pendente' : 'disponivel', criado_por: u.id,
        evidencias: sug && sug.nome ? { responsavel_sugerido: sug } : {} });
      return json({ ok: true, id });
    },
    async staff_arquivo(c) {
      const path = String(c.path || '');
      if (!path.startsWith(c.org + '/') || path.includes('..') || path.length > 300) return json({ erro: 'Arquivo não autorizado.' }, 403);
      const bytes = await storage.get(path);
      if (!bytes) return json({ erro: 'Arquivo não encontrado.' }, 404);
      return json({ tipo: tipoDoArquivo(bytes) || 'application/octet-stream', base64: b64(bytes) });
    },
  };

  return async function handler(req) {
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: HEADERS });
    if (req.method !== 'POST') return json({ erro: 'Use POST.' }, 405);
    const op = new URL(req.url).searchParams.get('op') || '';
    const corpo = await req.text();
    if (corpo.length > 12 * 1024 * 1024) return json({ erro: 'Pedido grande demais.' }, 413);
    let c;
    try { c = JSON.parse(corpo || '{}'); } catch (_) { return json({ erro: 'Pedido inválido.' }, 400); }
    if (!c || typeof c !== 'object') return json({ erro: 'Pedido inválido.' }, 400);
    c.org = String(c.org || '').toLowerCase();
    if (!UUID.test(c.org)) return json({ erro: 'Link inválido.' }, 400);
    try {
      if (PUBLICAS[op]) return await PUBLICAS[op](c, req);
      if (DA_EQUIPE[op]) {
        const u = await usuarioDe(req);
        if (!u || !u.id) return json({ erro: 'Entre na nuvem.' }, 401);
        if (!(await db.ehMembro(u.id, c.org))) return json({ erro: 'Você não pertence a esta clínica.' }, 403);
        return await DA_EQUIPE[op](c, u);
      }
      return json({ erro: 'Operação desconhecida.' }, 404);
    } catch (_) {
      return json({ erro: 'Não foi possível concluir agora. Tente de novo em instantes.' }, 500);
    }
  };
}
