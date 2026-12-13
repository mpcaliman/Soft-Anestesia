# Portal do paciente — passo a passo

O portal é uma página simples (`portal.html`) que o paciente abre pelo link geral da clínica, sem login e sem baixar nada. Por ela o paciente:

- agenda nos horários que você liberou;
- entra na lista de espera quando não há vaga;
- remarca ou desmarca a consulta;
- assina o termo de consentimento (TCLE) — só o termo: pré e prontuário nunca vão ao portal.

Para remarcar, desmarcar ou ver os documentos, entra com o **CPF e a data de nascimento**.

## 1. Aplicar a migração 0039 (uma vez)

1. Abra o Supabase, vá em **SQL Editor** e clique em **New query**.
2. Cole todo o conteúdo de `database/migrations/0039_portal_do_paciente.sql`.
3. Clique em **Run**.

A migração cria:

- as tabelas `portal_config`, `portal_pedidos` (agendamentos e lista de espera), `portal_documentos`, `portal_sessoes` e `portal_tentativas`;
- as funções `app_portal_salvar_config`, `app_portal_restritos`, `app_portal_pedido_decidir` e `app_portal_documento_processado`;
- o bucket privado `portal-paciente`.

Ela não altera nenhuma tabela, dado ou permissão que já existe.

## 2. Publicar a função `portal` (uma vez, e a cada atualização dela)

No terminal, na pasta do projeto:

```
supabase functions deploy portal --no-verify-jwt
```

O `--no-verify-jwt` é necessário porque o paciente não tem login. Mesmo assim, as rotas da equipe conferem o login dentro da função.

## 2b. Migração 0040 e nova versão da função (pacote de 08/12)

1. No **SQL Editor**, rode `database/migrations/0040_portal_identidade_e_migracao_ultima_edicao.sql`. Ela faz três coisas:
   - dá às funções portal e whatsapp o acesso às suas tabelas (é o mesmo SQL que você já rodou à mão; repetir não muda nada);
   - acrescenta o logo da clínica ao portal;
   - cria o "vale a última edição" da migração do legado.
2. Em **Edge Functions → portal → Code**, troque o `index.ts` pelo arquivo novo e clique em **Deploy**. Essa versão:
   - corrige o fuso das consultas já marcadas;
   - respeita os horários bloqueados na 📅 Agenda online;
   - mostra o nome e o logo da clínica.

## 2c. Migração 0041 e nova versão da função (pacote de 10/12)

1. No **SQL Editor**, rode `database/migrations/0041_portal_textos_editaveis.sql`. Ela acrescenta os **textos do portal editáveis** (mensagens que o paciente lê, endereço de cada local e WhatsApp da equipe) e a função que os grava (gestor ou quem ele autorizou). Rodar duas vezes não muda nada.
2. Em **Edge Functions → portal → Code**, troque o `index.ts` pelo arquivo novo e clique em **Deploy** (Verify JWT desligado). Essa versão:
   - entrega ao portal os textos editados, o endereço do local e o contato da equipe;
   - grava a autorização **opcional** de pesquisa científica (só quando o paciente marca).
3. No sistema: **Paciente conectado → ✏️ Textos** — preencha o endereço de cada local e o WhatsApp da equipe e ajuste as mensagens, se quiser (em branco = texto padrão).

## 2d. Migração 0042 e nova versão da função (paciente já conhecido)

1. No **SQL Editor**, rode `database/migrations/0042_portal_cadastros_preenchimento.sql`. Ela cria a cópia mínima do cadastro para o portal (nome, celular, plano e carteirinha, com o CPF só em hash). Só a função do portal lê; o app só grava. Rodar duas vezes não muda nada.
2. Em **Edge Functions → portal → Code**, troque o `index.ts` pelo arquivo novo e clique em **Deploy** (Verify JWT desligado).
3. Nada a fazer no sistema: com a nuvem conectada, ele envia sozinho os cadastros com CPF e data de nascimento (o primeiro envio leva alguns segundos; depois, só o que muda).

## 2e. Nova versão da função (slots por tipo e bloqueio de período — 11/12)

Sem migração. Em **Edge Functions → portal → Code**, troque o `index.ts` pelo arquivo novo e clique em **Deploy** (Verify JWT desligado). Até esse passo, o portal continua usando a duração de cada tipo e ignora os períodos bloqueados (os horários bloqueados um a um já valem).

