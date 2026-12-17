import {Project, WorkflowNode} from '../types';

export const WORKFLOW_COLOR_PALETTE: Record<
  string,
  { colorName: string; label: string; bg: string; text: string; dot: string; bar: string; btn: string }
> = {
  slate:   { colorName: '石板灰', label: '石板灰', bg: 'bg-slate-100',   text: 'text-slate-700',   dot: 'bg-slate-400',   bar: 'bg-slate-400',   btn: 'bg-slate-600 hover:bg-slate-700 text-white' },
  blue:    { colorName: '晴空蓝', label: '晴空蓝', bg: 'bg-blue-50',     text: 'text-blue-700',    dot: 'bg-blue-500',    bar: 'bg-blue-500',    btn: 'bg-blue-600 hover:bg-blue-700 text-white' },
  indigo:  { colorName: '靛青蓝', label: '靛青蓝', bg: 'bg-indigo-50',   text: 'text-indigo-700',  dot: 'bg-indigo-500',  bar: 'bg-indigo-500',  btn: 'bg-indigo-600 hover:bg-indigo-700 text-white' },
  violet:  { colorName: '丁香紫', label: '丁香紫', bg: 'bg-violet-50',   text: 'text-violet-700',  dot: 'bg-violet-500',  bar: 'bg-violet-500',  btn: 'bg-violet-600 hover:bg-violet-700 text-white' },
  amber:   { colorName: '琥珀黄', label: '琥珀黄', bg: 'bg-amber-50',    text: 'text-amber-700',   dot: 'bg-amber-500',   bar: 'bg-amber-500',   btn: 'bg-amber-500 hover:bg-amber-600 text-white' },
  orange:  { colorName: '活力橙', label: '活力橙', bg: 'bg-orange-50',   text: 'text-orange-700',  dot: 'bg-orange-500',  bar: 'bg-orange-500',  btn: 'bg-orange-500 hover:bg-orange-600 text-white' },
  emerald: { colorName: '翡翠绿', label: '翡翠绿', bg: 'bg-emerald-50',  text: 'text-emerald-700', dot: 'bg-emerald-500', bar: 'bg-emerald-500', btn: 'bg-emerald-600 hover:bg-emerald-700 text-white' },
  rose:    { colorName: '玫瑰红', label: '玫瑰红', bg: 'bg-rose-50',     text: 'text-rose-700',    dot: 'bg-rose-500',    bar: 'bg-rose-500',    btn: 'bg-rose-600 hover:bg-rose-700 text-white' },
  zinc:    { colorName: '沉稳灰', label: '沉稳灰', bg: 'bg-zinc-100',    text: 'text-zinc-500',    dot: 'bg-zinc-400',    bar: 'bg-zinc-400',    btn: 'bg-slate-800 hover:bg-slate-900 text-white' },
};

export const LEGACY_COLOR_NAMES = new Set(Object.values(WORKFLOW_COLOR_PALETTE).map((p) => p.colorName));

export const WORKFLOW_RANDOM_COLORS = ['indigo', 'violet', 'amber', 'orange', 'blue', 'emerald', 'rose'];

export function pickRandomWorkflowColor(): string {
  return WORKFLOW_RANDOM_COLORS[Math.floor(Math.random() * WORKFLOW_RANDOM_COLORS.length)];
}

export const WORKFLOW_CATEGORY_META: Record<string, { label: string; cls: string }> = {
  TODO:        { label: '待开始', cls: 'bg-slate-100 text-slate-600' },
  IN_PROGRESS: { label: '进行中', cls: 'bg-blue-50 text-blue-600' },
  DONE:        { label: '已完成', cls: 'bg-emerald-50 text-emerald-600' },
};

