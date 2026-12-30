import React, { useState } from 'react';
import { ArrowUpCircle, ArrowDownCircle, Check, Loader2, X, AlertTriangle } from 'lucide-react';
import { billingService, BillingOverview, SystemPlan, PaymentMode } from './services/billingService';
import { PaymentModeChoice } from './PaymentModeChoice';
import { featureLabel, BASE_FEATURES } from './planFeatures';
import { DateSelectInput } from '@/components/ui';
import { formatDateBR } from '@/utils/date';

// Plano do sistema da academia: uso atual, planos disponíveis e troca (upgrade/downgrade).
// A API recusa o downgrade que não cabe (limite estourado ou módulo ligado) e devolve a lista do
// que impede, mostrada aqui no próprio modal.

const brl = (v: number) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const errMsg = (e: any, fallback: string) => e?.response?.data?.error || fallback;
const toNum = (v: string) => Number(v.replace(/\./g, '').replace(',', '.'));
const todayISO = () => { const d = new Date(Date.now() - 3 * 3600e3); return d.toISOString().slice(0, 10); };
const maskCpfCnpj = (raw: string) => {
  const d = raw.replace(/\D/g, '').slice(0, 14);
  if (d.length <= 11) return d.replace(/(\d{3})(\d)/, '$1.$2').replace(/(\d{3})(\d)/, '$1.$2').replace(/(\d{3})(\d{1,2})$/, '$1-$2');
  return d.replace(/^(\d{2})(\d)/, '$1.$2').replace(/^(\d{2})\.(\d{3})(\d)/, '$1.$2.$3').replace(/\.(\d{3})(\d)/, '.$1/$2').replace(/(\d{4})(\d)/, '$1-$2');
};

const UsageBar: React.FC<{ label: string; used: number; max: number | null }> = ({ label, used, max }) => {
  const pct = max ? Math.min(100, Math.round((used / max) * 100)) : 0;
  const tone = max === null ? 'bg-emerald-500' : pct >= 100 ? 'bg-red-500' : pct >= 85 ? 'bg-amber-500' : 'bg-indigo-500';
  return (
    <div>
      <div className="flex justify-between text-[11px] font-bold text-slate-500 mb-1">
        <span>{label}</span>
        <span>{used} {max === null ? '· ilimitado' : `de ${max}`}</span>
      </div>
      <div className="h-2 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
        <div className={`h-full ${tone}`} style={{ width: max === null ? '100%' : `${pct}%`, opacity: max === null ? 0.25 : 1 }} />
      </div>
    </div>
  );
};

interface Props {
  data: BillingOverview;
  academyId: string;
  isSuperuser: boolean;
  onChanged: (message: string) => void;
}

