// Módulos que o plano do sistema libera (mesma lista de api/src/utils/systemPlan.ts FEATURES).
// Fica aqui, e não vindo da API, porque o interceptor do api.ts converteria as chaves do objeto
// (kimono_loans → kimonoLoans) e elas deixariam de bater com os valores do array features.
export const PLAN_FEATURES: { key: string; label: string }[] = [
  { key: 'announcements', label: 'Mural de avisos' },
  { key: 'chat', label: 'Chat' },
  { key: 'inventory', label: 'Estoque e loja' },
  { key: 'kimono_loans', label: 'Empréstimo de quimonos' },
  { key: 'auto_inactivation', label: 'Inativação automática por mensalidade' },
  { key: 'audit_log', label: 'Logs do sistema' },
  { key: 'turnstile', label: 'Catraca (inclui Secullum Academia)' },
];

export const featureLabel = (key: string) => PLAN_FEATURES.find(f => f.key === key)?.label ?? key;

/** O que todo plano tem, independente dos módulos (para mostrar nos cards). */
export const BASE_FEATURES = [
  'Alunos, presença e graduação',
  'Planos de aula e mensalidades',
  'Calendário e justificativas de falta',
  'Relatórios',
];

export const planHasFeature = (plan: { features: string[] } | null | undefined, key: string) =>
  !plan || plan.features.includes(key);
