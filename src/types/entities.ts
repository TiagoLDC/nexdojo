import {
  Belt,
  Gender,
  MaritalStatus,
  StudentStatus,
  MemberStatus,
  SenderRole,
  SystemPlanName,
  PlanStatus,
  PixType,
  CalendarEventType,
  ClassSessionStatus,
  RecycleBinItemType,
  TransactionType,
  TransactionStatus,
} from './common';

// ── Shared ────────────────────────────────────────────────────────────────

export interface ClassSchedule {
  dayOfWeek: number;
  startTime: string;
  endTime: string;
}

// ── Sports & Belt Ranks (ver PLANO_GRADUACAO.md) ───────────────────────────
// GraduationRules/GraduationGroupRules (baldes fixos kids/white/intermediate/black,
// 1 métrica por academia) foram removidos em 12/08/2026 — substituídos por
// academy_belt_settings (meses/aulas por faixa individual). Zero consumidores
// restantes depois da migração das Fases 6-8.

export type BeltCategory = 'kids' | 'adult' | 'both';

export interface Sport {
  id: string;
  name: string;
  slug: string;
  active: boolean;
  youthMaxAge?: number | null;
}

export interface BeltRank {
  id: string;
  sportId: string;
  name: string;
  colorKey: string;
  orderIndex: number;
  degreeCount: number;
  category: BeltCategory;
  minAge?: number;
  maxAge?: number;
}

// Segmento de idade de uma linha de critério ('under_limit' = idade <= sport.youthMaxAge).
// Ausente/null = linha não segmentada por idade (comportamento original, 1 linha por faixa).
export type BeltAgeSegment = 'under_limit' | 'over_limit';

export interface AcademyBeltSetting {
  id: string;
  academyId: string;
  beltRankId: string;
  monthsRequired?: number | null;
  monthsRequiredDays?: number | null;
  classesRequired?: number | null;
  warnBeforeMonths?: number | null;
  warnBeforeClasses?: number | null;
  ageSegment?: BeltAgeSegment | null;
  degreeSegmentMin?: number | null;
  degreeSegmentMax?: number | null;
}

// ── Announcements (Comunicados) ─────────────────────────────────────────────

export interface Announcement {
  id: string;
  academyId: string;
  title: string;
  content: string;
  targetAll: boolean;
  createdBy: string;
  createdByName?: string;
  createdAt: string;
  beltRanks?: Pick<BeltRank, 'id' | 'name' | 'colorKey'>[];
  readCount?: number;
  totalRecipients?: number;
}

// Formato usado na fila do dashboard (endpoint /pending) — sem os campos de gestão do admin
export interface PendingAnnouncement {
  id: string;
  title: string;
  content: string;
  createdAt: string;
  createdByName?: string;
}

// ── Sugestões (dono da academia → superusuários) ────────────────────────────

/** Accepted = em desenvolvimento; Done = em produção */
export type SuggestionStatus = 'Pending' | 'Accepted' | 'Done' | 'Rejected';

export interface Suggestion {
  id: string;
  academyId: string;
  academyName: string;
  title: string;
  content: string;
  status: SuggestionStatus;
  createdAt: string;
  createdByName?: string | null;
  acceptedAt?: string | null;
  completedAt?: string | null;
  rejectedAt?: string | null;
  rejectReason?: string | null;
}

// Aviso obrigatório ainda não lido pelo usuário logado
export interface SuggestionNotice {
  id: string;
  type: 'created' | 'accepted' | 'done';
  title: string;
  content: string;
  academyName: string;
  createdByName?: string | null;
  createdAt: string;
}

// ── Justificativa de falta ──────────────────────────────────────────────────

export type AbsenceJustificationStatus = 'Pending' | 'Approved' | 'Rejected';

export interface AbsenceJustification {
  id: string;
  academyId: string;
  studentId: string;
  /** Dia da falta — 'YYYY-MM-DD' */
  date: string;
  reason: string;
  status: AbsenceJustificationStatus;
  reviewNote?: string | null;
  reviewedAt?: string | null;
  reviewedByName?: string | null;
  /** Presença gerada quando a justificativa é aceita (null nas pendentes e recusadas) */
  attendanceRecordId?: string | null;
  createdAt: string;
  createdByName?: string | null;
  // Vindos do JOIN com students, para a fila de análise do professor
  studentName?: string;
  belt?: Belt;
  stripes?: number;
}

// ── Documents & Graduation ────────────────────────────────────────────────

export interface StudentDocument {
  id: string;
  name: string;
  type: string;
  size: number;
  base64: string;
  uploadedAt: string;
}

export interface GraduationHistoryItem {
  id: string;
  previousBelt: Belt;
  newBelt: Belt;
  previousStripes: number;
  newStripes: number;
  date: string;
  instructorId?: string;
  notes?: string;
}

// ── Student ───────────────────────────────────────────────────────────────

