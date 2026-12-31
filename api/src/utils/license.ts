import { Request, Response, NextFunction } from 'express';
import pool from '../db';
import { getTodayBrasilia } from './date';
import { asaasEnv } from './asaas';

/**
 * Situação da licença do NexDojo de uma academia: avisos ao admin e bloqueio de uso.
 *
 * Regra (decidida em 30/12/2026):
 * - Licença vale até academies.plan_expiration_date, inclusive. Depois disso há uma tolerância de
 *   academies.license_grace_days dias (padrão 3, só o superusuário muda), com o aviso de vencida;
 *   passada a tolerância, sem pagamento, a academia fica "pendente": só o admin entra, e só para
 *   regularizar (Assinatura NexDojo).
 *   Os demais perfis (instrutor, colaborador, aluno, responsável) recebem a tela de acesso suspenso.
 * - plan_status 'Suspended' (posto à mão pelo superusuário) bloqueia na hora, com qualquer data.
 * - Isentas: academia sem plano do sistema, ou num plano gratuito que não é teste nem de valor
 *   por academia (Cortesia). Também não bloqueia quem não tem data de vencimento.
 * - Superusuário nunca é bloqueado.
 * - Integrações (catraca) e rotinas automáticas continuam rodando: o bloqueio é das telas.
 *
 * Avisos: pagamento não recorrente (ou sem assinatura) avisa a partir de REMINDER_DAYS antes do
 * vencimento; recorrente só avisa se houver problema (cartão recusado, fatura em atraso,
 * estorno) ou se a primeira fatura ainda não foi paga.
 */

export const REMINDER_DAYS = 7;

export interface LicenseState {
  exempt: boolean;
  blocked: boolean;
  suspended: boolean;
  isTrial: boolean;
  planName: string | null;
  expiration: string | null;
  /** Dias até o vencimento (0 = vence hoje, negativo = vencida há N dias). null sem vencimento. */
  daysLeft: number | null;
  /** Dias de tolerância depois do vencimento antes do bloqueio. */
  graceDays: number;
}

const daysBetween = (from: string, to: string): number => {
  const a = Date.UTC(+from.slice(0, 4), +from.slice(5, 7) - 1, +from.slice(8, 10));
  const b = Date.UTC(+to.slice(0, 4), +to.slice(5, 7) - 1, +to.slice(8, 10));
  return Math.round((b - a) / 86_400_000);
};

export async function getLicenseState(academyId: string): Promise<LicenseState | null> {
  const [rows] = await pool.execute<any[]>(
    `SELECT a.plan_status, a.plan_expiration_date, a.license_grace_days, p.id AS plan_id, p.name AS plan_name, p.price_monthly,
            p.is_trial, p.custom_price
       FROM academies a LEFT JOIN system_plans p ON p.id = a.system_plan_id WHERE a.id = ?`,
    [academyId]
  );
  const a = rows[0];
  if (!a) return null;
  const isTrial = !!a.is_trial;
  const exempt = !a.plan_id || (Number(a.price_monthly ?? 0) === 0 && !isTrial && !a.custom_price);
  const expiration = a.plan_expiration_date ? String(a.plan_expiration_date).slice(0, 10) : null;
  const daysLeft = expiration ? daysBetween(getTodayBrasilia(), expiration) : null;
  const suspended = a.plan_status === 'Suspended';
  const graceDays = Math.max(0, Number(a.license_grace_days ?? 3) || 0);
  return {
    exempt, suspended, isTrial, expiration, daysLeft, graceDays,
    planName: a.plan_name ?? null,
    blocked: suspended || (!exempt && daysLeft !== null && daysLeft < -graceDays),
  };
}

// ── Cache do bloqueio (uma consulta por academia por minuto) ─────────────────────────────────

const CACHE_MS = 60_000;
const cache = new Map<string, { blocked: boolean; at: number }>();

export function invalidateLicense(academyId: string): void {
  cache.delete(academyId);
}

