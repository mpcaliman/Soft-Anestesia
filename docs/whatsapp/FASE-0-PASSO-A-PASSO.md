# WhatsApp no Soft — Fase 0: o que o dono faz (uma vez)

A Fase 1 (confirmação de consulta) já está no Soft. Para ela funcionar, faltam
a conta na Meta, o número e as chaves. **Nenhuma chave vai no chat nem no
código**: tudo fica nos *Secrets* do Supabase, como na Memed.

## 1. Conta Meta Business
1. Entre em <https://business.facebook.com> com o seu Facebook e crie (ou use)
   o **Portfólio empresarial** da clínica.
2. Em **Configurações → Central de segurança**, inicie a **verificação da
   empresa** (CNPJ ou CPF, documento e comprovante). Sem verificação a Meta
   limita o número de mensagens por dia.

## 2. App no painel de desenvolvedores
1. Em <https://developers.facebook.com/apps> → **Criar app** → tipo
   **Empresa** → vincule ao portfólio da clínica.
2. No app, adicione o produto **WhatsApp** → **Configuração da API**.
3. Anote o **ID do número de telefone** (*Phone number ID*).

## 3. Número
- **Manter o número atual** (recomendado se ele já é o WhatsApp Business do
  consultório): em **Adicionar número**, escolha conectar um número que já usa
  o app WhatsApp Business (**Coexistência**). O celular continua funcionando
  normalmente. Confirme na tela da Meta se o seu número é elegível.
- **Número novo**: um chip só para o robô, que não esteja em nenhum WhatsApp.

## 4. Chave permanente
1. Em **Configurações do negócio → Usuários do sistema** crie um usuário do
   sistema (Administrador) e dê a ele acesso ao app e à conta do WhatsApp.
2. **Gerar token** com as permissões `whatsapp_business_messaging` e
   `whatsapp_business_management`, validade **nunca expira**.
3. No app (**Configurações → Básico**), copie o **App Secret**.

## 5. Modelo de mensagem (aprovação da Meta)
Em **WhatsApp Manager → Modelos de mensagem → Criar**:
- Nome: `confirmacao_consulta` · Categoria: **Utilidade** · Idioma: **Português (BR)**
- Corpo:
  `Olá, {{1}}! Sua consulta está marcada para {{2}} às {{3}}, em {{4}}. Você confirma?`
  (exemplos: Maria · 10/12/2026 · 08:30 · Consultório)
- Botões de **resposta rápida**, nesta ordem: `Confirmar`, `Remarcar`, `Cancelar`.

## 6. Supabase — Secrets e publicação
No painel do Supabase → **Edge Functions → Secrets**, cadastre:

| Nome | Valor |
|---|---|
| `WHATSAPP_TOKEN` | o token permanente (passo 4) |
| `WHATSAPP_PHONE_NUMBER_ID` | o ID do número (passo 2) |
| `WHATSAPP_APP_SECRET` | o App Secret (passo 4) |
| `WHATSAPP_VERIFY_TOKEN` | uma frase qualquer inventada por você (ex.: 30 letras aleatórias) |
| `WHATSAPP_ORGS` | o ID do ambiente da clínica (Ajustes → Equipe da nuvem / Programador) |

Depois, publique a função e aplique a migração:
1. `supabase functions deploy whatsapp --no-verify-jwt`
2. Rode `database/migrations/0038_whatsapp_e_uso_de_botoes.sql` no SQL Editor.

## 7. Webhook (para as respostas voltarem)
No app da Meta → **WhatsApp → Configuração → Webhook → Editar**:
- URL de retorno: `https://<seu-projeto>.supabase.co/functions/v1/whatsapp?op=webhook`
- Token de verificação: o mesmo `WHATSAPP_VERIFY_TOKEN`
- Assine o campo **messages**.

## 8. Ligar no Soft
**Paciente conectado** (menu ou ícone na Área de trabalho) → **📲 WhatsApp**: clique em
**🔎 Testar ligação** (deve aparecer "✅ WhatsApp pronto"). Para envio
automático, marque **Enviar automaticamente** e escolha quantas horas antes.
O celular usado é o do **cadastro do paciente**.

## Próximas fases (não incluídas ainda)
- Fase 2: enviar termo/pré por link para o paciente assinar; PDF nos Anexos.
- Fase 3: robô de agendamento com horários liberados na Agenda.
- Fase 4: tela de Conversas com atendimento humano.
