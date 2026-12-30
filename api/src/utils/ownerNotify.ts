import { Request } from 'express';
import pool from '../db';
import { sendMail } from './mailer';

/**
 * Avisos por e-mail para os donos do NexDojo sobre eventos comerciais: academia nova, pagamento
 * confirmado, upgrade, downgrade, troca de plano e cancelamento.
 *
 * Destinatários: NEXDOJO_NOTIFY_EMAILS no api/.env (separados por vírgula) ou, sem ela, a lista
 * padrão abaixo. NEXDOJO_NOTIFY_EMAILS=off desliga os avisos.
 *
 * Nunca derruba nem atrasa a operação: o envio roda em segundo plano e uma falha só vai para o
 * console (ex.: SMTP não configurado).
 */

const DEFAULT_RECIPIENTS = ['tidomingues@yahoo.com.br', 'contato@tnadigital.com.br'];

export type OwnerEvent = 'academy_created' | 'payment_received' | 'upgrade' | 'downgrade' | 'plan_changed' | 'canceled';

const TITLES: Record<OwnerEvent, string> = {
  academy_created:  'Academia nova',
  payment_received: 'Pagamento recebido',
  upgrade:          'Upgrade de plano',
  downgrade:        'Downgrade de plano',
  plan_changed:     'Troca de plano',
  canceled:         'Assinatura cancelada',
};

const COLORS: Record<OwnerEvent, string> = {
  academy_created:  '#4f46e5',
  payment_received: '#059669',
  upgrade:          '#059669',
  downgrade:        '#d97706',
  plan_changed:     '#4f46e5',
  canceled:         '#dc2626',
};

function recipients(): string[] {
  const raw = process.env.NEXDOJO_NOTIFY_EMAILS;
  if (raw === undefined || raw.trim() === '') return DEFAULT_RECIPIENTS;
  if (raw.trim().toLowerCase() === 'off') return [];
  return raw.split(',').map(s => s.trim()).filter(Boolean);
}

/** Marca de ambiente no assunto, para o aviso do QAS não ser confundido com o de produção. */
function envTag(): string {
  const url = (process.env.FRONTEND_URL || '').toLowerCase();
  if (url.includes('qas.')) return '[QAS] ';
  if (!url || url.includes('localhost') || url.includes('127.0.0.1')) return '[LOCAL] ';
  return '';
}

const esc = (v: unknown): string =>
  String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export const brl = (v: number | null | undefined): string =>
  v === null || v === undefined ? '—' : Number(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

export const dateBr = (d: string | null | undefined): string => {
  if (!d) return '—';
  const [y, m, day] = String(d).slice(0, 10).split('-');
  return day && m && y ? `${day}/${m}/${y}` : String(d);
};

/** Quem fez a ação, para o corpo do e-mail ("Fulano (email) — superusuário"). */
export async function actorLabel(req?: Request): Promise<string | null> {
  const id = req?.user?.userId;
  if (!id) return null;
  try {
    const [rows] = await pool.execute<any[]>('SELECT name, email, role FROM users WHERE id = ?', [id]);
    const u = rows[0];
    if (!u) return null;
    const role = u.role === 'superuser' ? 'superusuário' : u.role === 'admin' ? 'admin da academia' : u.role;
    return `${u.name} (${u.email}) — ${role}`;
  } catch {
    return null;
  }
}

/**
 * Envia o aviso. `details` vira uma tabela "rótulo: valor"; valores vazios são omitidos.
 * Não espera o envio: chamar sem await.
 */
export function notifyOwners(event: OwnerEvent, academyId: string, details: Record<string, string | null | undefined>): void {
  const to = recipients();
  if (!to.length) return;

  void (async () => {
    try {
      const [rows] = await pool.execute<any[]>(
        'SELECT name, owner_name, email, phone FROM academies WHERE id = ?',
        [academyId]
      );
      const acad = rows[0] ?? {};
      const title = TITLES[event];
      const all: Record<string, string | null | undefined> = {
        'Academia': acad.name ?? academyId,
        'Responsável': acad.owner_name,
        'E-mail da academia': acad.email,
        'Telefone': acad.phone,
        ...details,
      };
      const lines = Object.entries(all)
        .filter(([, v]) => v !== null && v !== undefined && String(v).trim() !== '')
        .map(([k, v]) => `
          <tr>
            <td style="padding:6px 12px 6px 0;color:#6b7280;white-space:nowrap;vertical-align:top;">${esc(k)}</td>
            <td style="padding:6px 0;color:#111827;font-weight:600;">${esc(v)}</td>
          </tr>`)
        .join('');
      const when = new Date().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' });

      await sendMail({
        to: to.join(', '),
        subject: `${envTag()}NexDojo — ${title}: ${acad.name ?? academyId}`,
        html: `
          <div style="font-family: Arial, sans-serif; padding: 24px; color: #1f2937; max-width: 560px; margin: 0 auto;">
            <h2 style="color:${COLORS[event]};margin:0 0 16px;">${esc(title)}</h2>
            <table style="border-collapse:collapse;font-size:14px;">${lines}</table>
            <hr style="border:none;border-top:1px solid #e5e7eb;margin:24px 0;" />
            <p style="font-size:12px;color:#6b7280;">${esc(when)} (horário de Brasília) · ${esc(envTag().trim() || 'Produção')}</p>
            <p style="font-size:12px;color:#6b7280;">Aviso automático do NexDojo para a equipe. Detalhes em Logs do Sistema.</p>
          </div>
        `,
      });
    } catch (err: any) {
      console.error(`[notify] Falha ao enviar aviso "${event}" (${academyId}):`, err?.message);
    }
  })();
}