export interface Student {
  id: string;
  academyId: string;
  name: string;
  photo?: string;
  belt: Belt;
  stripes: number;
  lastGraduationDate?: string;
  graduationHistory?: GraduationHistoryItem[];
  birthDate: string;
  gender?: Gender;
  phone?: string;
  email?: string;
  cpf?: string;
  rg?: string;
  weight?: string;
  height?: string;
  bloodType?: string;
  emergencyContact?: string;
  emergencyPhone?: string;
  cep?: string;
  address?: string;
  addressNumber?: string;
  guardianName?: string;
  guardianPhone?: string;
  guardianEmail?: string;
  guardianCpf?: string;
  guardianRg?: string;
  guardianRelation?: string;
  guardianProfession?: string;
  medicalNotes?: string;
  documents?: StudentDocument[];
  totalClasses: number;
  totalHours: number;
  classesSinceGraduation: number;
  hoursSinceGraduation: number;
  lastAttendance?: string;
  absentCount: number;
  status: StudentStatus;
  /**
   * Acesso bloqueado pela academia — decisão deliberada do admin, distinta de `status`, que
   * descreve a matrícula (evasão/inatividade) e alimenta o relatório de retorno. Bloquear
   * também inativa a matrícula, mas só esta marca diz que foi de propósito.
   */
  accessBlocked?: boolean;
  /**
   * Onde a mensalidade é controlada, quando a academia tem a catraca liberada pelo Secullum
   * Academia (Academy.turnstileSecullum). 'both' (padrão): os dois travam, cada um pela sua regra.
   * 'secullum': o NexDojo não trava na catraca por mensalidade e o vencimento vem do Secullum.
   */
  tuitionControl?: 'both' | 'secullum' | 'nexdojo';
  joinDate: string;
  absenceLimit?: number;
  customAbsenceLimit?: string;
  nextPaymentDate?: string;
  planId?: string;
  createdAt?: string;
  addressCep?: string;
  addressCity?: string;
  addressState?: string;
  hasLoanedKimono?: boolean;
  kimonoLoanDate?: string | null;
}

// ── Instructor ────────────────────────────────────────────────────────────

export interface Instructor {
  id: string;
  academyId: string;
  name: string;
  photo?: string;
  belt: Belt;
  stripes: number;
  birthDate: string;
  gender?: Gender;
  maritalStatus?: MaritalStatus;
  phone?: string;
  email?: string;
  cpf?: string;
  rg?: string;
  weight?: string;
  height?: string;
  bloodType?: string;
  emergencyContact?: string;
  emergencyPhone?: string;
  cep?: string;
  address?: string;
  addressNumber?: string;
  medicalNotes?: string;
  documents?: StudentDocument[];
  status: MemberStatus;
  joinDate: string;
  specialties?: string;
  lastGraduationDate?: string;
  graduationHistory?: GraduationHistoryItem[];
  hasLoanedKimono?: boolean;
  kimonoLoanDate?: string | null;
  // Permissão administrativa: libera a tela de Alunos para este instrutor. Só admin/superuser
  // gravam (o backend remove o campo do payload de quem edita a própria ficha).
  canViewStudents?: boolean;
}

// ── Staff ─────────────────────────────────────────────────────────────────

export interface Staff {
  id: string;
  academyId: string;
  name: string;
  photo?: string;
  birthDate?: string;
  gender?: Gender;
  phone?: string;
  whatsapp?: string;
  inviteToken?: string;
  email?: string;
  cpf?: string;
  rg?: string;
  cep?: string;
  address?: string;
  addressNumber?: string;
  addressNeighborhood?: string;
  addressCity?: string;
  addressState?: string;
  status: MemberStatus;
  joinDate?: string;
  position?: string;
  medicalNotes?: string;
  documents?: StudentDocument[];
}

// ── Classes & Attendance ──────────────────────────────────────────────────

export interface ClassTemplate {
  id: string;
  academyId: string;
  name: string;
  schedules?: ClassSchedule[];
  durationMinutes: number;
  assignedStudentIds: string[];
  absenceLimit?: number;
}

export interface ClassSession {
  id: string;
  academyId: string;
  name: string;
  templateId?: string;
  date: string;
  durationMinutes: number;
  instructorId: string;
  attendanceIds: string[];
  status: ClassSessionStatus;
}

export interface AttendanceRecord {
  id: string;
  academyId: string;
  studentId: string;
  classId?: string;            // legado — opcional desde Fase 1
  date: string;
  durationMinutes: number;
  // Auditoria do novo fluxo de presença (Fase 1)
  checkInTime?: string;        // 'HH:MM:SS'
  matchedPlanId?: string;
  matchedScheduleId?: string;
  ageWarning?: boolean;
  /** Presença concedida por justificativa de falta aceita (não houve check-in) */
  justified?: boolean;
}

// ── Chat ──────────────────────────────────────────────────────────────────

export interface ChatMessage {
  id: string;
  academyId: string;
  senderId: string;
  senderName: string;
  senderRole: SenderRole;
  content: string;
  timestamp: string;
}

// ── Calendar ──────────────────────────────────────────────────────────────

export interface CalendarEvent {
  id: string;
  academyId: string;
  date: string;
  reason: string;
  type: CalendarEventType;
}

// ── Academy & Plans ───────────────────────────────────────────────────────

