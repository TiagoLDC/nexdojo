import React from 'react';
import { AlertTriangle, CalendarClock, Info } from 'lucide-react';
import type { LicenseNotice } from './services/billingService';

// Aviso da assinatura do NexDojo (vence em N dias / vence hoje / vencida / problema no cartão).
// O texto vem pronto da API (utils/license.ts); aqui só o visual por gravidade.

const STYLE = {
  info: 'border-indigo-200 dark:border-indigo-900/40 bg-indigo-50 dark:bg-indigo-950/30 text-indigo-700 dark:text-indigo-300',
  warning: 'border-amber-200 dark:border-amber-900/40 bg-amber-50 dark:bg-amber-950/30 text-amber-700 dark:text-amber-300',
  danger: 'border-red-200 dark:border-red-900/40 bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-300',
};

export const LicenseNoticeCard: React.FC<{ notice?: LicenseNotice | null; className?: string; action?: React.ReactNode }> = ({ notice, className = '', action }) => {
  if (!notice || notice.level === 'none' || !notice.title) return null;
  const level = notice.level;
  const Icon = level === 'danger' ? AlertTriangle : level === 'warning' ? CalendarClock : Info;
  return (
    <div className={`flex items-start gap-3 rounded-[24px] border p-4 ${STYLE[level]} ${className}`}>
      <Icon size={20} className="shrink-0 mt-0.5" />
      <div className="min-w-0 flex-1">
        <p className="text-xs font-black uppercase tracking-wider">{notice.title}</p>
        {notice.message && <p className="text-[11px] font-bold mt-0.5">{notice.message}</p>}
      </div>
      {action}
    </div>
  );
};
