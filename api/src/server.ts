import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import pool from './db';
import router from './routes/index';
import { errorHandler } from './middleware/errorHandler';
import { requestLogger } from './middleware/requestLogger';
import { startAutoInactivation } from './utils/autoInactivate';
import { startBillingReconciliation } from './utils/nexdojoBilling';

dotenv.config();

process.on('unhandledRejection', (reason) => {
  console.error('UnhandledRejection:', reason);
});
process.on('uncaughtException', (err) => {
  console.error('UncaughtException:', err);
});

const app = express();
const PORT = process.env.PORT || 3005;

app.set('trust proxy', 1);

app.use(cors({
  origin: ['http://localhost:3002', 'https://qas.nexdojo.com.br', 'https://sistema.nexdojo.com.br'],
  credentials: true,
}));
app.use(express.json({ limit: '10mb' }));

// Registra no evento 'finish', então req.user já foi populado pelo requireAuth quando a linha sai
app.use(requestLogger);

app.use('/api', router);
app.use(errorHandler);

// Aplica colunas novas sem derrubar o banco existente (idempotente — ignora ER_DUP_FIELDNAME)
// Usa pool.query (não execute) porque ALTER TABLE é DDL e MySQL rejeita DDL via prepared statements
async function applySchemaPatches() {
  const patches = [
    `ALTER TABLE academy_plans ADD COLUMN free_age TINYINT(1) DEFAULT 0 COMMENT 'Se 1, ignora validação de idade na presença'`,
    `ALTER TABLE attendance_records ADD COLUMN age_warning TINYINT(1) DEFAULT 0 COMMENT 'Presença com divergência de idade confirmada manualmente'`,
    `ALTER TABLE finance_transactions ADD COLUMN due_date DATE NULL COMMENT 'Data de vencimento da mensalidade registrada'`,
    `ALTER TABLE academies MODIFY COLUMN current_plan ENUM('Free','Silver','Gold','Black Belt','VIP') DEFAULT 'Free'`,
    `ALTER TABLE staff ADD COLUMN whatsapp VARCHAR(20) AFTER phone`,
    `ALTER TABLE staff ADD COLUMN invite_token VARCHAR(100) UNIQUE AFTER whatsapp`,
    `ALTER TABLE staff MODIFY COLUMN status ENUM('Active','Inactive','Dropped','Pending','PreCadastro') DEFAULT 'Active'`,
    `ALTER TABLE staff ADD COLUMN address_neighborhood VARCHAR(100) AFTER address_number`,
    `ALTER TABLE staff ADD COLUMN address_city VARCHAR(100) AFTER address_neighborhood`,
    `ALTER TABLE staff ADD COLUMN address_state VARCHAR(2) AFTER address_city`,
    `ALTER TABLE users MODIFY COLUMN role ENUM('superuser','admin','instructor','staff','student','guest','guardian') NOT NULL`,
    `ALTER TABLE students ADD COLUMN guardian_invite_token VARCHAR(100) UNIQUE AFTER guardian_profession`,
    // Impede duas fichas com o mesmo e-mail na mesma academia (a API já valida antes de salvar;
    // isso é a trava de segurança no banco). Bancos existentes precisam estar sem duplicados antes
    // desta patch rodar com sucesso — se falhar com ER_DUP_ENTRY, há dados sujos a limpar manualmente.
    `ALTER TABLE students ADD UNIQUE KEY uniq_academy_email (academy_id, email)`,
    `ALTER TABLE instructors ADD UNIQUE KEY uniq_academy_email (academy_id, email)`,
    `ALTER TABLE staff ADD UNIQUE KEY uniq_academy_email (academy_id, email)`,
    `ALTER TABLE attendance_records ADD COLUMN justified TINYINT(1) DEFAULT 0 COMMENT 'Presenca concedida por justificativa de falta aceita'`,
    // COMMENT vem ANTES de AFTER — a ordem inversa e erro de sintaxe (ER_PARSE_ERROR), e como
    // o throw sai do applySchemaPatches, as patches seguintes e os CREATE TABLE abaixo nem rodam.
    `ALTER TABLE students ADD COLUMN access_blocked TINYINT(1) NOT NULL DEFAULT 0 COMMENT 'Bloqueio deliberado do acesso pela academia, separado de status' AFTER status`,
    // Permissao por instrutor para abrir a tela de Alunos. Default 0: quem ja esta cadastrado
    // continua sem a tela ate o admin marcar na ficha, que e o comportamento de hoje.
    `ALTER TABLE instructors ADD COLUMN can_view_students TINYINT(1) NOT NULL DEFAULT 0 COMMENT 'Se 1, o instrutor enxerga a tela/lista de alunos' AFTER status`,
    // Catraca (routes/turnstile.ts). Tolerância 0 = bloqueia no dia seguinte ao vencimento, que é
    // a mesma régua do card "Vencidas" do dashboard; o admin aumenta se quiser dar folga.
    `ALTER TABLE academies ADD COLUMN turnstile_grace_days INT NOT NULL DEFAULT 0 COMMENT 'Dias de tolerancia apos o vencimento antes de bloquear na catraca'`,
    `ALTER TABLE academies ADD COLUMN turnstile_alert_minutes INT NOT NULL DEFAULT 15 COMMENT 'Minutos sem contato do middleware da catraca ate avisar o admin'`,
    `ALTER TABLE attendance_records ADD COLUMN source VARCHAR(20) NULL COMMENT 'Origem da presenca avulsa: qr_code, turnstile; NULL = lancamento manual ou legado'`,
    // Liga/desliga o módulo de catraca por academia. Default 0: academia nenhuma ganha o módulo
    // sozinha; desligado, a API recusa o middleware e a página/menu/aviso somem (routes/turnstile.ts).
    `ALTER TABLE academies ADD COLUMN turnstile_enabled TINYINT(1) NOT NULL DEFAULT 0 COMMENT 'Modulo de catraca ativo nesta academia'`,
    // Academia cuja catraca passa pelo Secullum Academia (Saikoo): cada aluno diz onde a mensalidade
    // é controlada. 'both' (default) = nos dois, como antes da opção: o NexDojo trava pelo vencimento
    // dele e o Secullum pela conta vencida, e ligar a opção não muda nada para ninguém até o admin
    // marcar o aluno. 'secullum' = só o Secullum barra, e o vencimento no NexDojo vira espelho da
    // conta em aberto lá (POST /turnstile/tuition-mirror). 'nexdojo' = só o NexDojo barra.
    // Com a opção da academia desligada, a coluna é ignorada.
    `ALTER TABLE academies ADD COLUMN turnstile_secullum TINYINT(1) NOT NULL DEFAULT 0 COMMENT 'Catraca liberada pelo Secullum Academia: mensalidade por aluno no NexDojo ou no Secullum'`,
    `ALTER TABLE students ADD COLUMN tuition_control ENUM('both','secullum','nexdojo') NOT NULL DEFAULT 'both' COMMENT 'Onde a mensalidade e controlada, se academies.turnstile_secullum = 1' AFTER access_blocked`,
    // Inativação automática por mensalidade vencida (utils/autoInactivate.ts). 0 = desligado, que é
    // o default: nenhuma academia passa a inativar aluno sozinha até o admin configurar os dias.
    `ALTER TABLE academies ADD COLUMN auto_inactivate_overdue_days INT NOT NULL DEFAULT 0 COMMENT 'Dias de mensalidade vencida ate inativar o aluno automaticamente; 0 = desligado'`,
    // Vencimento para o qual o admin reativou o aluno já fora do prazo: a rotina não o inativa de
    // novo por aquele mesmo vencimento. Registrado o pagamento, next_payment_date muda e a isenção cai.
    `ALTER TABLE students ADD COLUMN auto_inactivate_exempt_due DATE NULL COMMENT 'Vencimento isento da inativacao automatica (aluno reativado manualmente)' AFTER tuition_control`,
    // Marca quem foi inativado PELA ROTINA (e não pelo admin): só esse volta a Ativo sozinho ao
    // registrar o pagamento. Qualquer troca de status feita por alguém apaga a marca.
    `ALTER TABLE students ADD COLUMN auto_inactivated_at DATETIME NULL COMMENT 'UTC - inativado pela rotina de mensalidade vencida; NULL = nao' AFTER auto_inactivate_exempt_due`,
    // Periodicidade de pagamento do plano: o preço vale por esse número de meses, e registrar o
    // pagamento avança o vencimento nessa medida (utils/registerTuition.ts). Default 1 = mensal, que
    // é como todo plano funcionava até aqui; nenhum plano muda até o admin escolher outra.
    `ALTER TABLE academy_plans ADD COLUMN billing_cycle_months INT NOT NULL DEFAULT 1 COMMENT 'Meses cobertos por cada pagamento do plano: 1, 2, 3, 6 ou 12' AFTER duration_months`,
  ];
  for (const sql of patches) {
    try {
      await pool.query(sql);
    } catch (err: any) {
      if (err.code !== 'ER_DUP_FIELDNAME' && err.code !== 'ER_DUP_KEYNAME') throw err;
    }
  }

  // students.tuition_control nasceu (#256) com ENUM('secullum','nexdojo') e default 'secullum'. Ganhou
  // 'both', que vira o default. Roda uma vez só: enquanto o ENUM não tem 'both', ninguém pode ter
  // escolhido o valor, e os 'secullum' de então são todos o default antigo (no PRD, em 21/12/2026,
  // a opção nunca tinha sido ligada e nenhuma ficha trocada) — passam a 'both', que é a regra que
  // valia para eles. Depois disso, 'secullum' é sempre escolha do admin e não é mais tocado.
  const [tc] = await pool.query<any[]>(
    `SELECT COLUMN_TYPE FROM INFORMATION_SCHEMA.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'students' AND COLUMN_NAME = 'tuition_control'`
  );
  if (tc[0] && !String(tc[0].COLUMN_TYPE).includes("'both'")) {
    await pool.query(
      `ALTER TABLE students MODIFY COLUMN tuition_control ENUM('both','secullum','nexdojo') NOT NULL DEFAULT 'both' COMMENT 'Onde a mensalidade e controlada, se academies.turnstile_secullum = 1'`
    );
    await pool.query(`UPDATE students SET tuition_control = 'both' WHERE tuition_control = 'secullum'`);
  }

  // Tabela nova: CREATE TABLE IF NOT EXISTS já é idempotente por si só (sem necessidade de try/catch)
  await pool.query(`
    CREATE TABLE IF NOT EXISTS guardianships (
      id VARCHAR(36) PRIMARY KEY,
      guardian_user_id VARCHAR(36) NOT NULL,
      student_id VARCHAR(36) NOT NULL,
      relation VARCHAR(50),
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (guardian_user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE,
      UNIQUE KEY uniq_guardian_student (guardian_user_id, student_id)
    )
  `);

  // Comunicados — mensagem do admin para todos da academia ou restrita a faixas específicas,
  // exibida como modal bloqueante no dashboard até o usuário confirmar a leitura.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS announcements (
      id VARCHAR(36) PRIMARY KEY,
      academy_id VARCHAR(36) NOT NULL,
      title VARCHAR(255) NOT NULL,
      content TEXT NOT NULL,
      target_all TINYINT(1) NOT NULL DEFAULT 1 COMMENT '1 = todos os usuários da academia; 0 = restrito às faixas em announcement_belt_ranks',
      created_by VARCHAR(36) NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (academy_id) REFERENCES academies(id) ON DELETE CASCADE,
      FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE CASCADE
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS announcement_belt_ranks (
      announcement_id VARCHAR(36) NOT NULL,
      belt_rank_id VARCHAR(36) NOT NULL,
      PRIMARY KEY (announcement_id, belt_rank_id),
      FOREIGN KEY (announcement_id) REFERENCES announcements(id) ON DELETE CASCADE,
      FOREIGN KEY (belt_rank_id) REFERENCES belt_ranks(id) ON DELETE CASCADE
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS announcement_reads (
      id VARCHAR(36) PRIMARY KEY,
      announcement_id VARCHAR(36) NOT NULL,
      user_id VARCHAR(36) NOT NULL,
      read_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (announcement_id) REFERENCES announcements(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      UNIQUE KEY uniq_announcement_user (announcement_id, user_id)
    )
  `);

  // Sugestões de mudança enviadas pelo dono da academia (routes/suggestions.ts). Os avisos têm uma
  // linha por destinatário, criada no momento do evento: cada superusuário confirma o seu.
  // utf8mb4 nos textos: o padrão do banco é utf8mb3, que recusa emoji.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS suggestions (
      id VARCHAR(36) PRIMARY KEY,
      academy_id VARCHAR(36) NOT NULL,
      title VARCHAR(255) CHARACTER SET utf8mb4 NOT NULL,
      content TEXT CHARACTER SET utf8mb4 NOT NULL,
      status ENUM('Pending','Accepted','Done','Rejected') NOT NULL DEFAULT 'Pending' COMMENT 'Accepted = em desenvolvimento; Done = em produção',
      created_by VARCHAR(36) NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      accepted_by VARCHAR(36) NULL,
      accepted_at TIMESTAMP NULL,
      completed_by VARCHAR(36) NULL,
      completed_at TIMESTAMP NULL,
      rejected_by VARCHAR(36) NULL,
      rejected_at TIMESTAMP NULL,
      reject_reason VARCHAR(500) CHARACTER SET utf8mb4 NULL,
      INDEX idx_suggestion_status (status, created_at),
      FOREIGN KEY (academy_id) REFERENCES academies(id) ON DELETE CASCADE,
      FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS suggestion_notices (
      id VARCHAR(36) PRIMARY KEY,
      suggestion_id VARCHAR(36) NOT NULL,
      user_id VARCHAR(36) NOT NULL COMMENT 'Destinatário do aviso',
      type ENUM('created','accepted','done') NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      read_at TIMESTAMP NULL,
      UNIQUE KEY uniq_suggestion_notice (suggestion_id, user_id, type),
      INDEX idx_suggestion_notice_user (user_id, read_at),
      FOREIGN KEY (suggestion_id) REFERENCES suggestions(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )
  `);

  // Justificativa de falta enviada pelo aluno (ou pelo responsável do dependente) e analisada
  // pelo professor/admin. Aceita, gera a presença daquele dia em attendance_records — o id fica
  // em attendance_record_id para que uma reversão da aprovação desfaça também os contadores.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS absence_justifications (
      id VARCHAR(36) PRIMARY KEY,
      academy_id VARCHAR(36) NOT NULL,
      student_id VARCHAR(36) NOT NULL,
      date DATE NOT NULL,
      reason TEXT NOT NULL,
      status ENUM('Pending','Approved','Rejected') NOT NULL DEFAULT 'Pending',
      review_note VARCHAR(500) NULL,
      created_by VARCHAR(36) NOT NULL COMMENT 'Usuário que enviou — o próprio aluno ou o responsável',
      reviewed_by VARCHAR(36) NULL,
      reviewed_at TIMESTAMP NULL,
      attendance_record_id VARCHAR(36) NULL COMMENT 'Presença criada ao aceitar a justificativa',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (academy_id) REFERENCES academies(id) ON DELETE CASCADE,
      FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE,
      UNIQUE KEY uniq_student_date (student_id, date),
      INDEX idx_absence_just_academy_status (academy_id, status)
    )
  `);

  // Trilha de auditoria de ações sensíveis (exclusões, lixeira, financeiro, troca de role/status,
  // login via senha mestra). Sem FK de propósito: o registro precisa sobreviver mesmo depois que
  // a entidade original for excluída em definitivo (purge da lixeira) ou o usuário autor for removido.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS audit_log (
      id VARCHAR(36) PRIMARY KEY,
      academy_id VARCHAR(36) NULL,
      user_id VARCHAR(36) NULL,
      user_email VARCHAR(255) NULL,
      action VARCHAR(100) NOT NULL,
      entity_type VARCHAR(50) NULL,
      entity_id VARCHAR(36) NULL,
      details LONGTEXT NULL COMMENT 'JSON com contexto adicional (snapshot do dado, diff de campos, etc.)',
      ip_address VARCHAR(45) NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_audit_academy (academy_id),
      INDEX idx_audit_entity (entity_type, entity_id),
      INDEX idx_audit_created (created_at)
    )
  `);

  // ── Catraca (routes/turnstile.ts) ──────────────────────────────────────────────────────────
  // Credencial do middleware NexDojo-Catraca. Não é um usuário (tabela users) de propósito: o
  // token dela só abre /api/turnstile e não carrega papel nenhum dentro do sistema.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS turnstile_credentials (
      id VARCHAR(36) PRIMARY KEY,
      academy_id VARCHAR(36) NOT NULL,
      username VARCHAR(100) NOT NULL,
      password_hash VARCHAR(255) NOT NULL,
      label VARCHAR(100) NULL,
      active TINYINT(1) NOT NULL DEFAULT 1,
      created_by VARCHAR(36) NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      last_seen_at DATETIME NULL COMMENT 'UTC - ultimo contato do middleware (login ou heartbeat)',
      last_ip VARCHAR(45) NULL,
      last_status LONGTEXT NULL COMMENT 'JSON do ultimo heartbeat: versao, maquina e estado de cada catraca',
      UNIQUE KEY uniq_turnstile_username (username),
      FOREIGN KEY (academy_id) REFERENCES academies(id) ON DELETE CASCADE
    )
  `);
  // Liberação temporária (botão "liberar por 1 dia"). Fica aqui, e não no middleware, para valer
  // em todas as catracas, sobreviver a reinstalação do PC e deixar rastro de quem liberou.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS turnstile_releases (
      id VARCHAR(36) PRIMARY KEY,
      academy_id VARCHAR(36) NOT NULL,
      person_type VARCHAR(20) NOT NULL,
      person_id VARCHAR(36) NOT NULL,
      released_until DATETIME NOT NULL COMMENT 'UTC',
      created_via VARCHAR(20) NOT NULL COMMENT 'nexdojo ou middleware',
      created_by_user_id VARCHAR(36) NULL,
      operator_name VARCHAR(100) NULL COMMENT 'Nome digitado no middleware por quem liberou',
      revoked_at DATETIME NULL,
      revoked_by_user_id VARCHAR(36) NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_turnstile_release_person (academy_id, person_id),
      FOREIGN KEY (academy_id) REFERENCES academies(id) ON DELETE CASCADE
    )
  `);
  // Situação de cada pessoa em cada catraca, informada pelo middleware (foto recusada etc.).
  await pool.query(`
    CREATE TABLE IF NOT EXISTS turnstile_sync_status (
      academy_id VARCHAR(36) NOT NULL,
      person_id VARCHAR(36) NOT NULL,
      device_key VARCHAR(64) NOT NULL,
      credential_id VARCHAR(36) NOT NULL,
      device_name VARCHAR(100) NULL,
      state VARCHAR(20) NOT NULL COMMENT 'synced, no_photo, photo_rejected, error',
      message VARCHAR(500) NULL,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      PRIMARY KEY (academy_id, person_id, device_key),
      FOREIGN KEY (academy_id) REFERENCES academies(id) ON DELETE CASCADE
    )
  `);
  // Passagens lidas das catracas. Sem FK para a pessoa: o registro sobrevive à exclusão dela.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS turnstile_access_events (
      id VARCHAR(36) PRIMARY KEY,
      academy_id VARCHAR(36) NOT NULL,
      device_key VARCHAR(64) NOT NULL,
      device_name VARCHAR(100) NULL,
      device_log_id BIGINT NOT NULL COMMENT 'id do access_logs na propria catraca',
      person_type VARCHAR(20) NULL,
      person_id VARCHAR(36) NULL,
      event INT NOT NULL COMMENT 'Codigo Control iD: 7 concedido, 6 negado, 3 nao identificado...',
      granted TINYINT(1) NOT NULL DEFAULT 0,
      occurred_at DATETIME NOT NULL COMMENT 'UTC, pelo relogio da catraca',
      attendance_record_id VARCHAR(36) NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uniq_turnstile_event (academy_id, device_key, device_log_id),
      INDEX idx_turnstile_event_time (academy_id, occurred_at),
      FOREIGN KEY (academy_id) REFERENCES academies(id) ON DELETE CASCADE
    )
  `);
  // Vínculo entre quem JÁ estava cadastrado na catraca (antes do NexDojo) e a pessoa no NexDojo.
  // Fica aqui, e não só no PC da recepção, para sobreviver a uma reinstalação e ficar auditável.
  // photo_hash_at_link: foto do NexDojo no momento do vínculo — enquanto ela não mudar, vale o
  // rosto que já estava na catraca.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS turnstile_links (
      academy_id VARCHAR(36) NOT NULL,
      device_key VARCHAR(64) NOT NULL,
      device_user_id BIGINT NOT NULL COMMENT 'id do usuario na catraca',
      person_type VARCHAR(20) NOT NULL,
      person_id VARCHAR(36) NOT NULL,
      original_registration VARCHAR(100) NULL COMMENT 'Matricula que o usuario tinha na catraca',
      original_name VARCHAR(255) NULL,
      photo_hash_at_link VARCHAR(32) NULL,
      linked_by VARCHAR(100) NULL COMMENT 'Nome digitado no middleware por quem confirmou',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (academy_id, device_key, device_user_id),
      UNIQUE KEY uniq_turnstile_link_person (academy_id, device_key, person_id),
      FOREIGN KEY (academy_id) REFERENCES academies(id) ON DELETE CASCADE
    )
  `);
  // Diagnóstico mandado pelo botão "Enviar diagnóstico" do middleware: o pacote da Conferência
  // (NexDojo x catraca x Secullum), pessoas, estado e logs, em JSON gzip, para o suporte analisar
  // sem depender de print ou de acesso remoto ao PC da academia. Ficam só os 10 últimos por academia.
  // Nunca tem senha: o middleware monta o pacote pela mesma API local que nunca as devolve.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS turnstile_diagnostics (
      id INT AUTO_INCREMENT PRIMARY KEY,
      academy_id VARCHAR(36) NOT NULL,
      credential_username VARCHAR(100) NULL,
      app_version VARCHAR(20) NULL,
      machine VARCHAR(100) NULL,
      note VARCHAR(500) NULL,
      size_bytes INT NOT NULL COMMENT 'tamanho do gzip',
      content MEDIUMBLOB NOT NULL COMMENT 'JSON em gzip',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_turnstile_diag_academy (academy_id, id),
      FOREIGN KEY (academy_id) REFERENCES academies(id) ON DELETE CASCADE
    )
  `);
  // Bloqueio de catraca que não é mensalidade. source 'nexdojo' = bloqueio manual pela página
  // Catraca; source 'catraca' = a pessoa foi travada no próprio app/tela da catraca, e o middleware
  // espelha aqui (some sozinho quando destravarem lá). removed_at preenchido = histórico.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS turnstile_blocks (
      id VARCHAR(36) PRIMARY KEY,
      academy_id VARCHAR(36) NOT NULL,
      person_type VARCHAR(20) NOT NULL,
      person_id VARCHAR(36) NOT NULL,
      source VARCHAR(20) NOT NULL COMMENT 'nexdojo ou catraca',
      reason VARCHAR(255) NULL,
      device_key VARCHAR(64) NULL,
      device_name VARCHAR(100) NULL,
      created_by_user_id VARCHAR(36) NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      removed_at DATETIME NULL,
      removed_by_user_id VARCHAR(36) NULL,
      INDEX idx_turnstile_block_person (academy_id, person_id),
      FOREIGN KEY (academy_id) REFERENCES academies(id) ON DELETE CASCADE
    )
  `);
  // Quem está na catraca sem vínculo com o NexDojo ("órfãos"), informado pelo middleware a cada ciclo.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS turnstile_orphans (
      academy_id VARCHAR(36) NOT NULL,
      device_key VARCHAR(64) NOT NULL,
      device_user_id BIGINT NOT NULL,
      device_name VARCHAR(100) NULL,
      name VARCHAR(255) NULL,
      registration VARCHAR(100) NULL,
      has_face TINYINT(1) NOT NULL DEFAULT 0,
      blocked_on_device VARCHAR(255) NULL COMMENT 'Motivo, se o cadastro esta travado na propria catraca',
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      PRIMARY KEY (academy_id, device_key, device_user_id),
      FOREIGN KEY (academy_id) REFERENCES academies(id) ON DELETE CASCADE
    )
  `);

  // Assinatura do NexDojo paga pela academia, na conta Asaas do NexDojo (utils/nexdojoBilling.ts).
  // asaas_env na chave: os ids do sandbox não existem na produção e vice-versa, e o QAS recebe
  // cópia do banco do PRD.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS nexdojo_subscriptions (
      academy_id VARCHAR(36) NOT NULL,
      asaas_env VARCHAR(10) NOT NULL COMMENT 'sandbox ou production',
      asaas_customer_id VARCHAR(50) NULL,
      asaas_subscription_id VARCHAR(50) NULL,
      cpf_cnpj VARCHAR(14) NOT NULL,
      billing_name VARCHAR(255) CHARACTER SET utf8mb4 NOT NULL,
      billing_email VARCHAR(255) NOT NULL,
      value DECIMAL(10,2) NOT NULL,
      cycle VARCHAR(20) NOT NULL COMMENT 'Ciclo do Asaas: MONTHLY, QUARTERLY...',
      billing_type VARCHAR(20) NOT NULL COMMENT 'CREDIT_CARD, UNDEFINED, PIX ou BOLETO',
      description VARCHAR(255) CHARACTER SET utf8mb4 NULL,
      status ENUM('Active','Canceled') NOT NULL DEFAULT 'Active',
      created_by VARCHAR(36) NULL,
      updated_by VARCHAR(36) NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      canceled_at DATETIME NULL,
      PRIMARY KEY (academy_id, asaas_env),
      INDEX idx_nexdojo_sub_asaas (asaas_env, asaas_subscription_id),
      FOREIGN KEY (academy_id) REFERENCES academies(id) ON DELETE CASCADE
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS nexdojo_invoices (
      asaas_payment_id VARCHAR(50) PRIMARY KEY,
      academy_id VARCHAR(36) NOT NULL,
      asaas_env VARCHAR(10) NOT NULL,
      asaas_subscription_id VARCHAR(50) NULL,
      value DECIMAL(10,2) NOT NULL,
      net_value DECIMAL(10,2) NULL COMMENT 'Valor liquido, depois da taxa do Asaas',
      due_date DATE NOT NULL,
      billing_type VARCHAR(20) NULL,
      status VARCHAR(40) NOT NULL COMMENT 'Situacao do Asaas (PENDING, CONFIRMED, RECEIVED, OVERDUE...) ou DELETED',
      invoice_url VARCHAR(500) NULL,
      payment_date DATE NULL,
      license_applied_at DATETIME NULL COMMENT 'Quando o pagamento estendeu a licenca; preenchido = nao estende de novo',
      license_until DATE NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      INDEX idx_nexdojo_inv_academy (academy_id, asaas_env, due_date),
      FOREIGN KEY (academy_id) REFERENCES academies(id) ON DELETE CASCADE
    )
  `);
  // Sem o corpo do aviso: ele traz dados do cliente e do cartão, que não precisam ficar aqui.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS asaas_webhook_events (
      id VARCHAR(100) PRIMARY KEY COMMENT 'id do evento no Asaas',
      asaas_env VARCHAR(10) NOT NULL,
      event VARCHAR(60) NOT NULL,
      payment_id VARCHAR(50) NULL,
      received_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      processed_at DATETIME NULL,
      handled TINYINT(1) NOT NULL DEFAULT 0 COMMENT '0 = evento de cobranca que nao e de assinatura do NexDojo',
      error VARCHAR(500) NULL,
      INDEX idx_asaas_event_received (received_at)
    )
  `);

  // Planos do sistema (utils/systemPlan.ts): o que a academia contrata do NexDojo. max_* NULL = ilimitado.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS system_plans (
      id VARCHAR(36) PRIMARY KEY,
      code VARCHAR(30) NOT NULL UNIQUE,
      name VARCHAR(100) CHARACTER SET utf8mb4 NOT NULL,
      description VARCHAR(500) CHARACTER SET utf8mb4 NULL,
      price_monthly DECIMAL(10,2) NOT NULL DEFAULT 0,
      price_yearly DECIMAL(10,2) NULL COMMENT 'NULL = sem opcao anual',
      max_students INT NULL COMMENT 'Alunos ativos; NULL = ilimitado',
      max_team_users INT NULL COMMENT 'Instrutores + colaboradores; NULL = ilimitado',
      features JSON NOT NULL COMMENT 'Modulos liberados (utils/systemPlan.ts FEATURES)',
      is_trial TINYINT(1) NOT NULL DEFAULT 0 COMMENT 'Plano dado no cadastro publico da academia',
      trial_days INT NOT NULL DEFAULT 0,
      is_public TINYINT(1) NOT NULL DEFAULT 1 COMMENT '1 = a academia pode escolher sozinha',
      custom_price TINYINT(1) NOT NULL DEFAULT 0 COMMENT '1 = valor definido por academia pelo superusuario (ex.: VIP)',
      active TINYINT(1) NOT NULL DEFAULT 1,
      sort_order INT NOT NULL DEFAULT 0,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    )
  `);
  const [planCount] = await pool.query<any[]>('SELECT COUNT(*) AS n FROM system_plans');
  if (Number(planCount[0].n) === 0) {
    const all = ['announcements', 'chat', 'inventory', 'kimono_loans', 'auto_inactivation', 'audit_log', 'turnstile'];
    const seed: [string, string, string, number, number | null, number | null, number | null, string[], number, number, number, number][] = [
      // code, nome, descrição, mensal, anual, alunos, equipe, módulos, teste, dias, público, ordem
      ['trial', 'Teste grátis', 'Tudo do Profissional por 14 dias, sem cartão.', 0, null, 50, 5,
        all.filter(f => f !== 'turnstile'), 1, 14, 0, 0],
      ['essencial', 'Essencial', 'Para academias começando: alunos, presença, graduação e mensalidades.', 89.9, 899, 50, 3,
        ['announcements', 'chat', 'inventory'], 0, 0, 1, 1],
      ['profissional', 'Profissional', 'Para academias em crescimento: mais alunos, equipe maior e automações.', 169.9, 1699, 200, 10,
        ['announcements', 'chat', 'inventory', 'kimono_loans', 'auto_inactivation', 'audit_log'], 0, 0, 1, 2],
      ['premium', 'Premium', 'Sem limites, com catraca e integração com o Secullum Academia.', 289.9, 2899, null, null,
        all, 0, 0, 1, 3],
      ['cortesia', 'Cortesia', 'Sem limites e sem cobrança: parceiros e academias anteriores aos planos.', 0, null, null, null,
        all, 0, 0, 0, 9],
    ];
    for (const r of seed) {
      await pool.query(
        `INSERT INTO system_plans (id, code, name, description, price_monthly, price_yearly, max_students, max_team_users,
           features, is_trial, trial_days, is_public, sort_order) VALUES (UUID(),?,?,?,?,?,?,?,?,?,?,?,?)`,
        [r[0], r[1], r[2], r[3], r[4], r[5], r[6], JSON.stringify(r[7]), r[8], r[9], r[10], r[11]]
      );
    }
  }
  // VIP: pago, sem limites, tudo liberado, valor combinado com cada academia. Criado à parte da
  // carga inicial para também nascer onde os outros planos já existirem.
  await pool.query(
    `INSERT INTO system_plans (id, code, name, description, price_monthly, price_yearly, max_students, max_team_users,
       features, is_trial, trial_days, is_public, custom_price, sort_order)
     SELECT UUID(), 'vip', 'VIP', 'Sem limites e com todos os módulos, com valor combinado com a academia.', 0, NULL, NULL, NULL,
       ?, 0, 0, 0, 1, 8 FROM DUAL WHERE NOT EXISTS (SELECT 1 FROM system_plans WHERE code = 'vip')`,
    [JSON.stringify(['announcements', 'chat', 'inventory', 'kimono_loans', 'auto_inactivation', 'audit_log', 'turnstile'])]
  );
  // Plano de cada academia. Roda uma vez só: enquanto a coluna não existe, nenhuma academia tem
  // plano, e as que já existem vão todas para a Cortesia (sem limite, todos os módulos), para
  // ninguém perder nada no dia em que os planos entram. Depois o superusuário troca uma a uma.
  const [spCol] = await pool.query<any[]>(
    `SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'academies' AND COLUMN_NAME = 'system_plan_id'`
  );
  if (!spCol.length) {
    await pool.query(`ALTER TABLE academies ADD COLUMN system_plan_id VARCHAR(36) NULL COMMENT 'Plano do sistema (system_plans); NULL = sem limite' AFTER plan_expiration_date`);
    await pool.query(`UPDATE academies SET system_plan_id = (SELECT id FROM system_plans WHERE code = 'cortesia')`);
  }

  // Forma de pagar a assinatura do NexDojo: 'recurring' = assinatura no Asaas, cartão cobrado
  // sozinho a cada ciclo; 'single' = sem assinatura no Asaas, o admin paga cada período (cartão ou
  // Pix) por uma cobrança avulsa que ele gera. problem = último problema do pagamento recorrente
  // (cartão recusado, estorno...), mostrado ao admin até um pagamento ser confirmado.
  const subCols = async () => {
    const [rows] = await pool.query<any[]>(
      `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'nexdojo_subscriptions'`
    );
    return new Set(rows.map((r: any) => r.COLUMN_NAME));
  };
  const cols = await subCols();
  if (!cols.has('payment_mode')) {
    await pool.query(`ALTER TABLE nexdojo_subscriptions ADD COLUMN payment_mode ENUM('recurring','single') NOT NULL DEFAULT 'recurring' AFTER billing_type`);
  }
  if (!cols.has('problem')) {
    await pool.query(`ALTER TABLE nexdojo_subscriptions ADD COLUMN problem VARCHAR(255) CHARACTER SET utf8mb4 NULL AFTER status, ADD COLUMN problem_at DATETIME NULL AFTER problem`);
  }
  // Tolerância depois do vencimento da licença antes de bloquear (utils/license.ts). Só o
  // superusuário muda, por academia.
  const [graceCol] = await pool.query<any[]>(
    `SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'academies' AND COLUMN_NAME = 'license_grace_days'`
  );
  if (!graceCol.length) {
    await pool.query(`ALTER TABLE academies ADD COLUMN license_grace_days INT NOT NULL DEFAULT 3 COMMENT 'Dias de tolerancia apos o vencimento da licenca antes do bloqueio' AFTER system_plan_id`);
  }

  // Cobrança avulsa (pagamento não recorrente) não tem assinatura: o id dela fica aqui só para
  // saber qual reaproveitar quando o admin clica em pagar de novo.
  const [invCol] = await pool.query<any[]>(
    `SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'nexdojo_invoices' AND COLUMN_NAME = 'single'`
  );
  if (!invCol.length) {
    await pool.query(`ALTER TABLE nexdojo_invoices ADD COLUMN single TINYINT(1) NOT NULL DEFAULT 0 COMMENT '1 = cobranca avulsa (pagamento nao recorrente)' AFTER asaas_subscription_id`);
  }
}

async function start() {
  try {
    const conn = await pool.getConnection();
    conn.release();
    console.log('✓ Conectado ao MySQL');
    await applySchemaPatches();
    console.log('✓ Schema patches aplicados');
  } catch (err) {
    console.error('✗ Erro ao conectar ao MySQL:', err);
    // Continua mesmo com falha inicial — o pool reconecta automaticamente
  }

  app.listen(PORT, () => {
    console.log(`✓ API rodando em http://localhost:${PORT}`);
  });

  // Rodada de hora em hora; a primeira 1 min após o boot.
  startAutoInactivation();
  // Conferência da assinatura do NexDojo com o Asaas, de 6 em 6 horas (só se ASAAS_API_KEY existir).
  startBillingReconciliation();
}

start();
