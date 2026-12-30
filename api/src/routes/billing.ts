import { Router, Request, Response, NextFunction } from 'express';
import pool from '../db';
import { requireAuth } from '../middleware/auth';
import { requireRole } from '../middleware/requireRole';
import { getAcademyId } from '../utils/academyScope';
import { logAudit } from '../utils/auditLog';
import { withTransaction } from '../utils/withTransaction';
import { getTodayBrasilia } from '../utils/date';
import {
  asaasRequest, asaasConfigured, asaasEnv, AsaasError, CYCLES, BILLING_TYPES, isValidCpfCnpj, onlyDigits,
} from '../utils/asaas';
import { syncSubscription, processPayment, AsaasPayment } from '../utils/nexdojoBilling';
import { buildNotice, invalidateLicense } from '../utils/license';
import { notifyOwners, actorLabel, brl, dateBr } from '../utils/ownerNotify';
import { academyPlanSummary, planChangeBlockers, mapSystemPlan, FEATURES } from '../utils/systemPlan';

const router = Router();

// Assinatura do NexDojo paga pela academia (utils/nexdojoBilling.ts) e troca de plano do sistema
// (utils/systemPlan.ts). O superusuário configura qualquer coisa; o admin troca de plano entre os
// planos públicos e paga pela página do Asaas (o cartão nunca passa por aqui).

class HttpError extends Error {
  constructor(public status: number, message: string, public extra?: Record<string, unknown>) { super(message); }
}

function sendError(res: Response, err: unknown, next: NextFunction): void {
  if (err instanceof HttpError) { res.status(err.status).json({ error: err.message, ...(err.extra ?? {}) }); return; }
  if (err instanceof AsaasError) {
    res.status(err.status >= 500 ? 502 : 400).json({ error: `Asaas: ${err.message}` });
    return;
  }
  next(err);
}

function mapSubscription(s: any) {
  if (!s) return null;
  return {
    cpf_cnpj: s.cpf_cnpj,
    billing_name: s.billing_name,
    billing_email: s.billing_email,
    value: Number(s.value),
    cycle: s.cycle,
    billing_type: s.billing_type,
    payment_mode: s.payment_mode ?? 'recurring',
    problem: s.problem ?? null,
    description: s.description,
    status: s.status,
    created_at: s.created_at,
    canceled_at: s.canceled_at,
  };
}

type PaymentMode = 'recurring' | 'single';

interface SubscriptionInput {
  cpfCnpj: string; name: string; email: string; value: number; cycle: string;
  billingType: string; description: string; nextDueDate: string;
  /** recurring = assinatura no Asaas (cartão cobrado sozinho); single = admin paga cada período. */
  mode: PaymentMode;
}

/** Forma de pagar pedida na tela: recorrente é sempre no cartão; avulso, cartão ou Pix. */
function readPaymentMode(body: any): { mode: PaymentMode; billingType: string } {
  const mode: PaymentMode = body.payment_mode === 'single' ? 'single' : 'recurring';
  if (mode === 'recurring') return { mode, billingType: 'CREDIT_CARD' };
  const bt = String(body.billing_type ?? 'PIX');
  if (!['PIX', 'CREDIT_CARD'].includes(bt)) throw new HttpError(400, 'No pagamento avulso, escolha cartão ou Pix');
  return { mode, billingType: bt };
}

/** Apaga no Asaas as cobranças avulsas ainda não pagas (mudou o valor ou a forma de pagar). */
async function deleteOpenSinglePayments(academyId: string): Promise<void> {
  const env = asaasEnv();
  const [open] = await pool.execute<any[]>(
    `SELECT asaas_payment_id FROM nexdojo_invoices
      WHERE academy_id = ? AND asaas_env = ? AND single = 1 AND status IN ('PENDING','OVERDUE')`,
    [academyId, env]
  );
  for (const r of open) {
    try {
      await asaasRequest('DELETE', `/payments/${encodeURIComponent(r.asaas_payment_id)}`);
    } catch (e) {
      if (!(e instanceof AsaasError) || e.status !== 404) throw e;
    }
    await pool.execute(`UPDATE nexdojo_invoices SET status = 'DELETED' WHERE asaas_payment_id = ?`, [r.asaas_payment_id]);
  }
}

