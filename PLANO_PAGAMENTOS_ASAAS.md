# Plano de Implementação — Pagamento de Mensalidade pelo Sistema (Asaas BaaS + Split)

**Data:** 24/12/2026 (revisão da versão de 09/12/2026)
**Status:** Proposta — nada implementado. A Fase 0 precisa terminar antes de qualquer código ir para o PRD.
**Modelo decidido:** uma única conta Asaas do NexDojo. Cada academia ganha uma **subconta BaaS** criada pelo
NexDojo, sem acessar o Asaas. O **split** manda a nossa taxa para a conta do NexDojo, e o NexDojo **transfere o
saldo da academia para a conta corrente dela**.

---

## 1. Resposta curta

| Pedido | Dá para fazer? | Como |
|---|---|---|
| Administrar uma conta Asaas só | Sim | Subcontas BaaS criadas e operadas pela conta do NexDojo |
| Dinheiro cair na conta corrente da academia | Sim | Transferência Pix/TED da subconta para o banco da academia, pedida pelo NexDojo |
| Aluno paga uma mensalidade pelo sistema | Sim | Pix (QR Code na própria tela) ou cartão (página do Asaas) |
| Aluno cadastra o cartão e paga todo mês sozinho | Sim | Assinatura do Asaas, com o cartão digitado na página do Asaas |
| Nossa taxa vem para nós | Sim | Split de pagamento, em R$, para a carteira do NexDojo |
| Somar taxa do Asaas + taxa NexDojo ao valor do plano | Sim | Cálculo na seção 3 |
| Taxa NexDojo por academia, em % ou em R$ | Sim | Dois campos na academia, editáveis só pelo superusuário |

**Os riscos principais não são técnicos:**
- **Liberação do BaaS:** o formato precisa ser alinhado com o gerente de contas do Asaas. Criar subcontas pela
  API sem isso gera subcontas comuns, que a academia teria de acessar.
- **Período de avaliação:** até a homologação regulatória sair, valem **10 subcontas, R$ 2.000 em cobranças por
  subconta e 60 dias**. Na Saikoo, R$ 2.000 equivalem a cerca de 14 mensalidades. Ao estourar, as cobranças param
  e **as assinaturas existentes são canceladas**. A homologação precisa sair **antes** do piloto.

---

## 2. Como o dinheiro anda

A cobrança é criada **na subconta da academia**, com a chave dessa subconta. O dinheiro da mensalidade fica
sempre em uma conta no nome da academia e nunca passa pela conta do NexDojo. Assim evitamos o reflexo fiscal e a
"conta-bolsão" (Resolução BCB 518/2025).

```
Aluno paga 156,16 no cartão ──► SUBCONTA da academia (CNPJ/CPF da academia)
                                  ├─ 5,16   taxa do Asaas (descontada na hora)
                                  ├─ 1,00   split ──► conta do NEXDOJO
                                  └─ 150,00 saldo da academia
                                              │  quando disponível (Pix: na hora; cartão: 32 dias)
                                              ▼
                                  Pix/TED pedido pelo NexDojo ──► conta corrente da ACADEMIA
```

### Ciclo de vida da subconta

1. **Cadastro:** o admin da academia preenche no NexDojo os dados da empresa (razão social, CNPJ ou CPF, e-mail,
   telefone, endereço, faturamento mensal, tipo de empresa) e a conta bancária para o repasse.
2. **Criação:** a API do NexDojo chama `POST /v3/accounts` com a chave da conta-pai e já configura o webhook de
   cobranças e de situação da conta. O Asaas devolve `id`, `walletId` e `apiKey`. A `apiKey` **aparece só uma
   vez** e é gravada criptografada na hora.
3. **Documentos:** depois de pelo menos 15 s, consultamos `GET /v3/myAccount/documents`. Cada documento que tiver
   `onboardingUrl` (identidade e selfie do responsável) é aberto pelo admin nessa página do Asaas. Os demais são
   enviados pela API.
4. **Aprovação:** o webhook `ACCOUNT_STATUS_GENERAL_APPROVAL_APPROVED`, ou `GET /v3/myAccount/status` com
   `general = APPROVED`, libera o módulo para a academia. **Antes disso, não se cria cobrança.**
5. **Operação:** cobranças, assinaturas e split com a `apiKey` da subconta.
6. **Repasse:** a rotina do NexDojo transfere o saldo disponível para a conta bancária cadastrada (seção 5).
7. **Manutenção:** confirmação anual dos dados comerciais e troca da `apiKey` antes de ela expirar (seção 9).

### Exigências do modelo

