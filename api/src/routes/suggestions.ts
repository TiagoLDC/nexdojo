import { Router, Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import pool from '../db';
import { requireAuth } from '../middleware/auth';
import { requireRole } from '../middleware/requireRole';
import { validate } from '../utils/validate';
import { withTransaction } from '../utils/withTransaction';

const router = Router();

// Sugestões de mudança no sistema, enviadas pelo dono da academia (role admin) e tratadas pelos
// superusuários: Pending -> Accepted (em desenvolvimento) -> Done (em produção), ou Pending ->
// Rejected. Cada passo, menos a recusa (que não avisa ninguém, por decisão do produto), gera uma linha em suggestion_notices POR DESTINATÁRIO, que o front mostra num modal obrigatório até
// a pessoa marcar como lido. A leitura de um superusuário não some com o aviso dos outros.

const STATUS_VALUES = ['Pending', 'Accepted', 'Done', 'Rejected'];

// GET /api/suggestions — superusuário vê as de todas as academias; o admin, só as da própria
router.get('/', requireAuth, requireRole('admin', 'superuser'), async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  const { role, academyId } = req.user!;
  const pageNum = Math.max(1, parseInt(String(req.query.page ?? '1'), 10) || 1);
  const limitNum = Math.min(100, Math.max(1, parseInt(String(req.query.limit ?? '20'), 10) || 20));
  const offset = (pageNum - 1) * limitNum;

  const where: string[] = [];
  const params: string[] = [];
  // O academyId que o front injeta na query para o superusuário é ignorado de propósito: o painel é global.
  if (role !== 'superuser') {
    if (!academyId) { res.status(403).json({ error: 'Usuário não vinculado a uma academia' }); return; }
    where.push('s.academy_id = ?');
    params.push(academyId);
  }
  const status = req.query.status ? String(req.query.status) : '';
  if (status) {
    if (!STATUS_VALUES.includes(status)) { res.status(400).json({ error: 'Situação inválida' }); return; }
    where.push('s.status = ?');
    params.push(status);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

  try {
    const [countRows] = await pool.execute<any[]>(
      `SELECT COUNT(*) AS total FROM suggestions s ${whereSql}`,
      params
    );
    const total = Number(countRows[0].total);

    const [rows] = await pool.execute<any[]>(
      `SELECT s.id, s.academy_id, s.title, s.content, s.status, s.created_at, s.accepted_at, s.completed_at,
              s.rejected_at, s.reject_reason,
              a.name AS academy_name, u.name AS created_by_name
       FROM suggestions s
       JOIN academies a ON a.id = s.academy_id
       LEFT JOIN users u ON u.id = s.created_by
       ${whereSql}
       ORDER BY s.created_at DESC, s.id
       LIMIT ${limitNum} OFFSET ${offset}`,
      params
    );

    res.json({ data: rows, total, page: pageNum, limit: limitNum, totalPages: Math.ceil(total / limitNum) });
  } catch (err) {
    next(err);
  }
});

// POST /api/suggestions — só o dono da academia (admin) sugere; avisa cada superusuário
router.post('/', requireAuth, requireRole('admin'), async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  const { userId, academyId } = req.user!;
  if (!academyId) { res.status(403).json({ error: 'Usuário não vinculado a uma academia' }); return; }

  const title = typeof req.body.title === 'string' ? req.body.title.trim() : req.body.title;
  const content = typeof req.body.content === 'string' ? req.body.content.trim() : req.body.content;
  const errors = validate({ title, content }, {
    title: { required: true, type: 'string', maxLength: 255 },
    content: { required: true, type: 'string', maxLength: 5000 },
  });
  if (errors.length) { res.status(400).json({ error: errors[0] }); return; }

  const id = crypto.randomUUID();
  try {
    await withTransaction(async (conn) => {
      await conn.execute(
        'INSERT INTO suggestions (id, academy_id, title, content, created_by) VALUES (?,?,?,?,?)',
        [id, academyId, title, content, userId]
      );
      await conn.execute(
        `INSERT INTO suggestion_notices (id, suggestion_id, user_id, type)
         SELECT UUID(), ?, u.id, 'created' FROM users u WHERE u.role = 'superuser'`,
        [id]
      );
    });
    res.status(201).json({ id });
  } catch (err) {
    next(err);
  }
});

