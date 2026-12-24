import React from 'react';
import { useAuthStore } from '@/stores/authStore';
import SuggestionsView from '../../views/SuggestionsView';

const SuggestionsPage: React.FC = () => {
  const user = useAuthStore((s) => s.user);
  // Não exige academia selecionada: o painel do superusuário é de todas as unidades
  if (!user) return null;
  return <SuggestionsView isSuperuser={user.role === 'superuser'} />;
};

export default SuggestionsPage;
