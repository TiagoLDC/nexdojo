import React, { useCallback, useEffect, useState } from 'react';
import { Layers, Plus, Pencil, X, Save, Loader2, Check } from 'lucide-react';
import { systemPlanService, SystemPlan, SaveSystemPlanDTO } from '@/features/billing/services/billingService';
import { PLAN_FEATURES, featureLabel } from '@/features/billing/planFeatures';

// Planos do sistema (o que a academia contrata do NexDojo): preço, limites e módulos.
// Só superusuário. Não tem exclusão: plano em uso é desativado (quem está nele continua).

const brl = (v: number) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const toNum = (v: string) => Number(v.replace(/\./g, '').replace(',', '.'));
const errMsg = (e: any, fallback: string) => e?.response?.data?.error || fallback;

interface FormState {
  id: string | null;
  name: string; description: string; priceMonthly: string; priceYearly: string;
  maxStudents: string; maxTeamUsers: string; features: string[];
  isTrial: boolean; trialDays: string; isPublic: boolean; customPrice: boolean; active: boolean; sortOrder: string;
}

const emptyForm = (): FormState => ({
  id: null, name: '', description: '', priceMonthly: '', priceYearly: '', maxStudents: '', maxTeamUsers: '',
  features: [], isTrial: false, trialDays: '14', isPublic: true, customPrice: false, active: true, sortOrder: '0',
});

const fromPlan = (p: SystemPlan): FormState => ({
  id: p.id, name: p.name, description: p.description ?? '',
  priceMonthly: p.priceMonthly ? String(p.priceMonthly).replace('.', ',') : '0',
  priceYearly: p.priceYearly === null ? '' : String(p.priceYearly).replace('.', ','),
  maxStudents: p.maxStudents === null ? '' : String(p.maxStudents),
  maxTeamUsers: p.maxTeamUsers === null ? '' : String(p.maxTeamUsers),
  features: [...p.features], isTrial: p.isTrial, trialDays: String(p.trialDays || 14),
  isPublic: p.isPublic, customPrice: p.customPrice, active: p.active, sortOrder: String(p.sortOrder),
});

const limitText = (v: number | null, unit: string) => (v === null ? `${unit} ilimitados` : `até ${v} ${unit}`);

