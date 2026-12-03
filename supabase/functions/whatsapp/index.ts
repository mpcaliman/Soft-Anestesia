import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { createWhatsappHandler } from "./handler.mjs";

// A chave do WhatsApp (Meta Cloud API) fica só aqui (Secrets do Supabase).
// Ver handler.mjs e docs/whatsapp/FASE-0-PASSO-A-PASSO.md.
//
// Deploy (feito pelo dono):
//   supabase functions deploy whatsapp --no-verify-jwt
//   (sem verificação de JWT na porta porque a Meta chama o webhook sem login;
//    as rotas do app conferem o login dentro do handler, e o webhook confere a
//    assinatura da Meta)
//   Secrets: WHATSAPP_TOKEN, WHATSAPP_PHONE_NUMBER_ID, WHATSAPP_APP_SECRET,
//            WHATSAPP_VERIFY_TOKEN, WHATSAPP_ORGS
const env = (k: string) => Deno.env.get(k) ?? "";
const admin = () => createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), {
  auth: { autoRefreshToken: false, persistSession: false },
});

Deno.serve(createWhatsappHandler({
  env,
  fetchImpl: fetch,
  getUser: async (jwt: string) => {
    const { data, error } = await admin().auth.getUser(jwt);
    return error || !data?.user ? null : { id: data.user.id };
  },
  db: {
    ehMembro: async (userId: string, org: string) => {
      const { data, error } = await admin().from("organization_users").select("user_id")
        .eq("user_id", userId).eq("organization_id", org).eq("ativo", true).limit(1);
      return !error && Array.isArray(data) && data.length > 0;
    },
    inserir: async (linha: Record<string, unknown>) => {
      const { data, error } = await admin().from("whatsapp_mensagens").insert(linha).select("id").single();
      if (error || !data) throw new Error("falha ao registrar a mensagem");
      return { id: data.id };
    },
    atualizar: async (id: string, patch: Record<string, unknown>) => {
      await admin().from("whatsapp_mensagens").update(patch).eq("id", id);
    },
    porToken: async (token: string) => {
      const { data } = await admin().from("whatsapp_mensagens").select("id, resposta").eq("token", token).maybeSingle();
      return data ?? null;
    },
    // status de entrega nunca rebaixa uma mensagem já respondida
    atualizarPorWamid: async (wamid: string, patch: Record<string, unknown>) => {
      await admin().from("whatsapp_mensagens").update(patch).eq("wa_message_id", wamid).neq("estado", "respondida");
    },
  },
}));
