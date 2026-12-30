import { Request } from 'express';
import crypto from 'crypto';
import pool from '../db';
import { withTransaction } from './withTransaction';
import { addMonthsKeepingDay, getTodayBrasilia } from './date';
import { logAudit } from './auditLog';
import { tryAutoReactivate, AutoReactivation } from './autoInactivate';

/**
 * Baixa de mensalidade: avança o vencimento do aluno e lança a entrada no financeiro, juntos, numa
 * transação. Antes era feito pelo navegador em duas chamadas (PUT /students + POST /transactions),
 * que podiam ficar pela metade e avançavam sempre 1 mês. Agora o vencimento avança pela
 * periodicidade do plano (academy_plans.billing_cycle_months; 1 = mensal, o default).
 *
 * É a mesma função que o pagamento online (webhook do Asaas, PLANO_PAGAMENTOS_ASAAS.md) vai usar.
 *
 * `expectedDue` é o vencimento que quem registrou estava vendo. Se o do banco já é outro (alguém
 * registrou antes, ou foi um segundo clique), nada é gravado: devolve 'due_changed', para não
 * avançar dois períodos por um pagamento só.
 */
export type RegisterTuitionResult =
  | { ok: true; studentId: string; transactionId: string; paidDue: string; nextDue: string;
      cycleMonths: number; amount: number; autoReactivation: AutoReactivation }
  | { ok: false; reason: 'not_found' | 'no_due_date' | 'due_changed'; currentDue?: string | null };

export interface RegisterTuitionInput {
  studentId: string;
  academyId: string;
  expectedDue: string;
  paymentMethod: string;
}

export async function registerTuitionPayment(req: Request, input: RegisterTuitionInput): Promise<RegisterTuitionResult> {
  const today = getTodayBrasilia();

  const tx = await withTransaction(async (conn) => {
    // FOR UPDATE: dois registros ao mesmo tempo esperam um pelo outro, e o segundo vê o
    // vencimento já avançado e para em 'due_changed'.
    const [rows] = await conn.execute<any[]>(
      `SELECT s.id, s.name, s.next_payment_date, s.auto_inactivated_at,
              p.name AS plan_name, p.price AS plan_price, p.billing_cycle_months
         FROM students s
         LEFT JOIN academy_plans p ON p.id = s.plan_id
        WHERE s.id = ? AND s.academy_id = ?
        FOR UPDATE`,
      [input.studentId, input.academyId]
    );
    const s = rows[0];
    if (!s) return { ok: false as const, reason: 'not_found' as const };
    const currentDue = s.next_payment_date ? String(s.next_payment_date).slice(0, 10) : null;
    if (!currentDue) return { ok: false as const, reason: 'no_due_date' as const };
    if (currentDue !== input.expectedDue.slice(0, 10)) {
      return { ok: false as const, reason: 'due_changed' as const, currentDue };
    }

    const cycleMonths = Math.max(1, Number(s.billing_cycle_months ?? 1) || 1);
    const nextDue = addMonthsKeepingDay(currentDue, cycleMonths);
    const amount = s.plan_price != null ? Number(s.plan_price) : 0;
    const description = s.plan_name ?? 'Mensalidade';
    const transactionId = crypto.randomUUID();

    await conn.execute('UPDATE students SET next_payment_date = ? WHERE id = ?', [nextDue, s.id]);
    await conn.execute(
      `INSERT INTO finance_transactions
         (id, academy_id, description, amount, type, category, date, payment_method, status, student_id, due_date)
       VALUES (?,?,?,?, 'income', 'Mensalidade', ?, ?, 'paid', ?, ?)`,
      [transactionId, input.academyId, description, amount, today, input.paymentMethod, s.id, currentDue]
    );

    return {
      ok: true as const, studentId: String(s.id), name: String(s.name), transactionId,
      paidDue: currentDue, nextDue, cycleMonths, amount, description,
      wasAutoInactivated: !!s.auto_inactivated_at,
    };
  });

  if (!tx.ok) return tx;

  await logAudit(req, {
    action: 'finance.create',
    entityType: 'finance_transaction',
    entityId: tx.transactionId,
    academyId: input.academyId,
    details: {
      description: tx.description, amount: tx.amount, type: 'income', status: 'paid',
      student: tx.name, paid_due: tx.paidDue, next_due: tx.nextDue, cycle_months: tx.cycleMonths,
    },
  });

  // Mesma regra do PUT /students: aluno que a rotina inativou volta a Ativo se o novo vencimento
  // já não passa do prazo (utils/autoInactivate.ts). Fica fora da transação, como lá.
  let autoReactivation: AutoReactivation = null;
  if (tx.wasAutoInactivated) {
    const r = await tryAutoReactivate(tx.studentId, input.academyId);
    autoReactivation = r.result;
    if (r.result) {
      await logAudit(req, {
        action: r.result === 'reactivated' ? 'student.auto_reactivated' : 'student.auto_reactivate_skipped',
        entityType: 'student',
        entityId: tx.studentId,
        academyId: input.academyId,
        details: { name: tx.name, from_due: tx.paidDue, to_due: tx.nextDue, days: r.days, reason: r.result },
      });
    }
  }

  return {
    ok: true, studentId: tx.studentId, transactionId: tx.transactionId, paidDue: tx.paidDue,
    nextDue: tx.nextDue, cycleMonths: tx.cycleMonths, amount: tx.amount, autoReactivation,
  };
}

/** Linha do aluno no mesmo formato que o PUT /students devolve, para a tela trocar na lista. */
export async function loadStudentForResponse(studentId: string) {
  const [rows] = await pool.execute<any[]>('SELECT * FROM students WHERE id = ?', [studentId]);
  if (!rows[0]) return null;
  const [docs] = await pool.execute<any[]>(
    'SELECT * FROM student_documents WHERE student_id = ? ORDER BY created_at DESC', [studentId]
  );
  const [grad] = await pool.execute<any[]>(
    'SELECT * FROM graduation_history WHERE student_id = ? ORDER BY date DESC', [studentId]
  );
  return {
    ...rows[0],
    documents: (docs as any[]).map(d => ({
      id: d.id, name: d.name, type: d.type || 'application/octet-stream', size: d.size || 0,
      base64: d.url, uploadedAt: d.created_at,
    })),
    graduationHistory: grad,
  };
}
