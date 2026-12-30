import React from 'react';
import { SystemPlansView } from '@/features/systemPlans/SystemPlansView';

// Planos do sistema (o que a academia contrata do NexDojo). Só superusuário (rota em src/App.tsx).
const SystemPlansPage: React.FC = () => <SystemPlansView />;

export default SystemPlansPage;
