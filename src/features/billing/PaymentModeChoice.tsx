import React from 'react';
import { RefreshCw, Hand } from 'lucide-react';
import type { PaymentMode } from './services/billingService';

// Recorrente: assinatura no Asaas, o cartão é cobrado sozinho a cada ciclo.
// Avulso: sem renovação automática; o admin paga cada período por cartão ou Pix, com lembrete.

const OPTIONS: { value: PaymentMode; title: string; text: string; Icon: typeof RefreshCw }[] = [
  { value: 'recurring', title: 'Recorrente no cartão', text: 'Renova sozinho: o cartão é cobrado a cada período.', Icon: RefreshCw },
  { value: 'single', title: 'Pagar a cada período', text: 'Sem renovação automática. Você paga com cartão ou Pix e recebe lembrete do vencimento.', Icon: Hand },
];

export const PaymentModeChoice: React.FC<{ value: PaymentMode; onChange: (m: PaymentMode) => void; disabled?: boolean }> = ({ value, onChange, disabled }) => (
  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
    {OPTIONS.map(({ value: v, title, text, Icon }) => (
      <button
        key={v}
        type="button"
        disabled={disabled}
        onClick={() => onChange(v)}
        className={`p-3 rounded-xl border text-left transition-colors disabled:opacity-50 ${value === v ? 'border-indigo-500 bg-indigo-50 dark:bg-indigo-950/30' : 'border-slate-200 dark:border-slate-700 hover:border-slate-300'}`}
      >
        <p className="text-[11px] font-black uppercase text-slate-700 dark:text-slate-200 flex items-center gap-1.5"><Icon size={13} className="text-indigo-500" />{title}</p>
        <p className="text-[11px] text-slate-500 mt-1 leading-snug">{text}</p>
      </button>
    ))}
  </div>
);