export const SystemPlansView: React.FC = () => {
  const [plans, setPlans] = useState<SystemPlan[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [form, setForm] = useState<FormState | null>(null);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setLoadError(null);
      setPlans(await systemPlanService.list());
    } catch (e) {
      setLoadError(errMsg(e, 'Não foi possível carregar os planos.'));
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const save = async () => {
    if (!form) return;
    const payload: SaveSystemPlanDTO = {
      name: form.name.trim(),
      description: form.description.trim() || null,
      priceMonthly: form.isTrial || form.customPrice ? 0 : toNum(form.priceMonthly || '0'),
      priceYearly: form.isTrial || form.customPrice || !form.priceYearly.trim() ? null : toNum(form.priceYearly),
      maxStudents: form.maxStudents.trim() ? Number(form.maxStudents) : null,
      maxTeamUsers: form.maxTeamUsers.trim() ? Number(form.maxTeamUsers) : null,
      features: form.features,
      isTrial: form.isTrial,
      trialDays: form.isTrial ? Number(form.trialDays) : 0,
      isPublic: form.isTrial || form.customPrice ? false : form.isPublic,
      customPrice: !form.isTrial && form.customPrice,
      active: form.active,
      sortOrder: Number(form.sortOrder) || 0,
    };
    setSaving(true); setFormError(null);
    try {
      if (form.id) await systemPlanService.update(form.id, payload);
      else await systemPlanService.create(payload);
      setForm(null);
      await load();
    } catch (e) {
      setFormError(errMsg(e, 'Não foi possível salvar o plano.'));
    } finally {
      setSaving(false);
    }
  };

  const toggleFeature = (key: string) => {
    if (!form) return;
    setForm({ ...form, features: form.features.includes(key) ? form.features.filter(f => f !== key) : [...form.features, key] });
  };

  const inputCls = 'w-full px-4 py-3 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-sm text-slate-800 dark:text-white outline-none focus:ring-2 focus:ring-indigo-500';
  const labelCls = 'block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1.5';

  return (
    <div className="max-w-5xl mx-auto p-4 md:p-8 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="bg-indigo-600 p-2.5 rounded-xl text-white"><Layers size={20} /></div>
          <div>
            <h1 className="text-xl font-black uppercase italic text-slate-800 dark:text-white">Planos do Sistema</h1>
            <p className="text-xs text-slate-500">O que cada academia contrata do NexDojo: preço, limites e módulos.</p>
          </div>
        </div>
        <button
          onClick={() => { setFormError(null); setForm(emptyForm()); }}
          className="inline-flex items-center gap-2 px-4 py-3 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-[10px] font-black uppercase tracking-widest"
        >
          <Plus size={14} /> Novo plano
        </button>
      </div>

      <p className="text-xs text-slate-500 bg-slate-50 dark:bg-slate-800/50 rounded-2xl p-4 leading-relaxed">
        Mudar o preço vale para quem contratar ou trocar de plano depois: as assinaturas que já existem continuam com o valor delas.
        Baixar um limite não tira nada de quem já passou dele, só impede novos cadastros.
        Alunos contam só os ativos; a equipe soma instrutores e colaboradores.
      </p>

      {loading ? (
        <div className="flex justify-center py-12"><Loader2 className="animate-spin text-indigo-500" /></div>
      ) : loadError ? (
        <p className="text-sm text-red-500">{loadError}</p>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {plans.map(p => (
            <div key={p.id} className={`bg-white dark:bg-slate-900 rounded-3xl border border-slate-100 dark:border-slate-800 p-5 space-y-3 shadow-sm ${p.active ? '' : 'opacity-60'}`}>
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h3 className="text-base font-black text-slate-800 dark:text-white">{p.name}</h3>
                  <div className="flex flex-wrap gap-1.5 mt-1">
                    {p.isTrial && <span className="px-2 py-0.5 rounded-full text-[9px] font-black uppercase bg-amber-100 text-amber-700">Teste grátis · {p.trialDays} dias</span>}
                    {p.customPrice && <span className="px-2 py-0.5 rounded-full text-[9px] font-black uppercase bg-purple-100 text-purple-700">Valor por academia</span>}
                    {!p.isPublic && !p.isTrial && <span className="px-2 py-0.5 rounded-full text-[9px] font-black uppercase bg-slate-100 text-slate-500">Só superusuário atribui</span>}
                    {!p.active && <span className="px-2 py-0.5 rounded-full text-[9px] font-black uppercase bg-red-50 text-red-600">Inativo</span>}
                    <span className="px-2 py-0.5 rounded-full text-[9px] font-black uppercase bg-indigo-50 text-indigo-600">{p.academiesCount ?? 0} academia(s)</span>
                  </div>
                </div>
                <button onClick={() => { setFormError(null); setForm(fromPlan(p)); }} className="p-2 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500" aria-label="Editar plano">
                  <Pencil size={16} />
                </button>
              </div>
              <p className="text-lg font-black text-slate-800 dark:text-white">
                {p.customPrice ? 'Valor combinado com cada academia' : p.priceMonthly > 0 ? <>{brl(p.priceMonthly)}<span className="text-xs font-bold text-slate-400"> / mês</span></> : 'Sem cobrança'}
                {p.priceYearly !== null && <span className="text-xs font-bold text-slate-500"> · {brl(p.priceYearly)} / ano</span>}
              </p>
              {p.description && <p className="text-xs text-slate-500">{p.description}</p>}
              <p className="text-xs font-bold text-slate-600 dark:text-slate-300">
                {limitText(p.maxStudents, 'alunos ativos')} · {p.maxTeamUsers === null ? 'equipe ilimitada' : `equipe de até ${p.maxTeamUsers}`}
              </p>
              <ul className="flex flex-wrap gap-1.5">
                {p.features.map(f => (
                  <li key={f} className="px-2 py-1 rounded-lg text-[10px] font-bold bg-emerald-50 text-emerald-700 dark:bg-emerald-950/30 dark:text-emerald-400">{featureLabel(f)}</li>
                ))}
                {p.features.length === 0 && <li className="text-[10px] text-slate-400">Só o básico, sem módulos extras</li>}
              </ul>
            </div>
          ))}
        </div>
      )}

      {form && (
        <div className="fixed inset-0 bg-slate-950/60 backdrop-blur-md z-[250] flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 w-full max-w-xl rounded-[32px] p-6 md:p-8 shadow-2xl border border-slate-100 dark:border-slate-800 max-h-[95vh] overflow-y-auto custom-scrollbar space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-black uppercase italic text-slate-800 dark:text-white">{form.id ? 'Editar plano' : 'Novo plano'}</h3>
              <button onClick={() => setForm(null)} className="p-2 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-400"><X size={20} /></button>
            </div>

            <div>
              <label className={labelCls}>Nome *</label>
              <input className={inputCls} maxLength={100} value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} />
            </div>
            <div>
              <label className={labelCls}>Descrição (aparece para a academia)</label>
              <input className={inputCls} maxLength={500} value={form.description} onChange={e => setForm({ ...form, description: e.target.value })} />
            </div>

            <label className="flex items-center gap-2 text-sm font-bold text-slate-700 dark:text-slate-200">
              <input type="checkbox" checked={form.isTrial} onChange={e => setForm({ ...form, isTrial: e.target.checked })} />
              Plano de teste grátis (dado no cadastro de academia nova)
            </label>

            {!form.isTrial && (
              <label className="flex items-center gap-2 text-sm font-bold text-slate-700 dark:text-slate-200">
                <input type="checkbox" checked={form.customPrice} onChange={e => setForm({ ...form, customPrice: e.target.checked })} />
                Valor definido por academia (digitado ao atribuir o plano, ex.: VIP)
              </label>
            )}

            {form.customPrice && !form.isTrial ? (
              <p className="text-[11px] text-slate-500">Sem preço fixo: o superusuário informa o valor de cada academia na tela Assinatura NexDojo dela. A academia não escolhe este plano sozinha.</p>
            ) : form.isTrial ? (
              <div>
                <label className={labelCls}>Dias de teste *</label>
                <input className={inputCls} inputMode="numeric" value={form.trialDays} onChange={e => setForm({ ...form, trialDays: e.target.value.replace(/\D/g, '') })} />
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className={labelCls}>Preço mensal (R$) *</label>
                  <input className={inputCls} inputMode="decimal" placeholder="0 = sem cobrança" value={form.priceMonthly}
                    onChange={e => setForm({ ...form, priceMonthly: e.target.value.replace(/[^\d.,]/g, '') })} />
                </div>
                <div>
                  <label className={labelCls}>Preço anual (R$)</label>
                  <input className={inputCls} inputMode="decimal" placeholder="vazio = sem opção anual" value={form.priceYearly}
                    onChange={e => setForm({ ...form, priceYearly: e.target.value.replace(/[^\d.,]/g, '') })} />
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className={labelCls}>Limite de alunos ativos</label>
                <input className={inputCls} inputMode="numeric" placeholder="vazio = ilimitado" value={form.maxStudents}
                  onChange={e => setForm({ ...form, maxStudents: e.target.value.replace(/\D/g, '') })} />
              </div>
              <div>
                <label className={labelCls}>Limite da equipe</label>
                <input className={inputCls} inputMode="numeric" placeholder="vazio = ilimitado" value={form.maxTeamUsers}
                  onChange={e => setForm({ ...form, maxTeamUsers: e.target.value.replace(/\D/g, '') })} />
                <p className="text-[10px] text-slate-400 mt-1">Instrutores + colaboradores.</p>
              </div>
            </div>

            <div>
              <label className={labelCls}>Módulos liberados</label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {PLAN_FEATURES.map(f => {
                  const on = form.features.includes(f.key);
                  return (
                    <button key={f.key} type="button" onClick={() => toggleFeature(f.key)}
                      className={`flex items-center gap-2 px-3 py-2.5 rounded-xl border text-left text-xs font-bold transition-colors ${on ? 'border-indigo-500 bg-indigo-50 text-indigo-700 dark:bg-indigo-950/30 dark:text-indigo-300' : 'border-slate-200 dark:border-slate-700 text-slate-500'}`}>
                      <span className={`w-4 h-4 rounded flex items-center justify-center ${on ? 'bg-indigo-600 text-white' : 'border border-slate-300'}`}>{on && <Check size={12} />}</span>
                      {f.label}
                    </button>
                  );
                })}
              </div>
              <p className="text-[10px] text-slate-400 mt-1.5">Alunos, presença, graduação, planos de aula, mensalidades, calendário e relatórios fazem parte de todos os planos.</p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 items-end">
              {!form.isTrial && !form.customPrice && (
                <label className="flex items-center gap-2 text-sm font-bold text-slate-700 dark:text-slate-200">
                  <input type="checkbox" checked={form.isPublic} onChange={e => setForm({ ...form, isPublic: e.target.checked })} />
                  A academia pode escolher
                </label>
              )}
              <label className="flex items-center gap-2 text-sm font-bold text-slate-700 dark:text-slate-200">
                <input type="checkbox" checked={form.active} onChange={e => setForm({ ...form, active: e.target.checked })} />
                Ativo
              </label>
              <div>
                <label className={labelCls}>Ordem</label>
                <input className={inputCls} inputMode="numeric" value={form.sortOrder} onChange={e => setForm({ ...form, sortOrder: e.target.value.replace(/[^\d-]/g, '') })} />
              </div>
            </div>

            {formError && <p className="text-sm font-bold text-red-500">{formError}</p>}

            <div className="flex justify-end gap-2 pt-2">
              <button onClick={() => setForm(null)} className="px-5 py-3 rounded-xl text-[10px] font-black uppercase tracking-widest text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800">Voltar</button>
              <button onClick={save} disabled={saving}
                className="inline-flex items-center gap-2 px-5 py-3 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-[10px] font-black uppercase tracking-widest disabled:opacity-50">
                {saving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />} Salvar
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