function validateBillingData(cpfCnpj: string, name: string, email: string, billingType: string): void {
  if (!isValidCpfCnpj(cpfCnpj)) throw new HttpError(400, 'CPF ou CNPJ inválido');
  if (!name) throw new HttpError(400, 'Informe o nome para cobrança');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'E-mail de cobrança inválido');
  if (!BILLING_TYPES.includes(billingType)) throw new HttpError(400, 'Forma de pagamento inválida');
}

/** Cria (ou recria, se cancelada) ou altera a assinatura no Asaas e grava a linha local. */
async function saveSubscription(req: Request, academyId: string, input: SubscriptionInput) {
  const env = asaasEnv();
  const { cpfCnpj, name, email, value, cycle, billingType, description, nextDueDate, mode } = input;

  // Cobrança avulsa em aberto teria o valor ou a forma antigos: some, e o admin gera outra ao pagar.
  await deleteOpenSinglePayments(academyId);

  const outcome = await withTransaction(async (conn) => {
    // Trava a academia: dois cliques seguidos não criam duas assinaturas no Asaas.
    const [acc] = await conn.execute<any[]>('SELECT id FROM academies WHERE id = ? FOR UPDATE', [academyId]);
    if (!acc[0]) throw new HttpError(404, 'Academia não encontrada');

    const [rows] = await conn.execute<any[]>(
      'SELECT * FROM nexdojo_subscriptions WHERE academy_id = ? AND asaas_env = ?',
      [academyId, env]
    );
    const prev = rows[0];
    const prevRecurring = !!prev && prev.status === 'Active' && prev.payment_mode !== 'single' && !!prev.asaas_subscription_id;
    const creating = mode === 'recurring' && !prevRecurring;
    if (creating && !nextDueDate) throw new HttpError(400, 'Informe o primeiro vencimento');

    let customerId: string | null = prev?.asaas_customer_id ?? null;
    const customerBody = { name, cpfCnpj, email, externalReference: academyId };
    if (!customerId) {
      // Uma tentativa anterior pode ter criado o cliente e falhado na assinatura (a transação
      // desfaz o nosso lado, não o do Asaas): reaproveita em vez de duplicar.
      const found = await asaasRequest<{ data: { id: string; deleted?: boolean }[] }>(
        'GET', `/customers?externalReference=${encodeURIComponent(academyId)}&limit=1`
      );
      const existing = (found.data ?? []).find(x => !x.deleted);
      if (existing) {
        customerId = existing.id;
        await asaasRequest('POST', `/customers/${encodeURIComponent(customerId)}`, customerBody);
      } else {
        const cust = await asaasRequest<{ id: string }>('POST', '/customers', customerBody);
        customerId = cust.id;
      }
    } else if (prev.cpf_cnpj !== cpfCnpj || prev.billing_name !== name || prev.billing_email !== email) {
      await asaasRequest('POST', `/customers/${encodeURIComponent(customerId)}`, customerBody);
    }

    let subscriptionId: string | null;
    if (mode === 'single') {
      // Saindo do recorrente: a assinatura do Asaas acaba (e com ela as cobranças em aberto).
      if (prevRecurring) {
        await asaasRequest('DELETE', `/subscriptions/${encodeURIComponent(prev.asaas_subscription_id)}`);
        await conn.execute(
          `UPDATE nexdojo_invoices SET status = 'DELETED'
            WHERE academy_id = ? AND asaas_env = ? AND asaas_subscription_id = ? AND status IN ('PENDING','OVERDUE')`,
          [academyId, env, prev.asaas_subscription_id]
        );
      }
      subscriptionId = null;
    } else if (creating) {
      const sub = await asaasRequest<{ id: string }>('POST', '/subscriptions', {
        customer: customerId, billingType, value, nextDueDate, cycle, description, externalReference: academyId,
      });
      subscriptionId = sub.id;
    } else {
      const existingId: string = prev.asaas_subscription_id;
      subscriptionId = existingId;
      await asaasRequest('POST', `/subscriptions/${encodeURIComponent(existingId)}`, {
        billingType, value, cycle, description, updatePendingPayments: true,
        ...(nextDueDate ? { nextDueDate } : {}),
      });
    }

    await conn.execute(
      `INSERT INTO nexdojo_subscriptions
         (academy_id, asaas_env, asaas_customer_id, asaas_subscription_id, cpf_cnpj, billing_name, billing_email,
          value, cycle, billing_type, payment_mode, description, status, problem, problem_at, canceled_at, created_by, updated_by)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,'Active',NULL,NULL,NULL,?,?)
       ON DUPLICATE KEY UPDATE asaas_customer_id = VALUES(asaas_customer_id), asaas_subscription_id = VALUES(asaas_subscription_id),
         cpf_cnpj = VALUES(cpf_cnpj), billing_name = VALUES(billing_name), billing_email = VALUES(billing_email),
         value = VALUES(value), cycle = VALUES(cycle), billing_type = VALUES(billing_type), payment_mode = VALUES(payment_mode),
         description = VALUES(description), status = 'Active', problem = NULL, problem_at = NULL, canceled_at = NULL,
         updated_by = VALUES(updated_by)`,
      [academyId, env, customerId, subscriptionId, cpfCnpj, name, email, value, cycle, billingType, mode, description,
       req.user!.userId, req.user!.userId]
    );

    return {
      creating: !prev || prev.status === 'Canceled', subscriptionId,
      before: prev && prev.status === 'Active'
        ? { valor: Number(prev.value), periodicidade: prev.cycle, forma: prev.billing_type, modo: prev.payment_mode } : null,
    };
  });

  await logAudit(req, {
    action: outcome.creating ? 'billing.subscription_created' : 'billing.subscription_updated',
    entityType: 'nexdojo_subscription', entityId: outcome.subscriptionId ?? academyId, academyId,
    details: {
      de: outcome.before,
      para: { valor: value, periodicidade: cycle, forma: billingType, modo: mode, vencimento: mode === 'recurring' ? nextDueDate || null : null },
      ambiente: env,
    },
  });

  // A primeira cobrança nasce junto com a assinatura: já traz para a tela.
  try { await syncSubscription(academyId, { req, source: 'manual' }); } catch (e: any) {
    console.error('[billing] Sync após salvar falhou:', e?.message);
  }
}

