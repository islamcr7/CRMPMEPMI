/** Portée d'un rôle : seulement ses fiches, ou toutes */
export type DataScope = 'OWN' | 'ALL';

export interface RoleRef {
  id: string;
  name: string;
  scope: DataScope;
  system: boolean;
}

export interface AppRole extends RoleRef {
  description: string | null;
  permissions: string[];
  _count?: { users: number };
}

export interface PermissionCatalog {
  modules: { key: string; label: string; actions: { key: string; label: string }[] }[];
  locked: string[];
}

/** Utilisateur connecté, avec les droits de son rôle */
export interface AuthUser {
  id: string;
  email: string;
  name: string;
  roleId: string;
  roleName: string;
  scope: DataScope;
  permissions: string[];
}
export type ContactStatus = 'LEAD' | 'PROSPECT' | 'CUSTOMER' | 'INACTIVE';
export type DealStage = 'NEW' | 'QUALIFIED' | 'PROPOSAL' | 'NEGOTIATION' | 'WON' | 'LOST';
export type ActivityType = 'CALL' | 'MEETING' | 'EMAIL' | 'TASK' | 'NOTE';
export type DocumentType = 'QUOTE' | 'INVOICE' | 'CREDIT_NOTE';
export type PaymentMethod = 'TRANSFER' | 'CHECK' | 'CASH' | 'CARD' | 'DIRECT_DEBIT' | 'OTHER';
export type DocumentStatus = 'DRAFT' | 'SENT' | 'ACCEPTED' | 'REFUSED' | 'PAID' | 'CANCELLED';

/** Les montants Decimal arrivent sous forme de chaînes depuis l'API. */
export type Money = string | number;

export interface UserRef {
  id: string;
  name: string;
}

export interface User extends UserRef {
  email: string;
  roleId?: string;
  role?: RoleRef;
  active?: boolean;
  /** Visible de ceux qui gèrent les comptes */
  twoFactor?: boolean;
  createdAt?: string;
}

export interface Paginated<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

export interface Company {
  id: string;
  name: string;
  taxId: string | null;
  industry: string | null;
  size: string | null;
  email: string | null;
  phone: string | null;
  website: string | null;
  address: string | null;
  city: string | null;
  country: string | null;
  notes: string | null;
  ownerId: string | null;
  owner?: UserRef | null;
  createdAt: string;
  _count?: { contacts: number; deals: number };
  contacts?: Contact[];
  deals?: Deal[];
  activities?: Activity[];
  documents?: DocumentSummary[];
  custom?: CustomValues;
}

export interface Contact {
  id: string;
  firstName: string;
  lastName: string;
  email: string | null;
  phone: string | null;
  position: string | null;
  status: ContactStatus;
  source: string | null;
  notes: string | null;
  companyId: string | null;
  company?: { id: string; name: string } | null;
  ownerId: string | null;
  owner?: UserRef | null;
  createdAt: string;
  deals?: Deal[];
  activities?: Activity[];
  documents?: DocumentSummary[];
  custom?: CustomValues;
}

export interface Deal {
  id: string;
  title: string;
  amount: Money;
  stage: DealStage;
  probability: number;
  expectedCloseDate: string | null;
  closedAt: string | null;
  notes: string | null;
  companyId: string | null;
  company?: { id: string; name: string } | null;
  contactId: string | null;
  contact?: { id: string; firstName: string; lastName: string } | null;
  ownerId: string | null;
  owner?: UserRef | null;
  createdAt: string;
  updatedAt: string;
  activities?: Activity[];
  documents?: DocumentSummary[];
  custom?: CustomValues;
}

export interface Activity {
  id: string;
  type: ActivityType;
  subject: string;
  description: string | null;
  dueDate: string | null;
  /** Minutes */
  duration: number | null;
  done: boolean;
  completedAt: string | null;
  companyId: string | null;
  company?: { id: string; name: string } | null;
  contactId: string | null;
  contact?: { id: string; firstName: string; lastName: string } | null;
  dealId: string | null;
  deal?: { id: string; title: string } | null;
  assigneeId: string | null;
  assignee?: UserRef | null;
  createdAt: string;
}

