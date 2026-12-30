import { api } from '@/lib/api';

// Assinatura do NexDojo paga pela academia (api/src/routes/billing.ts).

export interface NexdojoSubscription {
  cpfCnpj: string;
  billingName: string;
  billingEmail: string;
  value: number;
  cycle: string;
  billingType: string;
  description: string | null;
  status: 'Active' | 'Canceled';
  createdAt: string;
  canceledAt: string | null;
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

export interface BillingOverview {
  configured: boolean;
  environment: 'sandbox' | 'production';
  academy: { name: string; email: string; planStatus: string | null; planExpirationDate: string | null };
  subscription: NexdojoSubscription | null;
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

  cancel: (academyId: string) =>
    api.delete<{ ok: true }>('/billing', { params: { academyId }, timeout: 30000 }).then(r => r.data),

  sync: (academyId: string) =>
    api.post<{ ok: true }>('/billing/sync', { academyId }, { timeout: 45000 }).then(r => r.data),
};
