import crypto from 'crypto';
import { studentLimitError } from './systemPlan';
import pool from '../db';
import { getTodayBrasilia } from './date';

/**
 * Inativação automática do aluno com mensalidade vencida há mais de X dias.
 *
 * X fica em academies.auto_inactivate_overdue_days, por academia; 0 = desligado (default — nenhuma
 * academia ganha a regra sozinha). A régua de "vencida" é a mesma da catraca e do card "Vencidas"
 * do dashboard: plano com valor > 0 e next_payment_date + X dias antes de hoje (Brasília). Plano
 * gratuito ou aluno sem data de vencimento nunca é inativado.
 *
 * O que NÃO é inativado, de propósito:
 *  - na academia com a catraca pelo Secullum Academia, o aluno marcado "mensalidade no Secullum":
 *    o NexDojo não recebe os pagamentos dele, então o next_payment_date daqui fica parado e ele
 *    seria inativado mesmo pagando em dia lá.
 *  - quem o admin reativou depois de já ter passado do prazo (auto_inactivate_exempt_due igual ao
 *    vencimento atual). Sem isso, o aluno reativado na mão voltaria a Inativo na rodada seguinte.
 *    A isenção vale só para aquele vencimento: registrado o pagamento, a data anda e a regra volta.
 *
 * Registrado o pagamento depois, o aluno volta a Ativo sozinho (tryAutoReactivate), desde que
 * tenha sido inativado por esta rotina (auto_inactivated_at) e não pelo admin.
 *
 * Inativar aqui é só students.status = 'Inactive' — o mesmo que o admin faz pelo status da ficha.
 * A conta de login e o access_blocked não são tocados: não é um bloqueio deliberado, e o aluno
 * deve continuar aparecendo no relatório de inativados para ser chamado de volta. Com a catraca
 * ligada, o inativo sai da lista e o middleware o remove do equipamento.
 */

const INTERVALO_MS = 60 * 60 * 1000; // de hora em hora: a régua é por dia, não precisa mais que isso
const ATRASO_BOOT_MS = 60 * 1000;    // deixa o applySchemaPatches criar as colunas antes da 1ª rodada

let rodando = false;

export async function runAutoInactivation(): Promise<number> {
  if (rodando) return 0;
  rodando = true;
  try {
    const today = getTodayBrasilia();
    const [rows] = await pool.query<any[]>(
      `SELECT s.id, s.name, s.academy_id, s.user_id, s.next_payment_date, s.tuition_control,
              a.auto_inactivate_overdue_days AS days, p.name AS plan_name, p.price AS plan_price
         FROM students s
         JOIN academies a ON a.id = s.academy_id
         JOIN academy_plans p ON p.id = s.plan_id
         LEFT JOIN system_plans sp ON sp.id = a.system_plan_id
        WHERE a.auto_inactivate_overdue_days > 0
          AND (sp.id IS NULL OR JSON_CONTAINS(sp.features, '"auto_inactivation"'))
          AND s.status = 'Active'
          AND p.price > 0
          AND s.next_payment_date IS NOT NULL
          AND DATE_ADD(s.next_payment_date, INTERVAL a.auto_inactivate_overdue_days DAY) < ?
          AND (s.auto_inactivate_exempt_due IS NULL OR s.auto_inactivate_exempt_due <> s.next_payment_date)
          AND NOT (a.turnstile_secullum = 1 AND s.tuition_control = 'secullum')`,
      [today]
    );

    let total = 0;
    for (const s of rows) {
      // status = 'Active' no WHERE: se alguém mexeu no aluno entre o SELECT e aqui, não sobrescreve.
      const [r] = await pool.execute<any>(
        `UPDATE students SET status = 'Inactive', auto_inactivated_at = UTC_TIMESTAMP() WHERE id = ? AND status = 'Active'`,
        [s.id]
      );
      if (!r.affectedRows) continue;
      total++;
      const due = s.next_payment_date instanceof Date
        ? s.next_payment_date.toISOString().slice(0, 10)
        : String(s.next_payment_date).slice(0, 10);
      try {
        await pool.execute(
          `INSERT INTO audit_log (id, academy_id, user_id, user_email, action, entity_type, entity_id, details, ip_address)
           VALUES (?,?,?,?,?,?,?,?,?)`,
          [
            crypto.randomUUID(), s.academy_id, null, 'Sistema (automático)',
            'student.auto_inactivated', 'student', s.id,
            JSON.stringify({
              name: s.name, due_date: due, days: Number(s.days),
              plan: s.plan_name, price: Number(s.plan_price), hasAccount: !!s.user_id,
            }),
            null,
          ]
        );
      } catch (err) {
        console.error('[auto-inactivate] Falha ao registrar no audit_log:', err);
      }
    }
    if (total) console.log(`[auto-inactivate] ${total} aluno(s) inativado(s) por mensalidade vencida`);
    return total;
  } catch (err: any) {
    // Coluna ainda inexistente (patch falhou) não pode derrubar a API: só registra e tenta na próxima.
    console.error('[auto-inactivate] Falha na rodada:', err?.code ?? '', err?.message ?? err);
    return 0;
  } finally {
    rodando = false;
  }
}