/** Cancela no Asaas e localmente. Devolve false se não havia assinatura ativa. */
async function cancelSubscription(req: Request, academyId: string, motivo: string): Promise<boolean> {
  const env = asaasEnv();
  const [rows] = await pool.execute<any[]>(
    `SELECT asaas_subscription_id, payment_mode FROM nexdojo_subscriptions WHERE academy_id = ? AND asaas_env = ? AND status = 'Active'`,
    [academyId, env]
  );
  if (!rows[0]) return false;
  const subId: string | null = rows[0].payment_mode === 'single' ? null : rows[0].asaas_subscription_id;

  await deleteOpenSinglePayments(academyId);
  if (subId) await asaasRequest('DELETE', `/subscriptions/${encodeURIComponent(subId)}`);
  await pool.execute(
    `UPDATE nexdojo_subscriptions SET status = 'Canceled', canceled_at = NOW(), updated_by = ? WHERE academy_id = ? AND asaas_env = ?`,
    [req.user!.userId, academyId, env]
  );
  // O Asaas remove as cobranças ainda não pagas junto com a assinatura.
  await pool.execute(
    `UPDATE nexdojo_invoices SET status = 'DELETED'
      WHERE academy_id = ? AND asaas_env = ? AND asaas_subscription_id = ? AND status IN ('PENDING','OVERDUE')`,
    [academyId, env, subId]
  );
  await logAudit(req, {
    action: 'billing.subscription_canceled', entityType: 'nexdojo_subscription', entityId: subId ?? academyId, academyId,
    details: { motivo, ambiente: env, modo: rows[0].payment_mode },
  });
  return true;
}

