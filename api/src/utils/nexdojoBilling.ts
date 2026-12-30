import { Request } from 'express';
import crypto from 'crypto';
import pool from '../db';
import { withTransaction } from './withTransaction';
import { addMonthsKeepingDay } from './date';
import { notifyOwners, brl, dateBr } from './ownerNotify';
import { invalidateLicense } from './license';
import { asaasRequest, asaasConfigured, asaasEnv, CYCLES, PAID_STATUSES } from './asaas';

/**
 * Assinatura do NexDojo paga pela academia (conta Asaas do NexDojo, sem subconta).
 *
 * Fonte da verdade da licença: academies.plan_status / plan_expiration_date, que já existiam e eram
 * editados à mão pelo superusuário. Cada cobrança paga estende o vencimento uma vez só
 * (nexdojo_invoices.license_applied_at), então webhook repetido, webhook fora de ordem e a
 * conferência periódica podem passar pela mesma cobrança sem efeito duplo.
 *
 * Atraso, estorno e contestação NÃO mexem na licença: ficam na fatura e no audit_log, e o
 * superusuário decide. A regra de bloqueio por atraso ainda é decisão pendente do produto.
 */

export interface AsaasPayment {
  id: string;
  subscription?: string | null;
  externalReference?: string | null;
  value: number;
  netValue?: number | null;
  dueDate: string;
  billingType: string;
  status: string;
  invoiceUrl?: string | null;
  paymentDate?: string | null;
  clientPaymentDate?: string | null;
  confirmedDate?: string | null;
  deleted?: boolean;
}

type Actor = { req?: Request; source: 'webhook' | 'conferencia' | 'manual' };

const PAYMENT_LABELS: Record<string, string> = {
  CREDIT_CARD: 'Cartão de crédito', PIX: 'Pix', BOLETO: 'Boleto', UNDEFINED: 'A escolher pelo cliente',
};

const REVERSED_STATUSES = ['REFUNDED', 'REFUND_REQUESTED', 'CHARGEBACK_REQUESTED', 'CHARGEBACK_DISPUTE', 'AWAITING_CHARGEBACK_REVERSAL'];

async function audit(actor: Actor, academyId: string, action: string, entityId: string, details: Record<string, unknown>) {
  try {
    const req = actor.req;
    const fwd = req?.headers['x-forwarded-for'];
    const ip = (Array.isArray(fwd) ? fwd[0] : fwd)?.split(',')[0]?.trim() || req?.ip || null;
    await pool.execute(
      `INSERT INTO audit_log (id, academy_id, user_id, user_email, action, entity_type, entity_id, details, ip_address)
       VALUES (?,?,?,?,?,?,?,?,?)`,
      [
        crypto.randomUUID(), academyId, req?.user?.userId ?? null,
        req?.user ? null : (actor.source === 'webhook' ? 'integracao:asaas' : 'sistema:conferencia-asaas'),
        action, 'nexdojo_invoice', entityId, JSON.stringify({ ...details, origem: actor.source }), ip,
      ]
    );
  } catch (err) {
    console.error('[billing] Falha ao registrar no audit_log:', err);
  }
}

const addDays = (dateStr: string, days: number): string => {
  const [y, m, d] = dateStr.slice(0, 10).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
};

/** Até quando uma cobrança paga cobre a licença: o vencimento dela mais um ciclo. */
export function coverageUntil(dueDate: string, cycle: string): string {
  const c = CYCLES[cycle] ?? CYCLES.MONTHLY;
  return c.days ? addDays(dueDate, c.days) : addMonthsKeepingDay(dueDate, c.months);
}

/**
 * Grava a cobrança e aplica o efeito. Devolve false se a cobrança não é de nenhuma assinatura do
 * NexDojo neste ambiente (ex.: cobrança avulsa criada no painel), que então é ignorada.
 */
/** Avisos do Asaas que são problema no pagamento, com a frase mostrada ao admin. */
const PROBLEM_EVENTS: Record<string, string> = {
  PAYMENT_CREDIT_CARD_CAPTURE_REFUSED: 'O cartão foi recusado na cobrança automática.',
  PAYMENT_REPROVED_BY_RISK_ANALYSIS: 'O pagamento com cartão foi reprovado pela análise de risco.',
};
const PROBLEM_STATUSES: Record<string, string> = {
  OVERDUE: 'A fatura está em atraso.',
  REFUNDED: 'O pagamento foi estornado.',
  REFUND_REQUESTED: 'Foi pedido o estorno do pagamento.',
  CHARGEBACK_REQUESTED: 'O pagamento foi contestado no cartão (chargeback).',
  CHARGEBACK_DISPUTE: 'O pagamento está em disputa no cartão (chargeback).',
  AWAITING_CHARGEBACK_REVERSAL: 'O pagamento está em disputa no cartão (chargeback).',
};