| Exigência | Detalhe |
|---|---|
| Conta-pai PJ | A conta do NexDojo precisa ser de CNPJ. Conta de CPF não cria subconta |
| BaaS alinhado | Implantado pelo gerente de contas, com contrato |
| Mecanismo de segurança na conta-pai | **Lista de IPs autorizados** (IP fixo do servidor da API) ou **autorização de saques por webhook**. Depois de liberado o BaaS, um deles nunca pode ser desligado |
| Split habilitado | Vem bloqueado: Integrações > Segurança > Habilitar Split, com código por SMS. Vale para as subcontas |
| Marca do Asaas | Em toda tela com o cliente final (pagamento, comprovante, cadastro da academia, termos) aparecem a marca, os links e os textos de responsabilidade do Asaas, conforme o playbook enviado pelo atendimento |
| Homologação regulatória | Pode ser pedida logo na primeira subconta. Tira os limites do período de avaliação |

**Recomendação de segurança:** usar os **dois** mecanismos. A lista de IPs impede o uso da chave da conta-pai
fora do servidor. A autorização de saques por webhook faz o NexDojo aprovar cada transferência antes de ela sair,
**só se o destino for a conta bancária cadastrada daquela academia**. Uma chave vazada não consegue mandar
dinheiro para outro lugar.

---

## 3. Cálculo do valor

### A taxa do cartão incide sobre o total, não sobre o plano

Taxas padrão publicadas pelo Asaas em 09/12/2026: **cartão à vista R$ 0,49 + 2,99%** e **Pix R$ 1,99**. As taxas
das subcontas seguem o contrato da conta-pai e podem ser negociadas por volume.

Somar 2,99% de R$ 150,00 não fecha, porque o Asaas cobra os 2,99% sobre o total já com as taxas:

| | Total cobrado | Taxa real do Asaas | NexDojo | Sobra para a academia |
|---|---|---|---|---|
| Soma simples | 155,98 | 5,15 | 1,00 | **149,83** (faltam R$ 0,17) |
| Fórmula correta, cartão | **156,16** | 5,16 | 1,00 | 150,00 |
| Fórmula correta, Pix | **152,99** | 1,99 | 1,00 | 150,00 |

```
total = (plano + taxa_nexdojo + taxa_fixa_asaas) / (1 − percentual_asaas)     arredondado em centavos
```

### Regras

- **O valor muda conforme a forma de pagamento.** O aluno escolhe Pix ou cartão antes de ver o total, e cada
  cobrança aceita só a forma escolhida. Se ele pudesse trocar na página do Asaas, o total ficaria errado.
- **Taxa NexDojo em %** incide sobre o valor do plano: 1% de R$ 150,00 = R$ 1,50.
- **O split vai sempre em R$ (`fixedValue`)**, mesmo com a taxa configurada em %. O `percentualValue` do Asaas é
  calculado sobre o valor líquido e daria um número diferente do combinado.
- **As taxas são lidas da subconta** (`GET /v3/myAccount/fees`) e guardadas com a data da leitura, nunca fixas no
  código.
- **A assinatura usa a taxa padrão, não uma promocional**, para o valor não mudar quando a promoção acabar.
- **Notificações do Asaas desligadas** (`notificationDisabled`). O pacote de e-mail/SMS é cobrado à parte e não
  entra nesta conta. Quem avisa o aluno é o NexDojo.
- **O custo do repasse ao banco** (Pix/TED da subconta) não está nesta fórmula. Decisão 3 da seção 12.
- **O cálculo é feito só na API.** A tela apenas mostra o resultado.

### Prazo de recebimento

No **cartão**, o Asaas informa **32 dias** para o dinheiro ficar disponível. No **Pix**, fica disponível na hora.
O aluno é liberado na confirmação do pagamento, mas o repasse ao banco da academia só acontece quando o saldo fica
disponível. A academia precisa saber disso antes de ativar.

### Transparência com o aluno

A Lei 13.455/2017 permite preço diferente por forma de pagamento, desde que informado. O Idec e entidades de
Procons consideram o repasse abusivo. Por isso a tela mostra plano, taxas e total **antes** de pagar, e o Pix
direto para a academia, que já existe, continua disponível sem taxa. Validar com advogado antes do PRD.

---

## 4. O que o aluno vai ver (`/pay`)

1. **Pagar esta mensalidade**: escolhe Pix ou cartão e vê a composição do valor.
   - Pix: QR Code e copia-e-cola na tela, que se atualiza sozinha quando o pagamento entra.
   - Cartão: abre a página do Asaas e volta ao NexDojo.
2. **Pagar todo mês no cartão**: mostra o valor e a data da primeira cobrança e abre a página do Asaas para
   cadastrar o cartão. Depois a tela mostra "Cartão final 8829", a próxima cobrança e os botões para trocar o
   cartão e cancelar.

A tela traz a identificação do Asaas como instituição de pagamento, conforme o playbook. O responsável faz o
mesmo pelos dependentes, usando o perfil ativo que a tela já respeita.

**Os dados do cartão não passam pelo NexDojo.** Com o cartão digitado no Asaas, reduzimos as obrigações de
segurança do setor (PCI-DSS).

**Mensalidade vencida vem primeiro.** Quem está em atraso paga a vencida antes de ativar o cartão mensal. Se a
assinatura começasse hoje com vencimento no dia 5, cobraria sempre dias depois do vencimento, e a catraca
bloquearia o aluno todo mês nesse intervalo.

---