// PUT /api/suggestions/:id/status — superusuário aceita e, depois, conclui, avisando o(s) dono(s) da
// academia; ou recusa, sem aviso (a situação e o motivo aparecem só na lista de sugestões)
router.put('/:id/status', requireAuth, requireRole('superuser'), async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  const { userId } = req.user!;
  const id = String(req.params.id);
  const status = req.body.status;

  if (status === 'Rejected') {
    const errors = validate({ reason: req.body.reason }, { reason: { type: 'string', maxLength: 500 } });
    if (errors.length) { res.status(400).json({ error: errors[0] }); return; }
  }
  const reason = typeof req.body.reason === 'string' ? req.body.reason.trim() || null : null;

  // Só a transição a partir da situação anterior é aceita. O WHERE é a trava contra dois
  // superusuários clicando juntos: o segundo não encontra a linha e não duplica o aviso.
  const transitions: Record<string, { sql: string; params: (string | null)[]; notice: string | null }> = {
    Accepted: {
      sql: `UPDATE suggestions SET status = 'Accepted', accepted_at = NOW(), accepted_by = ? WHERE id = ? AND status = 'Pending'`,
      params: [userId, id],
      notice: 'accepted',
    },
    Done: {
      sql: `UPDATE suggestions SET status = 'Done', completed_at = NOW(), completed_by = ? WHERE id = ? AND status = 'Accepted'`,
      params: [userId, id],
      notice: 'done',
    },
    Rejected: {
      sql: `UPDATE suggestions SET status = 'Rejected', rejected_at = NOW(), rejected_by = ?, reject_reason = ? WHERE id = ? AND status = 'Pending'`,
      params: [userId, reason, id],
      notice: null,
    },
  };
  const transition = status === 'Accepted' || status === 'Done' || status === 'Rejected' ? transitions[status] : null;
  if (!transition) { res.status(400).json({ error: 'Situação inválida' }); return; }

  try {
    const updated = await withTransaction(async (conn) => {
      const [result] = await conn.execute<any>(transition.sql, transition.params);
      if (result.affectedRows === 0) return false;
      if (!transition.notice) return true;
      await conn.execute(
        `INSERT INTO suggestion_notices (id, suggestion_id, user_id, type)
         SELECT UUID(), s.id, u.id, ? FROM suggestions s
         JOIN users u ON u.academy_id = s.academy_id AND u.role = 'admin'
         WHERE s.id = ?`,
        [transition.notice, id]
      );
      return true;
    });
    if (!updated) {
      const [rows] = await pool.execute<any[]>('SELECT id FROM suggestions WHERE id = ?', [id]);
      if (!rows[0]) { res.status(404).json({ error: 'Sugestão não encontrada' }); return; }
      res.status(409).json({ error: 'A situação desta sugestão já foi alterada. Atualize a lista.' });
      return;
    }
    res.status(204).send();
  } catch (err) {
    next(err);
  }
});

// GET /api/suggestions/notices/pending — avisos que o usuário logado ainda não marcou como lidos
router.get('/notices/pending', requireAuth, requireRole('admin', 'superuser'), async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const [rows] = await pool.execute<any[]>(
      `SELECT n.id, n.type, n.created_at, s.title, s.content, a.name AS academy_name, u.name AS created_by_name
       FROM suggestion_notices n
       JOIN suggestions s ON s.id = n.suggestion_id
       JOIN academies a ON a.id = s.academy_id
       LEFT JOIN users u ON u.id = s.created_by
       WHERE n.user_id = ? AND n.read_at IS NULL
       ORDER BY n.created_at ASC, n.type ASC`,
      [req.user!.userId]
    );
    res.json({ data: rows });
  } catch (err) {
    next(err);
  }
});

// POST /api/suggestions/notices/:id/read — marca como lido (idempotente); só o próprio aviso
router.post('/notices/:id/read', requireAuth, requireRole('admin', 'superuser'), async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    await pool.execute(
      'UPDATE suggestion_notices SET read_at = NOW() WHERE id = ? AND user_id = ? AND read_at IS NULL',
      [String(req.params.id), req.user!.userId]
    );
    res.status(204).send();
  } catch (err) {
    next(err);
  }
});

export default router;
