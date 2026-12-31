
export type Language = 'pt' | 'en' | 'es';

export enum Belt {
  // Kids (até 15 anos)
  WHITE = 'Branca',
  GREY_WHITE = 'Cinza e Branca',
  GREY = 'Cinza',
  GREY_BLACK = 'Cinza e Preta',
  YELLOW_WHITE = 'Amarela e Branca',
  YELLOW = 'Amarela',
  YELLOW_BLACK = 'Amarela e Preta',
  ORANGE_WHITE = 'Laranja e Branca',
  ORANGE = 'Laranja',
  ORANGE_BLACK = 'Laranja e Preta',
  GREEN_WHITE = 'Verde e Branca',
  GREEN = 'Verde',
  GREEN_BLACK = 'Verde e Preta',
  // Adultos (16+ anos)
  BLUE = 'Azul',
  PURPLE = 'Roxa',
  BROWN = 'Marrom',
  BLACK = 'Preta',
  CORAL = 'Coral',
  RED = 'Vermelha'
}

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
  gender?: 'Masculino' | 'Feminino' | 'Outro';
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
  status: 'Active' | 'Inactive' | 'Dropped' | 'Pending';
  /** Acesso bloqueado pela academia — ver src/types/entities.ts, Student.accessBlocked */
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
  userId?: string | null;
  userStatus?: 'Active' | 'Pending' | 'Blocked' | null;
  hasLoanedKimono?: boolean;
  kimonoLoanDate?: string | null;
}

export interface Instructor {
  id: string;
  academyId: string;
  name: string;
  photo?: string;
  belt: Belt;
  stripes: number;
  birthDate: string;
  gender?: 'Masculino' | 'Feminino' | 'Outro';
  maritalStatus?: 'Solteiro' | 'Casado' | 'Divorciado' | 'Viúvo' | 'Outro';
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
  status: 'Active' | 'Inactive' | 'Pending';
  joinDate: string;
  specialties?: string;
  lastGraduationDate?: string;
  graduationHistory?: GraduationHistoryItem[];
  userId?: string | null;
  userStatus?: 'Active' | 'Pending' | 'Blocked' | null;
  hasLoanedKimono?: boolean;
  kimonoLoanDate?: string | null;
  // Permissão administrativa: libera a tela de Alunos para este instrutor. Só admin/superuser
  // gravam (o backend remove o campo do payload de quem edita a própria ficha).
  canViewStudents?: boolean;
}

export interface Staff {
  id: string;
  academyId: string;
  name: string;
  photo?: string;
  birthDate?: string;
  gender?: 'Masculino' | 'Feminino' | 'Outro';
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
  status: 'Active' | 'Inactive' | 'Pending' | 'PreCadastro';
  joinDate?: string;
  position?: string;
  medicalNotes?: string;
  documents?: StudentDocument[];
}

export interface ClassTemplate {
  id: string;
  academyId: string;
  name: string;
  schedules?: { dayOfWeek: number; startTime: string; endTime: string }[];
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
  status: 'In Progress' | 'Finalized';
}

export interface AttendanceRecord {
  id: string;
  academyId: string;
  studentId: string;
  classId?: string;
  date: string;
  durationMinutes?: number;
}

export interface ChatMessage {
  id: string;
  academyId: string;
  senderId: string;
  senderName: string;
  senderRole: 'superuser' | 'admin' | 'instructor' | 'staff';
  content: string;
  timestamp: string;
}

export interface CalendarEvent {
  id: string;
  academyId: string;
  date: string; // YYYY-MM-DD
  reason: string;
  type: 'no-class' | 'event';
}

export interface SystemPlan {
  id: string;
  name: 'Free' | 'Silver' | 'Gold' | 'Black Belt';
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
  billingCycleMonths?: number; // periodicidade de pagamento: 1, 2, 3, 6 ou 12 meses por pagamento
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
  logo?: string; // Adicionado campo para logotipo Base64
  ownerName: string;
  email: string;
  cep?: string;
  address?: string;
  addressNumber?: string;
  phone?: string;
  absenceLimit?: number;
  pixKey?: string;
  pixType?: 'CPF' | 'CNPJ' | 'E-mail' | 'Telefone' | 'Aleatória';
  bankName?: string;
  bankAgency?: string;
  bankAccount?: string;
  currentPlan?: 'Free' | 'Silver' | 'Gold' | 'Black Belt';
  planStatus?: 'Active' | 'Expired' | 'Trial' | 'Suspended' | 'Canceled';
  planExpirationDate?: string;
  /** Dias de tolerância depois do vencimento da licença antes do bloqueio (padrão 3). */
  licenseGraceDays?: number;
  paymentWarningDays?: number;
  /** Dias de mensalidade vencida até inativar o aluno automaticamente; 0 = desligado. */
  autoInactivateOverdueDays?: number;
  plans?: AcademyPlan[];
  kimonoLoanEnabled?: boolean;
  turnstileEnabled?: boolean;
  /** Plano do sistema e uso (vem do GET /academies/:id). */
  systemPlan?: AcademySystemPlan;
  systemPlanName?: string | null;
  /** Catraca liberada pelo Secullum Academia: cada aluno diz se a mensalidade é no NexDojo ou no Secullum. */
  turnstileSecullum?: boolean;
}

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

export interface Product {
  id: string;
  academyId: string;
  name: string;
  description?: string;
  price: number;
  stock: number;
  category?: string;
  image?: string; // Base64 or URL
  createdAt: string;
}

export interface User {
  id: string;
  academyId: string; // Para superusuario, pode ser 'global' ou o ID da academia atual
  role: 'superuser' | 'admin' | 'instructor' | 'staff' | 'student' | 'guest';
  name: string;
  email: string;
  password?: string;
  status: 'Active' | 'Pending' | 'Blocked';
}

export interface RecycleBinItem {
  id: string;
  academyId: string;
  type: 'student' | 'instructor' | 'template';
  originalData: any;
  deletedAt: string;
}

// Módulo Financeiro
export type TransactionType = 'income' | 'expense';

export interface FinanceTransaction {
  id: string;
  academyId: string;
  description: string;
  amount: number;
  type: TransactionType;
  category: string;
  date: string;
  paymentMethod: string;
  status: 'paid' | 'pending';
  studentId?: string;
  dueDate?: string;
}
