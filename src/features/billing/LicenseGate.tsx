import React from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Lock, LogOut } from 'lucide-react';
import { useAuthStore } from '@/stores/authStore';
import { academyService } from '@/features/settings/services/academyService';
import { NexdojoSubscriptionSection } from './NexdojoSubscriptionSection';
import { LicenseNoticeCard } from './LicenseNoticeCard';
import { useLicenseNotice } from './useLicenseNotice';

/**
 * Assinatura do NexDojo pendente (utils/license.ts no backend):
 * - bloqueada: o admin vê só a tela para regularizar (plano e pagamento); os outros perfis veem
 *   o aviso de acesso suspenso. O superusuário nunca é bloqueado, só vê o aviso.
 * - perto de vencer ou com problema no pagamento: aviso no topo para admin e superusuário.
 * A API recusa o resto (403 license_blocked); aqui é só para a pessoa entender e resolver.
 */
export const LicenseGate: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user, academy, logout, setAcademy } = useAuthStore();
  const { data: notice, refetch } = useLicenseNotice();
  const location = useLocation();
  const isSuper = user?.role === 'superuser';
  const isAdmin = user?.role === 'admin';

  if (notice?.blocked && !isSuper && academy?.id) {
    return (
      <div className="max-w-3xl mx-auto space-y-6">
        <div className="flex items-start gap-4 rounded-[32px] bg-slate-900 text-white p-6 shadow-lg">
          <div className="bg-white/10 p-3 rounded-2xl"><Lock size={24} /></div>
          <div className="min-w-0 flex-1">
            <h2 className="text-base font-black uppercase tracking-tight">
              {isAdmin ? 'Sistema bloqueado' : 'Acesso suspenso'}
            </h2>
            <p className="text-xs font-bold opacity-80 mt-1 leading-relaxed">
              {isAdmin
                ? 'A assinatura do NexDojo está pendente. Os dados da academia estão guardados; as funções voltam assim que o pagamento for confirmado.'
                : 'O acesso ao sistema está suspenso até a academia regularizar a assinatura do NexDojo. Procure a academia.'}
            </p>
          </div>
          {!isAdmin && (
            <button onClick={logout} className="shrink-0 inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-white/10 hover:bg-white/20 text-[10px] font-black uppercase tracking-widest">
              <LogOut size={14} /> Sair
            </button>
          )}
        </div>

        {isAdmin && (
          <>
            <LicenseNoticeCard notice={notice} />
            <NexdojoSubscriptionSection
              academyId={academy.id}
              isSuperuser={false}
              onPlanChanged={() => {
                void refetch();
                academyService.get(academy.id).then(a => setAcademy(a as any)).catch(() => {});
              }}
            />
          </>
        )}
      </div>
    );
  }

  const showBanner = (isAdmin || isSuper) && notice && notice.level !== 'none' && location.pathname !== '/settings';
  return (
    <>
      {showBanner && (
        <Link to="/settings" className="block mb-4 hover:opacity-90 transition-opacity">
          <LicenseNoticeCard
            notice={notice}
            action={<span className="hidden sm:inline shrink-0 self-center text-[10px] font-black uppercase tracking-widest underline">Ver assinatura</span>}
          />
        </Link>
      )}
      {children}
    </>
  );
};
