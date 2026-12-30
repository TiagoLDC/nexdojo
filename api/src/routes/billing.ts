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
import { syncSubscription } from '../utils/nexdojoBilling';

const router = Router();

// Assinatura do NexDojo paga pela academia (utils/nexdojoBilling.ts). O superusuário configura;
// o admin da academia só vê a situação e paga pela página do Asaas (o cartão nunca passa por aqui).

function sendAsaasError(res: Response, err: unknown, next: NextFunction): void {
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
    description: s.description,
    status: s.status,
    created_at: s.created_at,
    canceled_at: s.canceled_at,
  };
}

// GET /api/billing — situação da assinatura e últimas faturas da academia
router.get('/', requireAuth, requireRole('admin', 'superuser'), async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  const academyId = getAcademyId(req, res);
  if (!academyId) return;
  try {
    const env = asaasEnv();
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

    res.json({
      configured: asaasConfigured(),
      environment: env,
      academy: acc[0],
      subscription: mapSubscription(subs[0]),
      invoices: invoices.map((i: any) => ({ ...i, value: Number(i.value) })),
      cycles: Object.entries(CYCLES)
        .filter(([, c]) => !c.sandboxOnly || env === 'sandbox')
        .map(([value, c]) => ({ value, label: c.label })),
    });
  } catch (err) {
    next(err);
  }
});

// PUT /api/billing — cria ou altera a assinatura (só superusuário)
router.put('/', requireAuth, requireRole('superuser'), async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  const academyId = getAcademyId(req, res);
  if (!academyId) return;
  if (!asaasConfigured()) { res.status(503).json({ error: 'Cobrança pelo Asaas não configurada neste ambiente' }); return; }

  const env = asaasEnv();
  const cpfCnpj = onlyDigits(req.body.cpf_cnpj);
  const name = String(req.body.billing_name ?? '').trim();
  const email = String(req.body.billing_email ?? '').trim();
  const value = Math.round(Number(req.body.value) * 100) / 100;
  const cycle = String(req.body.cycle ?? '');
  const billingType = String(req.body.billing_type ?? '');
  const description = String(req.body.description ?? '').trim().slice(0, 255) || 'Assinatura NexDojo';
  const nextDueDate = req.body.next_due_date ? String(req.body.next_due_date).slice(0, 10) : '';

  if (!isValidCpfCnpj(cpfCnpj)) { res.status(400).json({ error: 'CPF ou CNPJ inválido' }); return; }
  if (!name) { res.status(400).json({ error: 'Informe o nome para cobrança' }); return; }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { res.status(400).json({ error: 'E-mail de cobrança inválido' }); return; }
  if (!Number.isFinite(value) || value < 5) { res.status(400).json({ error: 'Valor mínimo da assinatura é R$ 5,00' }); return; }
  const c = CYCLES[cycle];
  if (!c || (c.sandboxOnly && env !== 'sandbox')) { res.status(400).json({ error: 'Periodicidade inválida' }); return; }
  if (!BILLING_TYPES.includes(billingType)) { res.status(400).json({ error: 'Forma de pagamento inválida' }); return; }
  if (nextDueDate && (!/^\d{4}-\d{2}-\d{2}$/.test(nextDueDate) || nextDueDate < getTodayBrasilia())) {
    res.status(400).json({ error: 'O vencimento não pode ser no passado' });
    return;
  }

  try {
    const outcome = await withTransaction(async (conn) => {
      // Trava a academia: dois cliques seguidos não criam duas assinaturas no Asaas.
      const [acc] = await conn.execute<any[]>('SELECT id FROM academies WHERE id = ? FOR UPDATE', [academyId]);
      if (!acc[0]) return { error: 404 as const };

      const [rows] = await conn.execute<any[]>(
        'SELECT * FROM nexdojo_subscriptions WHERE academy_id = ? AND asaas_env = ?',
        [academyId, env]
      );
      const prev = rows[0];
      const creating = !prev || prev.status === 'Canceled' || !prev.asaas_subscription_id;
      if (creating && !nextDueDate) return { error: 400 as const };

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

      let subscriptionId: string;
      if (creating) {
        const sub = await asaasRequest<{ id: string }>('POST', '/subscriptions', {
          customer: customerId, billingType, value, nextDueDate, cycle, description, externalReference: academyId,
        });
        subscriptionId = sub.id;
      } else {
        subscriptionId = prev.asaas_subscription_id;
        await asaasRequest('POST', `/subscriptions/${encodeURIComponent(subscriptionId)}`, {
          billingType, value, cycle, description, updatePendingPayments: true,
          ...(nextDueDate ? { nextDueDate } : {}),
        });
      }

      await conn.execute(
        `INSERT INTO nexdojo_subscriptions
           (academy_id, asaas_env, asaas_customer_id, asaas_subscription_id, cpf_cnpj, billing_name, billing_email,
            value, cycle, billing_type, description, status, canceled_at, created_by, updated_by)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,'Active',NULL,?,?)
         ON DUPLICATE KEY UPDATE asaas_customer_id = VALUES(asaas_customer_id), asaas_subscription_id = VALUES(asaas_subscription_id),
           cpf_cnpj = VALUES(cpf_cnpj), billing_name = VALUES(billing_name), billing_email = VALUES(billing_email),
           value = VALUES(value), cycle = VALUES(cycle), billing_type = VALUES(billing_type), description = VALUES(description),
           status = 'Active', canceled_at = NULL, updated_by = VALUES(updated_by)`,
        [academyId, env, customerId, subscriptionId, cpfCnpj, name, email, value, cycle, billingType, description,
         req.user!.userId, req.user!.userId]
      );

      return {
        creating, subscriptionId,
        before: prev && !creating ? { valor: Number(prev.value), periodicidade: prev.cycle, forma: prev.billing_type } : null,
      };
    });

    if ('error' in outcome) {
      if (outcome.error === 404) res.status(404).json({ error: 'Academia não encontrada' });
      else res.status(400).json({ error: 'Informe o primeiro vencimento' });
      return;
    }

    await logAudit(req, {
      action: outcome.creating ? 'billing.subscription_created' : 'billing.subscription_updated',
      entityType: 'nexdojo_subscription', entityId: outcome.subscriptionId, academyId,
      details: {
        de: outcome.before,
        para: { valor: value, periodicidade: cycle, forma: billingType, vencimento: nextDueDate || null },
        ambiente: env,
      },
    });

    // A primeira cobrança nasce junto com a assinatura: já traz para a tela.
    try { await syncSubscription(academyId, { req, source: 'manual' }); } catch (e: any) {
      console.error('[billing] Sync após salvar falhou:', e?.message);
    }
    res.json({ ok: true });
  } catch (err) {
    sendAsaasError(res, err, next);
  }
});

