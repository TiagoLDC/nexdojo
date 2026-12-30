/**
 * Avança uma data 'YYYY-MM-DD' em `months` meses, com a mesma regra de fim de mês do frontend
 * (src/utils/paymentUtils.ts): se o dia é o último do mês, cai no último dia do mês de destino;
 * senão, fica no mesmo dia, limitado ao tamanho do mês. Ex.: 31/01 +1 → 28/02; 28/02 +1 → 31/03.
 */
export const addMonthsKeepingDay = (dateStr: string, months: number): string => {
  const [year, month, day] = dateStr.slice(0, 10).split('-').map(Number);
  const isLastDayOfMonth = day === new Date(year, month, 0).getDate();
  const total = (month - 1) + months;
  const nextYear = year + Math.floor(total / 12);
  const nextMonth = (total % 12) + 1;
  const daysInNextMonth = new Date(nextYear, nextMonth, 0).getDate();
  const nextDay = isLastDayOfMonth ? daysInNextMonth : Math.min(day, daysInNextMonth);
  return `${nextYear}-${String(nextMonth).padStart(2, '0')}-${String(nextDay).padStart(2, '0')}`;
};

export const getTodayBrasilia = (): string => {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date());
  const get = (t: string) => parts.find(p => p.type === t)!.value;
  return `${get('year')}-${get('month')}-${get('day')}`;
};