export interface DocumentLine {
  id?: string;
  description: string;
  quantity: Money;
  unitPrice: Money;
  taxRate: Money;
  productId?: string | null;
}

export interface DocumentSummary {
  id: string;
  type: DocumentType;
  number: string;
  status: DocumentStatus;
  issueDate: string;
  dueDate: string | null;
  subtotal: Money;
  taxTotal: Money;
  total: Money;
  amountPaid: Money;
  reminderCount: number;
  lastReminderAt: string | null;
  companyId: string;
  company?: { id: string; name: string };
  contact?: { id: string; firstName: string; lastName: string } | null;
  owner?: UserRef | null;
}

export interface DocumentFull extends Omit<DocumentSummary, 'company' | 'contact'> {
  notes: string | null;
  company: Company;
  contact: Contact | null;
  contactId: string | null;
  dealId: string | null;
  deal: { id: string; title: string } | null;
  source: { id: string; number: string; type: DocumentType } | null;
  derived: { id: string; number: string; type: DocumentType; status: DocumentStatus; isDeposit: boolean; total: Money }[];
  isDeposit: boolean;
  /** Devis en ligne : lien ouvert depuis, puis réponse du client */
  sharedAt: string | null;
  decidedAt: string | null;
  decidedBy: string | null;
  decisionNote: string | null;
  recurring: { id: string; name: string } | null;
  lines: DocumentLine[];
  payments: Payment[];
}

export interface Payment {
  id: string;
  amount: Money;
  date: string;
  method: PaymentMethod;
  reference: string | null;
  notes: string | null;
  createdById: string | null;
  createdBy?: UserRef | null;
}

export interface Product {
  id: string;
  name: string;
  sku: string | null;
  description: string | null;
  unit: string | null;
  unitPrice: Money;
  taxRate: Money;
  active: boolean;
}

export interface Collections {
  summary: { outstanding: number; overdue: number; count: number; overdueCount: number };
  buckets: { key: string; label: string; amount: number; count: number }[];
  items: {
    id: string;
    number: string;
    issueDate: string;
    dueDate: string | null;
    total: Money;
    amountPaid: Money;
    remaining: number;
    daysLate: number;
    reminderCount: number;
    lastReminderAt: string | null;
    company: { id: string; name: string; email: string | null; phone: string | null };
    contact: { id: string; firstName: string; lastName: string; email: string | null; phone: string | null } | null;
  }[];
}

export interface Organization {
  name: string;
  legalForm: string | null;
  taxId: string | null;
  registryNumber: string | null;
  email: string | null;
  phone: string | null;
  address: string | null;
  city: string | null;
  country: string | null;
  currency: string;
  defaultTaxRate: Money;
  paymentTerms: number;
  bankDetails: string | null;
  documentFooter: string | null;
}

export interface Dashboard {
  contacts: { total: number; newThisMonth: number };
  companiesTotal: number;
  /** Objectif du mois de l'utilisateur, s'il en a un */
  target: { goal: number; achieved: number } | null;
  setup: { orgConfigured: boolean; contacts: boolean; deals: boolean; products: boolean; quotes: boolean; team: boolean };
  pipeline: { openCount: number; value: number; weighted: number; winRate: number | null };
  stages: { stage: DealStage; count: number; amount: number }[];
  wonByMonth: { month: string; amount: number; collected: number; wonCount: number }[];
  wonThisMonth: number;
  activities: { overdue: number; myTasks: Activity[]; recent: Activity[] };
  invoices: { unpaidCount: number; unpaidTotal: number; overdueCount: number; overdueTotal: number; paidThisYear: number };
}

