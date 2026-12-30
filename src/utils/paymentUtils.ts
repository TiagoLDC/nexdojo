/** Periodicidades de pagamento do plano (academy_plans.billing_cycle_months). */
export const BILLING_CYCLES: { months: number; label: string; per: string }[] = [
  { months: 1, label: 'Mensal', per: 'mês' },
  { months: 2, label: 'Bimestral', per: 'bimestre' },
  { months: 3, label: 'Trimestral', per: 'trimestre' },
  { months: 6, label: 'Semestral', per: 'semestre' },
  { months: 12, label: 'Anual', per: 'ano' },
];

export function billingCycleOf(months?: number | null) {
  return BILLING_CYCLES.find(c => c.months === Number(months ?? 1)) ?? BILLING_CYCLES[0];
}

/**
 * Avança a data de vencimento para o próximo mês.
 * O registro do pagamento é feito na API (POST /students/:id/payments), que avança pela
 * periodicidade do plano com a mesma regra (api/src/utils/date.ts → addMonthsKeepingDay).
 * Regra de fim de mês: se o dia atual é o último dia do mês,
 * o próximo vencimento será sempre o último dia do próximo mês.
 * Exemplos: 28/02 → 31/03 → 30/04 → 31/05
 */
export function advancePaymentDate(dateStr: string): string {
  const [year, month, day] = dateStr.split('-').map(Number);

  const daysInCurrentMonth = new Date(year, month, 0).getDate();
  const isLastDayOfMonth = day === daysInCurrentMonth;

  const nextMonth = month === 12 ? 1 : month + 1;
  const nextYear = month === 12 ? year + 1 : year;

  const daysInNextMonth = new Date(nextYear, nextMonth, 0).getDate();

  const nextDay = isLastDayOfMonth ? daysInNextMonth : Math.min(day, daysInNextMonth);

  return `${nextYear}-${String(nextMonth).padStart(2, '0')}-${String(nextDay).padStart(2, '0')}`;
}
