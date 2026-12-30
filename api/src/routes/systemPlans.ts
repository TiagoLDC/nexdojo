import { Router, Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import pool from '../db';
import { requireAuth } from '../middleware/auth';
import { requireRole } from '../middleware/requireRole';
import { logAudit } from '../utils/auditLog';
import { FEATURES, FEATURE_KEYS, mapSystemPlan } from '../utils/systemPlan';

const router = Router();

// Planos do sistema (utils/systemPlan.ts), criados e editados só pelo superusuário.
// Não há exclusão: plano em uso é desativado (some da lista de escolha, quem está nele continua).
// Mudar o preço não altera assinaturas que já existem: vale para quem contratar ou trocar depois.

router.get('/', requireAuth, requireRole('superuser'), async (_req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const [rows] = await pool.execute<any[]>(
      `SELECT p.*, (SELECT COUNT(*) FROM academies a WHERE a.system_plan_id = p.id) AS academies_count
         FROM system_plans p ORDER BY p.active DESC, p.sort_order, p.price_monthly`
    );
    res.json({
      data: rows.map((r: any) => ({ ...mapSystemPlan(r), academies_count: Number(r.academies_count) })),
      feature_labels: FEATURES,
    });
  } catch (err) {
    next(err);
  }
});

function readPlan(body: any): { error: string } | { values: any } {
  const name = String(body.name ?? '').trim();
  if (!name || name.length > 100) return { error: 'Informe o nome do plano (até 100 caracteres)' };
  const money = (v: unknown) => Math.round(Number(v) * 100) / 100;
  const priceMonthly = money(body.price_monthly ?? 0);
  if (!Number.isFinite(priceMonthly) || priceMonthly < 0) return { error: 'Preço mensal inválido' };
  if (priceMonthly > 0 && priceMonthly < 5) return { error: 'O Asaas cobra no mínimo R$ 5,00: use 0 (sem cobrança) ou a partir de R$ 5,00' };
  let priceYearly: number | null = null;
  if (body.price_yearly !== null && body.price_yearly !== undefined && body.price_yearly !== '') {
    priceYearly = money(body.price_yearly);
    if (!Number.isFinite(priceYearly) || priceYearly < 5) return { error: 'Preço anual inválido (mínimo R$ 5,00, ou vazio para não oferecer)' };
  }
  const limit = (v: unknown, label: string) => {
    if (v === null || v === undefined || v === '') return { v: null };
    const n = Number(v);
    if (!Number.isInteger(n) || n < 1 || n > 100000) return { e: `${label}: número inteiro a partir de 1, ou vazio para ilimitado` };
    return { v: n };
  };
  const ms = limit(body.max_students, 'Limite de alunos ativos');
  if ('e' in ms) return { error: ms.e! };
  const mt = limit(body.max_team_users, 'Limite da equipe');
  if ('e' in mt) return { error: mt.e! };
  if (!Array.isArray(body.features) || body.features.some((f: unknown) => !FEATURE_KEYS.includes(String(f)))) {
    return { error: 'Módulos inválidos' };
  }
  const isTrial = !!body.is_trial;
  // Valor por academia (VIP): o preço do plano não vale, é digitado ao atribuir; nunca público,
  // porque a academia não teria como escolher o próprio valor.
  const customPrice = !isTrial && !!body.custom_price;
  const trialDays = isTrial ? Number(body.trial_days) : 0;
  if (isTrial && (!Number.isInteger(trialDays) || trialDays < 1 || trialDays > 90)) return { error: 'Dias de teste: de 1 a 90' };
  if (isTrial && priceMonthly > 0) return { error: 'O plano de teste grátis não pode ter preço' };
  return {
    values: {
      name,
      description: String(body.description ?? '').trim().slice(0, 500) || null,
      price_monthly: customPrice ? 0 : priceMonthly,
      price_yearly: isTrial || customPrice ? null : priceYearly,
      max_students: ms.v,
      max_team_users: mt.v,
      features: JSON.stringify([...new Set(body.features.map(String))]),
      is_trial: isTrial ? 1 : 0,
      trial_days: trialDays,
      is_public: isTrial || customPrice ? 0 : (body.is_public === false ? 0 : 1),
      custom_price: customPrice ? 1 : 0,
      active: body.active === false ? 0 : 1,
      sort_order: Number.isInteger(Number(body.sort_order)) ? Number(body.sort_order) : 0,
    },
  };
}

