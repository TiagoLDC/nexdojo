import { Router, Request, Response, NextFunction } from 'express';
import { getAcademyPlan, planHas, featureError, academyPlanSummary } from '../utils/systemPlan';
import crypto from 'crypto';
import pool from '../db';
import { requireAuth } from '../middleware/auth';
import { requireRole } from '../middleware/requireRole';
import { getAcademyId } from '../utils/academyScope';
import { validate } from '../utils/validate';
import { withTransaction } from '../utils/withTransaction';
import { logAudit } from '../utils/auditLog';
import { invalidateLicense } from '../utils/license';

const router = Router();

function mapPlans(rows: any[]) {
  return rows.map(p => ({
    id: p.id,
    name: p.name,
    durationMonths: p.duration_months,
    billingCycleMonths: p.billing_cycle_months ?? 1,
    classesPerWeek: p.classes_per_week,
    price: parseFloat(p.price),
    category: p.category,
    description: p.description,
  }));
}

// GET /api/academies — superuser: lista todas; admin: apenas a própria
router.get('/', requireAuth, async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    if (req.user!.role === 'superuser') {
      const [rows] = await pool.execute<any[]>(
        `SELECT a.*, sp.name AS system_plan_name FROM academies a
           LEFT JOIN system_plans sp ON sp.id = a.system_plan_id ORDER BY a.name ASC`
      );
      res.json({ data: rows, total: (rows as any[]).length });
      return;
    }

    const academyId = req.user!.academyId;
    if (!academyId) { res.status(403).json({ error: 'Sem academia associada' }); return; }

    const [rows] = await pool.execute<any[]>('SELECT * FROM academies WHERE id = ?', [academyId]);
    res.json({ data: rows, total: (rows as any[]).length });
  } catch (err) {
    next(err);
  }
});

// GET /api/academies/by-alias/:alias — público (login direto por alias)
router.get('/by-alias/:alias', async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const [rows] = await pool.execute<any[]>(
      'SELECT id, name, alias, logo, owner_name AS ownerName FROM academies WHERE alias = ?',
      [String(req.params.alias).toLowerCase().trim()]
    );
    if (!rows[0]) { res.status(404).json({ error: 'Academia não encontrada' }); return; }
    res.json(rows[0]);
  } catch (err) {
    next(err);
  }
});

// GET /api/academies/:id/belt-ranks/public — público (sem auth): nome/cor/ordem das faixas
// do esporte da academia, para o formulário de auto-cadastro (LoginView) colorir o seletor
// de faixa antes de o usuário ter sessão. Sem meses/aulas/graus — não é dado sensível.
router.get('/:id/belt-ranks/public', async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const [academyRows] = await pool.execute<any[]>('SELECT sport_id FROM academies WHERE id = ?', [req.params.id]);
    if (!academyRows[0]) { res.status(404).json({ error: 'Academia não encontrada' }); return; }

    const sportId = academyRows[0].sport_id;
    if (!sportId) { res.json({ data: [] }); return; }

    const [rows] = await pool.execute<any[]>(
      'SELECT id, name, color_key, order_index FROM belt_ranks WHERE sport_id = ? ORDER BY order_index ASC',
      [sportId]
    );
    res.json({ data: rows });
  } catch (err) {
    next(err);
  }
});

// GET /api/academies/:id
router.get('/:id', requireAuth, async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  const { role, academyId: tokenAcademyId } = req.user!;

  if (role !== 'superuser' && tokenAcademyId !== req.params.id) {
    res.status(403).json({ error: 'Sem permissão para acessar esta academia' });
    return;
  }

  try {
    const [rows] = await pool.execute<any[]>('SELECT * FROM academies WHERE id = ?', [req.params.id]);
    if (!rows[0]) { res.status(404).json({ error: 'Academia não encontrada' }); return; }
    const academy = rows[0];
    // graduation_rules descontinuado (ver PLANO_GRADUACAO.md Fase 9) — coluna mantida no
    // banco como histórico, mas fora do contrato da API desde 12/08/2026.
    delete academy.graduation_rules;
    const [planRows] = await pool.execute<any[]>(
      'SELECT * FROM academy_plans WHERE academy_id = ? ORDER BY price ASC',
      [req.params.id]
    );
    academy.plans = mapPlans(planRows as any[]);
    academy.system_plan = await academyPlanSummary(academy.id);
    res.json(academy);
  } catch (err) {
    next(err);
  }
});

