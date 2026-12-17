export type ViewKey = 'list' | 'gantt' | 'stats' | 'audit' | 'guide' | 'ai' | 'projects' | 'members' | 'tags' | 'workflows' | 'permissions';

export interface Assignee {
  id: string;
  name: string;
  username?: string;
  avatarBg?: string;
  isPrimary: boolean;
}

export interface WorkflowNode {
  status: string;
  label: string;
  color: string;
  category: 'TODO' | 'IN_PROGRESS' | 'DONE';
  isBuiltIn: boolean;
  enabled: boolean;
  userIds: string[];
  primaryId: string | null;
}

export interface WorkflowTemplate {
  issueType: string;
  name: string;
  description: string;
  nodes: WorkflowNode[];
  rowVersion: number;
  updatedAt: string | null;
}

export interface Project {
  id: string;
  parentId?: string | null;
  code: string;
  name: string;
  versionTag: string;
  description: string;
  color: string;
  issueSeq: number;
  memberIds: string[];
  creatorId?: string | null;
  interfaceUserId: string | null;
  tagIds: string[];
  workflow: WorkflowNode[];
  rowVersion: number;
  issueCount: number;
  createdAt: string | null;
}

export interface Employee {
  id: string;
  employeeNo: string;
  name: string;
  username?: string;
  loginName: string;
  department: string;
  title: string;
  role: string;
  isAdmin?: boolean;
  isSuperAdmin?: boolean;
  isBuiltinAdmin?: boolean;
  avatarBg: string;
  status: 'active' | 'inactive';
  wecomReady: boolean;
  tagIds: string[];
  mcpEnabled: boolean;
  joinedAt: string | null;
  projects: { id: string; code: string; name: string; color: string }[];
  issueCount: number;
  openIssueCount: number;
}

export interface Tag {
  id: string;
  name: string;
  group: string;
  color: number;
  sort: number;
  userCount: number;
  projectCount: number;
}

export interface Issue {
  id: number;
  key: string;
  projectId: string;
  parentIssueId: number | null;
  type: string;
  title: string;
  description: string;
  status: string;
  statusLabel: string;
  statusColor: string;
  statusCategory: string;
  isDone: boolean;
  priority: 'P0' | 'P1' | 'P2' | 'P3';
  env: 'PROD' | 'PRE' | 'TEST' | 'DEV';
  versionTag: string;
  startDate: string | null;
  dueDate: string | null;
  reporterId: string;
  reporter: { id: string; name: string; username?: string };
  assignees: Assignee[];
  notifyEnabled: boolean;
  useProjectWorkflow?: boolean;
  resolutionNote: string;
  artifactLinks: { label: string; url: string }[];
  images: { name: string; url?: string; thumbUrl?: string; dataUrl: string; contentType?: string; size?: number; storage?: string }[];
  imageCount?: number;
  imageMetas?: { index: number; name: string; hasThumb: boolean; url?: string; thumbUrl?: string }[];
  resolvedAt: string | null;
  rowVersion: number;
  createdAt: string | null;
  updatedAt: string | null;
  childrenProgress: { total: number; closed: number };
  ganttStart?: string;
  ganttEnd?: string;
  isOverdue?: boolean;
  isDueSoon?: boolean;
}

export interface TicketEvent {
  id: number;
  type: string;
  operator: { id: string; name: string; username?: string };
  sourceChannel: 'WEB' | 'WECOM_BOT' | 'MCP' | 'SYSTEM';
  clientName: string;
  isAuto: boolean;
  summary: string;
  detail: string;
  createdAt: string | null;
}

export interface IssueDetail {
  issue: Issue;
  parent: Issue | null;
  children: Issue[];
  openChildrenKeys: string[];
  availableActions: { action: string; allowed: boolean; reason: string }[];
  events: TicketEvent[];
  notificationSummary: { sent: number; pending: number; failed: number; skipped: number };
}

export interface AuditLog {
  id: string;
  operatorId: string;
  operatorName: string;
  action: 'CREATE' | 'UPDATE' | 'DELETE';
  module: 'ISSUE' | 'PROJECT' | 'TAG' | 'CONFIG';
  targetKey: string;
  targetName: string;
  summary: string;
  targetIssueId: number | null;
  createdAt: string | null;
}

export interface DrillCriteria {
  seq: number;
  projectId?: string;
  scope?: string;
  status?: string;
  type?: string;
  priority?: string;
  assigneeId?: string;
  reporterId?: string;
  tagId?: string;
  rootOnly?: boolean;
  startDate?: string;
  endDate?: string;
}

export interface StatsResponse {
  kpi: { total: number; open: number; inProgress: number; done: number; overdue: number; completionRate: number };
  trend10d: { date: string; created: number; resolved: number }[];
  distributions: {
    project: Record<string, number>;
    status: Record<string, number>;
    type: Record<string, number>;
    priority: Record<string, number>;
    tag: Record<string, number>;
    tagOpen?: Record<string, number>;
  };
  members: {
    employeeId: string;
    name: string;
    avatarBg: string;
    total: number;
    open: number;
    inProgress: number;
    done: number;
    overdue: number;
    avgHours: number;
    completionRate: number;
  }[];
}