export const SystemPlanPicker: React.FC<Props> = ({ data, academyId, isSuperuser, onChanged }) => {
  const [target, setTarget] = useState<SystemPlan | null>(null);
  const [yearly, setYearly] = useState(false);
  const [withoutBilling, setWithoutBilling] = useState(false);
  const [customValue, setCustomValue] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [billing, setBilling] = useState({ cpfCnpj: '', billingName: '', billingEmail: '' });
  const [mode, setMode] = useState<PaymentMode>('recurring');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [blockers, setBlockers] = useState<string[]>([]);

  const current = data.plan;
  const sub = data.subscription?.status === 'Active' ? data.subscription : null;
  // O admin escolhe sozinho só a partir de um plano público ou do teste. Cortesia ou contrato
  // negociado (plano que não é público) ficam com a equipe NexDojo.
  const adminCanChoose = !current.id || current.isPublic || current.isTrial;
  const canChoose = isSuperuser || adminCanChoose;
  const plans = data.plans.filter(p => isSuperuser || (p.isPublic && !p.isTrial));

  const open = (p: SystemPlan) => {
    setTarget(p);
    setYearly(sub?.cycle === 'YEARLY' && (p.priceYearly !== null || p.customPrice));
    setWithoutBilling(false);
    setCustomValue(p.customPrice && sub && p.id === current.id ? String(sub.value).replace('.', ',') : '');
    setDueDate('');
    setError(null);
    setBlockers([]);
    setBilling({ cpfCnpj: '', billingName: data.academy.name ?? '', billingEmail: data.academy.email ?? '' });
    setMode('recurring');
  };

  const price = !target ? null
    : target.customPrice ? (customValue.trim() ? toNum(customValue) : 0)
    : (yearly ? target.priceYearly : target.priceMonthly);
  const needsBillingData = !!target && !withoutBilling && ((price ?? 0) > 0 || !!target.customPrice) && !sub;
  // Mesma regra da API: sem data escolhida, a primeira fatura vence quando a licença atual termina.
  const exp = data.academy.planExpirationDate ? String(data.academy.planExpirationDate).slice(0, 10) : '';
  const firstDue = dueDate || (exp > todayISO() ? exp : todayISO());
  const direction = target && current.priceMonthly !== null
    ? (target.priceMonthly > current.priceMonthly ? 'upgrade' : target.priceMonthly < current.priceMonthly ? 'downgrade' : 'troca')
    : 'troca';

  const confirm = async () => {
    if (!target) return;
    setSaving(true); setError(null); setBlockers([]);
    try {
      await billingService.changePlan({
        academyId, planId: target.id, cycle: yearly ? 'YEARLY' : 'MONTHLY',
        withoutBilling: isSuperuser ? withoutBilling : undefined,
        customValue: target.customPrice && !withoutBilling ? price ?? 0 : undefined,
        nextDueDate: isSuperuser && needsBillingData && dueDate ? dueDate : undefined,
        // Assinatura que já existe mantém a forma de pagar (muda em "Forma de pagamento").
        paymentMode: sub ? sub.paymentMode : mode,
        billingType: sub ? sub.billingType : (mode === 'recurring' ? 'CREDIT_CARD' : 'PIX'),
        ...(needsBillingData ? billing : {}),
      });
      setTarget(null);
      onChanged(`Plano alterado para ${target.name}.`);
    } catch (e: any) {
      setError(errMsg(e, 'Não foi possível trocar o plano.'));
      setBlockers(Array.isArray(e?.response?.data?.blockers) ? e.response.data.blockers : []);
    } finally {
      setSaving(false);
    }
  };

  const inputCls = 'w-full px-4 py-3 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-sm text-slate-800 dark:text-white outline-none focus:ring-2 focus:ring-indigo-500';
  const labelCls = 'block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1.5';

  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-slate-100 dark:border-slate-800 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm font-black text-slate-800 dark:text-white">
            Plano {current.name ?? 'sem limite'}
            {current.isTrial && <span className="ml-2 px-2 py-0.5 rounded-full text-[9px] font-black uppercase bg-amber-100 text-amber-700">Teste grátis</span>}
          </p>
          {!canChoose && <span className="text-[11px] text-slate-400">Plano gerenciado pela equipe NexDojo</span>}
        </div>
        <UsageBar label="Alunos ativos" used={current.activeStudents} max={current.maxStudents} />
        <UsageBar label="Equipe (instrutores e colaboradores)" used={current.teamUsers} max={current.maxTeamUsers} />
      </div>

      {canChoose && plans.length > 0 && (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          {plans.map(p => {
            const isCurrent = p.id === current.id;
            return (
              <div key={p.id} className={`rounded-2xl border p-4 flex flex-col gap-2 ${isCurrent ? 'border-indigo-500 bg-indigo-50/50 dark:bg-indigo-950/20' : 'border-slate-200 dark:border-slate-700'}`}>
                <div className="flex items-center justify-between gap-2">
                  <h4 className="text-sm font-black uppercase text-slate-800 dark:text-white">{p.name}</h4>
                  {isCurrent && <span className="text-[9px] font-black uppercase text-indigo-600">Atual</span>}
                </div>
                <p className="text-lg font-black text-slate-800 dark:text-white">
                  {p.customPrice
                    ? (isCurrent && sub ? <>{brl(sub.value)}<span className="text-[11px] font-bold text-slate-400"> / {sub.cycle === 'YEARLY' ? 'ano' : 'mês'}</span></> : 'Valor combinado')
                    : p.priceMonthly > 0 ? <>{brl(p.priceMonthly)}<span className="text-[11px] font-bold text-slate-400"> / mês</span></> : 'Sem cobrança'}
                </p>
                {p.priceYearly !== null && (
                  <p className="text-[11px] font-bold text-emerald-600">ou {brl(p.priceYearly)} / ano</p>
                )}
                {p.description && <p className="text-[11px] text-slate-500">{p.description}</p>}
                <ul className="space-y-1 text-[11px] text-slate-600 dark:text-slate-300 flex-1">
                  <li className="flex gap-1.5"><Check size={12} className="text-emerald-500 shrink-0 mt-0.5" />{p.maxStudents === null ? 'Alunos ativos ilimitados' : `Até ${p.maxStudents} alunos ativos`}</li>
                  <li className="flex gap-1.5"><Check size={12} className="text-emerald-500 shrink-0 mt-0.5" />{p.maxTeamUsers === null ? 'Equipe ilimitada' : `Equipe de até ${p.maxTeamUsers}`}</li>
                  {BASE_FEATURES.slice(0, 2).map(f => <li key={f} className="flex gap-1.5"><Check size={12} className="text-emerald-500 shrink-0 mt-0.5" />{f}</li>)}
                  {p.features.map(f => <li key={f} className="flex gap-1.5"><Check size={12} className="text-emerald-500 shrink-0 mt-0.5" />{featureLabel(f)}</li>)}
                </ul>
                {(() => {
                  const paid = p.priceMonthly > 0 || p.customPrice;
                  // Plano atual pago sem assinatura ativa (cancelou, ou foi atribuído sem cobrança): reativar.
                  const reactivate = isCurrent && paid && !sub;
                  if (isCurrent && !isSuperuser && !reactivate && !(p.priceYearly !== null && sub)) return null;
                  return (
                    <button
                      onClick={() => open(p)}
                      className={`mt-1 px-4 py-2.5 rounded-xl text-[10px] font-black uppercase tracking-widest ${isCurrent && !reactivate ? 'border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300' : 'bg-indigo-600 hover:bg-indigo-700 text-white'}`}
                    >
                      {reactivate ? 'Reativar assinatura' : isCurrent ? (p.customPrice ? 'Alterar valor' : 'Mudar periodicidade') : 'Escolher este plano'}
                    </button>
                  );
                })()}
              </div>
            );
          })}
        </div>
      )}

      {target && (
        <div className="fixed inset-0 bg-slate-950/60 backdrop-blur-md z-[250] flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 w-full max-w-lg rounded-[32px] p-6 md:p-8 shadow-2xl border border-slate-100 dark:border-slate-800 max-h-[95vh] overflow-y-auto custom-scrollbar space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-black uppercase italic text-slate-800 dark:text-white flex items-center gap-2">
                {direction === 'downgrade' ? <ArrowDownCircle className="text-amber-500" /> : <ArrowUpCircle className="text-indigo-500" />}
                Plano {target.name}
              </h3>
              <button onClick={() => setTarget(null)} className="p-2 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-400"><X size={20} /></button>
            </div>

            {target.customPrice && !withoutBilling && (
              <div className="space-y-3">
                <div className="grid grid-cols-2 gap-2">
                  {[false, true].map(y => (
                    <button key={String(y)} type="button" onClick={() => setYearly(y)}
                      className={`p-3 rounded-xl border text-left ${yearly === y ? 'border-indigo-500 bg-indigo-50 dark:bg-indigo-950/30' : 'border-slate-200 dark:border-slate-700'}`}>
                      <p className="text-[10px] font-black uppercase text-slate-400">{y ? 'Anual' : 'Mensal'}</p>
                      <p className="text-xs font-bold text-slate-600 dark:text-slate-300">{y ? 'Uma cobrança por ano' : 'Uma cobrança por mês'}</p>
                    </button>
                  ))}
                </div>
                <div>
                  <label className={labelCls}>Valor desta academia por {yearly ? 'ano' : 'mês'} (R$) *</label>
                  <input className={inputCls} inputMode="decimal" placeholder="0,00" value={customValue}
                    onChange={e => setCustomValue(e.target.value.replace(/[^\d.,]/g, ''))} />
                </div>
              </div>
            )}

            {!target.customPrice && target.priceMonthly > 0 && (
              <div className="grid grid-cols-2 gap-2">
                <button type="button" onClick={() => setYearly(false)}
                  className={`p-3 rounded-xl border text-left ${!yearly ? 'border-indigo-500 bg-indigo-50 dark:bg-indigo-950/30' : 'border-slate-200 dark:border-slate-700'}`}>
                  <p className="text-[10px] font-black uppercase text-slate-400">Mensal</p>
                  <p className="text-sm font-black text-slate-800 dark:text-white">{brl(target.priceMonthly)}</p>
                </button>
                <button type="button" disabled={target.priceYearly === null} onClick={() => setYearly(true)}
                  className={`p-3 rounded-xl border text-left disabled:opacity-40 ${yearly ? 'border-indigo-500 bg-indigo-50 dark:bg-indigo-950/30' : 'border-slate-200 dark:border-slate-700'}`}>
                  <p className="text-[10px] font-black uppercase text-slate-400">Anual</p>
                  <p className="text-sm font-black text-slate-800 dark:text-white">{target.priceYearly === null ? 'Indisponível' : brl(target.priceYearly)}</p>
                </button>
              </div>
            )}

            {isSuperuser && (
              <label className="flex items-start gap-2 text-xs font-bold text-slate-600 dark:text-slate-300">
                <input type="checkbox" className="mt-0.5" checked={withoutBilling} onChange={e => setWithoutBilling(e.target.checked)} />
                Só trocar o plano, sem mexer na cobrança (contrato negociado ou cortesia)
              </label>
            )}

            {needsBillingData && (
              <div className="space-y-3 rounded-2xl bg-slate-50 dark:bg-slate-800/50 p-4">
                <p className="text-xs font-bold text-slate-600 dark:text-slate-300">Dados para a cobrança</p>
                <div>
                  <label className={labelCls}>CPF ou CNPJ *</label>
                  <input className={inputCls} inputMode="numeric" value={billing.cpfCnpj} onChange={e => setBilling({ ...billing, cpfCnpj: maskCpfCnpj(e.target.value) })} />
                </div>
                <div>
                  <label className={labelCls}>Nome ou razão social *</label>
                  <input className={inputCls} value={billing.billingName} onChange={e => setBilling({ ...billing, billingName: e.target.value })} />
                </div>
                <div>
                  <label className={labelCls}>E-mail para as faturas *</label>
                  <input className={inputCls} type="email" value={billing.billingEmail} onChange={e => setBilling({ ...billing, billingEmail: e.target.value })} />
                </div>
                {isSuperuser && (
                  <DateSelectInput
                    label="Primeiro vencimento (vazio = quando a licença atual termina)"
                    labelClassName={labelCls}
                    value={dueDate}
                    onChange={setDueDate}
                    yearFrom={new Date().getFullYear()}
                    yearTo={new Date().getFullYear() + 2}
                  />
                )}
                <div>
                  <label className={labelCls}>Forma de pagamento *</label>
                  <PaymentModeChoice value={mode} onChange={setMode} />
                </div>
              </div>
            )}

            <p className="text-[11px] text-slate-500 leading-relaxed">
              {direction === 'downgrade'
                ? 'O plano muda na hora. Se a academia passar de algum limite do plano novo, ou usar um módulo que ele não tem, a troca não é feita e aparece o que ajustar antes.'
                : 'O plano e os limites novos valem na hora.'}
              {!withoutBilling && (price ?? 0) > 0 && (sub
                ? (sub.paymentMode === 'single' ? ' O valor novo vale a partir do próximo pagamento.' : ' O valor novo vale a partir da fatura em aberto.')
                : mode === 'recurring'
                  ? ` A primeira fatura vence em ${formatDateBR(firstDue)}${firstDue > todayISO() ? ', quando a licença atual termina' : ''}: pague com o cartão pelo botão Pagar desta tela e as próximas são cobradas sozinhas.`
                  : ` O pagamento vence em ${formatDateBR(firstDue)}${firstDue > todayISO() ? ', quando a licença atual termina' : ''}. Pague cada período com cartão ou Pix pelos botões desta tela; o sistema avisa quando estiver perto de vencer.`)}
            </p>

            {error && (
              <div className="rounded-2xl bg-red-50 dark:bg-red-950/20 p-4 space-y-2">
                <p className="text-sm font-bold text-red-600 flex items-center gap-2"><AlertTriangle size={16} />{error}</p>
                {blockers.length > 0 && (
                  <ul className="list-disc pl-5 space-y-1 text-xs text-red-600">
                    {blockers.map(b => <li key={b}>{b}</li>)}
                  </ul>
                )}
              </div>
            )}

            <div className="flex justify-end gap-2 pt-1">
              <button onClick={() => setTarget(null)} className="px-5 py-3 rounded-xl text-[10px] font-black uppercase tracking-widest text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800">Voltar</button>
              <button onClick={confirm} disabled={saving}
                className="inline-flex items-center gap-2 px-5 py-3 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-[10px] font-black uppercase tracking-widest disabled:opacity-50">
                {saving && <Loader2 size={14} className="animate-spin" />} Confirmar troca
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