async function setProblem(academyId: string, problem: string | null): Promise<void> {
  await pool.execute(
    `UPDATE nexdojo_subscriptions SET problem = ?, problem_at = ${problem ? 'NOW()' : 'NULL'} WHERE academy_id = ? AND asaas_env = ?`,
    [problem, academyId, asaasEnv()]
  );
}

export async function processPayment(payment: AsaasPayment, actor: Actor, event?: string): Promise<boolean> {
  const env = asaasEnv();
  const [subs] = await pool.execute<any[]>(
    `SELECT academy_id, cycle FROM nexdojo_subscriptions
      WHERE asaas_env = ? AND (asaas_subscription_id = ? OR academy_id = ?) LIMIT 1`,
    [env, payment.subscription ?? '', payment.externalReference ?? '']
  );
  const sub = subs[0];
  if (!sub) return false;
  const academyId: string = sub.academy_id;

  const paidOn = payment.paymentDate || payment.clientPaymentDate || payment.confirmedDate || null;
  const status = payment.deleted ? 'DELETED' : payment.status;

  const [before] = await pool.execute<any[]>('SELECT status FROM nexdojo_invoices WHERE asaas_payment_id = ?', [payment.id]);
  const previousStatus: string | null = before[0]?.status ?? null;

  await pool.execute(
    `INSERT INTO nexdojo_invoices
       (asaas_payment_id, academy_id, asaas_env, asaas_subscription_id, single, value, net_value, due_date, billing_type, status, invoice_url, payment_date)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
     ON DUPLICATE KEY UPDATE value = VALUES(value), net_value = VALUES(net_value), due_date = VALUES(due_date),
       billing_type = VALUES(billing_type), status = VALUES(status), invoice_url = VALUES(invoice_url),
       payment_date = VALUES(payment_date)`,
    [
      payment.id, academyId, env, payment.subscription ?? null, payment.subscription ? 0 : 1, payment.value, payment.netValue ?? null,
      payment.dueDate, payment.billingType, status, payment.invoiceUrl ?? null, paidOn,
    ]
  );

  if (PAID_STATUSES.includes(status)) {
    await applyLicense(payment.id, academyId, sub.cycle, actor, payment);
  } else if (event && PROBLEM_EVENTS[event]) {
    await setProblem(academyId, PROBLEM_EVENTS[event]);
    await audit(actor, academyId, 'billing.payment_problem', payment.id, { valor: payment.value, vencimento: payment.dueDate, problema: PROBLEM_EVENTS[event] });
  }
  if (!PAID_STATUSES.includes(status) && previousStatus !== status && PROBLEM_STATUSES[status]) {
    await setProblem(academyId, PROBLEM_STATUSES[status]);
  }
  if (!PAID_STATUSES.includes(status) && previousStatus !== status) {
    if (status === 'OVERDUE') {
      await audit(actor, academyId, 'billing.payment_overdue', payment.id, { valor: payment.value, vencimento: payment.dueDate });
    } else if (REVERSED_STATUSES.includes(status)) {
      await audit(actor, academyId, 'billing.payment_reversed', payment.id, { valor: payment.value, vencimento: payment.dueDate, situacao: status });
    }
  }
  return true;
}