## 5. O que a academia vai ver (Configurações → Pagamento online)

| Etapa | Tela |
|---|---|
| Não cadastrada | Formulário da empresa e da conta bancária, termos do NexDojo e do Asaas, botão "Criar conta de recebimento" |
| Aguardando documentos | Lista do que falta, com o botão que abre a página do Asaas para documento e selfie |
| Em análise | Aviso de que o Asaas está analisando, sem cobranças até a aprovação |
| Aprovada | Liga o pagamento online, mostra as taxas atuais e a frequência do repasse |
| Reprovada ou com pendência | Motivo informado pelo Asaas e o que fazer |

Depois de aprovada:
- **Extrato:** saldo disponível, saldo a liberar (cartão), repasses feitos e a fazer, e taxa NexDojo descontada.
- **Repasse automático:** frequência escolhida pela academia (diária, semanal ou mensal). A rotina transfere o
  saldo disponível (`GET /v3/finance/balance`) para a conta cadastrada com `POST /v3/transfers`.
- **Repasse manual:** botão "Transferir agora", com o mesmo destino.
- **Conta bancária:** a troca exige o mesmo CPF/CNPJ da subconta, é feita só pelo admin e vai para o
  `audit_log`. Por segurança, transferências ficam suspensas por 24 h após a troca, e a academia é avisada por
  e-mail.

O superusuário vê todas as subcontas, a situação de cada uma e a taxa NexDojo recebida.

---

## 6. O que encontramos no sistema atual

Levantamento no código e no PRD (somente leitura) em 09/12/2026.

| Situação | Impacto | O que fazer |
|---|---|---|
| Registrar pagamento é feito **no navegador**: Dashboard, Relatório de Mensalidades e ficha do aluno alteram o vencimento e criam a transação em duas chamadas | O webhook roda no servidor e não tem como usar isso | Criar uma função única na API (Fase 1) |
| O vencimento avança **sempre 1 mês**, mas há 2 planos de 3 meses (R$ 420 e R$ 450) e 1 de 6 meses (R$ 800) ativos | Quem pagasse R$ 800 ganharia 1 mês | **Feito (Fase 1):** periodicidade de pagamento no plano (`billing_cycle_months`: mensal, bimestral, trimestral, semestral, anual; default mensal). O admin ajusta os planos de 3 e 6 meses |
| `GET /api/academies/:id` devolve a linha inteira da academia a qualquer usuário logado, inclusive aluno | Dados da subconta ou chave nessa tabela vazariam | Guardar tudo em tabela separada, com a chave criptografada |
| `PUT /api/academies/:id` aceita os mesmos campos de admin e superusuário | O admin poderia zerar a nossa taxa | Aceitar a taxa NexDojo só do superusuário |
| O Asaas exige CPF do pagador. Saikoo: 190 pagantes, 162 com CPF, 24 só com CPF do responsável, 4 sem nenhum | Pouco trabalho de cadastro | Pedir ou confirmar o CPF no primeiro pagamento |
| 94 dos 190 pagantes da Saikoo são menores | Quem paga é o responsável | Cobrança no nome e CPF do responsável |
| 52 dos 190 pagantes da Saikoo não têm data de vencimento | Não há mensalidade para cobrar | A academia preenche antes de ativar; a tela avisa |
| Aluno com mensalidade controlada pelo Secullum | Pagaria aqui e continuaria barrado lá | Pagamento online só para quem está marcado "NexDojo", quando essa opção estiver ligada |

---

## 7. Banco de dados

Seguir o padrão do `applySchemaPatches()`, com tudo desligado por default. Conferir no banco depois do deploy
(REGRAS.md §9B).

**`academies`** (sem segredo)

| Coluna | Uso |
|---|---|
| `online_payment_enabled` | Liga o módulo na academia. Default 0. Só pode ser 1 com a subconta aprovada |
| `nexdojo_fee_type` | `fixed` ou `percent` |
| `nexdojo_fee_value` | 1,00 = R$ 1,00 ou 1%, conforme o tipo |

**Tabelas novas**

| Tabela | Conteúdo |
|---|---|
| `asaas_accounts` | Uma por academia: id da subconta, `walletId`, `apiKey` criptografada (AES-256-GCM) e data de expiração, hash do token do webhook, situação do cadastro (`pending_documents`, `in_review`, `approved`, `rejected`), documentos pendentes, taxas lidas e data da leitura, data da última confirmação anual |
| `asaas_bank_accounts` | Conta de repasse da academia: banco, agência, conta, tipo ou chave Pix, titular e CPF/CNPJ, quem cadastrou, quando, e a data até a qual o repasse fica suspenso depois de uma troca |
| `asaas_payouts` | Cada repasse: id da transferência no Asaas, valor, taxa, destino, quem pediu (rotina ou usuário), situação, motivo de falha |
| `asaas_customers` | Aluno + CPF do pagador → cliente na subconta |
| `asaas_subscriptions` | Aluno, assinatura no Asaas, valores, próximo vencimento, situação, final e bandeira do cartão |
| `asaas_charges` | Cada cobrança: aluno, vencimento da mensalidade, forma, **valor do plano, taxa Asaas, taxa NexDojo e total gravados na criação**, situação, data da baixa, transação gerada |
| `asaas_webhook_events` | Evento recebido, com id **único**, conteúdo e resultado do processamento |