// GET /api/billing — licença, plano e uso, assinatura, faturas e os planos que dá para escolher
router.get('/', requireAuth, requireRole('admin', 'superuser'), async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  const academyId = getAcademyId(req, res);
  if (!academyId) return;
  try {
    const env = asaasEnv();
    const isSuper = req.user!.role === 'superuser';
    const [subs] = await pool.execute<any[]>(
      'SELECT * FROM nexdojo_subscriptions WHERE academy_id = ? AND asaas_env = ?',
      [academyId, env]
    );
    const [invoices] = await pool.execute<any[]>(
      `SELECT asaas_payment_id AS id, value, due_date, billing_type, status, invoice_url, payment_date, license_until
         FROM nexdojo_invoices WHERE academy_id = ? AND asaas_env = ? AND status <> 'DELETED'
        ORDER BY due_date DESC LIMIT 24`,
      [academyId, env]
    );
    const [acc] = await pool.execute<any[]>(
      'SELECT name, email, plan_status, plan_expiration_date FROM academies WHERE id = ?',
      [academyId]
    );
    if (!acc[0]) { res.status(404).json({ error: 'Academia não encontrada' }); return; }
    const [plans] = await pool.execute<any[]>(
      `SELECT * FROM system_plans WHERE active = 1 ${isSuper ? '' : 'AND is_public = 1 AND is_trial = 0'} ORDER BY sort_order, price_monthly`
    );

    res.json({
      configured: asaasConfigured(),
      environment: env,
      academy: acc[0],
      plan: await academyPlanSummary(academyId),
      plans: plans.map(mapSystemPlan),
      feature_labels: FEATURES,
      subscription: mapSubscription(subs[0]),
      notice: await buildNotice(academyId),
      invoices: invoices.map((i: any) => ({ ...i, value: Number(i.value) })),
      cycles: Object.entries(CYCLES)
        .filter(([, c]) => !c.sandboxOnly || env === 'sandbox')
        .map(([value, c]) => ({ value, label: c.label })),
    });
  } catch (err) {
    next(err);
  }
});

// PUT /api/billing — assinatura com valor livre (contrato negociado). Só superusuário.
router.put('/', requireAuth, requireRole('superuser'), async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  const academyId = getAcademyId(req, res);
  if (!academyId) return;
  try {
    if (!asaasConfigured()) throw new HttpError(503, 'Cobrança pelo Asaas não configurada neste ambiente');
    const env = asaasEnv();
    const input: SubscriptionInput = {
      cpfCnpj: onlyDigits(req.body.cpf_cnpj),
      name: String(req.body.billing_name ?? '').trim(),
      email: String(req.body.billing_email ?? '').trim(),
      value: Math.round(Number(req.body.value) * 100) / 100,
      cycle: String(req.body.cycle ?? ''),
      billingType: String(req.body.billing_type ?? ''),
      description: String(req.body.description ?? '').trim().slice(0, 255) || 'Assinatura NexDojo',
      nextDueDate: req.body.next_due_date ? String(req.body.next_due_date).slice(0, 10) : '',
      mode: 'recurring',
    };
    validateBillingData(input.cpfCnpj, input.name, input.email, input.billingType);
    if (!Number.isFinite(input.value) || input.value < 5) throw new HttpError(400, 'Valor mínimo da assinatura é R$ 5,00');
    const c = CYCLES[input.cycle];
    if (!c || (c.sandboxOnly && env !== 'sandbox')) throw new HttpError(400, 'Periodicidade inválida');
    if (input.nextDueDate && (!/^\d{4}-\d{2}-\d{2}$/.test(input.nextDueDate) || input.nextDueDate < getTodayBrasilia())) {
      throw new HttpError(400, 'O vencimento não pode ser no passado');
    }
    await saveSubscription(req, academyId, input);
    res.json({ ok: true });
  } catch (err) {
    sendError(res, err, next);
  }
});

