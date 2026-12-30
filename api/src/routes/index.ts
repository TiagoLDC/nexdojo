import { Router } from 'express';
import { requireAuth } from '../middleware/auth';
import { requireFeature } from '../utils/systemPlan';
import authRouter from './auth';
import studentsRouter from './students';
import instructorsRouter from './instructors';
import staffRouter from './staff';
import usersRouter from './users';
import templatesRouter from './templates';
import plansRouter from './plans';
import sessionsRouter from './sessions';
import attendanceRouter from './attendance';
import financesRouter from './finances';
import calendarRouter from './calendar';
import chatRouter from './chat';
import inventoryRouter from './inventory';
import academiesRouter from './academies';
import recycleBinRouter from './recycleBin';
import systemConfigRouter from './systemConfig';
import kimonoLoansRouter from './kimonoLoans';
import sportsRouter from './sports';
import announcementsRouter from './announcements';
import suggestionsRouter from './suggestions';
import absenceJustificationsRouter from './absenceJustifications';
import auditLogRouter from './auditLog';
import clientErrorsRouter from './clientErrors';
import turnstileRouter from './turnstile';
import billingRouter from './billing';
import asaasWebhookRouter from './asaasWebhook';
import systemPlansRouter from './systemPlans';

const router = Router();

// Módulos que dependem do plano do sistema (utils/systemPlan.ts) são barrados aqui, na entrada.
// requireAuth antes porque o requireFeature precisa saber a academia do usuário.

router.get('/health', (_req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

router.use('/auth', authRouter);
router.use('/students', studentsRouter);
router.use('/instructors', instructorsRouter);
router.use('/staff', staffRouter);
router.use('/users', usersRouter);
router.use('/templates', templatesRouter);
router.use('/plans', plansRouter);
router.use('/sessions', sessionsRouter);
router.use('/attendance', attendanceRouter);
router.use('/transactions', financesRouter);
router.use('/calendar', calendarRouter);
router.use('/chat', requireAuth, requireFeature('chat'), chatRouter);
router.use('/products', requireAuth, requireFeature('inventory'), inventoryRouter);
router.use('/academies', academiesRouter);
router.use('/recycle-bin', recycleBinRouter);
router.use('/system-config', systemConfigRouter);
router.use('/kimono-loans', requireAuth, requireFeature('kimono_loans'), kimonoLoansRouter);
router.use('/sports', sportsRouter);
router.use('/announcements', requireAuth, requireFeature('announcements'), announcementsRouter);
router.use('/suggestions', suggestionsRouter);
router.use('/absence-justifications', absenceJustificationsRouter);
router.use('/audit-log', requireAuth, requireFeature('audit_log'), auditLogRouter);
router.use('/client-errors', clientErrorsRouter);
router.use('/turnstile', turnstileRouter);
router.use('/billing', billingRouter);
router.use('/asaas', asaasWebhookRouter);
router.use('/system-plans', systemPlansRouter);

export default router;
