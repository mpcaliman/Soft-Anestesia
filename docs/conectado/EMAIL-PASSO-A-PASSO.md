# E-mail no Soft — o que o dono faz (uma vez)

O envio de confirmação e lembrete de consulta por e-mail já está no Soft, no
módulo **Paciente conectado**. Para funcionar, falta a conta no serviço de
envio e a chave. **Nenhuma chave vai no chat nem no código**: tudo fica nos
*Secrets* do Supabase, como no WhatsApp e na Memed.

O que sai do Soft (exceção às Regras de Ouro autorizada pelo dono): o e-mail do
cadastro do paciente, o primeiro nome, a data, a hora e o local. Nada clínico.

## 1. Conta no Resend
1. Crie a conta em <https://resend.com> (o plano gratuito atende um consultório).
2. Em **Domains → Add domain**, cadastre o domínio do e-mail da clínica
   (ex.: `suaclinica.com.br`) e copie os registros DNS que ele mostrar para o
   painel onde o domínio está registrado (Registro.br, Hostinger, etc.).
   Espere ficar **Verified**.
3. Em **API Keys → Create API key**, crie uma chave com permissão **Sending access**.

## 2. Supabase — Secrets e publicação
No painel do Supabase → **Edge Functions → Secrets**, cadastre:

| Nome | Valor |
|---|---|
| `EMAIL_API_KEY` | a chave do Resend (passo 1.3) |
| `EMAIL_FROM` | o remetente, do domínio verificado. Ex.: `Clínica <agenda@suaclinica.com.br>` |
| `EMAIL_ORGS` | o ID do ambiente da clínica (o mesmo usado em `WHATSAPP_ORGS`) |

Depois publique a função:

    supabase functions deploy email

## 3. Ligar no Soft
**Paciente conectado → ✉️ E-mail**: clique em **🔎 Testar ligação** (deve
aparecer "✅ E-mail pronto"). Para o lembrete automático, marque **Lembrete
automático** e escolha quantas horas antes. O e-mail usado é o do **cadastro do
paciente**.