// POST /api/billing/change-plan — upgrade ou downgrade de plano do sistema.
// Recusa (409, com a lista do que impede) se a academia não cabe nos limites do plano novo ou
// usa um módulo que ele não tem. Vale na hora; o valor novo vale a partir das faturas em aberto.
router.post('/change-plan', requireAuth, requireRole('admin', 'superuser'), async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  const academyId = getAcademyId(req, res);
  if (!academyId) return;
  const isSuper = req.user!.role === 'superuser';
  try {
    const [planRows] = await pool.execute<any[]>('SELECT * FROM system_plans WHERE id = ? AND active = 1', [String(req.body.plan_id ?? '')]);
    const target = planRows[0] ? mapSystemPlan(planRows[0]) : null;
    if (!target) throw new HttpError(404, 'Plano não encontrado');
    if (!isSuper && (!target.is_public || target.is_trial)) throw new HttpError(403, 'Este plano não está disponível para contratação');

    const yearly = req.body.cycle === 'YEARLY';
    const pay = readPaymentMode(req.body);
    // Só o superusuário troca o plano sem mexer na cobrança (contrato negociado, cortesia).
    const withoutBilling = isSuper && req.body.without_billing === true;
    let price: number | null;
    if (target.custom_price) {
      // Valor combinado com a academia (VIP), digitado pelo superusuário para o ciclo escolhido.
      const v = Math.round(Number(req.body.custom_value) * 100) / 100;
      if (!withoutBilling && (!Number.isFinite(v) || v < 5)) throw new HttpError(400, 'Informe o valor desta academia (mínimo R$ 5,00)');
      price = withoutBilling ? 0 : v;
    } else {
      price = yearly ? target.price_yearly : target.price_monthly;
    }
    if (price === null) throw new HttpError(400, `O plano ${target.name} não tem opção anual`);

    // Primeiro vencimento de uma assinatura nova: o superusuário pode escolher; senão, quando a
    // licença atual termina (fim do teste ou do período já pago), ou hoje se já terminou.
    const today = getTodayBrasilia();
    const askedDue = isSuper && req.body.next_due_date ? String(req.body.next_due_date).slice(0, 10) : '';
    if (askedDue && (!/^\d{4}-\d{2}-\d{2}$/.test(askedDue) || askedDue < today)) throw new HttpError(400, 'O vencimento não pode ser no passado');

    const [accRows] = await pool.execute<any[]>(
      `SELECT a.system_plan_id, a.plan_expiration_date, p.name AS plan_name, p.price_monthly AS plan_price
         FROM academies a LEFT JOIN system_plans p ON p.id = a.system_plan_id WHERE a.id = ?`,
      [academyId]
    );
    if (!accRows[0]) throw new HttpError(404, 'Academia não encontrada');
    const current = accRows[0];

    const env = asaasEnv();
    const [subRows] = await pool.execute<any[]>(
      `SELECT * FROM nexdojo_subscriptions WHERE academy_id = ? AND asaas_env = ?`,
      [academyId, env]
    );
    const sub = subRows[0]?.status === 'Active' ? subRows[0] : null;
    const cycle = yearly ? 'YEARLY' : 'MONTHLY';
    const sameValue = !target.custom_price || (sub && Number(sub.value) === price);
    const sameMode = sub && (sub.payment_mode ?? 'recurring') === pay.mode && (pay.mode === 'recurring' || sub.billing_type === pay.billingType);
    if (current.system_plan_id === target.id && (withoutBilling || price === 0 || (sub && sub.cycle === cycle && sameValue && sameMode))) {
      throw new HttpError(400, `A academia já está no plano ${target.name}`);
    }

    const blockers = await planChangeBlockers(academyId, target);
    if (blockers.length) {
      throw new HttpError(409, `Não é possível trocar para o plano ${target.name}`, { blockers });
    }

    if (!withoutBilling) {
      if (price > 0) {
        if (!asaasConfigured()) throw new HttpError(503, 'Cobrança pelo Asaas não configurada neste ambiente');
        const description = `NexDojo ${target.name} (${yearly ? 'anual' : 'mensal'})`;
        const exp = current.plan_expiration_date ? String(current.plan_expiration_date).slice(0, 10) : '';
        const firstDue = askedDue || (exp > today ? exp : today);
        const subRecurring = !!sub && (sub.payment_mode ?? 'recurring') === 'recurring';
        if (sub) {
          await saveSubscription(req, academyId, {
            cpfCnpj: sub.cpf_cnpj, name: sub.billing_name, email: sub.billing_email, value: price, cycle,
            billingType: pay.billingType, description, mode: pay.mode,
            // Avulso → recorrente cria a assinatura agora: o 1º vencimento é o fim da licença.
            nextDueDate: pay.mode === 'recurring' && !subRecurring ? firstDue : '',
          });
        } else {
          // Primeira assinatura (ex.: saindo do teste grátis): precisa dos dados de cobrança.
          const cpfCnpj = onlyDigits(req.body.cpf_cnpj);
          const name = String(req.body.billing_name ?? '').trim();
          const email = String(req.body.billing_email ?? '').trim();
          validateBillingData(cpfCnpj, name, email, pay.billingType);
          await saveSubscription(req, academyId, {
            cpfCnpj, name, email, value: price, cycle, billingType: pay.billingType, description, mode: pay.mode,
            nextDueDate: firstDue,
          });
        }
      } else if (sub) {
        await cancelSubscription(req, academyId, `troca para o plano ${target.name}, sem cobrança`);
      }
    }

    // Teste e cortesia definem a licença na hora; plano pago deixa a licença com o pagamento.
    if (target.is_trial) {
      await pool.execute(
        `UPDATE academies SET system_plan_id = ?, plan_status = 'Trial', plan_expiration_date = DATE_ADD(?, INTERVAL ? DAY) WHERE id = ?`,
        [target.id, getTodayBrasilia(), target.trial_days, academyId]
      );
    } else if (price === 0 && !withoutBilling) {
      await pool.execute(
        `UPDATE academies SET system_plan_id = ?, plan_status = 'Active', plan_expiration_date = NULL WHERE id = ?`,
        [target.id, academyId]
      );
    } else {
      await pool.execute('UPDATE academies SET system_plan_id = ? WHERE id = ?', [target.id, academyId]);
    }

    const before = current.plan_price === null || current.plan_price === undefined ? null : Number(current.plan_price);
    const tipo: 'upgrade' | 'downgrade' | 'troca' =
      before === null || target.custom_price ? 'troca' : target.price_monthly > before ? 'upgrade' : target.price_monthly < before ? 'downgrade' : 'troca';
    await logAudit(req, {
      action: 'billing.plan_changed', entityType: 'academy', entityId: academyId, academyId,
      details: {
        de: current.plan_name ?? null,
        para: target.name,
        tipo,
        ciclo: price > 0 && !withoutBilling ? cycle : null,
        forma: price > 0 && !withoutBilling ? (pay.mode === 'recurring' ? 'recorrente' : `avulso_${pay.billingType}`) : null,
        valor: withoutBilling ? null : price,
        sem_cobranca: withoutBilling || undefined,
      },
    });

    invalidateLicense(academyId);
    const [after] = await pool.execute<any[]>('SELECT plan_expiration_date FROM academies WHERE id = ?', [academyId]);
    notifyOwners(tipo === 'troca' ? 'plan_changed' : tipo, academyId, {
      'De': current.plan_name ?? 'Sem plano',
      'Para': target.name,
      'Valor': withoutBilling ? 'Sem cobrança pelo Asaas' : price === 0 ? 'Gratuito' : `${brl(price)} ${yearly ? 'por ano' : 'por mês'}`,
      'Forma de pagamento': withoutBilling || price === 0 ? null
        : pay.mode === 'recurring' ? 'Recorrente no cartão' : `Avulso (${pay.billingType === 'PIX' ? 'Pix' : 'cartão'}) a cada período`,
      'Primeira fatura': !withoutBilling && price > 0 && !sub && pay.mode === 'recurring'
        ? dateBr(askedDue || (String(current.plan_expiration_date ?? '').slice(0, 10) > today ? String(current.plan_expiration_date).slice(0, 10) : today)) : null,
      'Licença válida até': after[0]?.plan_expiration_date ? dateBr(String(after[0].plan_expiration_date)) : 'Sem vencimento',
      'Feito por': await actorLabel(req),
    });

    res.json({ ok: true, plan: await academyPlanSummary(academyId) });
  } catch (err) {
    sendError(res, err, next);
  }
});

