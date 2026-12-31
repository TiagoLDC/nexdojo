import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { CreditCard, ExternalLink, Loader2, RefreshCw, Pencil, X, Save, Ban, QrCode, AlertTriangle, Repeat } from 'lucide-react';
import { ConfirmDialog, DateSelectInput } from '@/components/ui';
import { formatDateBR } from '@/utils/date';
import { billingService, BillingOverview, NexdojoInvoice, PaymentMode } from './services/billingService';
import { PaymentModeChoice } from './PaymentModeChoice';
import { LicenseNoticeCard } from './LicenseNoticeCard';
import { SystemPlanPicker } from './SystemPlanPicker';

// "Minha assinatura" em Configurações: a mensalidade do sistema que a academia paga ao NexDojo.
// O admin vê a situação e paga pela página do Asaas (cartão, Pix ou boleto digitados lá, nunca aqui);
// o superusuário também cria, altera e cancela a assinatura da academia selecionada.

const STATUS: Record<string, { label: string; tone: 'ok' | 'warn' | 'bad' | 'muted' }> = {
  PENDING: { label: 'Em aberto', tone: 'warn' },
  AWAITING_RISK_ANALYSIS: { label: 'Em análise', tone: 'warn' },
  OVERDUE: { label: 'Vencida', tone: 'bad' },
  CONFIRMED: { label: 'Paga', tone: 'ok' },
  RECEIVED: { label: 'Paga', tone: 'ok' },
  RECEIVED_IN_CASH: { label: 'Paga (fora do Asaas)', tone: 'ok' },
  REFUND_REQUESTED: { label: 'Estorno solicitado', tone: 'bad' },
  REFUNDED: { label: 'Estornada', tone: 'bad' },
  CHARGEBACK_REQUESTED: { label: 'Contestada no cartão', tone: 'bad' },
  CHARGEBACK_DISPUTE: { label: 'Contestação em disputa', tone: 'bad' },
  AWAITING_CHARGEBACK_REVERSAL: { label: 'Aguardando reversão', tone: 'bad' },
};
const TONE = {
  ok: 'bg-emerald-50 text-emerald-600 dark:bg-emerald-950/30 dark:text-emerald-400',
  warn: 'bg-amber-50 text-amber-600 dark:bg-amber-950/30 dark:text-amber-400',
  bad: 'bg-red-50 text-red-600 dark:bg-red-950/30 dark:text-red-400',
  muted: 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400',
};
const BILLING_TYPES: { value: string; label: string }[] = [
  { value: 'CREDIT_CARD', label: 'Cartão de crédito (cobrança automática)' },
  { value: 'UNDEFINED', label: 'A academia escolhe a cada fatura (Pix, boleto ou cartão)' },
  { value: 'PIX', label: 'Pix' },
  { value: 'BOLETO', label: 'Boleto' },
];
const LICENSE: Record<string, string> = {
  Active: 'Ativa', Trial: 'Teste', Expired: 'Vencida', Suspended: 'Suspensa', Canceled: 'Cancelada',
};

const todayISO = () => new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);
const brl = (v: number) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const errMsg = (e: any, fallback: string) => e?.response?.data?.error || fallback;

const maskCpfCnpj = (raw: string) => {
  const d = raw.replace(/\D/g, '').slice(0, 14);
  if (d.length <= 11) return d.replace(/(\d{3})(\d)/, '$1.$2').replace(/(\d{3})(\d)/, '$1.$2').replace(/(\d{3})(\d{1,2})$/, '$1-$2');
  return d.replace(/^(\d{2})(\d)/, '$1.$2').replace(/^(\d{2})\.(\d{3})(\d)/, '$1.$2.$3').replace(/\.(\d{3})(\d)/, '.$1/$2').replace(/(\d{4})(\d)/, '$1-$2');
};

interface Props {
  academyId: string;
  isSuperuser: boolean;
  /** Plano trocado: quem usa recarrega a academia (o menu esconde os módulos pelo plano). */
  onPlanChanged?: () => void;
}

interface FormState {
  cpfCnpj: string; billingName: string; billingEmail: string; value: string;
  cycle: string; billingType: string; description: string; nextDueDate: string;
}

