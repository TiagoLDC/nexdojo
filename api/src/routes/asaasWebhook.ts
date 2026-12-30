import { Router, Request, Response } from 'express';
import crypto from 'crypto';
import pool from '../db';
import { asaasEnv } from '../utils/asaas';
import { processPayment } from '../utils/nexdojoBilling';

const router = Router();

/**
 * POST /api/asaas/webhook — avisos do Asaas (cadastrado no painel: Integrações → Webhooks).
 *
 * Sem JWT: a autenticação é o header asaas-access-token, igual ao ASAAS_WEBHOOK_TOKEN do .env.
 * Cada evento tem id próprio e o Asaas pode reenviar: asaas_webhook_events garante uma vez só.
 *
 * Sempre responde 200 depois de aceitar o evento, mesmo se o processamento falhar: um erro aqui
 * faria o Asaas reenviar e, após falhas seguidas, pausar a fila inteira. A falha fica gravada
 * no evento e a conferência periódica (utils/nexdojoBilling.ts) refaz pela API.
 */
router.post('/webhook', async (req: Request, res: Response): Promise<void> => {
  const expected = process.env.ASAAS_WEBHOOK_TOKEN;
  if (!expected) { res.status(503).json({ error: 'Webhook do Asaas não configurado' }); return; }

  const got = String(req.headers['asaas-access-token'] ?? '');
  const a = crypto.createHash('sha256').update(got).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  if (!got || !crypto.timingSafeEqual(a, b)) { res.status(401).json({ error: 'Token inválido' }); return; }

  const body = req.body ?? {};
  const eventId = String(body.id ?? '').slice(0, 100);
  const event = String(body.event ?? '').slice(0, 60);
  if (!eventId || !event) { res.status(400).json({ error: 'Evento sem id' }); return; }

  const payment = body.payment && typeof body.payment === 'object' ? body.payment : null;
  const subscription = body.subscription && typeof body.subscription === 'object' ? body.subscription : null;

  try {
    const [ins] = await pool.execute<any>(
      `INSERT IGNORE INTO asaas_webhook_events (id, asaas_env, event, payment_id) VALUES (?,?,?,?)`,
      [eventId, asaasEnv(), event, payment?.id ?? subscription?.id ?? null]
    );
    if (!ins.affectedRows) { res.json({ ok: true, duplicate: true }); return; }
  } catch (err) {
    console.error('[asaas-webhook] Falha ao gravar evento:', err);
    res.status(500).json({ error: 'Falha ao gravar evento' });
    return;
  }

  let error: string | null = null;
  let handled = false;
  try {
    if (event.startsWith('PAYMENT_') && payment?.id) {
      if (event === 'PAYMENT_DELETED') payment.deleted = true;
      handled = await processPayment(payment, { req, source: 'webhook' }, event);
    } else if ((event === 'SUBSCRIPTION_DELETED' || event === 'SUBSCRIPTION_INACTIVATED') && subscription?.id) {
      const [r] = await pool.execute<any>(
        `UPDATE nexdojo_subscriptions SET status = 'Canceled', canceled_at = NOW()
          WHERE asaas_env = ? AND asaas_subscription_id = ? AND status = 'Active'`,
        [asaasEnv(), subscription.id]
      );
      handled = r.affectedRows > 0;
    }
  } catch (err: any) {
    error = String(err?.message ?? err).slice(0, 500);
    console.error(`[asaas-webhook] Falha ao processar ${event} ${eventId}:`, err);
  }

  await pool.execute(
    'UPDATE asaas_webhook_events SET processed_at = NOW(), handled = ?, error = ? WHERE id = ?',
    [handled ? 1 : 0, error, eventId]
  ).catch(e => console.error('[asaas-webhook] Falha ao marcar evento:', e));

  res.json({ ok: true });
});

export default router;
