import { Request, Response, NextFunction } from 'express';
import pool from '../db';

/**
 * Planos do sistema (o que a academia contrata do NexDojo): limites e módulos.
 *
 * - system_plans: criados e editados pelo superusuário (routes/systemPlans.ts). max_* NULL = ilimitado.
 * - academies.system_plan_id: o plano da academia. NULL = sem plano = sem limite (só por segurança:
 *   o boot põe as academias que já existiam no plano Cortesia, e o cadastro público no de teste).
 * - Alunos contam só os ativos (status 'Active'): é o que a academia "usa"; inativo, trancado e
 *   pendente de aprovação não contam. Equipe = instrutores + colaboradores cadastrados.
 * - Os limites são checados em todo lugar onde um aluno fica ativo ou alguém entra na equipe
 *   (cadastro, aprovação, reativação, desbloqueio, lixeira, autocadastro).
 */

export const FEATURES: Record<string, string> = {
  announcements: 'Mural de avisos',
  chat: 'Chat',
  inventory: 'Estoque e loja',
  kimono_loans: 'Empréstimo de quimonos',
  auto_inactivation: 'Inativação automática por mensalidade',
  audit_log: 'Logs do sistema',
  turnstile: 'Catraca (inclui Secullum Academia)',
};
export const FEATURE_KEYS = Object.keys(FEATURES);

export interface AcademyPlan {
  planId: string | null;
  planName: string | null;
  features: string[] | null; // null = todos
  maxStudents: number | null;
  maxTeam: number | null;
  isTrial: boolean;
  isPublic: boolean;
  priceMonthly: number | null;
}

type Queryable = { execute: (sql: string, params?: any[]) => Promise<any> };

export function parseFeatures(raw: unknown): string[] {
  let v: unknown = raw;
  if (typeof raw === 'string') { try { v = JSON.parse(raw); } catch { v = []; } }
  return Array.isArray(v) ? v.filter((k): k is string => typeof k === 'string' && FEATURE_KEYS.includes(k)) : [];
}

export function mapSystemPlan(p: any) {
  return {
    id: p.id,
    code: p.code,
    name: p.name,
    description: p.description,
    price_monthly: Number(p.price_monthly),
    price_yearly: p.price_yearly === null ? null : Number(p.price_yearly),
    max_students: p.max_students,
    max_team_users: p.max_team_users,
    features: parseFeatures(p.features),
    is_trial: !!p.is_trial,
    trial_days: p.trial_days,
    is_public: !!p.is_public,
    custom_price: !!p.custom_price,
    active: !!p.active,
    sort_order: p.sort_order,
  };
}

export async function getAcademyPlan(academyId: string, db: Queryable = pool): Promise<AcademyPlan> {
  const [rows] = await db.execute(
    `SELECT p.id, p.name, p.features, p.max_students, p.max_team_users, p.is_trial, p.is_public, p.price_monthly
       FROM academies a LEFT JOIN system_plans p ON p.id = a.system_plan_id
      WHERE a.id = ?`,
    [academyId]
  );
  const p = rows[0];
  if (!p?.id) return { planId: null, planName: null, features: null, maxStudents: null, maxTeam: null, isTrial: false, isPublic: false, priceMonthly: null };
  return {
    planId: p.id,
    planName: p.name,
    features: parseFeatures(p.features),
    maxStudents: p.max_students ?? null,
    maxTeam: p.max_team_users ?? null,
    isTrial: !!p.is_trial,
    isPublic: !!p.is_public,
    priceMonthly: p.price_monthly === null ? null : Number(p.price_monthly),
  };
}

export const planHas = (plan: AcademyPlan, feature: string): boolean => plan.features === null || plan.features.includes(feature);

export async function countActiveStudents(academyId: string, db: Queryable = pool): Promise<number> {
  const [r] = await db.execute(`SELECT COUNT(*) AS n FROM students WHERE academy_id = ? AND status = 'Active'`, [academyId]);
  return Number(r[0].n);
}

export async function countTeam(academyId: string, db: Queryable = pool): Promise<number> {
  const [r] = await db.execute(
    `SELECT (SELECT COUNT(*) FROM instructors WHERE academy_id = ?) + (SELECT COUNT(*) FROM staff WHERE academy_id = ?) AS n`,
    [academyId, academyId]
  );
  return Number(r[0].n);
}