/**
 * Chamar quando um aluno volta a 'Active' por ação de alguém (ficha do aluno ou desbloqueio da
 * conta). Se nesse momento ele já passou do prazo, guarda o vencimento atual como isento — o admin
 * decidiu reativar sabendo do atraso. Se não passou, não grava nada, e o prazo corre normal.
 * `where` é 's.id = ?' ou 's.user_id = ?'.
 */
export async function markReactivationExemption(
  where: 's.id = ?' | 's.user_id = ?', value: string, academyId: string
): Promise<void> {
  try {
    await pool.execute(
      `UPDATE students s JOIN academies a ON a.id = s.academy_id
          SET s.auto_inactivate_exempt_due = s.next_payment_date
        WHERE ${where} AND s.academy_id = ? AND s.status = 'Active'
          AND a.auto_inactivate_overdue_days > 0
          AND s.next_payment_date IS NOT NULL
          AND DATE_ADD(s.next_payment_date, INTERVAL a.auto_inactivate_overdue_days DAY) < ?`,
      [value, academyId, getTodayBrasilia()]
    );
  } catch (err) {
    console.error('[auto-inactivate] Falha ao gravar isenção de reativação:', err);
  }
}

export type AutoReactivation = 'reactivated' | 'still_overdue' | 'plan_limit' | null;

/**
 * Chamar depois de gravar um novo next_payment_date (registro de pagamento). Se o aluno está
 * Inativo porque a rotina o inativou, e o novo vencimento já não passa do prazo, volta a Ativo.
 * Se ainda passa (pagou uma mensalidade de várias atrasadas), continua Inativo e devolve
 * 'still_overdue' para a tela avisar — reativar aqui só faria a rotina inativá-lo de novo.
 */
export async function tryAutoReactivate(studentId: string, academyId: string): Promise<{ result: AutoReactivation; days: number }> {
  const [rows] = await pool.execute<any[]>(
    `SELECT s.status, s.auto_inactivated_at, s.next_payment_date, s.tuition_control,
            a.auto_inactivate_overdue_days AS days, a.turnstile_secullum, p.price AS plan_price
       FROM students s
       JOIN academies a ON a.id = s.academy_id
       LEFT JOIN academy_plans p ON p.id = s.plan_id
      WHERE s.id = ? AND s.academy_id = ?`,
    [studentId, academyId]
  );
  const s = rows[0];
  if (!s || s.status !== 'Inactive' || !s.auto_inactivated_at) return { result: null, days: 0 };

  const days = Number(s.days ?? 0);
  const price = s.plan_price != null ? parseFloat(s.plan_price) : 0;
  const isentoSecullum = !!s.turnstile_secullum && s.tuition_control === 'secullum';
  let aindaVencido = false;
  if (days > 0 && price > 0 && s.next_payment_date && !isentoSecullum) {
    const [r] = await pool.query<any[]>('SELECT DATE_ADD(?, INTERVAL ? DAY) < ? AS vencido',
      [String(s.next_payment_date).slice(0, 10), days, getTodayBrasilia()]);
    aindaVencido = !!Number(r[0]?.vencido);
  }
  if (aindaVencido) return { result: 'still_overdue', days };
  // Voltar a Ativo ocupa uma vaga do plano do sistema; sem vaga, continua Inativo e a tela avisa.
  if (await studentLimitError(academyId)) return { result: 'plan_limit', days };

  const [u] = await pool.execute<any>(
    `UPDATE students SET status = 'Active', auto_inactivated_at = NULL
      WHERE id = ? AND status = 'Inactive' AND auto_inactivated_at IS NOT NULL`,
    [studentId]
  );
  return { result: u.affectedRows ? 'reactivated' : null, days };
}

export function startAutoInactivation(): void {
  setTimeout(() => {
    void runAutoInactivation();
    setInterval(() => { void runAutoInactivation(); }, INTERVALO_MS);
  }, ATRASO_BOOT_MS);
}