export const WORKFLOW_PRESETS: { label: string; category: 'TODO' | 'IN_PROGRESS' | 'DONE' }[] = [
  { label: '待办',     category: 'TODO' },
  { label: '需求评审', category: 'IN_PROGRESS' },
  { label: '待测试',   category: 'IN_PROGRESS' },
  { label: '已恢复',   category: 'DONE' },
  { label: '待验收',   category: 'IN_PROGRESS' },
  { label: '已发布',   category: 'DONE' },
];

export const BUILTIN_STATUS_META: Record<string, { label: string; color: string; category: 'TODO' | 'IN_PROGRESS' | 'DONE' }> = {
  OPEN:                 { label: '待处理',     color: 'slate',   category: 'TODO' },
  IN_PROGRESS:          { label: '处理中',     color: 'blue',    category: 'IN_PROGRESS' },
  RESOLVED:             { label: '已解决',     color: 'emerald', category: 'DONE' },
  CLOSED:               { label: '已关闭',     color: 'zinc',    category: 'DONE' },
  // 需求（REQUIREMENT）独立全局唯一内置编码
  REQ_TO_DEFINE:        { label: '需求待定义', color: 'slate',   category: 'TODO' },
  REQ_PLAN_CONFIRM:     { label: '方案待确认', color: 'violet',  category: 'TODO' },
  REQ_PROTOCOL_CONFIRM: { label: '协议待确认', color: 'amber',   category: 'TODO' },
  REQ_RESOURCE_WAIT:    { label: '资源待提供', color: 'rose',    category: 'TODO' },
  REQ_IN_PROGRESS:      { label: '实现中',     color: 'blue',    category: 'IN_PROGRESS' },
  REQ_VEHICLE_TEST:     { label: '需上车实测', color: 'indigo',  category: 'IN_PROGRESS' },
  REQ_DONE:             { label: '已完成',     color: 'emerald', category: 'DONE' },
};

export function getSafeNodeLabel(node: Partial<WorkflowNode> & { status: string }): string {
  const builtIn = BUILTIN_STATUS_META[node.status];
  const raw = node.label ? String(node.label).trim() : '';
  if (builtIn && (!raw || LEGACY_COLOR_NAMES.has(raw))) return builtIn.label;
  return raw || builtIn?.label || node.status;
}

export function getStatusMeta(
  status: string,
  projects: Project[] = [],
  projectId?: string | null,
  workflowTemplates: { issueType: string; nodes?: WorkflowNode[] }[] = [],
  useProjectWorkflow: boolean = true,
  issueType?: string | null,
  _statusEnums: WorkflowNode[] = [],
) {
  let node: WorkflowNode | undefined;
  const findInProject = () => {
    if (projectId && projectId !== 'ALL') {
      const p = projects.find((x) => String(x.id) === String(projectId));
      const hit = p?.workflow?.find((n) => n.status === status);
      if (hit) return hit;
    }
    for (const p of projects) {
      const hit = p.workflow?.find((n) => n.status === status);
      if (hit) return hit;
    }
    return undefined;
  };
  const findInTemplates = () => {
    if (issueType) {
      const exact = workflowTemplates.find((t) => t.issueType === issueType)?.nodes?.find((n) => n.status === status);
      if (exact) return exact;
    }
    for (const tpl of workflowTemplates) {
      const hit = tpl.nodes?.find((n) => n.status === status);
      if (hit) return hit;
    }
    return undefined;
  };

  if (useProjectWorkflow === false) {
    node = findInTemplates() || findInProject();
  } else {
    node = findInProject() || findInTemplates();
  }

  const builtIn = BUILTIN_STATUS_META[status];
  const colorKey = node?.color || builtIn?.color || 'indigo';
  const pal = WORKFLOW_COLOR_PALETTE[colorKey] || WORKFLOW_COLOR_PALETTE.slate;
  const label = node ? getSafeNodeLabel(node) : builtIn?.label || status;
  const category = node?.category || builtIn?.category || 'IN_PROGRESS';
  return {
    label,
    color: colorKey,
    category,
    bg: pal.bg,
    text: pal.text,
    dot: pal.dot,
    bar: pal.bar,
    btn: pal.btn,
  };
}