// Só um plano de teste ativo: é ele que o cadastro público da academia usa.
async function ensureSingleTrial(id: string, values: any): Promise<string | null> {
  if (!values.is_trial || !values.active) return null;
  const [r] = await pool.execute<any[]>('SELECT name FROM system_plans WHERE is_trial = 1 AND active = 1 AND id <> ?', [id]);
  return r[0] ? `Já existe um plano de teste ativo (${r[0].name}). Desative-o antes.` : null;
}

router.post('/', requireAuth, requireRole('superuser'), async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  const parsed = readPlan(req.body);
  if ('error' in parsed) { res.status(400).json({ error: parsed.error }); return; }
  const v = parsed.values;
  try {
    const id = crypto.randomUUID();
    const trialErr = await ensureSingleTrial(id, v);
    if (trialErr) { res.status(409).json({ error: trialErr }); return; }
    const code = `${v.name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 20)}_${id.slice(0, 6)}`;
    await pool.execute(
      `INSERT INTO system_plans (id, code, name, description, price_monthly, price_yearly, max_students, max_team_users,
         features, is_trial, trial_days, is_public, custom_price, active, sort_order) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [id, code, v.name, v.description, v.price_monthly, v.price_yearly, v.max_students, v.max_team_users,
       v.features, v.is_trial, v.trial_days, v.is_public, v.custom_price, v.active, v.sort_order]
    );
    await logAudit(req, { action: 'system_plan.created', entityType: 'system_plan', entityId: id, academyId: null, details: { name: v.name } });
    res.status(201).json({ id });
  } catch (err) {
    next(err);
  }
});

router.put('/:id', requireAuth, requireRole('superuser'), async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  const parsed = readPlan(req.body);
  if ('error' in parsed) { res.status(400).json({ error: parsed.error }); return; }
  const v = parsed.values;
  try {
    const [prev] = await pool.execute<any[]>('SELECT * FROM system_plans WHERE id = ?', [req.params.id]);
    if (!prev[0]) { res.status(404).json({ error: 'Plano não encontrado' }); return; }
    const trialErr = await ensureSingleTrial(String(req.params.id), v);
    if (trialErr) { res.status(409).json({ error: trialErr }); return; }
    await pool.execute(
      `UPDATE system_plans SET name = ?, description = ?, price_monthly = ?, price_yearly = ?, max_students = ?,
         max_team_users = ?, features = ?, is_trial = ?, trial_days = ?, is_public = ?, custom_price = ?, active = ?, sort_order = ?
       WHERE id = ?`,
      [v.name, v.description, v.price_monthly, v.price_yearly, v.max_students, v.max_team_users, v.features,
       v.is_trial, v.trial_days, v.is_public, v.custom_price, v.active, v.sort_order, req.params.id]
    );
    const before = mapSystemPlan(prev[0]);
    await logAudit(req, {
      action: 'system_plan.updated', entityType: 'system_plan', entityId: String(req.params.id), academyId: null,
      details: {
        name: v.name,
        de: { mensal: before.price_monthly, anual: before.price_yearly, alunos: before.max_students, equipe: before.max_team_users, modulos: before.features, ativo: before.active },
        para: { mensal: v.price_monthly, anual: v.price_yearly, alunos: v.max_students, equipe: v.max_team_users, modulos: JSON.parse(v.features), ativo: !!v.active },
      },
    });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

export default router;