`asaas_charges`, `asaas_payouts` e `asaas_webhook_events` não são apagadas junto com o aluno ou a academia: são
histórico financeiro.

**Variáveis novas no `api/.env`:**

| Variável | Uso |
|---|---|
| `ASAAS_BASE_URL` | Sandbox ou produção |
| `ASAAS_PARENT_API_KEY` | Chave da conta-pai: cria subcontas. **O segredo mais sensível do sistema** |
| `ASAAS_NEXDOJO_WALLET_ID` | Destino do split |
| `ASAAS_ENCRYPTION_KEY` | Criptografia das chaves das subcontas |
| `ASAAS_WITHDRAW_AUTH_TOKEN` | Token do webhook de autorização de saques |

No PRD, **acrescentar as linhas no servidor**, sem reenviar o arquivo (REGRAS.md §5.2). Perder a
`ASAAS_ENCRYPTION_KEY` obriga a gerar nova chave para todas as subcontas: guardar uma cópia fora do servidor.
QAS usa só Sandbox.

---

## 8. API

| Rota | Quem | Faz |
|---|---|---|
| `POST /api/payments/account` | admin | Cria a subconta com os dados da academia e da conta bancária |
| `GET /api/payments/account` | admin, superusuário | Situação do cadastro, documentos pendentes com os links, saldo e taxas. Nunca devolve a chave |
| `PUT /api/payments/account/bank` | admin | Troca a conta de repasse (mesmo CPF/CNPJ) |
| `PUT /api/payments/account/payout-schedule` | admin | Frequência do repasse automático |
| `POST /api/payments/payouts` | admin | Repasse manual do saldo disponível |
| `GET /api/payments/payouts` | admin, superusuário | Extrato de repasses |
| `PUT /api/academies/:id/nexdojo-fee` | superusuário | Taxa NexDojo |
| `GET /api/payments/quote?studentId=` | aluno, responsável | Composição do valor no Pix e no cartão |
| `POST /api/payments/charges` | aluno, responsável | Cria a cobrança avulsa, ou reaproveita a que está em aberto |
| `GET /api/payments/charges/:id` | aluno, responsável | Situação, para a tela do QR Code |
| `POST /api/payments/subscriptions` | aluno, responsável | Devolve o link para cadastrar o cartão |
| `DELETE /api/payments/subscriptions/:id` | aluno, responsável, admin | Cancela a cobrança automática |
| `POST /api/payments/charges/:id/refund` | admin | Estorna |
| `POST /api/payments/webhook/:academyId` | Asaas | Avisos de cobrança, assinatura, transferência e situação da conta |
| `POST /api/payments/withdraw-auth` | Asaas | Autorização de saque: aprova só transferência pedida pelo NexDojo para a conta cadastrada |

Em toda rota de aluno ou responsável, a API confere se o aluno é da própria conta ou vinculado a ela. Nas rotas
do admin, confere que a subconta é da academia dele.

### Webhook de eventos

1. Confere o token do cabeçalho `asaas-access-token` daquela academia.
2. Grava o evento e responde 200. O Asaas pode repetir eventos; o id único impede processar duas vezes.
3. Processa em seguida.

| Evento | Efeito |
|---|---|
| `ACCOUNT_STATUS_*` | Atualiza a situação do cadastro; na aprovação geral, libera o módulo e avisa o admin |
| `PAYMENT_CREATED` de assinatura | Registra a cobrança do mês |
| `PAYMENT_CONFIRMED` ou `PAYMENT_RECEIVED` | **Baixa a mensalidade**, uma única vez por cobrança |
| `PAYMENT_OVERDUE`, `PAYMENT_CREDIT_CARD_CAPTURE_REFUSED` | Avisa o aluno e mostra ao admin |
| `PAYMENT_REFUNDED`, `PAYMENT_CHARGEBACK_REQUESTED` | Lança a saída, reabre a mensalidade e avisa o admin |
| `PAYMENT_SPLIT_DONE` | Confirma que a taxa NexDojo entrou |
| `*_SPLIT_DIVERGENCE_BLOCK` | Alerta ao superusuário: há 2 dias úteis para corrigir |
| `SUBSCRIPTION_*` | Atualiza a assinatura |
| `TRANSFER_*` | Atualiza o repasse; em falha, avisa o admin e o superusuário |
| `ACCESS_TOKEN_*` | Alerta de chave expirando ou desabilitada |

**Baixa da mensalidade**, em uma transação de banco: cria a entrada no financeiro com o **valor do plano**
(R$ 150,00, para os relatórios não mudarem), avança o vencimento, reativa o aluno inativado pela rotina
automática e grava no `audit_log`. A catraca libera no ciclo seguinte do middleware, sem mudança nele.