// DELETE /api/billing?reason=... — cancela a assinatura no Asaas: pelo superusuário ou pelo próprio
// cliente (admin da academia). Para de gerar cobranças e o Asaas remove as faturas em aberto; a
// licença já paga continua valendo até o vencimento, e o plano fica o mesmo até lá. Para voltar,
// basta escolher um plano de novo (a primeira fatura vence quando a licença atual terminar).
router.delete('/', requireAuth, requireRole('admin', 'superuser'), async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  const academyId = getAcademyId(req, res);
  if (!academyId) return;
  try {
    if (!asaasConfigured()) throw new HttpError(503, 'Cobrança pelo Asaas não configurada neste ambiente');
    const reason = String(req.query.reason ?? '').trim().slice(0, 500);
    const who = req.user!.role === 'superuser' ? 'cancelada pelo superusuário' : 'cancelada pela academia';
    const ok = await cancelSubscription(req, academyId, reason ? `${who}: ${reason}` : who);
    if (!ok) throw new HttpError(404, 'A academia não tem assinatura ativa');
    const [acc] = await pool.execute<any[]>(
      `SELECT a.plan_expiration_date, p.name AS plan_name FROM academies a LEFT JOIN system_plans p ON p.id = a.system_plan_id WHERE a.id = ?`,
      [academyId]
    );
    notifyOwners('canceled', academyId, {
      'Plano': acc[0]?.plan_name ?? null,
      'Cancelada por': req.user!.role === 'superuser' ? 'Superusuário' : 'A própria academia',
      'Motivo': reason || 'Não informado',
      'Acesso até': acc[0]?.plan_expiration_date ? dateBr(String(acc[0].plan_expiration_date)) : 'Sem vencimento',
      'Feito por': await actorLabel(req),
    });
    res.json({ ok: true });
  } catch (err) {
    sendError(res, err, next);
  }
});

