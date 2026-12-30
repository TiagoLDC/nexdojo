import { useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useAuthStore } from '@/stores/authStore';
import { billingService } from './services/billingService';

/** Disparado pelo cliente HTTP quando a API recusa por assinatura pendente (403 license_blocked). */
export const LICENSE_BLOCKED_EVENT = 'nexdojo:license-blocked';

/** Aviso e bloqueio da assinatura do NexDojo da academia atual (GET /billing/notice). */
export function useLicenseNotice() {
  const { user, academy } = useAuthStore();
  const enabled = !!user && !!academy?.id;
  const query = useQuery({
    queryKey: ['license-notice', academy?.id],
    queryFn: billingService.notice,
    enabled,
    // Bloqueada: confere de minuto em minuto, para liberar sozinho assim que o pagamento cair.
    refetchInterval: (q) => (q.state.data?.blocked ? 60_000 : 10 * 60_000),
    refetchOnWindowFocus: true,
    retry: false,
  });

  const { refetch } = query;
  useEffect(() => {
    const onBlocked = () => { void refetch(); };
    window.addEventListener(LICENSE_BLOCKED_EVENT, onBlocked);
    return () => window.removeEventListener(LICENSE_BLOCKED_EVENT, onBlocked);
  }, [refetch]);

  return enabled ? query : { ...query, data: undefined };
}
