import React, { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Hammer, Lightbulb } from 'lucide-react';
import { useAuthStore } from '@/stores/authStore';
import { useUIStore } from '@/stores/uiStore';
import { MandatoryNoticeModal } from '@/components/ui';
import { suggestionService } from '@/features/suggestions/services/suggestionService';
import type { SuggestionNotice } from '@/types';

const NOTICE_TEXT: Record<SuggestionNotice['type'], { label: string; intro: string; icon: React.ReactNode }> = {
  created: {
    label: 'Nova sugestão',
    intro: '',
    icon: <Lightbulb size={20} />,
  },
  accepted: {
    label: 'Sugestão aceita — em desenvolvimento',
    intro: 'Sua sugestão foi aceita e já está em desenvolvimento. Avisaremos por aqui quando a atualização estiver disponível.',
    icon: <Hammer size={20} />,
  },
  done: {
    label: 'Atualização concluída',
    intro: 'A mudança que você sugeriu foi concluída e já está disponível no sistema.',
    icon: <CheckCircle2 size={20} />,
  },
};

/**
 * Avisos obrigatórios das sugestões: sugestão nova para cada superusuário; aceita e concluída para
 * o dono da academia. Fica no layout, e não no dashboard, porque o superusuário pode estar sem
 * unidade selecionada e o aviso tem de aparecer em qualquer tela em que o sistema for aberto.
 */
export const SuggestionNoticeGate: React.FC = () => {
  const user = useAuthStore((s) => s.user);
  const showToast = useUIStore((s) => s.showToast);
  const queryClient = useQueryClient();
  const [isConfirming, setIsConfirming] = useState(false);
  const enabled = user?.role === 'admin' || user?.role === 'superuser';
  const queryKey = ['suggestion-notices', user?.id];

  const { data: notices = [] } = useQuery({
    queryKey,
    queryFn: suggestionService.getPendingNotices,
    enabled,
    staleTime: 60_000,
    refetchOnMount: 'always',
    // App fixado na tela inicial fica dias aberto sem novo login: rebusca ao voltar o foco
    refetchOnWindowFocus: true,
  });

  const current = notices[0];
  if (!enabled || !current) return null;

  const handleConfirm = async () => {
    setIsConfirming(true);
    try {
      await suggestionService.markNoticeAsRead(current.id);
      // Uma busca em andamento (foco da janela) traria de volta o aviso recém-lido
      await queryClient.cancelQueries({ queryKey });
      queryClient.setQueryData<SuggestionNotice[]>(queryKey, (prev) => (prev ?? []).filter((n) => n.id !== current.id));
    } catch {
      showToast('Não foi possível marcar como lido. Tente novamente.', 'error');
    } finally {
      setIsConfirming(false);
    }
  };

  const { label, intro, icon } = NOTICE_TEXT[current.type];
  const remaining = notices.length - 1;

  return (
    <MandatoryNoticeModal
      label={label}
      title={current.title}
      icon={icon}
      confirmLabel="Marcar como lido"
      isConfirming={isConfirming}
      onConfirm={handleConfirm}
      remainingText={remaining > 0 ? `+${remaining} aviso${remaining > 1 ? 's' : ''} aguardando leitura` : undefined}
      content={
        current.type === 'created' ? (
          <>
            <p className="text-xs font-bold text-slate-400 mb-2">
              {current.academyName}{current.createdByName ? ` · ${current.createdByName}` : ''}
            </p>
            {current.content}
          </>
        ) : intro
      }
    />
  );
};