// POST /api/billing/payment-mode { payment_mode, billing_type? } — troca entre recorrente (cartão
// cobrado sozinho) e avulso (admin paga cada período por cartão ou Pix), sem trocar de plano.
router.post('/payment-mode', requireAuth, requireRole('admin', 'superuser'), async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  const academyId = getAcademyId(req, res);
  if (!academyId) return;
  try {
    if (!asaasConfigured()) throw new HttpError(503, 'Cobrança pelo Asaas não configurada neste ambiente');
    const pay = readPaymentMode(req.body);
    const env = asaasEnv();
    const [subs] = await pool.execute<any[]>(
      `SELECT * FROM nexdojo_subscriptions WHERE academy_id = ? AND asaas_env = ? AND status = 'Active'`,
      [academyId, env]
    );
    const sub = subs[0];
    if (!sub) throw new HttpError(400, 'A academia não tem assinatura ativa');
    const currentMode = sub.payment_mode ?? 'recurring';
    if (currentMode === pay.mode && (pay.mode === 'recurring' || sub.billing_type === pay.billingType)) {
      res.json({ ok: true });
      return;
    }
    const [acc] = await pool.execute<any[]>('SELECT plan_expiration_date FROM academies WHERE id = ?', [academyId]);
    const today = getTodayBrasilia();
    const exp = acc[0]?.plan_expiration_date ? String(acc[0].plan_expiration_date).slice(0, 10) : '';
    await saveSubscription(req, academyId, {
      cpfCnpj: sub.cpf_cnpj, name: sub.billing_name, email: sub.billing_email, value: Number(sub.value), cycle: sub.cycle,
      billingType: pay.billingType, description: sub.description || 'Assinatura NexDojo', mode: pay.mode,
      // Avulso → recorrente: a 1ª cobrança automática vence quando a licença atual termina.
      nextDueDate: pay.mode === 'recurring' && currentMode !== 'recurring' ? (exp > today ? exp : today) : '',
    });
    res.json({ ok: true });
  } catch (err) {
    sendError(res, err, next);
  }
});