/** Mensagem de erro se ativar `adding` alunos estoura o plano; null se cabe. */
export async function studentLimitError(academyId: string, adding = 1, db: Queryable = pool): Promise<string | null> {
  const plan = await getAcademyPlan(academyId, db);
  if (plan.maxStudents === null) return null;
  const n = await countActiveStudents(academyId, db);
  if (n + adding <= plan.maxStudents) return null;
  return `O plano ${plan.planName} permite até ${plan.maxStudents} alunos ativos e a academia já tem ${n}. `
    + 'Faça upgrade do plano em Configurações → Assinatura NexDojo, ou inative alunos que não treinam mais.';
}

export async function teamLimitError(academyId: string, adding = 1, db: Queryable = pool): Promise<string | null> {
  const plan = await getAcademyPlan(academyId, db);
  if (plan.maxTeam === null) return null;
  const n = await countTeam(academyId, db);
  if (n + adding <= plan.maxTeam) return null;
  return `O plano ${plan.planName} permite até ${plan.maxTeam} pessoas na equipe (instrutores e colaboradores) e a academia já tem ${n}. `
    + 'Faça upgrade do plano em Configurações → Assinatura NexDojo.';
}

export const featureError = (plan: AcademyPlan, feature: string): string =>
  `${FEATURES[feature] ?? feature} não está incluído no plano ${plan.planName}. Faça upgrade em Configurações → Assinatura NexDojo.`;

/**
 * Middleware: bloqueia a rota se o plano da academia não inclui o módulo. O superusuário passa
 * (suporte). Integração da catraca: usa a academia da credencial (req.turnstile).
 */
export function requireFeature(feature: string) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (req.user?.role === 'superuser') { next(); return; }
      const academyId = req.user?.academyId ?? (req as any).turnstile?.academyId;
      if (!academyId) { next(); return; }
      const plan = await getAcademyPlan(academyId);
      if (planHas(plan, feature)) { next(); return; }
      res.status(403).json({ error: featureError(plan, feature), code: 'plan_feature', feature });
    } catch (err) {
      next(err);
    }
  };
}

/**
 * O que impede a academia de ir para `target`: limite que já estoura, ou módulo ligado que o
 * plano novo não tem (desligar primeiro, para ninguém perder a catraca sem perceber).
 */
export async function planChangeBlockers(academyId: string, target: { name: string; features: string[]; max_students: number | null; max_team_users: number | null }): Promise<string[]> {
  const out: string[] = [];
  const students = await countActiveStudents(academyId);
  if (target.max_students !== null && students > target.max_students) {
    out.push(`A academia tem ${students} alunos ativos e o plano ${target.name} permite ${target.max_students}. Inative ${students - target.max_students} aluno(s) antes de trocar.`);
  }
  const team = await countTeam(academyId);
  if (target.max_team_users !== null && team > target.max_team_users) {
    out.push(`A equipe tem ${team} pessoas (instrutores e colaboradores) e o plano ${target.name} permite ${target.max_team_users}. Exclua ${team - target.max_team_users} antes de trocar.`);
  }
  const [acc] = await pool.execute<any[]>(
    'SELECT turnstile_enabled, kimono_loan_enabled, auto_inactivate_overdue_days FROM academies WHERE id = ?',
    [academyId]
  );
  const a = acc[0] ?? {};
  const inUse: [string, boolean][] = [
    ['turnstile', !!a.turnstile_enabled],
    ['kimono_loans', !!a.kimono_loan_enabled],
    ['auto_inactivation', Number(a.auto_inactivate_overdue_days) > 0],
  ];
  for (const [key, on] of inUse) {
    if (on && !target.features.includes(key)) {
      out.push(`${FEATURES[key]} está ligado e não faz parte do plano ${target.name}. Desligue em Configurações antes de trocar.`);
    }
  }
  return out;
}

/** Resumo para as telas: plano, módulos e uso atual. */
export async function academyPlanSummary(academyId: string) {
  const plan = await getAcademyPlan(academyId);
  return {
    id: plan.planId,
    name: plan.planName,
    features: plan.features ?? FEATURE_KEYS,
    max_students: plan.maxStudents,
    max_team_users: plan.maxTeam,
    is_trial: plan.isTrial,
    is_public: plan.isPublic,
    price_monthly: plan.priceMonthly,
    active_students: await countActiveStudents(academyId),
    team_users: await countTeam(academyId),
  };
}