async function applyLicense(paymentId: string, academyId: string, cycle: string, actor: Actor, payment: AsaasPayment): Promise<void> {
  const result = await withTransaction(async (conn) => {
    const [inv] = await conn.execute<any[]>(
      'SELECT due_date, value, license_applied_at FROM nexdojo_invoices WHERE asaas_payment_id = ? FOR UPDATE',
      [paymentId]
    );
    if (!inv[0] || inv[0].license_applied_at) return null;

    const [acc] = await conn.execute<any[]>(
      'SELECT plan_status, plan_expiration_date FROM academies WHERE id = ? FOR UPDATE',
      [academyId]
    );
    if (!acc[0]) return null;

    const until = coverageUntil(String(inv[0].due_date), cycle);
    const current: string | null = acc[0].plan_expiration_date ? String(acc[0].plan_expiration_date).slice(0, 10) : null;
    // Nunca encurta: pagar uma fatura antiga não pode tirar dias que já estavam valendo.
    const newExpiration = current && current > until ? current : until;

    await conn.execute(
      `UPDATE academies SET plan_status = 'Active', plan_expiration_date = ? WHERE id = ?`,
      [newExpiration, academyId]
    );
    await conn.execute(
      'UPDATE nexdojo_invoices SET license_applied_at = NOW(), license_until = ? WHERE asaas_payment_id = ?',
      [until, paymentId]
    );
    return {
      valor: Number(inv[0].value), vencimento: String(inv[0].due_date),
      de: { situacao: acc[0].plan_status, vencimento: current },
      para: { situacao: 'Active', vencimento: newExpiration },
    };
  });
  if (result) {
    invalidateLicense(academyId);
    await setProblem(academyId, null);
    await audit(actor, academyId, 'billing.license_extended', paymentId, result);
    // Uma vez por cobrança, junto com a licença (license_applied_at), então webhook repetido não
    // manda o aviso de novo.
    notifyOwners('payment_received', academyId, {
      'Valor': brl(result.valor),
      'Valor líquido': payment.netValue ? brl(payment.netValue) : null,
      'Forma de pagamento': PAYMENT_LABELS[payment.billingType] ?? payment.billingType,
      'Vencimento da fatura': dateBr(result.vencimento),
      'Pago em': dateBr(payment.paymentDate || payment.clientPaymentDate || payment.confirmedDate || null),
      'Licença válida até': dateBr(result.para.vencimento),
      'Fatura': payment.invoiceUrl ?? null,
      'Ambiente Asaas': asaasEnv() === 'production' ? null : 'sandbox',
    });
  }
}

/** Puxa do Asaas as cobranças da assinatura da academia e aplica o que faltar. */
export async function syncSubscription(academyId: string, actor: Actor): Promise<void> {
  const env = asaasEnv();
  const [rows] = await pool.execute<any[]>(
    'SELECT asaas_customer_id, asaas_subscription_id, payment_mode, status FROM nexdojo_subscriptions WHERE academy_id = ? AND asaas_env = ?',
    [academyId, env]
  );
  const row = rows[0];
  if (!row) return;
  const subId: string | null = row.payment_mode === 'recurring' ? row.asaas_subscription_id : null;

  if (row.asaas_customer_id) {
    // Todas as cobranças do cliente: as da assinatura e as avulsas (pagamento não recorrente).
    const page = await asaasRequest<{ data: AsaasPayment[] }>('GET', `/payments?customer=${encodeURIComponent(row.asaas_customer_id)}&limit=100`);
    for (const p of page.data ?? []) await processPayment(p, actor);
  } else if (subId) {
    const page = await asaasRequest<{ data: AsaasPayment[] }>('GET', `/subscriptions/${encodeURIComponent(subId)}/payments?limit=100`);
    for (const p of page.data ?? []) await processPayment({ ...p, subscription: p.subscription ?? subId }, actor);
  }

  // Cancelada pelo painel do Asaas: o NexDojo acompanha.
  if (subId && row.status === 'Active') {
    const s = await asaasRequest<{ deleted?: boolean; status?: string }>('GET', `/subscriptions/${encodeURIComponent(subId)}`);
    if (s.deleted || s.status === 'INACTIVE') {
      await pool.execute(
        `UPDATE nexdojo_subscriptions SET status = 'Canceled', canceled_at = NOW() WHERE academy_id = ? AND asaas_env = ?`,
        [academyId, env]
      );
      await audit(actor, academyId, 'billing.subscription_canceled', subId, { motivo: 'cancelada no painel do Asaas' });
    }
  }
}

// Rede de segurança do webhook: o Asaas pausa a fila depois de falhas seguidas, e um aviso perdido
// deixaria a academia paga como vencida. De 6 em 6 horas; a primeira 2 min após o boot.
const INTERVALO_MS = 6 * 60 * 60 * 1000;
const ATRASO_BOOT_MS = 2 * 60 * 1000;

export async function runBillingReconciliation(): Promise<void> {
  if (!asaasConfigured()) return;
  try {
    const [rows] = await pool.execute<any[]>(
      `SELECT academy_id FROM nexdojo_subscriptions WHERE asaas_env = ? AND status = 'Active'`,
      [asaasEnv()]
    );
    for (const r of rows) {
      try {
        await syncSubscription(r.academy_id, { source: 'conferencia' });
      } catch (err: any) {
        console.error(`[billing] Conferência da academia ${r.academy_id} falhou: ${err?.message}`);
      }
    }
  } catch (err) {
    console.error('[billing] Conferência com o Asaas falhou:', err);
  }
}

export function startBillingReconciliation(): void {
  setTimeout(() => {
    void runBillingReconciliation();
    setInterval(() => { void runBillingReconciliation(); }, INTERVALO_MS);
  }, ATRASO_BOOT_MS);
}
