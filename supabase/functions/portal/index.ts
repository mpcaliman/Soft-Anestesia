import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { PDFDocument, StandardFonts, rgb } from "https://esm.sh/pdf-lib@1.17.1";
import { createPortalHandler, ocupacaoDaAgenda } from "./handler.mjs";

// Portal do paciente — ver handler.mjs e docs/conectado/PORTAL-PASSO-A-PASSO.md.
//
// Deploy (feito pelo dono):
//   supabase functions deploy portal --no-verify-jwt
//   (sem JWT na porta porque o paciente não tem login; as rotas da equipe
//    conferem o login e a clínica dentro do handler)
// Usa só SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY (já existem na função).
const env = (k: string) => Deno.env.get(k) ?? "";
const admin = () => createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), {
  auth: { autoRefreshToken: false, persistSession: false },
});
const BUCKET = "portal-paciente";
const ATIVOS = ["aguardando", "confirmado"];

async function assinarPdf(original: Uint8Array, i: Record<string, unknown>) {
  const doc = await PDFDocument.load(original);
  const page = doc.addPage([595.28, 841.89]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  let y = 790;
  const linha = (t: string, f = font, size = 10) => { page.drawText(t, { x: 50, y, size, font: f, color: rgb(0.1, 0.14, 0.2) }); y -= size + 6; };
  linha("REGISTRO DE ASSINATURA ELETRÔNICA", bold, 13); y -= 6;
  linha("Assinado por: " + String(i.nome) + " (" + String(i.papel) + ")");
  if (i.cpf) linha("CPF: " + String(i.cpf));
  if (i.nascimento) linha("Data de nascimento: " + String(i.nascimento));
  if (i.vinculo) linha("Grau de parentesco / vínculo com o paciente (declarado): " + String(i.vinculo));
  linha("Data e hora: " + new Date(String(i.quando)).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" }));
  y -= 4;
  const png = await doc.embedPng(i.assinaturaPng as Uint8Array);
  const esc = Math.min(260 / png.width, 90 / png.height);
  page.drawImage(png, { x: 50, y: y - png.height * esc, width: png.width * esc, height: png.height * esc });
  y -= png.height * esc + 6;
  page.drawLine({ start: { x: 50, y }, end: { x: 320, y }, thickness: 0.6, color: rgb(0.3, 0.3, 0.3) });
  y -= 14;
  linha("Assinatura desenhada pelo signatário no próprio aparelho.", font, 9);
  y -= 6;
  linha("Hash SHA-256 do documento lido:", bold, 9);
  linha(String(i.pdfHash), font, 8);
  linha("Hash SHA-256 da assinatura:", bold, 9);
  linha(String(i.hashAssinatura), font, 8);
  y -= 4;
  linha("Selfie de confirmação armazenada no sistema da clínica — registro nº " + String(i.selfieRegistro) + ".", font, 9);
  linha("Código de verificação: " + String(i.codigo), bold, 10);
  y -= 6;
  linha("O signatário declarou ter lido, compreendido e concordado com este termo.", font, 9);
  linha("Assinatura eletrônica simples com trilha de evidências (Lei 14.063/2020).", font, 9);
  return await doc.save();
}

Deno.serve(createPortalHandler({
  env,
  getUser: async (jwt: string) => {
    const { data, error } = await admin().auth.getUser(jwt);
    return error || !data?.user ? null : { id: data.user.id };
  },
  pdf: { assinar: assinarPdf },
  storage: {
    put: async (path: string, bytes: Uint8Array, tipo: string) => {
      const { error } = await admin().storage.from(BUCKET).upload(path, bytes, { contentType: tipo, upsert: true });
      if (error) throw new Error("falha ao guardar o arquivo");
    },
    get: async (path: string) => {
      const { data, error } = await admin().storage.from(BUCKET).download(path);
      if (error || !data) return null;
      return new Uint8Array(await data.arrayBuffer());
    },
  },
  db: {
    ehMembro: async (userId: string, org: string) => {
      const { data, error } = await admin().from("organization_users").select("user_id")
        .eq("user_id", userId).eq("organization_id", org).eq("ativo", true).limit(1);
      return !error && Array.isArray(data) && data.length > 0;
    },
    // 0042: cópia mínima do cadastro da clínica (nome, celular, plano, carteirinha)
    cadastro: async (org: string, cpfHash: string, nascimento: string) => {
      const { data } = await admin().from("portal_cadastros").select("dados, updated_at")
        .eq("organization_id", org).eq("cpf_hash", cpfHash).eq("nascimento", nascimento).maybeSingle();
      return data ?? null;
    },
    config: async (org: string) => {
      const { data } = await admin().from("portal_config").select("*").eq("organization_id", org).maybeSingle();
      return data ?? null;
    },
    // ocupado = compromisso da Agenda (não cancelado) + pedido do portal ativo
    ocupados: async (org: string, de: string, ate: string) => {
      // um dia de folga nas pontas: scheduled_at guarda a hora da parede como UTC
      const de1 = new Date(Date.parse(de) - 864e5).toISOString(), ate1 = new Date(Date.parse(ate) + 864e5).toISOString();
      const ag = await admin().from("appointments").select("scheduled_at, status, data")
        .eq("organization_id", org).is("deleted_at", null).gte("scheduled_at", de1).lte("scheduled_at", ate1).limit(5000);
      const pe = await admin().from("portal_pedidos").select("id, inicio, fim")
        .eq("organization_id", org).in("status", ATIVOS).gte("inicio", de).lte("inicio", ate).limit(5000);
      const out: Array<Record<string, string>> = [];
      for (const a of ag.data ?? []) {
        const o = ocupacaoDaAgenda(a);
        if (o) out.push(o);
      }
      for (const p of pe.data ?? []) out.push({ id: p.id, inicio: p.inicio, fim: p.fim });
      return out;
    },
    falhas: async (org: string, chave: string, desde: string, todas = false) => {
      let q = admin().from("portal_tentativas").select("id", { count: "exact", head: true })
        .eq("organization_id", org).eq("chave", chave).gte("em", desde);
      if (!todas) q = q.eq("falhou", true);
      const { count } = await q;
      return count ?? 0;
    },
    registrarTentativa: async (org: string, chave: string, falhou: boolean) => {
      await admin().from("portal_tentativas").insert({ organization_id: org, chave, falhou });
    },
    inserirPedido: async (linha: Record<string, unknown>) => {
      const { data, error } = await admin().from("portal_pedidos").insert(linha).select("id").single();
      if (error) throw Object.assign(new Error("falha ao gravar"), { code: error.code });
      return { id: data.id };
    },
    pedido: async (id: string) => {
      const { data } = await admin().from("portal_pedidos").select("*").eq("id", id).maybeSingle();
      return data ?? null;
    },
    pedidoPorProtocolo: async (org: string, protocolo: string) => {
      const { data } = await admin().from("portal_pedidos").select("*").eq("organization_id", org).eq("protocolo", protocolo).maybeSingle();
      return data ?? null;
    },
    atualizarPedido: async (id: string, patch: Record<string, unknown>) => {
      const { error } = await admin().from("portal_pedidos").update(patch).eq("id", id);
      if (error) throw Object.assign(new Error("falha ao atualizar"), { code: error.code });
    },
    pedidosDaPessoa: async (org: string, cpfHash: string, nasc: string) => {
      const { data } = await admin().from("portal_pedidos").select("*").eq("organization_id", org).eq("cpf_hash", cpfHash).eq("nascimento", nasc)
        .order("inicio", { ascending: true }).limit(50);
      return data ?? [];
    },
    criarSessao: async (row: Record<string, unknown>) => {
      await admin().from("portal_sessoes").delete().lt("expira_em", new Date().toISOString());
      await admin().from("portal_sessoes").insert(row);
    },
    sessao: async (tokenHash: string) => {
      const { data } = await admin().from("portal_sessoes").select("*").eq("token_hash", tokenHash).maybeSingle();
      return data ?? null;
    },
    documentosDaPessoa: async (org: string, cpfHash: string, nasc: string) => {
      const { data } = await admin().from("portal_documentos").select("id, organization_id, tipo, titulo, status, primeiro_nome, cpf_hash, nascimento")
        .eq("organization_id", org).eq("cpf_hash", cpfHash).eq("nascimento", nasc).order("created_at", { ascending: false }).limit(50);
      return data ?? [];
    },
    documento: async (id: string) => {
      const { data } = await admin().from("portal_documentos").select("*").eq("id", id).maybeSingle();
      return data ?? null;
    },
    inserirDocumento: async (row: Record<string, unknown>) => {
      const { error } = await admin().from("portal_documentos").insert(row);
      if (error) throw new Error("falha ao gravar o documento");
    },
    atualizarDocumento: async (id: string, patch: Record<string, unknown>) => {
      const { error } = await admin().from("portal_documentos").update(patch).eq("id", id);
      if (error) throw new Error("falha ao atualizar o documento");
    },
    cancelarDocumentosRef: async (org: string, ref: string) => {
      await admin().from("portal_documentos").update({ status: "cancelado" }).eq("organization_id", org).eq("ref", ref).eq("status", "pendente");
    },
  },
}));
