/**
 * O PUT /students devolve autoReactivation quando o novo vencimento (pagamento registrado) mexeu
 * num aluno que a inativação automática por mensalidade vencida tinha inativado
 * (api/src/utils/autoInactivate.ts). Texto para anexar ao aviso de "pagamento registrado", para
 * quem registrou saber que o aluno voltou a Ativo — ou que continua Inativo.
 */
export function autoReactivationNote(updated: unknown): string {
  const r = (updated as { autoReactivation?: string | null } | null)?.autoReactivation;
  if (r === 'reactivated') return ' O aluno estava inativo por mensalidade vencida e foi REATIVADO automaticamente.';
  if (r === 'still_overdue') return ' Atenção: o aluno continua INATIVO, porque a mensalidade ainda está vencida além do prazo da inativação automática.';
  if (r === 'plan_limit') return ' Atenção: o aluno continua INATIVO, porque a academia atingiu o limite de alunos ativos do plano do NexDojo.';
  return '';
}