export type CustomEntity = 'COMPANY' | 'CONTACT' | 'DEAL';
export type CustomFieldType = 'TEXT' | 'NUMBER' | 'DATE' | 'SELECT' | 'CHECKBOX';
export type CustomValue = string | number | boolean | null;
/** Valeurs des champs personnalisés, par identifiant de champ */
export type CustomValues = Record<string, CustomValue>;

export interface CustomField {
  id: string;
  entity: CustomEntity;
  label: string;
  type: CustomFieldType;
  options: string[];
  position: number;
}

export interface Attachment {
  id: string;
  name: string;
  mime: string;
  size: number;
  createdAt: string;
  uploadedBy: UserRef | null;
}

export interface AuditChange {
  field: string;
  label?: string;
  from: string | number | boolean | null;
  to: string | number | boolean | null;
}

export interface AuditEntry {
  id: string;
  at: string;
  userId: string | null;
  userName: string;
  viaAi: boolean;
  action: string;
  entity: string;
  entityId: string | null;
  label: string;
  changes: AuditChange[];
}

export interface ForecastBucket {
  amount: number;
  weighted: number;
  count: number;
}

export interface SalesReport {
  seesInvoices: boolean;
  totals: { revenue: number; previousRevenue: number; invoiceCount: number; won: number; wonCount: number; lostCount: number; winRate: number | null };
  months: { month: string; revenue: number; won: number }[];
  owners: { id: string | null; name: string; revenue: number; won: number; wonCount: number; lostCount: number; winRate: number | null }[];
  customers: { id: string; name: string; revenue: number; invoices: number }[];
  customerCount: number;
  products: { key: string; productId: string | null; name: string; quantity: number; revenue: number }[];
  productCount: number;
  forecast: { months: ({ month: string } & ForecastBucket)[]; late: ForecastBucket; later: ForecastBucket; undated: ForecastBucket };
}

export interface SalesTargets {
  year: number;
  rows: { user: UserRef & { active: boolean }; goals: number[]; achieved: number[] }[];
}

export interface RecurringInvoice {
  id: string;
  name: string;
  companyId: string;
  company: { id: string; name: string; email: string | null };
  contactId: string | null;
  contact: { id: string; firstName: string; lastName: string; email: string | null } | null;
  owner: UserRef | null;
  everyMonths: number;
  nextDate: string;
  endDate: string | null;
  autoIssue: boolean;
  autoEmail: boolean;
  active: boolean;
  notes: string | null;
  lines: DocumentLine[];
  subtotal: Money;
  total: Money;
  documents: { id: string; number: string; status: DocumentStatus; total: Money; issueDate: string }[];
}

export type AutomationType = 'INVOICE_OVERDUE' | 'QUOTE_PENDING' | 'DEAL_STAGE' | 'DEAL_STALE';
export interface AutomationConfig {
  days?: number;
  mode?: 'EMAIL' | 'TASK';
  subject?: string;
  stage?: DealStage;
  activity?: ActivityType;
  dueInDays?: number;
}
export interface AutomationRule {
  id: string;
  type: AutomationType;
  name: string;
  active: boolean;
  config: AutomationConfig;
  _count: { runs: number };
}
export interface AutomationRun {
  id: string;
  label: string;
  link: string | null;
  status: 'PENDING' | 'OK' | 'SKIPPED' | 'ERROR';
  message: string | null;
  at: string;
  rule: { name: string };
}

export interface AppNotification {
  id: string;
  kind: string;
  params: Record<string, string | number>;
  link: string | null;
  readAt: string | null;
  createdAt: string;
}

export interface CalendarData {
  activities: Activity[];
  documents: { id: string; type: DocumentType; number: string; dueDate: string; total: Money; amountPaid: Money; company: { name: string } }[];
  deals: { id: string; title: string; expectedCloseDate: string; amount: Money }[];
}

export type Duplicate = (Company | Contact) & { _count?: Record<string, number> };