// POST /api/billing/pay { billing_type: 'PIX' | 'CREDIT_CARD' } — pagamento não recorrente: gera
// (ou reaproveita) a cobrança avulsa do próximo período e devolve a página de pagamento do Asaas.
// Vence no fim da licença atual ou hoje, se já venceu; paga, a licença vai até vencimento + 1 ciclo.
router.post('/pay', requireAuth, requireRole('admin', 'superuser'), async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  const academyId = getAcademyId(req, res);
  if (!academyId) return;
  try {
    if (!asaasConfigured()) throw new HttpError(503, 'Cobrança pelo Asaas não configurada neste ambiente');
    const billingType = String(req.body.billing_type ?? 'PIX');
    if (!['PIX', 'CREDIT_CARD'].includes(billingType)) throw new HttpError(400, 'Escolha cartão ou Pix');
    const env = asaasEnv();

    const result = await withTransaction(async (conn) => {
      // Trava a academia: dois cliques não geram duas cobranças.
      const [acc] = await conn.execute<any[]>('SELECT plan_expiration_date FROM academies WHERE id = ? FOR UPDATE', [academyId]);
      if (!acc[0]) throw new HttpError(404, 'Academia não encontrada');
      const [subs] = await conn.execute<any[]>(
        `SELECT * FROM nexdojo_subscriptions WHERE academy_id = ? AND asaas_env = ? AND status = 'Active'`,
        [academyId, env]
      );
      const sub = subs[0];
      if (!sub) throw new HttpError(400, 'Escolha um plano antes de pagar');
      if (sub.payment_mode !== 'single') throw new HttpError(400, 'A assinatura é recorrente: o cartão é cobrado automaticamente');

      const today = getTodayBrasilia();
      const exp = acc[0].plan_expiration_date ? String(acc[0].plan_expiration_date).slice(0, 10) : '';
      const dueDate = exp >= today ? exp : today;

      const [open] = await conn.execute<any[]>(
        `SELECT asaas_payment_id, billing_type, value, due_date, invoice_url FROM nexdojo_invoices
          WHERE academy_id = ? AND asaas_env = ? AND single = 1 AND status IN ('PENDING','OVERDUE')
          ORDER BY due_date DESC LIMIT 1`,
        [academyId, env]
      );
      const o = open[0];
      if (o && o.billing_type === billingType && Number(o.value) === Number(sub.value) && String(o.due_date).slice(0, 10) >= today && o.invoice_url) {
        return { invoiceUrl: o.invoice_url as string, paymentId: o.asaas_payment_id as string, reused: true, dueDate: String(o.due_date).slice(0, 10), value: Number(sub.value) };
      }
      if (o) {
        // Forma, valor ou vencimento mudaram: troca a cobrança em aberto por uma nova.
        try { await asaasRequest('DELETE', `/payments/${encodeURIComponent(o.asaas_payment_id)}`); }
        catch (e) { if (!(e instanceof AsaasError) || e.status !== 404) throw e; }
        await conn.execute(`UPDATE nexdojo_invoices SET status = 'DELETED' WHERE asaas_payment_id = ?`, [o.asaas_payment_id]);
      }
      const payment = await asaasRequest<AsaasPayment>('POST', '/payments', {
        customer: sub.asaas_customer_id, billingType, value: Number(sub.value), dueDate,
        description: sub.description || 'Mensalidade NexDojo', externalReference: academyId,
      });
      return { invoiceUrl: payment.invoiceUrl ?? null, paymentId: payment.id, reused: false, dueDate, value: Number(sub.value), payment };
    });

    if (!result.reused && 'payment' in result && result.payment) {
      await processPayment(result.payment as AsaasPayment, { req, source: 'manual' });
      await logAudit(req, {
        action: 'billing.single_payment_created', entityType: 'nexdojo_invoice', entityId: result.paymentId, academyId,
        details: { valor: result.value, vencimento: result.dueDate, forma: billingType, ambiente: env },
      });
    }
    res.json({ ok: true, invoice_url: result.invoiceUrl });
  } catch (err) {
    sendError(res, err, next);
  }
});

// GET /api/billing/notice — aviso de vencimento/problema e se a academia está bloqueada. Qualquer
// perfil da academia (a tela de bloqueio precisa saber); só admin e superusuário veem o detalhe.
router.get('/notice', requireAuth, async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  const academyId = req.user!.role === 'superuser' ? String(req.query.academyId ?? req.query.academy_id ?? '') : req.user!.academyId;
  if (!academyId) { res.json({ blocked: false, level: 'none' }); return; }
  try {
    const n = await buildNotice(academyId);
    if (req.user!.role === 'admin' || req.user!.role === 'superuser') { res.json(n); return; }
    res.json({ blocked: n.blocked, level: n.blocked ? 'danger' : 'none' });
  } catch (err) {
    next(err);
  }
});

// POST /api/billing/sync — busca no Asaas as cobranças da academia agora (ex.: acabou de pagar)
router.post('/sync', requireAuth, requireRole('admin', 'superuser'), async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  const academyId = getAcademyId(req, res);
  if (!academyId) return;
  try {
    if (!asaasConfigured()) throw new HttpError(503, 'Cobrança pelo Asaas não configurada neste ambiente');
    await syncSubscription(academyId, { req, source: 'manual' });
    res.json({ ok: true });
  } catch (err) {
    sendError(res, err, next);
  }
});

export default router;