async function isBlocked(academyId: string): Promise<boolean> {
  const hit = cache.get(academyId);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.blocked;
  const st = await getLicenseState(academyId);
  const blocked = !!st?.blocked;
  cache.set(academyId, { blocked, at: Date.now() });
  return blocked;
}

/** Rotas que o admin de academia pendente ainda usa: login/perfis, assinatura e a própria academia. */
function adminAllowed(req: Request): boolean {
  const url = req.originalUrl.split('?')[0];
  if (url.startsWith('/api/auth/') || url.startsWith('/api/billing') || url.startsWith('/api/client-errors')) return true;
  if (req.method === 'GET' && url === `/api/academies/${req.user?.academyId}`) return true;
  return false;
}

/** Rotas que qualquer perfil usa mesmo bloqueado: login/perfis e o aviso de bloqueio. */
function everyoneAllowed(req: Request): boolean {
  const url = req.originalUrl.split('?')[0];
  return url.startsWith('/api/auth/') || url === '/api/billing/notice' || url.startsWith('/api/client-errors');
}

/** Chamado pelo requireAuth depois de validar o token. */
export async function enforceLicense(req: Request, res: Response, next: NextFunction): Promise<void> {
  const u = req.user;
  if (!u || u.role === 'superuser' || !u.academyId) { next(); return; }
  try {
    if (!(await isBlocked(u.academyId))) { next(); return; }
  } catch (err) {
    // Sem conseguir consultar, não derruba o sistema da academia.
    console.error('[license] Falha ao consultar a licença:', err);
    next();
    return;
  }
  if (everyoneAllowed(req) || (u.role === 'admin' && adminAllowed(req))) { next(); return; }
  res.status(403).json({
    code: 'license_blocked',
    error: u.role === 'admin'
      ? 'A assinatura do NexDojo está pendente. Regularize em Assinatura NexDojo para voltar a usar o sistema.'
      : 'O acesso ao sistema está suspenso até a academia regularizar a assinatura do NexDojo. Procure a academia.',
  });
}

// ── Aviso para o admin ───────────────────────────────────────────────────────────────────────

export interface LicenseNotice {
  blocked: boolean;
  level: 'none' | 'info' | 'warning' | 'danger';
  title: string | null;
  message: string | null;
  expiration: string | null;
  days_left: number | null;
  payment_mode: 'recurring' | 'single' | null;
  invoice_url: string | null;
}

const addDaysIso = (d: string, n: number): string => {
  const dt = new Date(Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10) + n));
  return dt.toISOString().slice(0, 10);
};
const fmt = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;
const plural = (n: number, s: string, p: string) => `${n} ${n === 1 ? s : p}`;