// DELETE /api/billing — cancela a assinatura (só superusuário). A licença atual não muda.
router.delete('/', requireAuth, requireRole('superuser'), async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  const academyId = getAcademyId(req, res);
  if (!academyId) return;
  if (!asaasConfigured()) { res.status(503).json({ error: 'Cobrança pelo Asaas não configurada neste ambiente' }); return; }
  const env = asaasEnv();
  try {
    const [rows] = await pool.execute<any[]>(
      `SELECT asaas_subscription_id FROM nexdojo_subscriptions WHERE academy_id = ? AND asaas_env = ? AND status = 'Active'`,
      [academyId, env]
    );
    const subId: string | undefined = rows[0]?.asaas_subscription_id;
    if (!subId) { res.status(404).json({ error: 'A academia não tem assinatura ativa' }); return; }

    await asaasRequest('DELETE', `/subscriptions/${encodeURIComponent(subId)}`);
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
      action: 'billing.subscription_canceled', entityType: 'nexdojo_subscription', entityId: subId, academyId,
      details: { motivo: 'cancelada pelo superusuário', ambiente: env },
    });
    res.json({ ok: true });
  } catch (err) {
    sendAsaasError(res, err, next);
  }
});

// POST /api/billing/sync — busca no Asaas as cobranças da academia agora (ex.: acabou de pagar)
router.post('/sync', requireAuth, requireRole('admin', 'superuser'), async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  const academyId = getAcademyId(req, res);
  if (!academyId) return;
  if (!asaasConfigured()) { res.status(503).json({ error: 'Cobrança pelo Asaas não configurada neste ambiente' }); return; }
  try {
    await syncSubscription(academyId, { req, source: 'manual' });
    res.json({ ok: true });
  } catch (err) {
    sendAsaasError(res, err, next);
  }
});

export default router;