export const NexdojoSubscriptionSection: React.FC<Props> = ({ academyId, isSuperuser, onPlanChanged }) => {
  const [data, setData] = useState<BillingOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [form, setForm] = useState<FormState | null>(null);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  const [canceling, setCanceling] = useState(false);
  const [paying, setPaying] = useState<'PIX' | 'CREDIT_CARD' | null>(null);
  const [modeForm, setModeForm] = useState<PaymentMode | null>(null);
  const [modeSaving, setModeSaving] = useState(false);
  const [modeError, setModeError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setLoadError(null);
      setData(await billingService.get(academyId));
    } catch (e) {
      setLoadError(errMsg(e, 'Não foi possível carregar a assinatura.'));
    } finally {
      setLoading(false);
    }
  }, [academyId]);

  useEffect(() => { setLoading(true); void load(); }, [load]);

  // Vindo do botão "Alterar plano" do Dashboard (/settings#assinatura): rola até esta seção quando carrega.
  useEffect(() => {
    if (loading || window.location.hash !== '#assinatura') return;
    document.getElementById('assinatura')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [loading]);

  const sub = data?.subscription ?? null;
  const openInvoice: NexdojoInvoice | undefined = useMemo(
    () => [...(data?.invoices ?? [])]
      .filter(i => i.status === 'PENDING' || i.status === 'OVERDUE' || i.status === 'AWAITING_RISK_ANALYSIS')
      .sort((a, b) => a.dueDate.localeCompare(b.dueDate))[0],
    [data?.invoices]
  );
  const cycleLabel = (c?: string) => data?.cycles.find(x => x.value === c)?.label ?? c ?? '';

  // Admin: sem a seção se nem carregou (ex.: API antiga); com ela, vê o plano e o uso mesmo sem assinatura.
  if (!isSuperuser && loadError) return null;

  const sync = async () => {
    setSyncing(true); setMessage(null);
    try {
      await billingService.sync(academyId);
      await load();
      onPlanChanged?.();
      setMessage('Situação atualizada com o Asaas.');
    } catch (e) {
      setMessage(errMsg(e, 'Não foi possível consultar o Asaas agora.'));
    } finally {
      setSyncing(false);
    }
  };

  const openForm = () => {
    setFormError(null);
    setForm({
      cpfCnpj: sub ? maskCpfCnpj(sub.cpfCnpj) : '',
      billingName: sub?.billingName ?? data?.academy.name ?? '',
      billingEmail: sub?.billingEmail ?? data?.academy.email ?? '',
      value: sub ? String(sub.value).replace('.', ',') : '',
      cycle: sub?.cycle ?? 'MONTHLY',
      billingType: sub?.billingType ?? 'CREDIT_CARD',
      description: sub?.description ?? 'Assinatura NexDojo',
      nextDueDate: '',
    });
  };

  const creating = !sub || sub.status === 'Canceled';

  const save = async () => {
    if (!form) return;
    const value = Number(form.value.replace(/\./g, '').replace(',', '.'));
    if (creating && !form.nextDueDate) { setFormError('Informe o primeiro vencimento.'); return; }
    setSaving(true); setFormError(null);
    try {
      await billingService.save({
        academyId,
        cpfCnpj: form.cpfCnpj,
        billingName: form.billingName,
        billingEmail: form.billingEmail,
        value,
        cycle: form.cycle,
        billingType: form.billingType,
        description: form.description,
        nextDueDate: form.nextDueDate || undefined,
      });
      setForm(null);
      await load();
      setMessage(creating ? 'Assinatura criada no Asaas.' : 'Assinatura alterada no Asaas.');
    } catch (e) {
      setFormError(errMsg(e, 'Não foi possível salvar a assinatura.'));
    } finally {
      setSaving(false);
    }
  };

  // Pagamento avulso: a página do Asaas abre numa aba nova. A aba é aberta antes do await, senão o
  // navegador a trata como pop-up e bloqueia.
  const pay = async (billingType: 'PIX' | 'CREDIT_CARD') => {
    const w = window.open('', '_blank');
    setPaying(billingType); setMessage(null);
    try {
      const r = await billingService.pay(academyId, billingType);
      await load();
      if (r.invoiceUrl && w) { w.location.href = r.invoiceUrl; }
      else if (r.invoiceUrl) { window.location.href = r.invoiceUrl; }
      else { w?.close(); }
      setMessage('Cobrança aberta numa aba nova. Depois de pagar, clique em "Já paguei, atualizar".');
    } catch (e) {
      w?.close();
      setMessage(errMsg(e, 'Não foi possível gerar a cobrança.'));
    } finally {
      setPaying(null);
    }
  };

  const saveMode = async () => {
    if (!modeForm) return;
    setModeSaving(true); setModeError(null);
    try {
      await billingService.setPaymentMode(academyId, modeForm);
      setModeForm(null);
      await load();
      setMessage(modeForm === 'recurring'
        ? 'Pronto: pague a fatura com o cartão uma vez e as próximas são cobradas sozinhas.'
        : 'Pronto: a renovação automática foi desligada. Pague cada período com cartão ou Pix nesta tela.');
    } catch (e) {
      setModeError(errMsg(e, 'Não foi possível trocar a forma de pagamento.'));
    } finally {
      setModeSaving(false);
    }
  };

  const cancel = async () => {
    setCanceling(true);
    try {
      await billingService.cancel(academyId, cancelReason.trim());
      setConfirmCancel(false);
      await load();
      setMessage('Assinatura cancelada no Asaas. O acesso continua até o fim do período já pago.');
    } catch (e) {
      setConfirmCancel(false);
      setMessage(errMsg(e, 'Não foi possível cancelar a assinatura.'));
    } finally {
      setCanceling(false);
    }
  };

  const year = new Date().getFullYear();
  const inputCls = 'w-full px-4 py-3 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-sm text-slate-800 dark:text-white outline-none focus:ring-2 focus:ring-indigo-500';
  const labelCls = 'block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1.5';

  return (
    <section id="assinatura" className="space-y-4 scroll-mt-24">
      <h2 className="text-xs font-bold text-slate-400 dark:text-slate-500 uppercase tracking-widest px-4">Assinatura NexDojo</h2>
      <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-100 dark:border-slate-800 shadow-sm p-5 md:p-6 space-y-5 transition-colors">
        {loading ? (
          <div className="flex justify-center py-6"><Loader2 className="animate-spin text-indigo-500" /></div>
        ) : loadError ? (
          <p className="text-sm text-red-500">{loadError}</p>
        ) : data && (
          <>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Licença</p>
                <p className="text-lg font-black text-slate-800 dark:text-white">
                  {LICENSE[data.academy.planStatus ?? ''] ?? data.academy.planStatus ?? '—'}
                  {data.academy.planExpirationDate && (
                    <span className="text-sm font-bold text-slate-500"> até {formatDateBR(data.academy.planExpirationDate)}</span>
                  )}
                </p>
              </div>
              {isSuperuser && data.environment === 'sandbox' && (
                <span className="px-3 py-1 rounded-full text-[9px] font-black uppercase tracking-widest bg-amber-100 text-amber-700">Asaas sandbox (teste)</span>
              )}
            </div>

            <LicenseNoticeCard notice={data.notice} />

            <SystemPlanPicker
              data={data}
              academyId={academyId}
              isSuperuser={isSuperuser}
              onChanged={(m) => { void load(); setMessage(m); onPlanChanged?.(); }}
            />

            {isSuperuser && !data.configured && (
              <p className="text-xs text-amber-600 bg-amber-50 dark:bg-amber-950/20 rounded-xl p-3">
                A chave do Asaas não está configurada neste ambiente (ASAAS_API_KEY no api/.env).
              </p>
            )}

            {sub ? (
              <div className="rounded-2xl bg-slate-50 dark:bg-slate-800/50 p-4 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-base font-black text-slate-800 dark:text-white">{brl(sub.value)}</span>
                  <span className="text-xs font-bold text-slate-500">/ {cycleLabel(sub.cycle).toLowerCase()}</span>
                  {sub.status === 'Canceled' && (
                    <span className={`px-2 py-0.5 rounded-full text-[9px] font-black uppercase ${TONE.muted}`}>Cancelada</span>
                  )}
                </div>
                <p className="text-xs text-slate-500">
                  {sub.paymentMode === 'single'
                    ? 'Pagamento a cada período, com cartão ou Pix (sem renovação automática)'
                    : sub.billingType === 'CREDIT_CARD'
                      ? 'Recorrente no cartão: renova sozinho a cada período'
                      : BILLING_TYPES.find(b => b.value === sub.billingType)?.label ?? sub.billingType}
                </p>
                {isSuperuser && <p className="text-[11px] text-slate-400">{sub.billingName} · {maskCpfCnpj(sub.cpfCnpj)} · {sub.billingEmail}</p>}
                {sub.status === 'Active' && sub.paymentMode !== 'single' && sub.problem && (
                  <p className="text-xs font-bold text-red-600 flex items-center gap-1.5 pt-1"><AlertTriangle size={14} />{sub.problem}</p>
                )}
                {sub.status === 'Active' && data.configured && (
                  <button
                    onClick={() => { setModeError(null); setModeForm(sub.paymentMode === 'single' ? 'recurring' : 'single'); }}
                    className="mt-2 inline-flex items-center gap-1.5 text-[10px] font-black uppercase tracking-widest text-indigo-600 hover:text-indigo-700"
                  >
                    <Repeat size={12} /> Mudar forma de pagamento
                  </button>
                )}
              </div>
            ) : isSuperuser ? (
              <p className="text-sm text-slate-500">Esta academia ainda não tem assinatura no Asaas.</p>
            ) : null}

            {sub?.status === 'Active' && sub.paymentMode === 'single' && data.configured && (() => {
              const exp = data.academy.planExpirationDate ? String(data.academy.planExpirationDate).slice(0, 10) : '';
              const due = exp >= todayISO() ? exp : todayISO();
              const late = !!exp && exp < todayISO();
              return (
                <div className={`rounded-2xl p-4 space-y-3 ${late ? 'bg-red-50 dark:bg-red-950/20' : 'bg-indigo-50 dark:bg-indigo-950/20'}`}>
                  <div>
                    <p className={`text-sm font-black ${late ? 'text-red-600' : 'text-indigo-700 dark:text-indigo-300'}`}>
                      Próximo pagamento: {brl(sub.value)} {late ? `(venceu em ${formatDateBR(exp)})` : `até ${formatDateBR(due)}`}
                    </p>
                    <p className="text-[11px] text-slate-500 mt-0.5">
                      Pago, a licença vai até {late ? 'um período a partir de hoje' : `um período depois de ${formatDateBR(due)}`}. Dá para pagar antes do vencimento sem perder dias.
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button onClick={() => pay('PIX')} disabled={!!paying}
                      className="inline-flex items-center gap-2 px-5 py-3 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-[10px] font-black uppercase tracking-widest disabled:opacity-50">
                      {paying === 'PIX' ? <Loader2 size={14} className="animate-spin" /> : <QrCode size={14} />} Pagar com Pix
                    </button>
                    <button onClick={() => pay('CREDIT_CARD')} disabled={!!paying}
                      className="inline-flex items-center gap-2 px-5 py-3 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-[10px] font-black uppercase tracking-widest disabled:opacity-50">
                      {paying === 'CREDIT_CARD' ? <Loader2 size={14} className="animate-spin" /> : <CreditCard size={14} />} Pagar com cartão
                    </button>
                  </div>
                </div>
              );
            })()}

            {openInvoice && sub?.status === 'Active' && sub.paymentMode !== 'single' && (
              <div className={`rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3 ${openInvoice.status === 'OVERDUE' ? 'bg-red-50 dark:bg-red-950/20' : 'bg-indigo-50 dark:bg-indigo-950/20'}`}>
                <div>
                  <p className={`text-sm font-black ${openInvoice.status === 'OVERDUE' ? 'text-red-600' : 'text-indigo-700 dark:text-indigo-300'}`}>
                    Fatura de {brl(openInvoice.value)} {openInvoice.status === 'OVERDUE' ? 'venceu' : 'vence'} em {formatDateBR(openInvoice.dueDate)}
                  </p>
                  {sub.billingType === 'CREDIT_CARD' && (
                    <p className="text-[11px] text-slate-500 mt-0.5">
                      {sub.problem || openInvoice.status === 'OVERDUE'
                        ? 'Abra a fatura e pague com outro cartão: ele passa a ser o cartão das próximas cobranças.'
                        : 'Pague com cartão uma vez: as próximas faturas serão cobradas automaticamente nele.'}
                    </p>
                  )}
                </div>
                {openInvoice.invoiceUrl && (
                  <a
                    href={openInvoice.invoiceUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-2 px-5 py-3 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-[10px] font-black uppercase tracking-widest transition-colors"
                  >
                    <CreditCard size={14} /> Pagar <ExternalLink size={12} />
                  </a>
                )}
              </div>
            )}

            {data.invoices.length > 0 && (
              <div>
                <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest mb-2">Faturas</p>
                <ul className="divide-y divide-slate-100 dark:divide-slate-800">
                  {data.invoices.map(inv => {
                    const st = STATUS[inv.status] ?? { label: inv.status, tone: 'muted' as const };
                    return (
                      <li key={inv.id} className="flex items-center justify-between gap-3 py-2 text-sm">
                        <span className="text-slate-600 dark:text-slate-300">{formatDateBR(inv.dueDate)}</span>
                        <span className="font-bold text-slate-800 dark:text-white">{brl(inv.value)}</span>
                        <span className={`px-2 py-0.5 rounded-full text-[9px] font-black uppercase ${TONE[st.tone]}`}>{st.label}</span>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}

            {message && <p className="text-xs font-bold text-slate-500">{message}</p>}

            <div className="flex flex-wrap gap-2">
              {sub && data.configured && (
                <button
                  onClick={sync}
                  disabled={syncing}
                  className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-[10px] font-black uppercase tracking-widest text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
                >
                  {syncing ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />} Já paguei, atualizar
                </button>
              )}
              {isSuperuser && data.configured && (
                <button
                  onClick={openForm}
                  className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-slate-900 dark:bg-white text-white dark:text-slate-900 text-[10px] font-black uppercase tracking-widest"
                >
                  <Pencil size={14} /> {creating ? 'Criar assinatura' : 'Alterar assinatura'}
                </button>
              )}
              {data.configured && sub?.status === 'Active' && (
                <button
                  onClick={() => { setCancelReason(''); setConfirmCancel(true); }}
                  className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-red-600 hover:bg-red-50 dark:hover:bg-red-950/20 text-[10px] font-black uppercase tracking-widest"
                >
                  <Ban size={14} /> Cancelar assinatura
                </button>
              )}
            </div>

            <p className="text-[10px] text-slate-400">Pagamentos processados pelo Asaas.</p>
          </>
        )}
      </div>

      {form && (
        <div className="fixed inset-0 bg-slate-950/60 backdrop-blur-md z-[250] flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 w-full max-w-lg rounded-[32px] p-6 md:p-8 shadow-2xl border border-slate-100 dark:border-slate-800 max-h-[95vh] overflow-y-auto custom-scrollbar space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-black uppercase italic text-slate-800 dark:text-white">{creating ? 'Criar assinatura' : 'Alterar assinatura'}</h3>
              <button onClick={() => setForm(null)} className="p-2 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-400"><X size={20} /></button>
            </div>

            <div>
              <label className={labelCls}>CPF ou CNPJ de cobrança *</label>
              <input className={inputCls} value={form.cpfCnpj} inputMode="numeric"
                onChange={e => setForm({ ...form, cpfCnpj: maskCpfCnpj(e.target.value) })} />
            </div>
            <div>
              <label className={labelCls}>Nome ou razão social *</label>
              <input className={inputCls} value={form.billingName} onChange={e => setForm({ ...form, billingName: e.target.value })} />
            </div>
            <div>
              <label className={labelCls}>E-mail de cobrança *</label>
              <input className={inputCls} type="email" value={form.billingEmail} onChange={e => setForm({ ...form, billingEmail: e.target.value })} />
              <p className="text-[10px] text-slate-400 mt-1">O Asaas envia as faturas para este e-mail.</p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className={labelCls}>Valor por cobrança (R$) *</label>
                <input className={inputCls} inputMode="decimal" value={form.value} placeholder="0,00"
                  onChange={e => setForm({ ...form, value: e.target.value.replace(/[^\d.,]/g, '') })} />
              </div>
              <div>
                <label className={labelCls}>Periodicidade *</label>
                <select className={inputCls} value={form.cycle} onChange={e => setForm({ ...form, cycle: e.target.value })}>
                  {data?.cycles.map(c => <option key={c.value} value={c.value}>{c.label}</option>)}
                </select>
              </div>
            </div>
            <div>
              <label className={labelCls}>Forma de pagamento *</label>
              <select className={inputCls} value={form.billingType} onChange={e => setForm({ ...form, billingType: e.target.value })}>
                {BILLING_TYPES.map(b => <option key={b.value} value={b.value}>{b.label}</option>)}
              </select>
            </div>
            <div>
              <DateSelectInput
                label={creating ? 'Primeiro vencimento *' : 'Próximo vencimento (deixe vazio para manter)'}
                labelClassName={labelCls}
                value={form.nextDueDate}
                onChange={v => setForm({ ...form, nextDueDate: v })}
                yearFrom={year}
                yearTo={year + 2}
              />
            </div>
            <div>
              <label className={labelCls}>Descrição na fatura</label>
              <input className={inputCls} maxLength={255} value={form.description} onChange={e => setForm({ ...form, description: e.target.value })} />
            </div>
            {!creating && (
              <p className="text-[11px] text-slate-500">A alteração vale também para as faturas que ainda estão em aberto.</p>
            )}

            {formError && <p className="text-sm font-bold text-red-500">{formError}</p>}

            <div className="flex justify-end gap-2 pt-2">
              <button onClick={() => setForm(null)} className="px-5 py-3 rounded-xl text-[10px] font-black uppercase tracking-widest text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800">Voltar</button>
              <button
                onClick={save}
                disabled={saving}
                className="inline-flex items-center gap-2 px-5 py-3 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-[10px] font-black uppercase tracking-widest disabled:opacity-50"
              >
                {saving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />} Salvar no Asaas
              </button>
            </div>
          </div>
        </div>
      )}

      {modeForm && (
        <div className="fixed inset-0 bg-slate-950/60 backdrop-blur-md z-[250] flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 w-full max-w-lg rounded-[32px] p-6 md:p-8 shadow-2xl border border-slate-100 dark:border-slate-800 max-h-[95vh] overflow-y-auto custom-scrollbar space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-black uppercase italic text-slate-800 dark:text-white">Forma de pagamento</h3>
              <button onClick={() => setModeForm(null)} className="p-2 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-400"><X size={20} /></button>
            </div>
            <PaymentModeChoice value={modeForm} onChange={setModeForm} disabled={modeSaving} />
            <p className="text-[11px] text-slate-500 leading-relaxed">
              {modeForm === 'recurring'
                ? `A renovação automática começa com a fatura que vence ${data?.academy.planExpirationDate && String(data.academy.planExpirationDate).slice(0, 10) > todayISO() ? `em ${formatDateBR(data.academy.planExpirationDate)}, quando a licença atual termina` : 'hoje'}. Pague essa fatura com o cartão e as próximas são cobradas nele.`
                : 'A renovação automática é desligada e as faturas recorrentes em aberto são removidas. A licença já paga continua valendo; antes do vencimento aparece o lembrete para pagar com cartão ou Pix.'}
            </p>
            {modeError && <p className="text-sm font-bold text-red-500">{modeError}</p>}
            <div className="flex justify-end gap-2 pt-1">
              <button onClick={() => setModeForm(null)} className="px-5 py-3 rounded-xl text-[10px] font-black uppercase tracking-widest text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800">Voltar</button>
              <button onClick={saveMode} disabled={modeSaving || modeForm === (sub?.paymentMode ?? 'recurring')}
                className="inline-flex items-center gap-2 px-5 py-3 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-[10px] font-black uppercase tracking-widest disabled:opacity-50">
                {modeSaving && <Loader2 size={14} className="animate-spin" />} Confirmar
              </button>
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={confirmCancel}
        onClose={() => setConfirmCancel(false)}
        onConfirm={cancel}
        loading={canceling}
        title="Cancelar assinatura"
        message={
          <div className="space-y-3 text-left">
            <p>
              As cobranças param e as faturas em aberto são removidas.
              {data?.academy.planExpirationDate
                ? ` O acesso continua normal até ${formatDateBR(data.academy.planExpirationDate)}, o fim do período já pago.`
                : ' O acesso continua normal até o fim do período já pago.'}
              {' '}Para voltar, é só escolher um plano de novo nesta tela.
            </p>
            <textarea
              value={cancelReason}
              onChange={e => setCancelReason(e.target.value.slice(0, 500))}
              rows={3}
              placeholder={isSuperuser ? 'Motivo (opcional)' : 'Conte o motivo, se quiser — ajuda a melhorar o NexDojo (opcional)'}
              className="w-full px-4 py-3 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-sm text-slate-800 dark:text-white outline-none focus:ring-2 focus:ring-red-400"
            />
          </div>
        }
        confirmLabel="Cancelar assinatura"
        variant="danger"
      />
    </section>
  );
};
