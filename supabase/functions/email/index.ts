import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { createEmailHandler } from "./handler.mjs";

// A chave do serviço de e-mail (Resend) fica só aqui (Secrets do Supabase).
// Ver handler.mjs e docs/conectado/EMAIL-PASSO-A-PASSO.md.
//
// Deploy (feito pelo dono):
//   supabase functions deploy email
//   Secrets: EMAIL_API_KEY, EMAIL_FROM, EMAIL_ORGS
const env = (k: string) => Deno.env.get(k) ?? "";
const admin = () => createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), {
  auth: { autoRefreshToken: false, persistSession: false },
});

Deno.serve(createEmailHandler({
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
  },
}));
