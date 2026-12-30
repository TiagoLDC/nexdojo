/**
 * Cliente da API do Asaas (conta do NexDojo, sem subconta).
 *
 * Variáveis de ambiente (api/.env, nunca no git):
 * - ASAAS_API_KEY: chave da conta. Sem ela a cobrança fica desligada e as rotas respondem 503.
 * - ASAAS_BASE_URL: default é o sandbox. Produção exige informar https://api.asaas.com/v3 de propósito.
 * - ASAAS_WEBHOOK_TOKEN: o "token de autenticação" cadastrado no webhook do painel do Asaas.
 *
 * A chave nunca vai para log, resposta ou audit_log.
 */

const SANDBOX_URL = 'https://api-sandbox.asaas.com/v3';

export const asaasBaseUrl = (): string => (process.env.ASAAS_BASE_URL || SANDBOX_URL).replace(/\/+$/, '');
export const asaasConfigured = (): boolean => !!process.env.ASAAS_API_KEY;
/** IDs de cliente, assinatura e cobrança de um ambiente não existem no outro: toda linha guarda o seu. */
export const asaasEnv = (): 'sandbox' | 'production' => (asaasBaseUrl().includes('sandbox') ? 'sandbox' : 'production');

export class AsaasError extends Error {
  constructor(message: string, public status: number) {
    super(message);
  }
}

export async function asaasRequest<T = any>(method: 'GET' | 'POST' | 'DELETE', path: string, body?: unknown): Promise<T> {
  const key = process.env.ASAAS_API_KEY;
  if (!key) throw new AsaasError('Cobrança pelo Asaas não configurada neste ambiente', 503);

  let res: globalThis.Response;
  try {
    res = await fetch(asaasBaseUrl() + path, {
      method,
      headers: { 'Content-Type': 'application/json', access_token: key, 'User-Agent': 'NexDojo' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(20000),
    });
  } catch (err: any) {
    throw new AsaasError(`Sem resposta do Asaas (${err?.name === 'TimeoutError' ? 'tempo esgotado' : 'falha de rede'})`, 502);
  }

  const text = await res.text();
  let data: any = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* resposta não-JSON */ }

  if (!res.ok) {
    const detail = Array.isArray(data?.errors) ? data.errors.map((e: any) => e.description).filter(Boolean).join('; ') : '';
    throw new AsaasError(detail || `O Asaas respondeu ${res.status}`, res.status === 401 ? 502 : res.status);
  }
  return data as T;
}

// Ciclos da assinatura do NexDojo. WEEKLY só no sandbox: serve para ver a 2ª cobrança automática
// do cartão em 7 dias, já que o sandbox não adianta o relógio.
export const CYCLES: Record<string, { label: string; months: number; days?: number; sandboxOnly?: boolean }> = {
  WEEKLY:       { label: 'Semanal (só teste)', months: 0, days: 7, sandboxOnly: true },
  MONTHLY:      { label: 'Mensal', months: 1 },
  BIMONTHLY:    { label: 'Bimestral', months: 2 },
  QUARTERLY:    { label: 'Trimestral', months: 3 },
  SEMIANNUALLY: { label: 'Semestral', months: 6 },
  YEARLY:       { label: 'Anual', months: 12 },
};

export const BILLING_TYPES = ['CREDIT_CARD', 'UNDEFINED', 'PIX', 'BOLETO'];

/** Situações em que o dinheiro entrou (cartão aprovado conta como CONFIRMED antes de cair). */
export const PAID_STATUSES = ['CONFIRMED', 'RECEIVED', 'RECEIVED_IN_CASH'];

export function onlyDigits(v: unknown): string {
  return String(v ?? '').replace(/\D/g, '');
}

export function isValidCpfCnpj(raw: unknown): boolean {
  const d = onlyDigits(raw);
  if (d.length === 11) {
    if (/^(\d)\1+$/.test(d)) return false;
    const calc = (len: number) => {
      let sum = 0;
      for (let i = 0; i < len; i++) sum += Number(d[i]) * (len + 1 - i);
      const r = (sum * 10) % 11;
      return r === 10 ? 0 : r;
    };
    return calc(9) === Number(d[9]) && calc(10) === Number(d[10]);
  }
  if (d.length === 14) {
    if (/^(\d)\1+$/.test(d)) return false;
    const calc = (len: number) => {
      const weights = len === 12 ? [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] : [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
      const sum = weights.reduce((acc, w, i) => acc + Number(d[i]) * w, 0);
      const r = sum % 11;
      return r < 2 ? 0 : 11 - r;
    };
    return calc(12) === Number(d[12]) && calc(13) === Number(d[13]);
  }
  return false;
}