export async function buildNotice(academyId: string): Promise<LicenseNotice> {
  const st = await getLicenseState(academyId);
  const empty: LicenseNotice = {
    blocked: false, level: 'none', title: null, message: null, expiration: null, days_left: null, payment_mode: null, invoice_url: null,
  };
  if (!st) return empty;

  const env = asaasEnv();
  const [subs] = await pool.execute<any[]>(
    `SELECT payment_mode, status, problem FROM nexdojo_subscriptions WHERE academy_id = ? AND asaas_env = ?`,
    [academyId, env]
  );
  const sub = subs[0]?.status === 'Active' ? subs[0] : null;
  const mode: 'recurring' | 'single' | null = sub ? sub.payment_mode : null;

  // Fatura em aberto mais antiga: é a que o admin precisa pagar.
  const [open] = await pool.execute<any[]>(
    `SELECT invoice_url, status, due_date FROM nexdojo_invoices
      WHERE academy_id = ? AND asaas_env = ? AND status IN ('PENDING','OVERDUE','AWAITING_RISK_ANALYSIS')
      ORDER BY due_date ASC LIMIT 1`,
    [academyId, env]
  );
  const openInv = open[0] ?? null;
  const [paid] = await pool.execute<any[]>(
    `SELECT 1 FROM nexdojo_invoices WHERE academy_id = ? AND asaas_env = ? AND license_applied_at IS NOT NULL LIMIT 1`,
    [academyId, env]
  );
  const everPaid = paid.length > 0;

  const base = { ...empty, blocked: st.blocked, expiration: st.expiration, days_left: st.daysLeft, payment_mode: mode, invoice_url: openInv?.invoice_url ?? null };

  if (st.suspended) {
    return { ...base, level: 'danger', title: 'Acesso suspenso', message: 'O acesso da academia foi suspenso pela equipe NexDojo. Entre em contato com o suporte.' };
  }
  if (st.exempt || st.daysLeft === null) return { ...base, blocked: false };

  const d = st.daysLeft;
  const what = st.isTrial ? 'O teste grátis' : 'A mensalidade do NexDojo';
  const exp = fmt(st.expiration!);

  // Vencida, ainda na tolerância: avisa até quando dá para pagar antes do bloqueio.
  if (d < 0 && !st.blocked) {
    const left = st.graceDays + d; // dias de uso que restam depois de hoje
    const lockDate = addDaysIso(st.expiration!, st.graceDays + 1);
    return {
      ...base, level: 'danger',
      title: st.isTrial
        ? `Teste grátis encerrado · bloqueio ${left === 0 ? 'amanhã' : `em ${plural(left + 1, 'dia', 'dias')}`}`
        : `Mensalidade vencida há ${plural(-d, 'dia', 'dias')} · bloqueio ${left === 0 ? 'amanhã' : `em ${plural(left + 1, 'dia', 'dias')}`}`,
      message: st.isTrial
        ? `O teste grátis terminou em ${exp}. Escolha um plano até ${fmt(addDaysIso(lockDate, -1))} para o sistema não ser bloqueado em ${fmt(lockDate)}.`
        : `A mensalidade venceu em ${exp}. Pague até ${fmt(addDaysIso(lockDate, -1))} para o sistema não ser bloqueado em ${fmt(lockDate)}.`,
    };
  }

  if (d < 0) {
    return {
      ...base, level: 'danger',
      title: st.isTrial ? 'Teste grátis encerrado' : `Mensalidade vencida há ${plural(-d, 'dia', 'dias')}`,
      message: st.isTrial
        ? `O teste grátis terminou em ${exp}. Escolha um plano para voltar a usar o sistema.`
        : `A mensalidade venceu em ${exp}. O sistema fica bloqueado até o pagamento ser confirmado.`,
    };
  }

  // Recorrente: renova sozinho. Só avisa se houver problema ou se a primeira fatura não foi paga.
  if (mode === 'recurring') {
    if (sub.problem || openInv?.status === 'OVERDUE') {
      return {
        ...base, level: 'danger', title: 'Problema no pagamento da assinatura',
        message: `${sub.problem || 'A fatura está em atraso.'} Pague a fatura ou cadastre outro cartão até ${fmt(addDaysIso(st.expiration!, st.graceDays))} para não ter o sistema bloqueado.`,
      };
    }
    if (everPaid || d > REMINDER_DAYS) return base;
    return {
      ...base, level: d === 0 ? 'danger' : 'warning',
      title: d === 0 ? 'Primeira fatura vence hoje' : `Primeira fatura vence em ${plural(d, 'dia', 'dias')}`,
      message: `Pague a primeira fatura com o cartão até ${exp}. Depois disso a renovação é automática.`,
    };
  }

  if (d > REMINDER_DAYS) return base;
  return {
    ...base, level: d === 0 ? 'danger' : d <= 3 ? 'warning' : 'info',
    title: d === 0 ? `${what} vence hoje` : `${what} vence em ${plural(d, 'dia', 'dias')}`,
    message: st.isTrial
      ? `O teste termina em ${exp}. Escolha um plano para continuar usando o sistema depois disso.`
      : `Vencimento em ${exp}. Pague com cartão ou Pix em Assinatura NexDojo para não ter o sistema bloqueado.`,
  };
}
