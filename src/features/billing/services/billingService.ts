import { api } from '@/lib/api';

// Assinatura do NexDojo paga pela academia (api/src/routes/billing.ts).

export interface NexdojoSubscription {
  cpfCnpj: string;
  billingName: string;
  billingEmail: string;
  value: number;
  cycle: string;
  billingType: string;
  /** recurring = cartão cobrado sozinho a cada ciclo; single = o admin paga cada período (cartão ou Pix). */
  paymentMode: PaymentMode;
  /** Último problema do pagamento recorrente (cartão recusado, estorno...), até um pagamento ser confirmado. */
  problem: string | null;
  description: string | null;
  status: 'Active' | 'Canceled';
  createdAt: string;
  canceledAt: string | null;
}

export type PaymentMode = 'recurring' | 'single';

/** Aviso de vencimento/problema da assinatura e se a academia está bloqueada (utils/license.ts). */
export interface LicenseNotice {
  blocked: boolean;
  level: 'none' | 'info' | 'warning' | 'danger';
  title?: string | null;
  message?: string | null;
  expiration?: string | null;
  daysLeft?: number | null;
  paymentMode?: PaymentMode | null;
  invoiceUrl?: string | null;
}

export interface NexdojoInvoice {
  id: string;
  value: number;
  dueDate: string;
  billingType: string | null;
  status: string;
  invoiceUrl: string | null;
  paymentDate: string | null;
  licenseUntil: string | null;
}

export interface SystemPlan {
  id: string;
  code: string;
  name: string;
  description: string | null;
  priceMonthly: number;
  priceYearly: number | null;
  /** null = ilimitado */
  maxStudents: number | null;
  maxTeamUsers: number | null;
  features: string[];
  isTrial: boolean;
  trialDays: number;
  isPublic: boolean;
  /** Valor combinado por academia (ex.: VIP): o preço é digitado ao atribuir. */
  customPrice: boolean;
  active: boolean;
  sortOrder: number;
  academiesCount?: number;
}

export type SaveSystemPlanDTO = Omit<SystemPlan, 'id' | 'code' | 'academiesCount'>;

export interface CurrentSystemPlan {
  id: string | null;
  name: string | null;
  features: string[];
  maxStudents: number | null;
  maxTeamUsers: number | null;
  isTrial: boolean;
  isPublic: boolean;
  priceMonthly: number | null;
  activeStudents: number;
  teamUsers: number;
}

export interface ChangePlanDTO {
  academyId: string;
  planId: string;
  cycle: 'MONTHLY' | 'YEARLY';
  withoutBilling?: boolean;
  /** Plano com valor por academia: o valor do ciclo escolhido. */
  customValue?: number;
  /** Só superusuário: primeiro vencimento de assinatura nova. */
  nextDueDate?: string;
  cpfCnpj?: string;
  billingName?: string;
  billingEmail?: string;
  billingType?: string;
  paymentMode?: PaymentMode;
}

export interface BillingOverview {
  configured: boolean;
  environment: 'sandbox' | 'production';
  academy: { name: string; email: string; planStatus: string | null; planExpirationDate: string | null };
  plan: CurrentSystemPlan;
  plans: SystemPlan[];
  subscription: NexdojoSubscription | null;
  notice: LicenseNotice;
  invoices: NexdojoInvoice[];
  cycles: { value: string; label: string }[];
}

export interface SaveSubscriptionDTO {
  academyId: string;
  cpfCnpj: string;
  billingName: string;
  billingEmail: string;
  value: number;
  cycle: string;
  billingType: string;
  description?: string;
  nextDueDate?: string;
}

export const billingService = {
  get: (academyId: string) =>
    api.get<BillingOverview>('/billing', { params: { academyId } }).then(r => r.data),

  save: (data: SaveSubscriptionDTO) =>
    api.put<{ ok: true }>('/billing', data, { timeout: 45000 }).then(r => r.data),

  cancel: (academyId: string, reason?: string) =>
    api.delete<{ ok: true }>('/billing', { params: { academyId, reason: reason || undefined }, timeout: 30000 }).then(r => r.data),

  changePlan: (data: ChangePlanDTO) =>
    api.post<{ ok: true; plan: CurrentSystemPlan }>('/billing/change-plan', data, { timeout: 45000 }).then(r => r.data),

  /** Pagamento avulso: gera (ou reaproveita) a cobrança do período e devolve a página do Asaas. */
  pay: (academyId: string, billingType: 'PIX' | 'CREDIT_CARD') =>
    api.post<{ ok: true; invoiceUrl: string | null }>('/billing/pay', { academyId, billingType }, { timeout: 45000 }).then(r => r.data),

  setPaymentMode: (academyId: string, paymentMode: PaymentMode, billingType?: 'PIX' | 'CREDIT_CARD') =>
    api.post<{ ok: true }>('/billing/payment-mode', { academyId, paymentMode, billingType }, { timeout: 45000 }).then(r => r.data),

  notice: () => api.get<LicenseNotice>('/billing/notice').then(r => r.data),

  sync: (academyId: string) =>
    api.post<{ ok: true }>('/billing/sync', { academyId }, { timeout: 45000 }).then(r => r.data),
};

export const systemPlanService = {
  list: () => api.get<{ data: SystemPlan[] }>('/system-plans').then(r => r.data.data),
  create: (data: SaveSystemPlanDTO) => api.post<{ id: string }>('/system-plans', data).then(r => r.data),
  update: (id: string, data: SaveSystemPlanDTO) => api.put<{ ok: true }>(`/system-plans/${id}`, data).then(r => r.data),
};