// PUT /api/academies/:id — atualizar configurações
router.put('/:id', requireAuth, requireRole('admin', 'superuser'), async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  const { role, academyId: tokenAcademyId } = req.user!;

  if (role !== 'superuser' && tokenAcademyId !== req.params.id) {
    res.status(403).json({ error: 'Sem permissão para editar esta academia' });
    return;
  }

  const errors = validate(req.body, {
    name:                   { type: 'string', maxLength: 255 },
    email:                  { type: 'email' },
    alias:                  { type: 'string', maxLength: 100 },
    absence_limit:          { type: 'number', min: 0 },
    payment_warning_days:   { type: 'number', min: 0 },
    current_plan:           { enum: ['Free', 'Silver', 'Gold', 'Black Belt', 'VIP'] },
    plan_status:            { enum: ['Active', 'Expired', 'Trial', 'Suspended', 'Canceled'] },
    pix_type:               { enum: ['CPF', 'CNPJ', 'E-mail', 'Telefone', 'Aleatória'] },
  });
  if (errors.length) { res.status(400).json({ error: errors[0] }); return; }

  const ALLOWED = [
    'name', 'alias', 'logo', 'owner_name', 'email', 'phone',
    'cep', 'address', 'address_number', 'absence_limit',
    'pix_key', 'pix_type', 'bank_name', 'bank_agency', 'bank_account',
    'current_plan', 'plan_status', 'plan_expiration_date', 'payment_warning_days',
    'qr_code_presenca', 'kimono_loan_enabled', 'turnstile_enabled', 'turnstile_secullum',
    'auto_inactivate_overdue_days', 'license_grace_days',
  ];

  // Tolerância depois do vencimento da licença antes do bloqueio (utils/license.ts).
  if (req.body.license_grace_days !== undefined && req.body.license_grace_days !== null) {
    const g = Number(req.body.license_grace_days);
    if (!Number.isInteger(g) || g < 0 || g > 60) {
      res.status(400).json({ error: 'Tolerância antes do bloqueio deve ser um número inteiro de 0 a 60 dias' });
      return;
    }
    req.body.license_grace_days = g;
  } else {
    delete req.body.license_grace_days;
  }

  // Vazio = desligado (0). Inteiro: a regra compara dias de calendário.
  if (req.body.auto_inactivate_overdue_days !== undefined) {
    const d = Number(req.body.auto_inactivate_overdue_days || 0);
    if (!Number.isInteger(d) || d < 0 || d > 365) {
      res.status(400).json({ error: 'Dias para inativação automática devem ser um número inteiro entre 0 e 365' });
      return;
    }
    req.body.auto_inactivate_overdue_days = d;
  }

  if (req.body.kimono_loan_enabled !== undefined) {
    req.body.kimono_loan_enabled = req.body.kimono_loan_enabled ? 1 : 0;
  }
  if (req.body.turnstile_enabled !== undefined) {
    req.body.turnstile_enabled = req.body.turnstile_enabled ? 1 : 0;
  }
  if (req.body.turnstile_secullum !== undefined) {
    req.body.turnstile_secullum = req.body.turnstile_secullum ? 1 : 0;
  }

  // Licença do NexDojo (plano, situação e vencimento): só o superusuário ou o pagamento no Asaas
  // (utils/nexdojoBilling.ts) mudam. O admin salva as Configurações mandando a academia inteira,
  // então os campos são ignorados em silêncio, sem 403.
  const LICENSE_FIELDS = ['current_plan', 'plan_status', 'plan_expiration_date', 'license_grace_days'];
  const fields = Object.keys(req.body).filter(k => ALLOWED.includes(k) && (role === 'superuser' || !LICENSE_FIELDS.includes(k)));

  // Ligar um módulo exige que o plano do sistema o inclua (utils/systemPlan.ts). Desligar sempre pode.
  const turningOn: [string, boolean][] = [
    ['turnstile', fields.includes('turnstile_enabled') && !!req.body.turnstile_enabled],
    ['kimono_loans', fields.includes('kimono_loan_enabled') && !!req.body.kimono_loan_enabled],
    ['auto_inactivation', fields.includes('auto_inactivate_overdue_days') && Number(req.body.auto_inactivate_overdue_days) > 0],
  ];
  if (turningOn.some(([, on]) => on)) {
    // Só conta como "ligar" o que estava desligado: as Configurações mandam a academia inteira,
    // e um módulo que já estava ligado não pode travar o salvamento das outras opções.
    const [cur] = await pool.execute<any[]>(
      'SELECT turnstile_enabled, kimono_loan_enabled, auto_inactivate_overdue_days FROM academies WHERE id = ?',
      [req.params.id]
    );
    const wasOn: Record<string, boolean> = {
      turnstile: !!cur[0]?.turnstile_enabled,
      kimono_loans: !!cur[0]?.kimono_loan_enabled,
      auto_inactivation: Number(cur[0]?.auto_inactivate_overdue_days ?? 0) > 0,
    };
    const plan = await getAcademyPlan(String(req.params.id));
    const missing = turningOn.find(([key, on]) => on && !wasOn[key] && !planHas(plan, key));
    if (missing) { res.status(403).json({ error: featureError(plan, missing[0]), code: 'plan_feature', feature: missing[0] }); return; }
  }
  const hasPlans = Array.isArray(req.body.plans);

  if (!fields.length && !hasPlans) { res.status(400).json({ error: 'Nenhum campo válido para atualizar' }); return; }

  try {
    const [existing] = await pool.execute<any[]>('SELECT id FROM academies WHERE id = ?', [req.params.id]);
    if (!existing[0]) { res.status(404).json({ error: 'Academia não encontrada' }); return; }

    if (req.body.alias !== undefined) {
      const newAlias = String(req.body.alias).toLowerCase().trim();
      const [aliasConflict] = await pool.execute<any[]>(
        'SELECT id FROM academies WHERE alias = ? AND id != ?',
        [newAlias, req.params.id]
      );
      if ((aliasConflict as any[]).length) { res.status(409).json({ error: 'Alias já está em uso' }); return; }
      req.body.alias = newAlias;
    }

    // Ligar/desligar a catraca muda o que acontece na porta da academia: fica no audit_log.
    // A opção do Secullum decide quem trava o aluno atrasado (NexDojo ou Secullum): idem.
    let catracaAntes: boolean | null = null;
    let secullumAntes: boolean | null = null;
    // Inativação automática por mensalidade vencida muda a matrícula de alunos sem ninguém clicar: idem.
    let inativarAntes: number | null = null;
    if (fields.includes('auto_inactivate_overdue_days')) {
      const [r] = await pool.execute<any[]>('SELECT auto_inactivate_overdue_days FROM academies WHERE id = ?', [req.params.id]);
      inativarAntes = Number(r[0]?.auto_inactivate_overdue_days ?? 0);
    }
    if (fields.includes('turnstile_enabled') || fields.includes('turnstile_secullum')) {
      const [r] = await pool.execute<any[]>('SELECT turnstile_enabled, turnstile_secullum FROM academies WHERE id = ?', [req.params.id]);
      if (fields.includes('turnstile_enabled')) catracaAntes = !!r[0]?.turnstile_enabled;
      if (fields.includes('turnstile_secullum')) secullumAntes = !!r[0]?.turnstile_secullum;
    }

    if (fields.length) {
      const set    = fields.map(f => `${f} = ?`).join(', ');
      const values = fields.map(f => req.body[f] ?? null);
      await pool.execute(
        `UPDATE academies SET ${set} WHERE id = ?`,
        [...values, req.params.id]
      );
    }

    if (hasPlans) {
      await pool.execute('DELETE FROM academy_plans WHERE academy_id = ?', [req.params.id]);
      for (const plan of req.body.plans) {
        const planId = plan.id && plan.id.length > 4 ? plan.id : `plan_${Math.random().toString(36).substr(2, 9)}`;
        // interceptor converte camelCase→snake_case antes de enviar, então lemos snake_case aqui
        const durationMonths = plan.duration_months ?? plan.durationMonths ?? null;
        const classesPerWeek = plan.classes_per_week ?? plan.classesPerWeek ?? null;
        await pool.execute(
          `INSERT INTO academy_plans (id, academy_id, name, duration_months, classes_per_week, price, category, description)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            planId,
            req.params.id,
            plan.name,
            durationMonths,
            classesPerWeek,
            plan.price ?? null,
            plan.category ?? null,
            plan.description ?? null,
          ]
        );
      }
    }

    if (catracaAntes !== null && catracaAntes !== !!req.body.turnstile_enabled) {
      await logAudit(req, {
        action: req.body.turnstile_enabled ? 'turnstile.module_enabled' : 'turnstile.module_disabled',
        entityType: 'academy', entityId: String(req.params.id), academyId: String(req.params.id),
      });
    }
    if (secullumAntes !== null && secullumAntes !== !!req.body.turnstile_secullum) {
      await logAudit(req, {
        action: req.body.turnstile_secullum ? 'turnstile.secullum_enabled' : 'turnstile.secullum_disabled',
        entityType: 'academy', entityId: String(req.params.id), academyId: String(req.params.id),
      });
    }

    if (inativarAntes !== null && inativarAntes !== req.body.auto_inactivate_overdue_days) {
      await logAudit(req, {
        action: 'academy.auto_inactivate_change',
        entityType: 'academy', entityId: String(req.params.id), academyId: String(req.params.id),
        details: { from: inativarAntes, to: req.body.auto_inactivate_overdue_days },
      });
    }

    const [rows] = await pool.execute<any[]>('SELECT * FROM academies WHERE id = ?', [req.params.id]);
    const academy = rows[0];
    delete academy.graduation_rules;
    const [planRows] = await pool.execute<any[]>(
      'SELECT * FROM academy_plans WHERE academy_id = ? ORDER BY price ASC',
      [req.params.id]
    );
    academy.plans = mapPlans(planRows as any[]);
    academy.system_plan = await academyPlanSummary(academy.id);
    invalidateLicense(academy.id);
    res.json(academy);
  } catch (err) {
    next(err);
  }
});

// GET /api/academies/:id/belt-settings — template de faixas do esporte + linhas cruas de
// configuração da academia (0..N por faixa — mais de 1 quando segmentada por idade ou grau).
router.get('/:id/belt-settings', requireAuth, async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  const { role, academyId: tokenAcademyId } = req.user!;

  if (role !== 'superuser' && tokenAcademyId !== req.params.id) {
    res.status(403).json({ error: 'Sem permissão para acessar esta academia' });
    return;
  }

  try {
    const [academyRows] = await pool.execute<any[]>('SELECT sport_id FROM academies WHERE id = ?', [req.params.id]);
    if (!academyRows[0]) { res.status(404).json({ error: 'Academia não encontrada' }); return; }

    const sportId = academyRows[0].sport_id;
    if (!sportId) {
      // Academia ainda sem esporte definido (pendente de migração de dados) — sem faixas para configurar.
      res.json({ sport: null, belt_ranks: [], belt_settings: [] });
      return;
    }

    const [sportRows] = await pool.execute<any[]>('SELECT id, name, slug, youth_max_age FROM sports WHERE id = ?', [sportId]);
    const [rankRows] = await pool.execute<any[]>(
      'SELECT * FROM belt_ranks WHERE sport_id = ? ORDER BY order_index ASC',
      [sportId]
    );
    const [settingRows] = await pool.execute<any[]>(
      'SELECT * FROM academy_belt_settings WHERE academy_id = ?',
      [req.params.id]
    );

    res.json({ sport: sportRows[0] ?? null, belt_ranks: rankRows, belt_settings: settingRows });
  } catch (err) {
    next(err);
  }
});

// PUT /api/academies/:id/belt-settings — substitui a configuração completa de meses/aulas
// (e, opcionalmente, segmentação por idade ou por grupo de grau) de todas as faixas do
// esporte da academia. O payload sempre traz o conjunto completo de faixas (contrato já
// seguido pelo frontend hoje) — cada faixa pode vir como 1 linha (sem segmentação), 2 linhas
// com age_segment ('under_limit'/'over_limit'), ou 2+ linhas com degree_segment_min/max.
router.put('/:id/belt-settings', requireAuth, requireRole('admin', 'superuser'), async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  const { role, academyId: tokenAcademyId } = req.user!;

  if (role !== 'superuser' && tokenAcademyId !== req.params.id) {
    res.status(403).json({ error: 'Sem permissão para editar esta academia' });
    return;
  }

  const settings = req.body.settings;
  if (!Array.isArray(settings)) { res.status(400).json({ error: 'settings deve ser uma lista' }); return; }

  try {
    const [academyRows] = await pool.execute<any[]>('SELECT sport_id FROM academies WHERE id = ?', [req.params.id]);
    if (!academyRows[0]) { res.status(404).json({ error: 'Academia não encontrada' }); return; }

    const sportId = academyRows[0].sport_id;
    if (!sportId) { res.status(409).json({ error: 'Academia ainda sem esporte definido' }); return; }

    const [sportRows] = await pool.execute<any[]>('SELECT id, name, slug, youth_max_age FROM sports WHERE id = ?', [sportId]);
    const youthMaxAge: number | null = sportRows[0]?.youth_max_age ?? null;

    // Agrupa por faixa, validando que cada belt_rank_id pertence ao esporte da academia.
    const groups = new Map<string, any[]>();
    for (const item of settings) {
      if (!item.belt_rank_id) { res.status(400).json({ error: 'belt_rank_id é obrigatório em cada item' }); return; }
      const [rankCheck] = await pool.execute<any[]>(
        'SELECT id, degree_count FROM belt_ranks WHERE id = ? AND sport_id = ?',
        [item.belt_rank_id, sportId]
      );
      if (!rankCheck[0]) { res.status(400).json({ error: `Faixa inválida para o esporte desta academia: ${item.belt_rank_id}` }); return; }
      if (!groups.has(item.belt_rank_id)) groups.set(item.belt_rank_id, []);
      groups.get(item.belt_rank_id)!.push({ ...item, __degreeCount: rankCheck[0].degree_count });
    }

    // Valida a "forma" de cada grupo (única / segmentada por idade / segmentada por grau).
    for (const [beltRankId, rows] of groups) {
      const hasAge = rows.some(r => r.age_segment != null);
      const hasDegree = rows.some(r => r.degree_segment_min != null || r.degree_segment_max != null);

      if (hasAge && hasDegree) {
        res.status(400).json({ error: `Faixa ${beltRankId}: não é possível combinar segmentação por idade e por grau na mesma faixa` });
        return;
      }

      if (hasAge) {
        const hasUnder = rows.some(r => r.age_segment === 'under_limit');
        const hasOver = rows.some(r => r.age_segment === 'over_limit');
        if (rows.length !== 2 || !hasUnder || !hasOver) {
          res.status(400).json({ error: `Faixa ${beltRankId}: segmentação por idade exige exatamente 2 linhas (under_limit e over_limit)` });
          return;
        }
        if (youthMaxAge == null) {
          res.status(409).json({ error: 'Defina a idade limite infanto-juvenil do esporte antes de segmentar um critério por idade' });
          return;
        }
      } else if (hasDegree) {
        const degreeCount = rows[0].__degreeCount;
        if (degreeCount <= 4) {
          res.status(400).json({ error: `Faixa ${beltRankId}: segmentação por grau só é permitida em faixas com mais de 4 graus` });
          return;
        }
        if (rows.some(r => r.degree_segment_min == null || r.degree_segment_max == null)) {
          res.status(400).json({ error: `Faixa ${beltRankId}: degree_segment_min e degree_segment_max devem ser preenchidos juntos` });
          return;
        }
        const sorted = [...rows].sort((a, b) => a.degree_segment_min - b.degree_segment_min);
        for (let i = 1; i < sorted.length; i++) {
          if (sorted[i].degree_segment_min <= sorted[i - 1].degree_segment_max) {
            res.status(400).json({ error: `Faixa ${beltRankId}: faixas de grau sobrepostas` });
            return;
          }
        }
      } else if (rows.length !== 1) {
        res.status(400).json({ error: `Faixa ${beltRankId}: sem segmentação, deve haver exatamente 1 linha de critério` });
        return;
      }
    }

    // Sem UNIQUE(academy_id, belt_rank_id) (removido para permitir múltiplas linhas por
    // faixa) — troca o upsert antigo por "apaga tudo daquela faixa e reinsere", seguro porque
    // o payload sempre traz o conjunto completo de faixas da academia a cada salvamento.
    await withTransaction(async (conn) => {
      for (const [beltRankId, rows] of groups) {
        await conn.execute('DELETE FROM academy_belt_settings WHERE academy_id = ? AND belt_rank_id = ?', [req.params.id, beltRankId]);
        for (const row of rows) {
          await conn.execute(
            `INSERT INTO academy_belt_settings
               (id, academy_id, belt_rank_id, months_required, months_required_days, classes_required,
                warn_before_months, warn_before_classes, age_segment, degree_segment_min, degree_segment_max)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              crypto.randomUUID(), req.params.id, beltRankId,
              row.months_required ?? null, row.months_required_days ?? null, row.classes_required ?? null,
              row.warn_before_months ?? null, row.warn_before_classes ?? null,
              row.age_segment ?? null, row.degree_segment_min ?? null, row.degree_segment_max ?? null,
            ]
          );
        }
      }
    });

    const [rankRows] = await pool.execute<any[]>('SELECT * FROM belt_ranks WHERE sport_id = ? ORDER BY order_index ASC', [sportId]);
    const [settingRows] = await pool.execute<any[]>('SELECT * FROM academy_belt_settings WHERE academy_id = ?', [req.params.id]);
    res.json({ sport: sportRows[0] ?? null, belt_ranks: rankRows, belt_settings: settingRows });
  } catch (err) {
    next(err);
  }
});

export default router;