export interface PlanSchedule {
  id?: string;
  dayOfWeek: number;     // 0=Dom, 1=Seg, ..., 6=Sab
  startTime: string;     // 'HH:MM' ou 'HH:MM:SS'
  endTime: string;
}

export interface AcademyPlan {
  id: string;
  academyId?: string;
  name: string;
  durationMonths: number;
  // Periodicidade de pagamento: meses cobertos por cada pagamento (1, 2, 3, 6 ou 12). O preço é
  // o valor de cada pagamento, e registrar o pagamento avança o vencimento nessa medida.
  billingCycleMonths?: number;
  classesPerWeek: number;
  price: number;
  category: string;
  description?: string;
  // Novos campos (Fase 1 — Reforma de Planos/Presença)
  minAge?: number;
  maxAge?: number;
  instructorId?: string;
  active?: boolean;
  freeSchedule?: boolean;
  freeDays?: boolean;
  freeAge?: boolean;
  toleranceBeforeMinutes?: number;
  toleranceAfterStartMinutes?: number;
  schedules?: PlanSchedule[];
}

/** Plano do sistema contratado pela academia (api/src/utils/systemPlan.ts), com o uso atual. */
export interface AcademySystemPlan {
  id: string | null;
  name: string | null;
  /** Módulos liberados: announcements, chat, inventory, kimono_loans, auto_inactivation, audit_log, turnstile */
  features: string[];
  /** null = ilimitado */
  maxStudents: number | null;
  maxTeamUsers: number | null;
  isTrial: boolean;
  isPublic: boolean;
  priceMonthly: number | null;
  activeStudents: number;
  teamUsers: number;
}

export interface Academy {
  id: string;
  name: string;
  alias?: string;
  logo?: string;
  ownerName: string;
  email: string;
  cep?: string;
  address?: string;
  addressNumber?: string;
  phone?: string;
  absenceLimit?: number;
  pixKey?: string;
  pixType?: PixType;
  bankName?: string;
  bankAgency?: string;
  bankAccount?: string;
  currentPlan?: SystemPlanName;
  planStatus?: PlanStatus;
  planExpirationDate?: string;
  /** Dias de tolerância depois do vencimento da licença antes do bloqueio (padrão 3). */
  licenseGraceDays?: number;
  paymentWarningDays?: number;
  /** Dias de mensalidade vencida até inativar o aluno automaticamente; 0 = desligado. */
  autoInactivateOverdueDays?: number;
  /** Definido só na criação da academia — imutável depois (ver PLANO_GRADUACAO.md D6). */
  sportId?: string;
  qrCodePresenca?: string;
  plans?: AcademyPlan[];
  kimonoLoanEnabled?: boolean;
  /** Módulo de catraca (integração NexDojo-Catraca). Desligado, nada de catraca funciona. */
  turnstileEnabled?: boolean;
  /** Plano do sistema e uso (vem do GET /academies/:id). */
  systemPlan?: AcademySystemPlan;
  systemPlanName?: string | null;
  /** Catraca liberada pelo Secullum Academia: cada aluno diz se a mensalidade é no NexDojo ou no Secullum. */
  turnstileSecullum?: boolean;
}

// ── Kimono Loans ──────────────────────────────────────────────────────────

export interface KimonoLoan {
  id: string;
  academyId: string;
  personType: 'student' | 'instructor';
  personId: string;
  personName?: string;
  personPhoto?: string;
  personBelt?: Belt;
  personStripes?: number;
  borrowedAt: string;
  returnedAt?: string | null;
}

export interface SystemPlan {
  id: string;
  name: SystemPlanName;
  price: number;
  description: string;
  features: string[];
  color: string;
}

export interface SystemConfig {
  plans: SystemPlan[];
  maintenanceMode: boolean;
  supportEmail: string;
}

// ── Inventory ─────────────────────────────────────────────────────────────

export interface Product {
  id: string;
  academyId: string;
  name: string;
  description?: string;
  price: number;
  stock: number;
  category?: string;
  image?: string;
  createdAt: string;
}

// ── Finances ──────────────────────────────────────────────────────────────

export interface FinanceTransaction {
  id: string;
  academyId: string;
  description: string;
  amount: number;
  type: TransactionType;
  category: string;
  date: string;
  paymentMethod: string;
  status: TransactionStatus;
  studentId?: string;
  dueDate?: string;
}

// ── Recycle Bin ───────────────────────────────────────────────────────────

export interface RecycleBinItem {
  id: string;
  academyId: string;
  type: RecycleBinItemType;
  originalData: Student | Instructor | ClassTemplate;
  deletedAt: string;
}

// ── Audit Log ─────────────────────────────────────────────────────────────

export interface AuditLogEntry {
  id: string;
  academyId: string | null;
  userId: string | null;
  /** Nome do autor via JOIN em users — ausente se a conta já foi excluída */
  userName: string | null;
  userEmail: string | null;
  action: string;
  entityType: string | null;
  entityId: string | null;
  details: Record<string, unknown> | null;
  ipAddress: string | null;
  createdAt: string;
}
