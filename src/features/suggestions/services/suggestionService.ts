import { api } from '@/lib/api';
import type { CreateSuggestionDTO, PaginatedResponse, PaginationParams, Suggestion, SuggestionNotice, SuggestionStatus } from '@/types';

export const suggestionService = {
  getAll: (params?: PaginationParams & { status?: SuggestionStatus }) =>
    api.get<PaginatedResponse<Suggestion>>('/suggestions', { params }).then((r) => r.data),

  create: (data: CreateSuggestionDTO) =>
    api.post<{ id: string }>('/suggestions', data).then((r) => r.data),

  updateStatus: (id: string, status: 'Accepted' | 'Done' | 'Rejected', reason?: string) =>
    api.put<void>(`/suggestions/${id}/status`, { status, reason }).then((r) => r.data),

  getPendingNotices: () =>
    api.get<{ data: SuggestionNotice[] }>('/suggestions/notices/pending').then((r) => r.data.data),

  markNoticeAsRead: (id: string) =>
    api.post<void>(`/suggestions/notices/${id}/read`).then((r) => r.data),
};