### Autorização de saques

O Asaas consulta o NexDojo uns 5 s depois de cada transferência. A rota responde `APPROVED` só se existir um
registro em `asaas_payouts` com o mesmo id, valor e destino igual à conta cadastrada da academia. Caso contrário,
responde `REFUSED` e alerta o superusuário. Se a rota falhar 3 vezes, o Asaas cancela a transferência; a rotina
tenta de novo no ciclo seguinte.

### Rotinas de hora em hora

No mesmo modelo do `autoInactivate.ts`:
- **Conferência de cobranças:** consulta no Asaas as cobranças em aberto e baixa o que o webhook tiver perdido. O
  Asaas pausa a fila após 15 falhas seguidas e descarta eventos com mais de 14 dias.
- **Repasse automático:** para cada academia aprovada cujo repasse está no dia, lê o saldo disponível e transfere.
  Não transfere com a conta bancária em quarentena nem com repasse anterior em andamento.
- **Situação da conta:** reconsulta as subcontas que não estão aprovadas.

---

## 9. Situações que precisam de regra

| Situação | Regra proposta |
|---|---|
| Subconta ainda não aprovada | Nenhuma cobrança é criada; o aluno continua vendo só o Pix manual da academia |
| Aluno gera o Pix e depois escolhe cartão | Cancela a cobrança anterior antes de criar a nova |
| Aluno clica duas vezes, ou o Asaas demora a responder | Uma cobrança em aberto por aluno e vencimento. Em caso de timeout, consultar antes de repetir |
| Admin registra pagamento em dinheiro com cobrança em aberto | Cancela a cobrança no Asaas; com assinatura, só a daquele mês |
| Pagou duas vezes mesmo assim | Não avança dois meses: marca como duplicada e avisa o admin para estornar |
| Preço do plano ou taxa mudou | Cobrança avulsa usa o valor novo. Assinatura é atualizada, e o aluno é avisado antes |
| Cartão recusado | A mensalidade segue em aberto, com as regras atuais de vencimento e catraca, e o aluno pode pagar por Pix |
| Aluno inativado, desistente ou excluído | Suspende a assinatura. Sem isso, ele continuaria sendo cobrado |
| Academia desliga o módulo | Avisa quantas assinaturas serão canceladas e pede confirmação. A subconta continua existindo para receber o que falta e repassar o saldo |
| Academia sai do NexDojo | Cancela assinaturas, espera liberar o saldo do cartão (até 32 dias), faz o último repasse e encerra a subconta |
| Estorno ou contestação depois do repasse | O valor sai do saldo da subconta; se não houver saldo, o repasse seguinte fica retido até cobrir. Decisão 4 |
| Transferência recusada pelo banco (conta errada) | Marca o repasse como falho, avisa o admin e para o automático até a conta ser corrigida |
| `apiKey` da subconta perto de expirar | Alerta ao superusuário com antecedência. A troca é feita pela conta-pai, mas exige liberar o acesso no painel do Asaas por 2 h e o IP na lista: é um procedimento manual, com passo a passo em REGRAS.md |
| Confirmação anual dos dados comerciais | Aviso ao admin com antecedência e tela para confirmar ou atualizar |

Alterar o valor de uma assinatura no cartão exige a **tokenização** habilitada pelo Asaas em produção. Sem ela, a
cada reajuste o aluno teria de cadastrar o cartão de novo.

---

## 10. Fases

### Fase 0 — Asaas e definições (sem código)
- [x] Conta Asaas do NexDojo em CNPJ (confirmado em 29/12/2026)
- [ ] Conta Sandbox com BaaS habilitado e período de avaliação desligado
- [ ] Reunião com o gerente de contas: alinhar o BaaS, contrato, taxas por volume e as perguntas da seção 11
- [ ] Ativar a lista de IPs (IP fixo do servidor da API) na conta-pai antes de enviar o contrato
- [ ] Habilitar o split (Integrações > Segurança)
- [ ] Pedir o playbook de marca do Asaas e iniciar a homologação regulatória
- [ ] Responder às decisões da seção 12
- [ ] Validar com contador (nota da nossa taxa) e advogado (repasse de taxas, termos de uso do NexDojo para academias e alunos)

### Fase 1 — Baixa de mensalidade na API (código pronto em 29/12/2026, sem commit)
- [x] Periodicidade de pagamento no plano (`academy_plans.billing_cycle_months`, default 1), em Configurações → Planos
- [x] Função única de baixa (`api/src/utils/registerTuition.ts`) e rota `POST /api/students/:id/payments`,
      avançando pela periodicidade, numa transação, recusando com 409 se o vencimento já mudou
- [x] Telas de Dashboard, Relatório de Mensalidades e ficha do aluno passam a usá-la
- [ ] Conferir no QAS que o registro manual continua igual
- [ ] Ajustar os planos de 3 e 6 meses no PRD para a periodicidade certa (feito pelo admin de cada academia)

Pode ir para produção sozinha, independentemente do Asaas.