export function isCloseStatusTarget(
  status: string,
  projects: Project[] = [],
  projectId?: string | null,
  workflowTemplates: { issueType: string; nodes?: WorkflowNode[] }[] = [],
  issueType?: string | null,
): boolean {
  const s = (status || '').trim().toUpperCase();
  if (s === 'CLOSED' || s === 'REQ_DONE' || s.endsWith('_CLOSED')) return true;
  if (s === 'RESOLVED' || s.endsWith('_RESOLVED')) return false;
  const meta = getStatusMeta(status, projects, projectId, workflowTemplates, false, issueType);
  return meta.category === 'DONE' && (meta.label.includes('关') || meta.label.includes('已完成'));
}

export function collectGlobalStatusNodes(
  workflowTemplates: { issueType: string; nodes?: WorkflowNode[] }[] = [],
  _statusEnums: WorkflowNode[] = [],
): WorkflowNode[] {
  const byStatus = new Map<string, { node: WorkflowNode; labels: string[] }>();
  for (const tpl of workflowTemplates) {
    for (const n of tpl.nodes || []) {
      if (n.enabled === false) continue;
      const lbl = getSafeNodeLabel(n);
      const existing = byStatus.get(n.status);
      if (!existing) {
        byStatus.set(n.status, { node: { ...n }, labels: [lbl] });
      } else if (!existing.labels.includes(lbl)) {
        existing.labels.push(lbl);
      }
    }
  }

  const nodes: WorkflowNode[] = Array.from(byStatus.values()).map(({ node, labels }) => ({
    ...node,
    label: labels.join(' / '),
  }));

  if (nodes.length === 0) {
    return Object.entries(BUILTIN_STATUS_META).map(([st, meta]) => ({
      status: st,
      label: meta.label,
      color: meta.color,
      category: meta.category,
      isBuiltIn: true,
      enabled: true,
      userIds: [],
      primaryId: null,
    }));
  }
  return nodes;
}

export function collectProjectStatusNodes(projects: Project[], projectId?: string | null): WorkflowNode[] {
  const targetProjects =
    projectId && projectId !== 'ALL'
      ? projects.filter((p) => String(p.id) === String(projectId))
      : projects;

  const seen = new Set<string>();
  const nodes: WorkflowNode[] = [];
  for (const p of targetProjects) {
    for (const n of p.workflow || []) {
      if (n.enabled === false || seen.has(n.status)) continue;
      seen.add(n.status);
      nodes.push(n);
    }
  }

  if (nodes.length === 0) {
    return Object.entries(BUILTIN_STATUS_META).map(([st, meta]) => ({
      status: st,
      label: meta.label,
      color: meta.color,
      category: meta.category,
      isBuiltIn: true,
      enabled: true,
      userIds: [],
      primaryId: null,
    }));
  }
  return nodes;
}

export const ADMIN_ROLES = ['超级管理员', '技术负责人', '项目经理'];

export function isAdminRole(role?: string | null): boolean {
  return !!role && ADMIN_ROLES.includes(role);
}

export const PRIORITY_META: Record<string, { label: string; full: string; cls: string; bar: string }> = {
  P0: { label: 'P0', full: 'P0 · 紧急', cls: 'bg-red-600 text-white border-red-600', bar: 'bg-red-600' },
  P1: { label: 'P1', full: 'P1 · 高', cls: 'bg-orange-100 text-orange-700 border-orange-400', bar: 'bg-orange-500' },
  P2: { label: 'P2', full: 'P2 · 中', cls: 'bg-blue-100 text-blue-700 border-blue-400', bar: 'bg-blue-500' },
  P3: { label: 'P3', full: 'P3 · 低', cls: 'bg-slate-100 text-slate-600 border-slate-300', bar: 'bg-slate-400' },
};