## 2f. Nova versão da função (TCLE por terceiro / responsável — 13/12)

Sem migração. Troque o `index.ts` da função **portal** pelo arquivo novo e clique em **Deploy** (Verify JWT desligado).

- Ao assinar, o portal pergunta **quem assina**: o próprio paciente, ou **terceiro / responsável**. O terceiro preenche o próprio nome, CPF, data de nascimento e escreve o grau de parentesco ou vínculo. Depois faz o mesmo de sempre: desenho e selfie.
- A folha de assinatura do PDF registra nome, CPF mascarado, nascimento e vínculo de quem assinou. Nas evidências, o CPF fica só como hash.
- Se o termo tiver **responsável legal** marcado, o portal já abre em "terceiro / responsável" com o nome e o vínculo preenchidos.
- Criança sem CPF: o portal abre com o **CPF do responsável** (campo Documento do responsável no termo) + a **data de nascimento da criança**.

## 3. Horários (Agenda)

Abra **Agenda** e clique em **🗓️ Agendamento online**. Ali você define:

- os tipos oferecidos: o paciente escolhe entre **Pré-anestésico (vou fazer uma cirurgia)** e **Consulta**;
- os dias da semana, as faixas de horário e o local;
- o **slot padrão** de cada tipo (ex.: pré 30 min, dor 60 min) e, em cada faixa, um tempo próprio para o tipo (ex.: das 8h às 10h, pré em slots de 20 min). Faixas diferentes no mesmo turno podem ter tempos diferentes; a consulta ocupa o slot;
- os bloqueios por data, a antecedência mínima, a janela de dias e o prazo para alterar;
- se a confirmação é automática ou exige aprovação da equipe;
- o texto da LGPD.

Por fim, ligue o agendamento online.

Na **🗓️ Agenda online** (grade dos próximos 14 dias):

- toque num horário para bloqueá-lo ou liberá-lo;
- **☑ Selecionar vários** marca vários horários (ou um dia inteiro, tocando nele) para bloquear ou liberar de uma vez;
- tocando no dia: bloquear o dia inteiro, **bloquear um período** (ex.: das 8h às 10h) ou liberar horários extras fora da regra, com slot próprio.

## 4. Quem pode mudar os horários (Ajustes)

Vá em **Ajustes**, depois **Equipe da nuvem**, e use o quadro **Agendamento online**. O gestor marca quem mais da clínica pode mudar os dias e horários. O gestor sempre pode.

## 5. Enviar o link

Em **Paciente conectado**, no cartão **🔗 Portal do paciente**, você tem:

- **Copiar link**;
- **Enviar link pelo WhatsApp**;
- o **QR code**.

O mesmo QR sai no fim da avaliação pré-anestésica impressa.

## Como fica no dia a dia

- **Avisos fixos na Área de trabalho:**
  - novo agendamento, remarcação, desmarcação e termo assinado;
  - paciente novo pelo link a conferir;
  - lista de espera, com destaque para quem tem cirurgia na próxima semana;
  - pendências de convênio.
- **Na Agenda:** o pedido aparece como "agendado pelo paciente" e o horário some para os próximos.
- **📅 Agenda online** (na Agenda e no Paciente conectado): mostra os próximos 14 dias com cada horário marcado como 🟢 livre, 🟡 aguardando aprovação, 🔵 marcado pelo portal, ⚪ ocupado na Agenda ou 🚫 bloqueado.
  - Toque num horário livre para bloquear só ele; toque de novo para liberar.
  - Toque no dia para bloquear o dia inteiro.
- **Bolas na frente do nome do paciente na Agenda:**
  - 🟠 remarca com frequência (2 ou mais remarcações);
  - 🔴 faltou 1 vez;
  - 🟣 faltou 2 ou mais vezes.
  - Para registrar a falta, use o status **Faltou** no compromisso.
- **Bloqueio:** o paciente com agendamento bloqueado (Meu paciente → 🔒) não vê horário nenhum no portal. Ele recebe só o recado para falar com a secretaria. O bloqueio sobe para a nuvem apenas como código (hash) do CPF, ou do nome com a data de nascimento, nunca o dado aberto.
- **Cadastro:** o paciente é ligado ao cadastro pelo CPF, ou pelo nome com a data de nascimento. Se não existir, nasce um cadastro marcado "🆕 Novo pelo link — conferir" em Pacientes.