### Fase 1B — Assinatura do sistema: a academia paga o NexDojo (código pronto em 30/12/2026, sem commit)
Conta Asaas do próprio NexDojo, sem subconta, split ou repasse. Nada do BaaS (lista de IPs, gerente de contas) é pré-requisito.

- [x] Conta sandbox criada; chave em `ASAAS_API_KEY` no `api/.env` (sem `ASAAS_BASE_URL` = sandbox)
- [x] Tabelas `nexdojo_subscriptions` (uma por academia e ambiente), `nexdojo_invoices` e `asaas_webhook_events`, criadas no boot
- [x] Rotas `GET/PUT/DELETE /api/billing` e `POST /api/billing/sync`; webhook `POST /api/asaas/webhook` (header `asaas-access-token` = `ASAAS_WEBHOOK_TOKEN`)
- [x] Pagamento confirmado → `academies.plan_status = 'Active'` e `plan_expiration_date` = vencimento da fatura + 1 ciclo (nunca encurta; uma vez por fatura)
- [x] Conferência com o Asaas de 6 em 6 horas, para webhook perdido
- [x] Configurações → "Assinatura NexDojo": o superusuário cria, altera e cancela; o admin vê e paga pela página do Asaas (a seção só aparece para o admin se houver assinatura)
- [x] Checkout simulado (planos Silver/Gold/Black Belt) removido; admin não altera mais plano, situação nem vencimento da licença pela API
- [x] Logs do Sistema → categoria "Assinatura NexDojo"
- [x] Testado direto no sandbox: criar cliente e assinatura, ler cobranças, alterar valor (atinge as em aberto), excluir (remove as em aberto)
- [x] Deploy no QAS (#263, 30/12/2026) com `ASAAS_API_KEY` e `ASAAS_WEBHOOK_TOKEN` no `.env` de lá; webhook "NexDojo QAS" criado pela API no sandbox (21 eventos, e-mail de falha = o da própria conta), entrega conferida
- [ ] Roteiro de teste no QAS (abaixo)
- [ ] Decisões em aberto: regra de bloqueio por atraso (hoje só registra), quem cadastra o CNPJ (hoje o superusuário), NFS-e pelo Asaas
- [ ] PRD: conta real aprovada, `ASAAS_BASE_URL=https://api.asaas.com/v3`, chave e token próprios, webhook apontando para `sistema.nexdojo.com.br`

Roteiro no QAS, só com a academia de teste e e-mail de cobrança próprio:
1. Criar assinatura Pix, semanal, vencendo hoje → fatura aparece; "Confirmar recebimento" no painel do sandbox → licença Ativa até hoje + 7 dias
2. Criar assinatura no cartão → pagar a fatura com cartão de teste do Asaas → nas próximas semanas a cobrança deve sair sozinha (confirma se o cartão fica salvo)
3. Cartão recusado (cartão de teste de recusa) → fatura continua em aberto, licença não muda
4. Reenviar um evento pelo painel do Asaas → efeito uma vez só; chamada sem o token → 401
5. Alterar valor → faturas em aberto mudam; cancelar → faturas em aberto somem, licença atual continua
6. Estorno pelo painel → fatura "Estornada" e registro no log, licença não muda

### Fase 1C — Planos do sistema: limites, módulos, teste grátis, upgrade e downgrade (código pronto em 30/12/2026, sem commit)
- [x] Tabela `system_plans` (superusuário cria e edita em `/system-plans`; não exclui, desativa) e `academies.system_plan_id`
- [x] Planos iniciais (criados no boot se a tabela estiver vazia):

| Plano | Mensal | Anual | Alunos ativos | Equipe | Módulos |
|---|---|---|---|---|---|
| Teste grátis (14 dias, não público) | — | — | 50 | 5 | tudo do Profissional |
| Essencial | R$ 89,90 | R$ 899 | 50 | 3 | mural, chat, estoque |
| Profissional | R$ 169,90 | R$ 1.699 | 200 | 10 | + quimonos, inativação automática, logs |
| Premium | R$ 289,90 | R$ 2.899 | ilimitado | ilimitada | + catraca/Secullum |
| VIP (não público) | valor por academia | valor por academia | ilimitado | ilimitada | tudo |
| Cortesia (não público) | — | — | ilimitado | ilimitada | tudo |

  Base de todos: alunos, presença, graduação, planos de aula, mensalidades, calendário, justificativas, relatórios. Anual = 10 meses (2 grátis).
- [x] Academias que já existiam vão para a Cortesia no primeiro boot (nada muda para elas); cadastro público entra no Teste grátis com licença até o fim do teste
- [x] Limites efetivos: aluno ativo (cadastro, aprovação, reativação na ficha, desbloqueio em Usuários, lixeira, reativação automática pelo pagamento) e equipe (cadastro de instrutor e colaborador, autocadastro de instrutor, lixeira); superusuário não tem exceção
- [x] Módulos efetivos: rotas de chat, estoque, quimonos, mural e logs recusadas sem o módulo (superusuário passa); catraca recusada no bloqueio central; inativação automática só roda com o módulo; ligar catraca, quimonos ou inativação exige o módulo; menu esconde o que o plano não tem
- [x] Troca de plano em Configurações → Assinatura NexDojo: o admin escolhe entre os públicos (a partir de plano público ou do teste; cortesia/contrato ficam com a equipe), o superusuário entre todos, com opção de não mexer na cobrança
- [x] Downgrade recusado com a lista do que ajustar: alunos ativos acima do limite, equipe acima do limite, catraca/quimonos/inativação ligados sem o módulo no plano novo
- [x] Plano vale na hora; com assinatura, o valor novo vale a partir das faturas em aberto (sem pró-rata); sem assinatura e plano pago, pede CPF/CNPJ e cria a assinatura com a primeira fatura vencendo hoje
- [x] VIP: plano com `custom_price`; o superusuário digita o valor de cada academia (mensal ou anual) ao atribuir, e pode escolher o primeiro vencimento (sem escolher: quando a licença atual termina). Ex.: Saikoo R$ 250, Guerreiros R$ 100
- [x] Primeira fatura de assinatura nova vence quando a licença atual termina (fim do teste ou do período pago), ou hoje se já terminou
- [x] Cancelamento pelo cliente (admin) em Assinatura NexDojo, com motivo opcional no log: cancela no Asaas, remove faturas em aberto, acesso segue até o fim do período pago; "Reativar assinatura" no plano atual para voltar
- [x] E-mail para a equipe NexDojo (`utils/ownerNotify.ts`) em: academia nova, pagamento confirmado (uma vez por fatura), upgrade, downgrade, troca de plano e cancelamento. Destinatários padrão tidomingues@yahoo.com.br e contato@tnadigital.com.br; `NEXDOJO_NOTIFY_EMAILS` no `api/.env` troca a lista (vírgula) ou desliga (`off`). Assunto com `[QAS]` fora da produção; falha de envio só vai para o console
- [x] Forma de pagamento escolhida pelo admin: **recorrente no cartão** (assinatura no Asaas, renova sozinho) ou **pagar a cada período** (sem assinatura; botões "Pagar com Pix" e "Pagar com cartão" geram a cobrança avulsa do período, que vence no fim da licença ou hoje se já venceu). Troca entre as duas em "Mudar forma de pagamento" (`POST /billing/payment-mode`); `nexdojo_subscriptions.payment_mode`, `nexdojo_invoices.single`
- [x] Lembrete para admin e superusuário (faixa no topo de todas as telas e no card da assinatura; `GET /billing/notice`, `utils/license.ts`): avulso ou sem assinatura avisa a partir de 7 dias antes ("vence em N dias", "vence hoje", "vencida há N dias"); recorrente só avisa se houver problema ou se a 1ª fatura não foi paga
- [x] Problema no recorrente mostrado ao admin: cartão recusado (`PAYMENT_CREDIT_CARD_CAPTURE_REFUSED`), reprovado na análise de risco, fatura em atraso, estorno, chargeback (`nexdojo_subscriptions.problem`, apagado quando um pagamento é confirmado)
- [x] Bloqueio (decidido em 30/12/2026): licença vale até `plan_expiration_date` inclusive, mais a tolerância de `academies.license_grace_days` dias (padrão 3, editável só pelo superusuário em Gerenciar academia), com o aviso "vencida há N dias · bloqueio em N dias"; passada a tolerância sem pagamento (ou com `plan_status = Suspended`, na hora), só o admin entra e só vê a tela para regularizar; os outros perfis veem "acesso suspenso". A API recusa com 403 `license_blocked` (no `requireAuth`, cache de 1 min por academia, apagado quando o pagamento cai). Isentas: sem plano ou Cortesia, e quem não tem vencimento. Superusuário nunca é bloqueado. Catraca e rotinas automáticas seguem rodando
- [ ] Testar no QAS

### Fase 2 — Subconta da academia e taxa NexDojo
- [ ] Tabelas, criptografia da chave e cliente da API do Asaas
- [ ] Cadastro da academia, criação da subconta, documentos pelo `onboardingUrl` e acompanhamento da aprovação
- [ ] Campo da taxa NexDojo (só superusuário)
- [ ] Cálculo do valor, com testes automatizados de centavos

### Fase 3 — Pagamento avulso
- [ ] Pix e cartão em `/pay`, webhook, conferência de hora em hora e estorno
- [ ] Testes no Sandbox apontando para o QAS: pago, recusado, vencido, estornado, evento repetido

### Fase 4 — Repasse para o banco da academia
- [ ] Conta bancária, repasse automático e manual, extrato
- [ ] Rota de autorização de saques e ativação do mecanismo na conta-pai
- [ ] Testes: repasse aprovado, destino diferente recusado, conta inválida, troca de conta com quarentena

### Fase 5 — Cartão mensal automático
- [ ] Cadastro, troca e cancelamento do cartão
- [ ] Regras da seção 9 para inativação, troca de plano e pagamento manual

### Fase 6 — Acompanhamento
- [ ] Admin: pagamentos online, recusados, assinaturas ativas e repasses
- [ ] Superusuário: subcontas, situação, taxa NexDojo recebida por academia e alertas de chave
- [ ] Frases legíveis em Logs do Sistema

### Fase 7 — Piloto no PRD (só com a homologação concluída)
- [ ] Uma academia, poucos alunos, um ciclo mensal completo, incluindo um repasse de cartão
- [ ] Conferir centavo a centavo: extrato da subconta, conta do NexDojo, banco da academia e o financeiro do NexDojo
- [ ] Só então liberar para os demais

**Fora do escopo inicial:** boleto, Pix Automático, multa e juros por atraso, nota fiscal automática,
parcelamento, antecipação de recebíveis e venda de produtos da loja. O Pix Automático é o melhor candidato a
próximo passo: cobrança mensal sem a taxa percentual do cartão.

---

## 11. Perguntas para o Asaas

1. O BaaS pode ser liberado para o nosso porte? Há mensalidade, volume mínimo ou custo de implantação?
2. Há taxa por subconta criada ou por subconta ativa no mês?
3. Quanto custa a transferência Pix/TED da subconta para o banco da academia? Há cota gratuita por subconta?
4. Prazo, documentos e custo da homologação regulatória? Ela pode ser concluída antes do piloto?
5. Transferências pela API a partir de subconta BaaS pedem confirmação por SMS ou token, ou a autorização por
   webhook basta?
6. A `apiKey` de subconta BaaS expira em quanto tempo, e por qual critério (idade ou inatividade)? Há como
   renovar sem liberar o acesso manual de 2 h no painel?
7. A tokenização de cartão pode ser habilitada em produção para esse modelo?
8. A conta do NexDojo paga alguma taxa sobre o split recebido?
9. Em estorno ou contestação depois do repasse, a subconta pode ficar negativa? Quem cobre?
10. Há taxa negociada por volume? Referência: 190 pagantes na Saikoo, mensalidade média de R$ 136.

---

## 12. Decisões

| # | Decisão | Recomendação |
|---|---|---|
| 1 | Modelo de conta | **Decidido em 24/12/2026: subconta BaaS + split + repasse ao banco** |
| 2 | O preço dos planos de 3 e 6 meses é do período inteiro? | **Decidido em 29/12/2026: periodicidade configurável no plano** |
| 3 | Quem paga o custo do repasse ao banco? | A academia, descontado do valor transferido, com a frequência escolhida por ela. Repasse semanal reduz o custo |
| 4 | Quem paga a taxa do Asaas quando há estorno? | A academia, e o NexDojo devolve a própria taxa |
| 5 | Qual academia será o piloto? | Saikoo: é a única com mensalidades ativas e CPF preenchido |
| 6 | O aluno vê a taxa NexDojo separada da taxa do Asaas? | Uma linha só: "Taxas de processamento" |

---

## 13. Fontes

- BaaS: https://docs.asaas.com/docs/sobre-baas e https://docs.asaas.com/docs/cria%C3%A7%C3%A3o-de-subcontas-baas
- Subcontas: https://docs.asaas.com/docs/criacao-de-subcontas
- Aprovação e documentos: https://docs.asaas.com/docs/detalhamento-do-fluxo-de-aprova%C3%A7%C3%A3o-de-subcontas e https://docs.asaas.com/docs/onboarding-e-envio-de-documentos-via-link
- Período de avaliação: https://docs.asaas.com/docs/faq-periodo-de-avaliacao
- Chaves das subcontas: https://docs.asaas.com/docs/gerenciamento-de-chaves-de-api-de-subcontas
- Mecanismos de segurança: https://docs.asaas.com/docs/mecanismos-de-seguranca e https://docs.asaas.com/docs/mecanismo-para-validacao-de-saque-via-webhooks
- Transferências: https://docs.asaas.com/docs/transferencia-para-contas-de-outra-instituicao-pix-ted
- Split: https://docs.asaas.com/docs/split-de-pagamentos e https://docs.asaas.com/docs/split-em-assinaturas
- Assinatura no cartão: https://docs.asaas.com/docs/criando-assinatura-com-cartao-de-credito
- Cadastro do cartão na página do Asaas: https://docs.asaas.com/docs/checkout-com-assinatura-recorrente
- Webhooks: https://docs.asaas.com/docs/sobre-os-webhooks e https://docs.asaas.com/docs/webhook-para-cobrancas
- PCI-DSS: https://docs.asaas.com/docs/pci-dss-1
- Taxas: https://www.asaas.com/precos-e-taxas
- Contas-bolsão (Resolução BCB 518/2025): https://lefosse.com/noticias/alerta/banco-central-do-brasil-publica-normas-que-preveem-o-encerramento-das-contas-bolsao/
- Lei 13.455/2017: https://planalto.gov.br/ccivil_03/_ato2015-2018/2017/lei/l13455.htm
- Posição do Idec: https://idec.org.br/consultas/dicas-e-direitos/preco-diferenciado-no-pagamento-com-carto-pode