export const TYPE_META: Record<string, { label: string; full: string; cls: string; bar: string }> = {
  BUG:         { label: '缺陷', full: '缺陷 (Bug)', cls: 'bg-rose-50 text-rose-700 border-rose-200', bar: 'bg-rose-500' },
  REQUIREMENT: { label: '需求', full: '需求', cls: 'bg-violet-50 text-violet-700 border-violet-200', bar: 'bg-violet-500' },
  TASK:        { label: '任务', full: '任务', cls: 'bg-sky-50 text-sky-700 border-sky-200', bar: 'bg-sky-500' },
  SUGGESTION:  { label: '优化建议', full: '优化建议', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200', bar: 'bg-emerald-500' },
};

export function getTypeMeta(
  issueType: string,
  workflowTemplates?: { issueType: string; name: string }[],
): { label: string; full: string; cls: string; bar: string } {
  const builtin = TYPE_META[issueType];
  const matched = workflowTemplates?.find((t) => t.issueType === issueType);
  if (builtin) {
    return matched ? { ...builtin, label: matched.name, full: matched.name } : builtin;
  }
  const label = matched?.name || issueType || '工单';
  return {
    label,
    full: label,
    cls: 'bg-violet-50 text-violet-700 border-violet-200',
    bar: 'bg-violet-500',
  };
}

export const ENV_META: Record<string, string> = {
  PROD: '生产环境',
  PRE:  '预发布环境',
  TEST: '测试环境',
  DEV:  '开发环境',
};

// 成员标签配置：工种分组名（与后端 settings.job_tag_group_name 默认值一致）与成员标签上限
export const JOB_TAG_GROUP = '工种';
export const MAX_MEMBER_TAGS = 8;

export const TAG_STYLES = [
  'bg-indigo-50 text-indigo-700 border-indigo-200',
  'bg-emerald-50 text-emerald-700 border-emerald-200',
  'bg-rose-50 text-rose-700 border-rose-200',
  'bg-amber-50 text-amber-700 border-amber-200',
  'bg-sky-50 text-sky-700 border-sky-200',
  'bg-violet-50 text-violet-700 border-violet-200',
  'bg-teal-50 text-teal-700 border-teal-200',
  'bg-orange-50 text-orange-700 border-orange-200',
  'bg-blue-50 text-blue-700 border-blue-200',
];

export const ROLE_OPTIONS = ['前端开发', '后端开发', '嵌入式开发', '测试工程师', '技术负责人', '产品经理', 'UI 设计师', '运维工程师', '项目经理'];

export const PROJECT_COLORS = ['bg-indigo-500', 'bg-emerald-500', 'bg-amber-500', 'bg-rose-500', 'bg-sky-500', 'bg-violet-500', 'bg-teal-500', 'bg-orange-500'];

/**
 * 所有日期筛选组件默认展示范围：当前日期往前推一个月 ~ 今天（YYYY-MM-DD）
 */
export function getDefaultDateRange(): { startDate: string; endDate: string } {
  const now = new Date();
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const start = new Date(end.getFullYear(), end.getMonth() - 1, end.getDate());
  const fmt = (d: Date) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return { startDate: fmt(start), endDate: fmt(end) };
}

/**
 * 项目管理默认展示时间范围：当前日期往前推半年（6个月）~ 今天（YYYY-MM-DD）
 */
export function getDefaultHalfYearDateRange(): { startDate: string; endDate: string } {
  const now = new Date();
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const start = new Date(end.getFullYear(), end.getMonth() - 6, end.getDate());
  const fmt = (d: Date) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return { startDate: fmt(start), endDate: fmt(end) };
}

/**
 * 将后端返回的 ISO 时间戳按浏览器本地时区格式化为 YYYY-MM-DD HH:mm
 */
export function formatLocalDateTime(iso?: string | null): string {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) {
    return iso.replace('T', ' ').slice(0, 16);
  }
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${y}-${m}-${day} ${hh}:${mm}`;
}
