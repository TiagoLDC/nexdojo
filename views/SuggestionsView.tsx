import React, { useState } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { isAxiosError } from 'axios';
import { Check, Lightbulb, Rocket, Send, X } from 'lucide-react';
import type { Suggestion, SuggestionStatus } from '@/types';
import { suggestionService } from '@/features/suggestions/services/suggestionService';
import { useUIStore } from '@/stores/uiStore';
import { Button, Card, ConfirmDialog, EmptyState, Modal, Spinner } from '@/components/ui';

interface SuggestionsViewProps {
  isSuperuser: boolean;
}

const PAGE_SIZE = 20;

const STATUS: Record<SuggestionStatus, { label: string; classes: string }> = {
  Pending: { label: 'Aguardando análise', classes: 'bg-amber-50 dark:bg-amber-900/30 text-amber-700 dark:text-amber-400' },
  Accepted: { label: 'Em desenvolvimento', classes: 'bg-indigo-50 dark:bg-indigo-900/30 text-indigo-700 dark:text-indigo-400' },
  Done: { label: 'Concluída', classes: 'bg-emerald-50 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-400' },
  Rejected: { label: 'Recusada', classes: 'bg-slate-100 dark:bg-slate-700 text-slate-600 dark:text-slate-300' },
};

const FILTERS: { value: SuggestionStatus | ''; label: string }[] = [
  { value: '', label: 'Todas' },
  { value: 'Pending', label: STATUS.Pending.label },
  { value: 'Accepted', label: STATUS.Accepted.label },
  { value: 'Done', label: STATUS.Done.label },
  { value: 'Rejected', label: STATUS.Rejected.label },
];

const inputClasses = 'w-full rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 text-sm px-3 py-2 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-transparent';

const formatDate = (iso: string) =>
  new Date(iso).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });

const apiError = (err: unknown, fallback: string): string =>
  (isAxiosError(err) && (err.response?.data as { error?: string } | undefined)?.error) || fallback;

const SuggestionsView: React.FC<SuggestionsViewProps> = ({ isSuperuser }) => {
  const queryClient = useQueryClient();
  const showToast = useUIStore((s) => s.showToast);
  const [status, setStatus] = useState<SuggestionStatus | ''>('');
  const [page, setPage] = useState(1);
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [formError, setFormError] = useState('');
  const [isSending, setIsSending] = useState(false);
  const [pendingChange, setPendingChange] = useState<{ suggestion: Suggestion; status: 'Accepted' | 'Done' } | null>(null);
  const [rejecting, setRejecting] = useState<Suggestion | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [isUpdating, setIsUpdating] = useState(false);

  const { data, isLoading, isError } = useQuery({
    queryKey: ['suggestions', isSuperuser, status, page],
    queryFn: () => suggestionService.getAll({ page, limit: PAGE_SIZE, ...(status ? { status } : {}) }),
    staleTime: 0,
    placeholderData: keepPreviousData,
  });
  const suggestions = data?.data ?? [];
  const totalPages = data?.totalPages ?? 1;

  const reload = () => queryClient.invalidateQueries({ queryKey: ['suggestions'] });

  const changeFilter = (value: SuggestionStatus | '') => {
    setStatus(value);
    setPage(1);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError('');
    if (!title.trim() || !content.trim()) {
      setFormError('Preencha o título e a descrição da sugestão.');
      return;
    }
    setIsSending(true);
    try {
      await suggestionService.create({ title: title.trim(), content: content.trim() });
      setTitle('');
      setContent('');
      changeFilter('');
      showToast('Sugestão enviada. Obrigado!');
      reload();
    } catch (err) {
      setFormError(apiError(err, 'Falha ao enviar a sugestão. Tente novamente.'));
    } finally {
      setIsSending(false);
    }
  };

  const handleChangeStatus = async () => {
    if (!pendingChange) return;
    setIsUpdating(true);
    try {
      await suggestionService.updateStatus(pendingChange.suggestion.id, pendingChange.status);
      showToast(pendingChange.status === 'Accepted' ? 'Sugestão aceita. A academia será avisada.' : 'Sugestão concluída. A academia será avisada.');
      // Com filtro ativo o item sai da lista; na última página ela poderia ficar vazia
      if (status) setPage(1);
    } catch (err) {
      showToast(apiError(err, 'Falha ao atualizar a sugestão.'), 'error');
    } finally {
      setIsUpdating(false);
      setPendingChange(null);
      reload();
    }
  };

  const openReject = (suggestion: Suggestion) => {
    setRejectReason('');
    setRejecting(suggestion);
  };

  const handleReject = async () => {
    if (!rejecting) return;
    setIsUpdating(true);
    try {
      await suggestionService.updateStatus(rejecting.id, 'Rejected', rejectReason.trim() || undefined);
      showToast('Sugestão recusada.');
      if (status) setPage(1);
    } catch (err) {
      showToast(apiError(err, 'Falha ao recusar a sugestão.'), 'error');
    } finally {
      setIsUpdating(false);
      setRejecting(null);
      reload();
    }
  };

  return (
    <div className="max-w-4xl mx-auto space-y-6 pb-10 p-2">
      <header className="flex items-center gap-3 px-2">
        <div className="bg-gradient-to-br from-indigo-600 to-indigo-700 p-2.5 rounded-2xl text-white shadow-lg shadow-indigo-600/20">
          <Lightbulb size={20} />
        </div>
        <div>
          <h1 className="text-lg font-black text-slate-800 dark:text-white tracking-tight uppercase italic">Sugestões</h1>
          <p className="text-[10px] text-slate-400 font-bold uppercase tracking-widest leading-none mt-0.5">
            {isSuperuser ? 'Sugestões enviadas por todas as academias' : 'Sugira mudanças e melhorias para o NexDojo'}
          </p>
        </div>
      </header>

      {!isSuperuser && (
        <Card className="sm:p-6">
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="flex flex-col gap-1">
              <label htmlFor="suggestion-title" className="text-sm font-medium text-slate-700 dark:text-slate-300">Título</label>
              <input
                id="suggestion-title"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                maxLength={255}
                placeholder="Ex: Filtrar alunos por horário de treino"
                className={inputClasses}
              />
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor="suggestion-content" className="text-sm font-medium text-slate-700 dark:text-slate-300">Descrição</label>
              <textarea
                id="suggestion-content"
                value={content}
                onChange={(e) => setContent(e.target.value)}
                maxLength={5000}
                rows={5}
                placeholder="Conte o que gostaria de mudar e como isso ajudaria a sua academia..."
                className={`${inputClasses} resize-none`}
              />
            </div>
            {formError && <p className="text-xs font-bold text-red-500">{formError}</p>}
            <Button type="submit" loading={isSending} icon={<Send size={16} />}>
              Enviar Sugestão
            </Button>
          </form>
        </Card>
      )}

      <div>
        <div className="flex flex-wrap gap-2 mb-3 px-2">
          {FILTERS.map((f) => (
            <button
              key={f.value}
              type="button"
              onClick={() => changeFilter(f.value)}
              className={`px-3 py-2 rounded-lg text-[10px] font-bold uppercase tracking-wide transition-colors ${
                status === f.value
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'bg-slate-100 dark:bg-slate-700 text-slate-600 dark:text-slate-300'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>

        {isLoading ? (
          <div className="flex justify-center py-10"><Spinner /></div>
        ) : isError ? (
          <EmptyState
            icon={<Lightbulb size={28} />}
            title="Erro ao carregar as sugestões"
            action={{ label: 'Tentar novamente', onClick: reload }}
          />
        ) : suggestions.length === 0 ? (
          <EmptyState icon={<Lightbulb size={28} />} title="Nenhuma sugestão encontrada" />
        ) : (
          <div className="space-y-3">
            {suggestions.map((s) => (
              <Card key={s.id}>
                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-bold text-slate-800 dark:text-white break-words">{s.title}</p>
                    <p className="text-sm text-slate-500 dark:text-slate-400 mt-1 whitespace-pre-wrap break-words">{s.content}</p>
                    <div className="flex flex-wrap items-center gap-2 mt-3">
                      <span className={`text-[10px] font-black uppercase tracking-wide px-2 py-1 rounded-full ${STATUS[s.status].classes}`}>
                        {STATUS[s.status].label}
                      </span>
                      <span className="text-[10px] font-bold text-slate-400 uppercase tracking-widest">
                        {isSuperuser ? `${s.academyName} · ` : ''}{s.createdByName ? `${s.createdByName} · ` : ''}{formatDate(s.createdAt)}
                      </span>
                    </div>
                    {(s.acceptedAt || s.completedAt) && (
                      <p className="text-[11px] text-slate-400 mt-2">
                        {s.acceptedAt && `Aceita em ${formatDate(s.acceptedAt)}`}
                        {s.completedAt && ` · Concluída em ${formatDate(s.completedAt)}`}
                      </p>
                    )}
                    {s.rejectedAt && (
                      <p className="text-[11px] text-slate-400 mt-2 whitespace-pre-wrap break-words">
                        Recusada em {formatDate(s.rejectedAt)}{s.rejectReason ? ` · Motivo: ${s.rejectReason}` : ''}
                      </p>
                    )}
                  </div>
                  {isSuperuser && s.status === 'Pending' && (
                    <div className="flex gap-2 shrink-0">
                      <Button size="sm" variant="secondary" icon={<X size={14} />} onClick={() => openReject(s)}>
                        Recusar
                      </Button>
                      <Button size="sm" icon={<Check size={14} />} onClick={() => setPendingChange({ suggestion: s, status: 'Accepted' })}>
                        Aceitar
                      </Button>
                    </div>
                  )}
                  {isSuperuser && s.status === 'Accepted' && (
                    <Button size="sm" icon={<Rocket size={14} />} className="shrink-0" onClick={() => setPendingChange({ suggestion: s, status: 'Done' })}>
                      Concluir
                    </Button>
                  )}
                </div>
              </Card>
            ))}
          </div>
        )}

        {totalPages > 1 && (
          <div className="flex items-center justify-center gap-3 mt-4">
            <Button variant="secondary" size="sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>Anterior</Button>
            <span className="text-xs font-bold text-slate-400">{page} de {totalPages}</span>
            <Button variant="secondary" size="sm" disabled={page >= totalPages} onClick={() => setPage(page + 1)}>Próxima</Button>
          </div>
        )}
      </div>

      <Modal
        open={!!rejecting}
        onClose={() => { if (!isUpdating) setRejecting(null); }}
        title="Recusar sugestão"
        footer={
          <>
            <Button variant="secondary" disabled={isUpdating} onClick={() => setRejecting(null)}>Cancelar</Button>
            <Button variant="danger" loading={isUpdating} onClick={handleReject}>Recusar</Button>
          </>
        }
      >
        <p className="font-bold text-slate-800 dark:text-white break-words mb-3">{rejecting?.title}</p>
        <label htmlFor="reject-reason" className="text-sm font-medium text-slate-700 dark:text-slate-300">Motivo (opcional)</label>
        <textarea
          id="reject-reason"
          value={rejectReason}
          onChange={(e) => setRejectReason(e.target.value)}
          maxLength={500}
          rows={3}
          className={`${inputClasses} resize-none mt-1`}
        />
        <p className="text-xs text-slate-400 mt-2">
          A academia não recebe aviso, mas vê a situação e o motivo na lista de sugestões dela.
        </p>
      </Modal>

      <ConfirmDialog
        open={!!pendingChange}
        onClose={() => setPendingChange(null)}
        onConfirm={handleChangeStatus}
        loading={isUpdating}
        variant="primary"
        title={pendingChange?.status === 'Done' ? 'Concluir sugestão?' : 'Aceitar sugestão?'}
        message={
          pendingChange?.status === 'Done'
            ? <>A academia <strong>{pendingChange.suggestion.academyName}</strong> será avisada de que a atualização já está em produção.</>
            : <>A academia <strong>{pendingChange?.suggestion.academyName}</strong> será avisada de que a sugestão está em desenvolvimento.</>
        }
        confirmLabel={pendingChange?.status === 'Done' ? 'Sim, Concluir' : 'Sim, Aceitar'}
      />
    </div>
  );
};

export default SuggestionsView;
