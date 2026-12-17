import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {api, ApiError, getOperatorId} from '../api/client';
import {DateRangePicker} from '../components/DatePicker';
import {EmployeeFilterSelect} from '../components/EmployeeFilterSelect';
import {FilterOption, FilterSelect} from '../components/FilterSelect';
import {Pagination} from '../components/Pagination';
import {UnifiedPeoplePicker} from '../components/UnifiedPeoplePicker';
import {getProjectVersions} from '../components/VersionSelect';
import {DrillCriteria, Employee, Issue, Project, Tag, WorkflowNode, WorkflowTemplate} from '../types';
import {
    collectGlobalStatusNodes,
    getSafeNodeLabel,
    getStatusMeta,
    getTypeMeta,
    isCloseStatusTarget,
    PRIORITY_META,
    TAG_STYLES,
    TYPE_META,
} from '../utils/constants';
import {clearMenuFilters, loadMenuFilters, saveMenuFilters} from '../utils/filterStorage';

interface Props {
  projectId: string;
  projects: Project[];
  employees: Employee[];
  tags: Tag[];
  workflowTemplates?: WorkflowTemplate[];
  statusEnums?: WorkflowNode[];
  refreshKey: number;
  searchQuery: string;
  drillCriteria?: DrillCriteria | null;
  onResetSearch?: () => void;
  onResetProject?: () => void;
  onOpenDetail: (key: string) => void;
  onOpenCreate: (parent?: Issue) => void;
  onOpenBatch: (keys: string[]) => void;
  onItemsLoaded?: (items: Issue[]) => void;
  onChanged?: (msg?: string) => void;
  onToast: (msg: string) => void;
}


const MENU_ID = 'list';

interface PersistedIssueFilters extends Record<string, unknown> {
  scope: string;
  status: string;
  type: string;
  priority: string;
  versionTag: string;
  assigneeId: string;
  tagId: string;
  startDate: string;
  endDate: string;
  rootOnly: boolean;
  pageSize: number;
}

export const IssueListPage: React.FC<Props> = ({
  projectId,
  projects,
  employees,
  tags,
  workflowTemplates = [],
  statusEnums = [],
  refreshKey,
  searchQuery,
  drillCriteria,
  onResetSearch,
  onResetProject,
  onOpenDetail,
  onOpenCreate,
  onOpenBatch,
  onItemsLoaded,
  onChanged,
  onToast,
}) => {
  const currentUserId = getOperatorId();
  const initialSavedRef = useRef<Partial<PersistedIssueFilters> | null | undefined>(undefined);
  if (initialSavedRef.current === undefined) {
    initialSavedRef.current = drillCriteria ? null : loadMenuFilters<PersistedIssueFilters>(MENU_ID, currentUserId);
  }
  const saved = drillCriteria ? null : initialSavedRef.current;

  const hasSelectedProject = Boolean(projectId && projectId !== 'ALL');
  const [items, setItems] = useState<Issue[]>([]);
  const [versionSourceItems, setVersionSourceItems] = useState<Issue[]>([]);
  const [scope, setScope] = useState(drillCriteria?.scope || saved?.scope || 'all');
  const [status, setStatus] = useState(drillCriteria?.status || saved?.status || 'ALL');
  const [type, setType] = useState(drillCriteria?.type || saved?.type || 'ALL');
  const [priority, setPriority] = useState(drillCriteria?.priority || saved?.priority || 'ALL');
  const [versionTag, setVersionTag] = useState(hasSelectedProject ? saved?.versionTag || 'ALL' : 'ALL');
  const [assigneeId, setAssigneeId] = useState(drillCriteria?.assigneeId || saved?.assigneeId || 'ALL');
  const [reporterId, setReporterId] = useState(drillCriteria?.reporterId || 'ALL');
  const [tagId, setTagId] = useState(drillCriteria?.tagId || saved?.tagId || 'ALL');
  const [startDate, setStartDate] = useState(drillCriteria?.startDate ?? saved?.startDate ?? '');
  const [endDate, setEndDate] = useState(drillCriteria?.endDate ?? saved?.endDate ?? '');
  const [rootOnly, setRootOnly] = useState(drillCriteria ? Boolean(drillCriteria.rootOnly) : Boolean(saved?.rootOnly));
  const [viewMode, setViewMode] = useState<'card' | 'list'>(() => {
    try {
      return localStorage.getItem('tickpatch_issues_view_mode') === 'card' ? 'card' : 'list';
    } catch {
      return 'list';
    }
  });
  const [expandedIds, setExpandedIds] = useState<Set<number>>(new Set());
  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(() => {
    if (typeof saved?.pageSize === 'number' && saved.pageSize > 0) return saved.pageSize;
    try {
      return localStorage.getItem('tickpatch_issues_view_mode') === 'card' ? 9 : 10;
    } catch {
      return 10;
    }
  });

  const switchViewMode = (mode: 'card' | 'list') => {
    if (mode === viewMode) return;
    setViewMode(mode);
    setPage(1);
    setPageSize(mode === 'list' ? 10 : 9);
    try {
      localStorage.setItem('tickpatch_issues_view_mode', mode);
    } catch {
      // ignore storage errors
    }
  };

  // 行内点击状态下拉修改（鼠标离开后提交并产生操作记录）
  const [statusMenu, setStatusMenu] = useState<{
    issue: Issue;
    pendingStatus: string;
    rect: DOMRect;
  } | null>(null);
  const [updatingStatusId, setUpdatingStatusId] = useState<number | null>(null);
  const statusMenuRef = useRef<HTMLDivElement>(null);
  const statusTriggerRef = useRef<HTMLElement | null>(null);
  const leaveTimerRef = useRef<number | null>(null);
  const statusMenuLatestRef = useRef(statusMenu);
  statusMenuLatestRef.current = statusMenu;

  // 行内点击「未指派」弹出选人组件快捷指派
  const [assigneeMenu, setAssigneeMenu] = useState<{
    issue: Issue;
    pendingAssignees: { id: string; isPrimary: boolean }[];
    notifyEnabled: boolean;
    rect: DOMRect;
  } | null>(null);
  const [updatingAssigneeId, setUpdatingAssigneeId] = useState<number | null>(null);
  const assigneeMenuRef = useRef<HTMLDivElement>(null);
  const assigneeTriggerRef = useRef<HTMLElement | null>(null);

  const reqSeqRef = useRef(0);
  const prevProjectIdRef = useRef(projectId);
  const lastDrillSeqRef = useRef<number | null>(drillCriteria?.seq ?? null);
  // 首次挂载（无历史缓存或处于下钻态）及点击重置后，不立即回写默认空值到 localStorage
  const skipPersistRef = useRef<boolean>(Boolean(drillCriteria) || !saved);

  // 切换项目或取消项目选择时，重置版本号筛选并清空旧项目版本缓存
  useEffect(() => {
    if (prevProjectIdRef.current !== projectId) {
      prevProjectIdRef.current = projectId;
      setVersionTag('ALL');
      setVersionSourceItems([]);
      setPage(1);
    } else if (!hasSelectedProject && versionTag !== 'ALL') {
      setVersionTag('ALL');
    }
  }, [projectId, hasSelectedProject, versionTag]);

  useEffect(() => {
    if (!drillCriteria || drillCriteria.seq === lastDrillSeqRef.current) return;
    lastDrillSeqRef.current = drillCriteria.seq;
    skipPersistRef.current = true;

    // 批量更新状态以减少重绘和重复请求（看板下钻不覆盖用户本地筛选偏好）
    setScope(drillCriteria.scope || 'all');
    setStatus(drillCriteria.status || 'ALL');
    setType(drillCriteria.type || 'ALL');
    setPriority(drillCriteria.priority || 'ALL');
    setVersionTag('ALL');
    setAssigneeId(drillCriteria.assigneeId || 'ALL');
    setReporterId(drillCriteria.reporterId || 'ALL');
    setTagId(drillCriteria.tagId || 'ALL');
    setStartDate(drillCriteria.startDate ?? '');
    setEndDate(drillCriteria.endDate ?? '');
    setRootOnly(Boolean(drillCriteria.rootOnly));
    setSelectedKeys([]);
    setPage(1);
  }, [drillCriteria]);

  // 将用户主动设置的筛选条件持久化到浏览器 localStorage（按菜单 ID + 账号隔离）
  useEffect(() => {
    if (skipPersistRef.current) {
      skipPersistRef.current = false;
      return;
    }
    saveMenuFilters<PersistedIssueFilters>(MENU_ID, currentUserId, {
      scope,
      status,
      type,
      priority,
      versionTag: hasSelectedProject ? versionTag : 'ALL',
      assigneeId,
      tagId,
      startDate,
      endDate,
      rootOnly,
      pageSize,
    });
  }, [currentUserId, hasSelectedProject, scope, status, type, priority, versionTag, assigneeId, tagId, startDate, endDate, rootOnly, pageSize]);

  const load = async () => {
    const seq = ++reqSeqRef.current;
    const params = new URLSearchParams({
      projectId,
      view: rootOnly ? 'top' : 'tree',
      scope,
      status,
      type,
      priority,
      assigneeId,
      tagId,
      q: searchQuery,
      limit: '100',
    });
    if (hasSelectedProject && versionTag && versionTag !== 'ALL') params.set('versionTag', versionTag);
    if (reporterId && reporterId !== 'ALL') params.set('reporterId', reporterId);
    if (startDate) params.set('startDate', startDate);
    if (endDate) params.set('endDate', endDate);
    
    // 使用稳定的 dedupKey 提高 client.ts 的拦截率
    const path = `/api/issues?${params.toString()}`;
    const res = await api.get<{ items: Issue[]; total: number }>(path);
    if (seq !== reqSeqRef.current) return;
    setItems(res.items);
    if (hasSelectedProject && (!versionTag || versionTag === 'ALL')) {
      setVersionSourceItems(res.items);
    }
    if (drillCriteria && !rootOnly) {
      const ids = new Set(res.items.map((x) => x.id));
      const hasKids = new Set<number>();
      res.items.forEach((x) => {
        if (x.parentIssueId && ids.has(x.parentIssueId)) hasKids.add(x.parentIssueId);
      });
      setExpandedIds(hasKids);
    }
    onItemsLoaded?.(res.items);
  };

  // 使用防抖或简单的序列号控制，确保在同步 drillCriteria 后只触发一次 load
  useEffect(() => {
    load();
  }, [projectId, scope, status, type, priority, versionTag, assigneeId, reporterId, tagId, startDate, endDate, searchQuery, rootOnly, refreshKey]);

  const today = new Date().toISOString().split('T')[0];
  const soonLimit = new Date(Date.now() + 2 * 86400000).toISOString().split('T')[0];

  // Build hierarchical display order when view=tree
  const childrenMap = new Map<number, Issue[]>();
  const byId = new Map<number, Issue>();
  items.forEach((i) => byId.set(i.id, i));
  items.forEach((i) => {
    if (i.parentIssueId && byId.has(i.parentIssueId)) {
      const arr = childrenMap.get(i.parentIssueId) || [];
      arr.push(i);
      childrenMap.set(i.parentIssueId, arr);
    }
  });

  const displayRows: { issue: Issue; depth: number; children: Issue[] }[] = [];
  const walk = (iss: Issue, depth: number) => {
    const kids = childrenMap.get(iss.id) || [];
    displayRows.push({ issue: iss, depth, children: kids });
    if (expandedIds.has(iss.id)) {
      kids.forEach((k) => walk(k, depth + 1));
    }
  };
  const allTreeRows: { issue: Issue; depth: number; children: Issue[] }[] = [];
  const walkAll = (iss: Issue, depth: number) => {
    const kids = childrenMap.get(iss.id) || [];
    allTreeRows.push({ issue: iss, depth, children: kids });
    kids.forEach((k) => walkAll(k, depth + 1));
  };
  const rootItems = items.filter((i) => !i.parentIssueId || !byId.has(i.parentIssueId));
  rootItems.forEach((root) => {
    walk(root, 0);
    walkAll(root, 0);
  });
  const activeRows = viewMode === 'list' ? displayRows : allTreeRows;
  const pagedRows = activeRows.slice((page - 1) * pageSize, page * pageSize);
  const projectMap = useMemo(() => new Map(projects.map((p) => [String(p.id), p])), [projects]);

  const parentIds = items.filter((i) => (childrenMap.get(i.id) || []).length > 0).map((i) => i.id);
  const allExpanded = parentIds.length > 0 && parentIds.every((id) => expandedIds.has(id));

  const toggleExpandAll = () => {
    if (allExpanded) {
      setExpandedIds(new Set());
    } else {
      setExpandedIds(new Set(parentIds));
    }
  };

  const toggleRowExpand = (id: number, e: React.MouseEvent) => {
    e.stopPropagation();
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const claim = async (issueId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      await api.post(`/api/issues/${issueId}/claim`, { startImmediately: true });
      onChanged ? onChanged(`已认领 #${issueId}`) : onToast(`已认领 #${issueId}`);
    } catch (err: unknown) {
      onToast(err instanceof Error ? err.message : '认领失败');
    }
  };

  const duplicateIssue = async (issueId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      const created = await api.post<Issue>(`/api/issues/${issueId}/duplicate`, {});
      onChanged ? onChanged(`已复制为新工单 #${created.id}`) : onToast(`已复制为新工单 #${created.id}`);
    } catch (err: unknown) {
      onToast(err instanceof Error ? err.message : '复制工单失败');
    }
  };

  const toggleSelect = (key: string) => {
    setSelectedKeys((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]));
  };

  const resetFilters = () => {
    skipPersistRef.current = true;
    clearMenuFilters(MENU_ID, currentUserId);
    setScope('all');
    setStatus('ALL');
    setType('ALL');
    setPriority('ALL');
    setVersionTag('ALL');
    setAssigneeId('ALL');
    setReporterId('ALL');
    setTagId('ALL');
    setStartDate('');
    setEndDate('');
    setRootOnly(false);
    setSelectedKeys([]);
    setPage(1);
    onResetSearch?.();
    onResetProject?.();
  };

  const hasFilter =
    scope !== 'all' ||
    status !== 'ALL' ||
    type !== 'ALL' ||
    priority !== 'ALL' ||
    (hasSelectedProject && versionTag !== 'ALL') ||
    assigneeId !== 'ALL' ||
    reporterId !== 'ALL' ||
    tagId !== 'ALL' ||
    rootOnly ||
    !!startDate ||
    !!endDate ||
    searchQuery.trim() !== '';

  const hasAnyFilter = hasFilter || hasSelectedProject;

  const pillOn = 'px-3 py-1 rounded-full text-xs font-semibold transition-all border bg-indigo-600 border-indigo-600 text-white shadow-xs';
  const pillOff = 'px-3 py-1 rounded-full text-xs font-semibold transition-all border border-slate-200 bg-white text-slate-600 hover:border-indigo-300 hover:text-indigo-700';

  const empAvatarMap = new Map(employees.map((e) => [e.id, e.avatarBg]));

  const globalStatusNodes = useMemo(() => {
    if (type !== 'ALL') {
      const tpl = workflowTemplates.find((t) => t.issueType === type);
      if (tpl?.nodes?.length) {
        return tpl.nodes.filter((n) => n.enabled !== false);
      }
    }
    return collectGlobalStatusNodes(workflowTemplates, statusEnums);
  }, [type, workflowTemplates, statusEnums]);

  const extraHistoryStatuses = useMemo(() => {
    const globalSet = new Set(globalStatusNodes.map((n) => n.status));
    const extras: { status: string; issueType?: string }[] = [];
    const seen = new Set<string>();
    items.forEach((iss) => {
      if (!globalSet.has(iss.status) && !seen.has(iss.status)) {
        seen.add(iss.status);
        extras.push({ status: iss.status, issueType: iss.type });
      }
    });
    return extras;
  }, [items, globalStatusNodes]);

  useEffect(() => {
    if (status === 'ALL' || status === 'UNCLOSED' || status === 'DONE') return;
    if (statusEnums.length === 0 && workflowTemplates.length === 0) return;
    const inGlobal = globalStatusNodes.some((n) => n.status === status);
    const inExtra = extraHistoryStatuses.some((x) => x.status === status);
    if (!inGlobal && !inExtra) {
      setStatus('ALL');
    }
  }, [statusEnums.length, workflowTemplates.length, globalStatusNodes, extraHistoryStatuses, status]);

  // 缓存的标签或经办人若已失效/删除，自动回退为 ALL
  useEffect(() => {
    if (tags.length > 0 && tagId !== 'ALL' && !tags.some((t) => String(t.id) === String(tagId))) {
      setTagId('ALL');
    }
  }, [tags, tagId]);

  useEffect(() => {
    if (employees.length > 0 && assigneeId !== 'ALL' && !employees.some((e) => String(e.id) === String(assigneeId))) {
      setAssigneeId('ALL');
    }
  }, [employees, assigneeId]);

  const statusOptions = useMemo<FilterOption[]>(() => {
    const base: FilterOption[] = [{ value: 'ALL', label: '全部状态' }];
    globalStatusNodes.forEach((node, idx) => {
      const ownerTpl =
        type !== 'ALL'
          ? workflowTemplates.find((t) => t.issueType === type)
          : workflowTemplates.find((t) => (t.nodes || []).some((n) => n.status === node.status && n.enabled !== false));
      const meta = getStatusMeta(node.status, projects, projectId, workflowTemplates, false, ownerTpl?.issueType, statusEnums);
      const tMeta = ownerTpl ? getTypeMeta(ownerTpl.issueType, workflowTemplates) : null;
      base.push({
        value: node.status,
        label: getSafeNodeLabel(node),
        dotClass: meta.dot,
        rightTag: tMeta ? tMeta.label : undefined,
        rightTagClass: tMeta ? tMeta.cls : undefined,
        dividerBefore: idx === 0,
      });
    });
    extraHistoryStatuses.forEach((ext, idx) => {
      const meta = getStatusMeta(ext.status, projects, projectId, workflowTemplates, false, ext.issueType, statusEnums);
      const tMeta = ext.issueType ? getTypeMeta(ext.issueType, workflowTemplates) : null;
      base.push({
        value: ext.status,
        label: meta.label,
        subLabel: '历史状态',
        dotClass: meta.dot,
        rightTag: tMeta ? tMeta.label : undefined,
        rightTagClass: tMeta ? tMeta.cls : undefined,
        dividerBefore: idx === 0,
      });
    });
    return base;
  }, [globalStatusNodes, extraHistoryStatuses, projects, projectId, workflowTemplates, statusEnums, type]);

  const getInlineOptionsForIssue = useCallback(
    (iss?: Issue | null) => {
      const tpl = iss ? workflowTemplates.find((t) => t.issueType === iss.type) : undefined;
      const nodes = tpl?.nodes?.length ? tpl.nodes.filter((n) => n.enabled !== false) : globalStatusNodes;
      return nodes.map((node) => {
        const meta = getStatusMeta(node.status, projects, iss?.projectId ?? projectId, workflowTemplates, false, iss?.type, statusEnums);
        return {
          value: node.status,
          label: getSafeNodeLabel(node),
          dotClass: meta.dot,
        };
      });
    },
    [workflowTemplates, globalStatusNodes, projects, projectId, statusEnums],
  );

  const inlineStatusOptions = useMemo(
    () => getInlineOptionsForIssue(statusMenu?.issue),
    [getInlineOptionsForIssue, statusMenu?.issue],
  );

  const clearLeaveTimer = useCallback(() => {
    if (leaveTimerRef.current !== null) {
      window.clearTimeout(leaveTimerRef.current);
      leaveTimerRef.current = null;
    }
  }, []);

  const commitInlineStatus = useCallback(
    async (iss: Issue, targetStatus: string) => {
      if (!targetStatus || targetStatus === iss.status || updatingStatusId === iss.id) return;
      if (
        isCloseStatusTarget(targetStatus, projects, iss.projectId, workflowTemplates, iss.type) &&
        String(iss.reporter.id) !== String(currentUserId)
      ) {
        onToast(`仅工单提出人（${iss.reporter.name}）可执行关闭操作，请联系提出人验收关闭`);
        return;
      }
      setUpdatingStatusId(iss.id);
      try {
        await api.post(
          `/api/issues/${iss.id}/transitions`,
          {
            target: targetStatus,
            note: '',
            allowCustomJump: true,
            notifyEnabled: false,
          },
          { 'If-Match': String(iss.rowVersion ?? 1) },
        );
        const targetMeta = getStatusMeta(targetStatus, projects, iss.projectId, workflowTemplates, false, iss.type, statusEnums);
        const msg = `已将 #${iss.id} 状态变更为「${targetMeta.label || targetStatus}」`;
        onChanged ? onChanged(msg) : onToast(msg);
      } catch (err: unknown) {
        onToast(err instanceof ApiError ? err.message : err instanceof Error ? err.message : '修改状态失败');
      } finally {
        setUpdatingStatusId(null);
      }
    },
    [projects, workflowTemplates, statusEnums, onChanged, onToast, updatingStatusId],
  );

  const closeAndCommitStatusMenu = useCallback(
    (commit: boolean) => {
      clearLeaveTimer();
      const current = statusMenuLatestRef.current;
      setStatusMenu(null);
      statusTriggerRef.current = null;
      if (commit && current && current.pendingStatus !== current.issue.status) {
        void commitInlineStatus(current.issue, current.pendingStatus);
      }
    },
    [clearLeaveTimer, commitInlineStatus],
  );

  const scheduleLeaveCommit = useCallback(() => {
    clearLeaveTimer();
    leaveTimerRef.current = window.setTimeout(() => {
      closeAndCommitStatusMenu(true);
    }, 140);
  }, [clearLeaveTimer, closeAndCommitStatusMenu]);

  useEffect(() => {
    if (!statusMenu) return;
    const onDocMouseDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (statusTriggerRef.current?.contains(target) || statusMenuRef.current?.contains(target)) return;
      closeAndCommitStatusMenu(true);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeAndCommitStatusMenu(false);
    };
    const onScrollOrResize = () => closeAndCommitStatusMenu(false);
    document.addEventListener('mousedown', onDocMouseDown);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', onScrollOrResize);
    window.addEventListener('scroll', onScrollOrResize, true);
    return () => {
      document.removeEventListener('mousedown', onDocMouseDown);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', onScrollOrResize);
      window.removeEventListener('scroll', onScrollOrResize, true);
    };
  }, [statusMenu, closeAndCommitStatusMenu]);

  const commitInlineAssignees = useCallback(
    async (iss: Issue, nextAssignees: { id: string; isPrimary: boolean }[], notifyEnabled: boolean) => {
      if (updatingAssigneeId === iss.id) return;
      if (nextAssignees.length === 0) {
        setAssigneeMenu(null);
        assigneeTriggerRef.current = null;
        return;
      }
      setUpdatingAssigneeId(iss.id);
      try {
        await api.put(
          `/api/issues/${iss.id}/assignees`,
          { assignees: nextAssignees, notifyEnabled },
          { 'If-Match': String(iss.rowVersion ?? 1) },
        );
        setAssigneeMenu(null);
        assigneeTriggerRef.current = null;
        const msg = `已为 #${iss.id} 指派处理人`;
        onChanged ? onChanged(msg) : onToast(msg);
      } catch (err: unknown) {
        onToast(err instanceof ApiError ? err.message : err instanceof Error ? err.message : '指派失败');
      } finally {
        setUpdatingAssigneeId(null);
      }
    },
    [onChanged, onToast, updatingAssigneeId],
  );

  useEffect(() => {
    if (!assigneeMenu) return;
    const onDocMouseDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (assigneeTriggerRef.current?.contains(target) || assigneeMenuRef.current?.contains(target)) return;
      setAssigneeMenu(null);
      assigneeTriggerRef.current = null;
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setAssigneeMenu(null);
        assigneeTriggerRef.current = null;
      }
    };
    document.addEventListener('mousedown', onDocMouseDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onDocMouseDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [assigneeMenu]);

  const typeOptions = useMemo<FilterOption[]>(() => {
    const base: FilterOption[] = [{ value: 'ALL', label: '全部类型' }];
    if (workflowTemplates.length > 0) {
      workflowTemplates.forEach((tpl) => {
        const meta = getTypeMeta(tpl.issueType, workflowTemplates);
        base.push({
          value: tpl.issueType,
          label: tpl.name,
          shortLabel: tpl.name,
          subLabel: tpl.issueType,
          badgeClass: meta.cls,
          dotClass: meta.bar,
        });
      });
    } else {
      Object.entries(TYPE_META).forEach(([k, v]) => {
        base.push({
          value: k,
          label: v.label,
          shortLabel: v.label,
          subLabel: v.full !== v.label ? v.full : undefined,
          badgeClass: v.cls,
          dotClass: v.bar,
        });
      });
    }
    if (type !== 'ALL' && !base.some((o) => o.value === type)) {
      const meta = getTypeMeta(type, workflowTemplates);
      base.push({ value: type, label: meta.label, shortLabel: meta.label, subLabel: type, badgeClass: meta.cls, dotClass: meta.bar });
    }
    return base;
  }, [workflowTemplates, type]);

  const priorityOptions = useMemo<FilterOption[]>(
    () => [
      { value: 'ALL', label: '全部优先级' },
      ...Object.entries(PRIORITY_META).map(([k, v]) => ({
        value: k,
        label: v.label,
        shortLabel: v.full,
        subLabel: v.full.includes('·') ? v.full.split('·')[1].trim() : undefined,
        badgeClass: v.cls,
        dotClass: v.bar,
      })),
    ],
    [],
  );

  const tagOptions = useMemo<FilterOption[]>(
    () => [
      { value: 'ALL', label: '全部工种标签' },
      ...tags.map((t) => ({
        value: t.id,
        label: t.name,
        shortLabel: t.name,
        subLabel: t.group,
        badgeClass: TAG_STYLES[t.color % TAG_STYLES.length],
      })),
    ],
    [tags],
  );

  const projectVersions = useMemo(() => {
    if (!hasSelectedProject) return [];
    const pool = versionSourceItems.length > 0 ? versionSourceItems : items;
    return getProjectVersions(projectId, projects, pool);
  }, [hasSelectedProject, projectId, projects, versionSourceItems, items]);

  const versionOptions = useMemo<FilterOption[]>(() => {
    const base: FilterOption[] = [{ value: 'ALL', label: '全部版本' }];
    if (!hasSelectedProject) return base;
    projectVersions.forEach((ver, idx) => {
      base.push({
        value: ver,
        label: ver,
        shortLabel: ver,
        dotClass: idx === 0 ? 'bg-emerald-500' : 'bg-indigo-400',
        rightTag: idx === 0 ? '最新' : undefined,
        rightTagClass: idx === 0 ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : undefined,
        dividerBefore: idx === 0,
      });
    });
    if (versionTag !== 'ALL' && !projectVersions.includes(versionTag)) {
      base.push({
        value: versionTag,
        label: versionTag,
        shortLabel: versionTag,
        dotClass: 'bg-slate-400',
        dividerBefore: projectVersions.length === 0,
      });
    }
    return base;
  }, [hasSelectedProject, projectVersions, versionTag]);

  const canClaimIssue = (iss: Issue) => {
    if (iss.isDone || iss.assignees.length > 0) return false;
    const proj = projects.find((p) => p.id === iss.projectId);
    return !proj || proj.memberIds.length === 0 || proj.memberIds.includes(currentUserId);
  };

  return (
    <div className="space-y-2">
      {/* 极简快捷视角胶囊 + 组合筛选栏 */}
      <div className="soft-card relative z-20 p-2.5 rounded-2xl space-y-2">
        {/* 第一行：一键快捷视角 */}
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider mr-0.5">快捷视角</span>
          <button onClick={resetFilters} className={!hasFilter ? pillOn : pillOff}>
            全部
          </button>
          <button
            onClick={() => setScope(scope === 'assigned_to_me' ? 'all' : 'assigned_to_me')}
            title="指派给我且未完成（待开始/进行中）的工单"
            className={scope === 'assigned_to_me' ? pillOn : pillOff}
          >
            ✨ 我的待办
          </button>
          <button
            onClick={() => setScope(scope === 'unassigned' ? 'all' : 'unassigned')}
            title="所有未指派处理人的工单"
            className={
              scope === 'unassigned'
                ? 'px-3 py-1 rounded-full text-xs font-semibold transition-all border bg-amber-500 border-amber-500 text-white shadow-xs'
                : pillOff
            }
          >
            🙋 待认领池
          </button>
          <button
            onClick={() => setScope(scope === 'overdue' ? 'all' : 'overdue')}
            title="超过截止日期且未关闭的工单"
            className={
              scope === 'overdue'
                ? 'px-3 py-1 rounded-full text-xs font-semibold transition-all border bg-rose-500 border-rose-500 text-white shadow-xs'
                : pillOff
            }
          >
            ⏰ 已逾期
          </button>
          <button
            onClick={() => setRootOnly(!rootOnly)}
            title="隐藏原子工单，仅显示根工单"
            className={rootOnly ? pillOn : pillOff}
          >
            🌳 仅根工单
          </button>

          <div className="ml-auto flex items-center gap-2 text-xs text-slate-500 font-medium">
            {viewMode === 'list' && !rootOnly && parentIds.length > 0 && (
              <button
                onClick={toggleExpandAll}
                title="一键展开或折叠所有父工单的原子项"
                className="px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 text-xs font-medium transition-colors"
              >
                {allExpanded ? '折叠全部子单' : '展开全部子单'}
              </button>
            )}
            <span
              className="px-2.5 py-1 rounded-full bg-slate-100/80 text-slate-600"
              title={viewMode === 'list' && !rootOnly && displayRows.length < items.length ? `含 ${items.length - displayRows.length} 条已折叠的原子子单` : undefined}
            >
              共 <b className="text-slate-900">{items.length}</b> 条
            </span>
            {/* 视图切换：列表 / 卡片 */}
            <div
              className="inline-flex items-center p-0.5 rounded-xl bg-slate-100 border border-slate-200/80 shrink-0"
              role="group"
              aria-label="工单视图切换"
            >
              <button
                type="button"
                onClick={() => switchViewMode('list')}
                title="列表视图"
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium transition-all ${
                  viewMode === 'list'
                    ? 'bg-white text-indigo-700 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M4 6h16M4 12h16M4 18h16" />
                </svg>
                列表
              </button>
              <button
                type="button"
                onClick={() => switchViewMode('card')}
                title="卡片视图"
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium transition-all ${
                  viewMode === 'card'
                    ? 'bg-white text-indigo-700 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M4 6a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2H6a2 2 0 01-2-2V6zM14 6a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2h-2a2 2 0 01-2-2V6zM4 16a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2H6a2 2 0 01-2-2v-2zM14 16a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2h-2a2 2 0 01-2-2v-2z" />
                </svg>
                卡片
              </button>
            </div>
          </div>
        </div>

        {/* 第二行：精细属性筛选 */}
        <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100">
          <div className="flex items-center gap-1 text-xs font-medium text-slate-400 mr-0.5">
            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M3 4a1 1 0 011-1h16a1 1 0 011 1v2.586a1 1 0 01-.293.707l-6.414 6.414a1 1 0 00-.293.707V17l-4 4v-6.586a1 1 0 00-.293-.707L3.293 7.293A1 1 0 013 6.586V4z"
              />
            </svg>
            精细筛选
          </div>

          <FilterSelect
            prefix="类型"
            value={type}
            options={typeOptions}
            onChange={(val) => {
              setType(val);
              setPage(1);
            }}
            panelWidthClass="w-48"
          />

          <FilterSelect
            prefix="状态"
            value={status}
            options={statusOptions}
            onChange={(val) => {
              setStatus(val);
              setPage(1);
            }}
            panelWidthClass="w-60"
          />

          <FilterSelect
            prefix="优先级"
            value={priority}
            options={priorityOptions}
            onChange={(val) => {
              setPriority(val);
              setPage(1);
            }}
            panelWidthClass="w-48"
          />

          <FilterSelect
            prefix="版本号"
            value={hasSelectedProject ? versionTag : 'ALL'}
            options={versionOptions}
            disabled={!hasSelectedProject}
            disabledLabel="请先选择项目"
            disabledTitle="请先在顶部选择一个具体项目后再按版本号筛选"
            onChange={(val) => {
              setVersionTag(val);
              setPage(1);
            }}
            searchable={projectVersions.length > 6}
            searchPlaceholder="搜索版本号..."
            panelWidthClass="w-52"
          />

          <EmployeeFilterSelect
            prefix="经办人"
            value={assigneeId}
            employees={employees}
            onChange={(val) => {
              setAssigneeId(val);
              setPage(1);
            }}
            pageSize={8}
          />

          <FilterSelect
            prefix="工种标签"
            value={tagId}
            options={tagOptions}
            onChange={(val) => {
              setTagId(val);
              setPage(1);
            }}
            searchable
            searchPlaceholder="搜索标签名称或分组..."
            panelWidthClass="w-56"
          />

          <DateRangePicker
            prefix="时间"
            startDate={startDate}
            endDate={endDate}
            title="按创建日期筛选（最小单位：天）"
            onChange={(s, e) => {
              setStartDate(s);
              setEndDate(e);
              setPage(1);
            }}
          />

          {reporterId !== 'ALL' && (
            <span className="inline-flex items-center gap-1 h-8 px-2.5 rounded-xl bg-indigo-50/80 border border-indigo-200 text-indigo-700 text-xs font-semibold">
              报告人：{employees.find((e) => e.id === reporterId)?.name || reporterId}
              <button type="button" onClick={() => setReporterId('ALL')} className="hover:text-rose-600 ml-0.5">
                ×
              </button>
            </span>
          )}

          <button
            type="button"
            onClick={resetFilters}
            title="重置全部筛选条件、搜索关键词及所属项目"
            className={`inline-flex items-center gap-1 h-8 px-2.5 rounded-xl text-xs font-semibold border transition-colors cursor-pointer ${
              hasAnyFilter
                ? 'text-indigo-600 bg-indigo-50/70 border-indigo-200 hover:bg-indigo-100 hover:text-indigo-800'
                : 'text-slate-600 bg-white border-slate-200 hover:border-indigo-300 hover:text-indigo-600 hover:bg-indigo-50/40'
            }`}
          >
            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
            </svg>
            重置
          </button>
        </div>
      </div>

      {/* 工单展示区：列表视图 / 卡片视图 */}
      {activeRows.length > 0 ? (
        viewMode === 'list' ? (
      <div className="soft-card rounded-2xl overflow-hidden">
        <div className="issue-table-scroll overflow-x-auto">
          <table className="w-full text-left border-separate border-spacing-0 table-fixed min-w-[1684px]">
            <thead>
              <tr className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                <th style={{ width: 42, left: 0 }} className="issue-sticky-col py-3 pl-4 pr-2 border-b border-slate-200/80">
                  <input
                    type="checkbox"
                    checked={displayRows.length > 0 && selectedKeys.length === displayRows.length}
                    onChange={(e) => setSelectedKeys(e.target.checked ? displayRows.map((r) => String(r.issue.id)) : [])}
                    className="w-4 h-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 cursor-pointer"
                  />
                </th>
                <th style={{ width: 112, left: 42 }} className="issue-sticky-col py-3 px-3 border-b border-slate-200/80">
                  编号
                </th>
                <th style={{ width: 116, left: 154 }} className="issue-sticky-col py-3 pl-3 pr-4 border-b border-slate-200/80">
                  类型
                </th>
                <th style={{ width: 360, left: 270 }} className="issue-sticky-col py-3 pl-4 pr-3 border-b border-slate-200/80">
                  工单标题
                </th>
                <th style={{ width: 100, left: 630 }} className="issue-sticky-col py-3 px-3 border-b border-slate-200/80">
                  状态
                </th>
                <th style={{ width: 66, left: 730 }} className="issue-sticky-col py-3 px-3 border-b border-slate-200/80">
                  优先级
                </th>
                <th style={{ width: 104 }} className="py-3 px-3 border-b border-slate-200/80">
                  版本号
                </th>
                <th style={{ width: 230 }} className="py-3 px-3 border-b border-slate-200/80">
                  指派人
                </th>
                <th style={{ width: 84 }} className="py-3 px-3 border-b border-slate-200/80">
                  报告人
                </th>
                <th style={{ width: 110 }} className="py-3 px-3 border-b border-slate-200/80 text-right">
                  开始时间
                </th>
                <th style={{ width: 130 }} className="py-3 px-3 border-b border-slate-200/80 text-right">
                  截止时间
                </th>
                <th style={{ width: 144 }} className="py-3 pl-3 pr-4 border-b border-slate-200/80 text-right">
                  操作
                </th>
              </tr>
            </thead>
            <tbody className="text-sm">
              {pagedRows.map(({ issue: iss, depth, children }) => {
                const st = getStatusMeta(iss.status, projects, iss.projectId, workflowTemplates, iss.useProjectWorkflow ?? true, iss.type, statusEnums);
                const pri = PRIORITY_META[iss.priority] || PRIORITY_META.P2;
                const typ = getTypeMeta(iss.type, workflowTemplates);
                const overdue = Boolean(iss.dueDate && iss.dueDate < today && !iss.isDone);
                const dueSoon = Boolean(iss.dueDate && !overdue && iss.dueDate >= today && iss.dueDate <= soonLimit && !iss.isDone);
                const issueIdStr = String(iss.id);
                const checked = selectedKeys.includes(issueIdStr);
                const expanded = expandedIds.has(iss.id);
                const childCount = children.length;
                const closedChildCount = children.filter((c) => c.isDone).length;
                const parentRow = iss.parentIssueId ? byId.get(iss.parentIssueId) : null;
                const isIssueCreator = String(iss.reporterId ?? iss.reporter?.id ?? '') === String(currentUserId);
                const canAddSub = !iss.isDone && depth < 2 && isIssueCreator;
                const claimable = canClaimIssue(iss);
                const sortedAssignees = [...iss.assignees].sort((a, b) => (b.isPrimary ? 1 : 0) - (a.isPrimary ? 1 : 0));

                return (
                  <tr
                    key={iss.id}
                    className={`group hover:bg-indigo-50/35 transition-colors ${checked ? 'issue-row-checked bg-indigo-50/50' : ''} ${
                      depth > 0 ? 'issue-row-child bg-slate-50/40' : ''
                    }`}
                  >
                    <td style={{ left: 0 }} className="issue-sticky-col py-3 pl-4 pr-2 border-b border-slate-100">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleSelect(issueIdStr)}
                        className="w-4 h-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 cursor-pointer"
                      />
                    </td>
                    <td style={{ left: 42 }} className="issue-sticky-col py-3 px-3 whitespace-nowrap border-b border-slate-100 overflow-hidden">
                      <span className="inline-flex items-center gap-1 max-w-full" style={{ paddingLeft: `${depth * 18}px` }}>
                        {childCount > 0 ? (
                          <button
                            onClick={(e) => toggleRowExpand(iss.id, e)}
                            title={`${expanded ? '折叠' : '展开'}原子工单（${closedChildCount}/${childCount} 已完成）`}
                            className="w-4 h-4 inline-flex items-center justify-center rounded text-slate-400 hover:text-indigo-600 hover:bg-indigo-100/70 transition-colors shrink-0"
                          >
                            <svg
                              className={`w-3 h-3 transition-transform ${expanded ? 'rotate-90' : ''}`}
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="2.5"
                              viewBox="0 0 24 24"
                            >
                              <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
                            </svg>
                          </button>
                        ) : (
                          <span className="w-4 inline-block shrink-0" />
                        )}
                        <button
                          onClick={() => onOpenDetail(issueIdStr)}
                          className={`font-mono text-xs font-semibold ${depth > 0 ? 'text-slate-500' : 'text-slate-700'} hover:text-indigo-600 transition-colors`}
                        >
                          {iss.id}
                        </button>
                        {childCount > 0 && (
                          <span className="text-[10px] px-1.5 py-0.2 rounded-full bg-indigo-50 text-indigo-600 font-semibold" title="原子子单进度">
                            {closedChildCount}/{childCount}
                          </span>
                        )}
                        {parentRow && (
                          <span className="text-[10px] text-slate-300 font-mono truncate" title={`父工单 #${parentRow.id}`}>
                            ↖#{parentRow.id}
                          </span>
                        )}
                      </span>
                    </td>
                    <td style={{ left: 154 }} className="issue-sticky-col py-3 pl-3 pr-4 whitespace-nowrap border-b border-slate-100 overflow-hidden">
                      <span className={`inline-flex items-center px-2 py-0.5 rounded-md text-xs font-medium border ${typ.cls}`}>{typ.label}</span>
                    </td>
                    <td style={{ left: 270 }} className="issue-sticky-col py-3 pl-4 pr-3 border-b border-slate-100 overflow-hidden">
                      <button
                        onClick={() => onOpenDetail(issueIdStr)}
                        title={iss.title}
                        className={`block w-full truncate text-left font-medium ${depth > 0 ? 'text-slate-600' : 'text-slate-900'} group-hover:text-indigo-600 transition-colors`}
                      >
                        {iss.title}
                      </button>
                    </td>
                    <td style={{ left: 630 }} className="issue-sticky-col py-3 px-3 whitespace-nowrap border-b border-slate-100">
                      {(() => {
                        const isEditingRow = statusMenu?.issue.id === iss.id;
                        const displayStatus = isEditingRow ? statusMenu.pendingStatus : iss.status;
                        const displayMeta = getStatusMeta(
                          displayStatus,
                          projects,
                          iss.projectId,
                          workflowTemplates,
                          false,
                          iss.type,
                          statusEnums,
                        );
                        const isUpdating = updatingStatusId === iss.id;
                        return (
                          <button
                            type="button"
                            disabled={isUpdating}
                            onClick={(e) => {
                              e.stopPropagation();
                              clearLeaveTimer();
                              if (isEditingRow) {
                                closeAndCommitStatusMenu(true);
                                return;
                              }
                              if (statusMenu && statusMenu.pendingStatus !== statusMenu.issue.status) {
                                void commitInlineStatus(statusMenu.issue, statusMenu.pendingStatus);
                              }
                              statusTriggerRef.current = e.currentTarget;
                              setStatusMenu({
                                issue: iss,
                                pendingStatus: iss.status,
                                rect: e.currentTarget.getBoundingClientRect(),
                              });
                            }}
                            onMouseEnter={() => {
                              if (isEditingRow) clearLeaveTimer();
                            }}
                            onMouseLeave={() => {
                              if (isEditingRow) scheduleLeaveCommit();
                            }}
                            title="点击选择状态，鼠标离开后自动保存"
                            className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-medium cursor-pointer transition-all ${displayMeta.bg} ${displayMeta.text} ${
                              isEditingRow ? 'ring-2 ring-indigo-400 shadow-xs' : 'hover:ring-2 hover:ring-indigo-200'
                            } ${isUpdating ? 'opacity-60 cursor-wait' : ''}`}
                          >
                            <span className={`w-1.5 h-1.5 rounded-full ${displayMeta.dot}`} />
                            <span>{isUpdating ? '保存中...' : displayMeta.label}</span>
                            {isEditingRow && (
                              <svg className="w-3 h-3 opacity-60" fill="none" stroke="currentColor" strokeWidth="2.2" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
                              </svg>
                            )}
                          </button>
                        );
                      })()}
                    </td>
                    <td style={{ left: 730 }} className="issue-sticky-col py-3 px-3 whitespace-nowrap border-b border-slate-100">
                      <span className={`inline-flex items-center px-2 py-0.5 rounded-md text-xs font-semibold border ${pri.cls}`}>{pri.label}</span>
                    </td>
                    <td className="py-3 px-3 whitespace-nowrap border-b border-slate-100 overflow-hidden">
                      {iss.versionTag?.trim() ? (
                        <span
                          title={iss.versionTag.trim()}
                          className="inline-flex items-center px-2 py-0.5 rounded-md text-xs font-mono font-medium bg-slate-100 text-slate-700 border border-slate-200/80 max-w-full truncate"
                        >
                          {iss.versionTag.trim()}
                        </span>
                      ) : (
                        <span className="text-xs text-slate-300">-</span>
                      )}
                    </td>
                    <td className="py-3 px-3 border-b border-slate-100">
                      {sortedAssignees.length === 0 ? (
                        <button
                          type="button"
                          disabled={updatingAssigneeId === iss.id}
                          onClick={(e) => {
                            e.stopPropagation();
                            if (assigneeMenu?.issue.id === iss.id) {
                              setAssigneeMenu(null);
                              assigneeTriggerRef.current = null;
                              return;
                            }
                            assigneeTriggerRef.current = e.currentTarget;
                            setAssigneeMenu({
                              issue: iss,
                              pendingAssignees: [],
                              notifyEnabled: false,
                              rect: e.currentTarget.getBoundingClientRect(),
                            });
                          }}
                          title="点击选择指派人"
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs cursor-pointer transition-all ${
                            assigneeMenu?.issue.id === iss.id
                              ? 'bg-indigo-50 text-indigo-700 ring-2 ring-indigo-400 font-medium not-italic'
                              : 'text-slate-400 italic hover:text-indigo-700 hover:bg-indigo-50 hover:ring-2 hover:ring-indigo-200 hover:not-italic'
                          } ${updatingAssigneeId === iss.id ? 'opacity-60 cursor-wait' : ''}`}
                        >
                          <span>{updatingAssigneeId === iss.id ? '保存中...' : '未指派'}</span>
                        </button>
                      ) : (
                        <div className="flex flex-wrap items-center gap-1.5">
                          {sortedAssignees.map((a) => {
                            const bg = a.avatarBg || empAvatarMap.get(a.id) || 'bg-indigo-600';
                            return (
                              <span
                                key={a.id}
                                className="inline-flex items-center gap-1 pl-1 pr-2 py-0.5 rounded-full text-xs border bg-slate-50 border-slate-200/80 text-slate-700 font-medium"
                              >
                                <span className={`w-4 h-4 rounded-full ${bg} text-white text-[9px] font-bold flex items-center justify-center shrink-0`}>
                                  {a.name[0]}
                                </span>
                                <span>{a.name}</span>
                              </span>
                            );
                          })}
                        </div>
                      )}
                      {claimable && (
                        <button
                          onClick={(e) => claim(issueIdStr, e)}
                          className="mt-1 px-2 py-0.5 rounded-md text-[10px] font-semibold bg-amber-50 text-amber-700 border border-amber-200 hover:bg-amber-100 transition-colors"
                        >
                          👤 认领
                        </button>
                      )}
                    </td>
                    <td className="py-3 px-3 text-xs text-slate-600 whitespace-nowrap border-b border-slate-100">{iss.reporter.name}</td>
                    <td className="py-3 px-3 text-right whitespace-nowrap border-b border-slate-100">
                      <span className="text-xs font-mono text-slate-500">{iss.startDate || (iss.createdAt || '').slice(0, 10) || '-'}</span>
                    </td>
                    <td className="py-3 px-3 text-right whitespace-nowrap border-b border-slate-100">
                      {iss.dueDate ? (
                        <div
                          className={`inline-flex items-center gap-1 text-xs font-mono ${
                            overdue ? 'text-rose-600 font-semibold' : dueSoon ? 'text-amber-600 font-semibold' : 'text-slate-500'
                          }`}
                        >
                          {overdue ? (
                            <span className="px-1.5 py-0.5 rounded bg-rose-100 text-rose-700 font-sans text-[10px] font-semibold">逾期</span>
                          ) : dueSoon ? (
                            <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-700 font-sans text-[10px] font-semibold">临期</span>
                          ) : null}
                          <span>{iss.dueDate}</span>
                        </div>
                      ) : (
                        <span className="text-xs text-slate-300">-</span>
                      )}
                    </td>
                    <td className="py-3 pl-2 pr-4 text-right whitespace-nowrap border-b border-slate-100">
                      <div className="inline-flex items-center justify-end gap-1">
                        <button
                          onClick={() => onOpenCreate(iss)}
                          disabled={!canAddSub}
                          title={
                            canAddSub
                              ? '为当前工单添加原子子单'
                              : !isIssueCreator
                                ? `仅创建人（${iss.reporter?.name || '报告人'}）可添加子单`
                                : iss.isDone
                                  ? '已关闭工单不可再建子单'
                                  : '已达最大层级上限(3级)'
                          }
                          className={`row-action-btn px-2 py-1 rounded-lg text-[11px] font-medium border ${
                            canAddSub
                              ? 'border-indigo-200 bg-indigo-50/70 text-indigo-700 hover:bg-indigo-100'
                              : 'border-slate-100 bg-slate-50 text-slate-300 cursor-not-allowed'
                          }`}
                        >
                          +子单
                        </button>

                        <button
                          onClick={(e) => duplicateIssue(issueIdStr, e)}
                          title="复制为新工单"
                          aria-label="复制为新工单"
                          className="row-action-btn w-7 h-7 p-0 rounded-lg border border-slate-200 bg-white text-slate-500 hover:border-emerald-300 hover:text-emerald-600 hover:bg-emerald-50/60"
                        >
                          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                            <path
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z"
                            />
                          </svg>
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <Pagination
          total={activeRows.length}
          page={page}
          pageSize={pageSize}
          onPageChange={setPage}
          onPageSizeChange={setPageSize}
          pageSizeOptions={[10, 20, 50]}
        />
      </div>
        ) : (
          <div className="space-y-2.5">
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
              {pagedRows.map(({ issue: iss, depth, children }) => {
                const pri = PRIORITY_META[iss.priority] || PRIORITY_META.P2;
                const typ = getTypeMeta(iss.type, workflowTemplates);
                const overdue = Boolean(iss.dueDate && iss.dueDate < today && !iss.isDone);
                const dueSoon = Boolean(iss.dueDate && !overdue && iss.dueDate >= today && iss.dueDate <= soonLimit && !iss.isDone);
                const issueIdStr = String(iss.id);
                const checked = selectedKeys.includes(issueIdStr);
                const childCount = children.length;
                const closedChildCount = children.filter((c) => c.isDone).length;
                const parentRow = iss.parentIssueId ? byId.get(iss.parentIssueId) : null;
                const isIssueCreator = String(iss.reporterId ?? iss.reporter?.id ?? '') === String(currentUserId);
                const canAddSub = !iss.isDone && depth < 2 && isIssueCreator;
                const claimable = canClaimIssue(iss);
                const sortedAssignees = [...iss.assignees].sort((a, b) => (b.isPrimary ? 1 : 0) - (a.isPrimary ? 1 : 0));
                const proj = projectMap.get(String(iss.projectId));
                const isEditingRow = statusMenu?.issue.id === iss.id;
                const displayStatus = isEditingRow ? statusMenu.pendingStatus : iss.status;
                const displayMeta = getStatusMeta(
                  displayStatus,
                  projects,
                  iss.projectId,
                  workflowTemplates,
                  false,
                  iss.type,
                  statusEnums,
                );
                const isUpdatingStatus = updatingStatusId === iss.id;

                return (
                  <div
                    key={iss.id}
                    onClick={() => onOpenDetail(issueIdStr)}
                    className={`group soft-card soft-card-hover rounded-2xl p-4 flex flex-col justify-between gap-3 cursor-pointer transition-all ${
                      parentRow ? 'border-l-[3px] border-l-indigo-400/75' : ''
                    } ${checked ? 'ring-2 ring-indigo-400/80 bg-indigo-50/25' : ''}`}
                  >
                    <div className="space-y-3">
                      {parentRow && (
                        <div className="flex items-center gap-1.5 text-[11px] text-indigo-700 bg-indigo-50/70 border border-indigo-100/80 rounded-lg px-2.5 py-1 -mt-0.5">
                          <span className="text-indigo-400 font-mono shrink-0">↳</span>
                          <span className="text-slate-500 shrink-0">父单：</span>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onOpenDetail(String(parentRow.id));
                            }}
                            title={`查看父工单 #${parentRow.id} · ${parentRow.title}`}
                            className="font-medium text-indigo-700 hover:underline truncate text-left"
                          >
                            #{parentRow.id} · {parentRow.title}
                          </button>
                        </div>
                      )}

                      {/* 顶部标识行：勾选 + 编号 + 类型 + 优先级 + 版本号 | 状态 */}
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-1.5 flex-wrap min-w-0">
                          <input
                            type="checkbox"
                            checked={checked}
                            onClick={(e) => e.stopPropagation()}
                            onChange={() => toggleSelect(issueIdStr)}
                            aria-label={`选择工单 #${iss.id}`}
                            className="w-4 h-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 cursor-pointer shrink-0 mr-0.5"
                          />
                          <span className="font-mono text-xs px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 font-semibold shrink-0">
                            #{iss.id}
                          </span>
                          <span className={`inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-medium border shrink-0 ${typ.cls}`}>
                            {typ.label}
                          </span>
                          <span className={`inline-flex items-center px-1.5 py-0.5 rounded-md text-[11px] font-semibold border shrink-0 ${pri.cls}`}>
                            {pri.label}
                          </span>
                          {iss.versionTag?.trim() && (
                            <span
                              title={iss.versionTag.trim()}
                              className="inline-flex items-center px-1.5 py-0.5 rounded-md text-[11px] font-mono font-medium bg-slate-100 text-slate-600 border border-slate-200/80 max-w-[100px] truncate"
                            >
                              {iss.versionTag.trim()}
                            </span>
                          )}
                        </div>
                        <button
                          type="button"
                          disabled={isUpdatingStatus}
                          onClick={(e) => {
                            e.stopPropagation();
                            clearLeaveTimer();
                            if (isEditingRow) {
                              closeAndCommitStatusMenu(true);
                              return;
                            }
                            if (statusMenu && statusMenu.pendingStatus !== statusMenu.issue.status) {
                              void commitInlineStatus(statusMenu.issue, statusMenu.pendingStatus);
                            }
                            statusTriggerRef.current = e.currentTarget;
                            setStatusMenu({
                              issue: iss,
                              pendingStatus: iss.status,
                              rect: e.currentTarget.getBoundingClientRect(),
                            });
                          }}
                          onMouseEnter={() => {
                            if (isEditingRow) clearLeaveTimer();
                          }}
                          onMouseLeave={() => {
                            if (isEditingRow) scheduleLeaveCommit();
                          }}
                          title="点击选择状态，鼠标离开后自动保存"
                          className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-medium cursor-pointer transition-all shrink-0 ${displayMeta.bg} ${displayMeta.text} ${
                            isEditingRow ? 'ring-2 ring-indigo-400 shadow-xs' : 'hover:ring-2 hover:ring-indigo-200'
                          } ${isUpdatingStatus ? 'opacity-60 cursor-wait' : ''}`}
                        >
                          <span className={`w-1.5 h-1.5 rounded-full ${displayMeta.dot}`} />
                          <span>{isUpdatingStatus ? '保存中...' : displayMeta.label}</span>
                        </button>
                      </div>

                      {/* 工单标题 */}
                      <h3
                        title={iss.title}
                        className="font-bold text-[15px] text-slate-900 group-hover:text-indigo-600 transition-colors line-clamp-2 min-h-[2.6rem] leading-snug"
                      >
                        {iss.title}
                      </h3>

                      {/* 所属项目与子单概览 */}
                      {proj && (
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-lg bg-slate-50 border border-slate-200/80 text-[11px] font-medium text-slate-600 max-w-full">
                            <span className={`w-2 h-2 rounded-full ${proj.color} shrink-0`} />
                            <span className="truncate max-w-[180px]">{proj.name}</span>
                          </span>
                          {childCount > 0 && (
                            <span className="text-[11px] px-2 py-0.5 rounded-lg bg-indigo-50 text-indigo-700 font-semibold">
                              子单 {closedChildCount}/{childCount}
                            </span>
                          )}
                        </div>
                      )}

                      {/* 下属原子子单预览 */}
                      {childCount > 0 && (
                        <div className="rounded-xl bg-slate-50/90 border border-slate-200/70 px-2.5 py-2 space-y-1.5">
                          <div className="text-[11px] font-medium text-slate-500 flex items-center justify-between">
                            <span>原子子单</span>
                            <span className="text-indigo-700 font-semibold">
                              {closedChildCount}/{childCount} 已完成
                            </span>
                          </div>
                          <div className="flex flex-wrap gap-1.5">
                            {children.slice(0, 3).map((child) => (
                              <button
                                key={child.id}
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onOpenDetail(String(child.id));
                                }}
                                className="inline-flex items-center gap-1 max-w-full px-2 py-0.5 rounded-lg bg-white border border-slate-200/90 hover:border-indigo-300 hover:text-indigo-700 text-xs text-slate-700 transition-colors"
                              >
                                <span className="font-mono text-[10px] text-slate-400 shrink-0">#{child.id}</span>
                                <span className={`truncate max-w-[130px] font-medium ${child.isDone ? 'line-through text-slate-400' : ''}`}>
                                  {child.title}
                                </span>
                              </button>
                            ))}
                            {childCount > 3 && (
                              <span className="inline-flex items-center px-2 py-0.5 rounded-lg bg-slate-200/70 text-[11px] text-slate-600 font-medium">
                                +{childCount - 3}
                              </span>
                            )}
                          </div>
                        </div>
                      )}

                      {/* 指派人区域 */}
                      <div className="flex flex-wrap items-center gap-1.5 min-h-[26px]">
                        {sortedAssignees.length === 0 ? (
                          <button
                            type="button"
                            disabled={updatingAssigneeId === iss.id}
                            onClick={(e) => {
                              e.stopPropagation();
                              if (assigneeMenu?.issue.id === iss.id) {
                                setAssigneeMenu(null);
                                assigneeTriggerRef.current = null;
                                return;
                              }
                              assigneeTriggerRef.current = e.currentTarget;
                              setAssigneeMenu({
                                issue: iss,
                                pendingAssignees: [],
                                notifyEnabled: false,
                                rect: e.currentTarget.getBoundingClientRect(),
                              });
                            }}
                            title="点击选择指派人"
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs cursor-pointer transition-all ${
                              assigneeMenu?.issue.id === iss.id
                                ? 'bg-indigo-50 text-indigo-700 ring-2 ring-indigo-400 font-medium not-italic'
                                : 'text-slate-400 italic bg-slate-50 border border-dashed border-slate-200 hover:text-indigo-700 hover:bg-indigo-50 hover:border-indigo-300 hover:not-italic'
                            } ${updatingAssigneeId === iss.id ? 'opacity-60 cursor-wait' : ''}`}
                          >
                            <span>{updatingAssigneeId === iss.id ? '保存中...' : '未指派'}</span>
                          </button>
                        ) : (
                          sortedAssignees.map((a) => {
                            const bg = a.avatarBg || empAvatarMap.get(a.id) || 'bg-indigo-600';
                            return (
                              <span
                                key={a.id}
                                className="inline-flex items-center gap-1 pl-1 pr-2 py-0.5 rounded-full text-xs border bg-slate-50 border-slate-200/80 text-slate-700 font-medium"
                              >
                                <span className={`w-4 h-4 rounded-full ${bg} text-white text-[9px] font-bold flex items-center justify-center shrink-0`}>
                                  {a.name[0]}
                                </span>
                                <span>{a.name}</span>
                              </span>
                            );
                          })
                        )}
                        {claimable && (
                          <button
                            type="button"
                            onClick={(e) => claim(issueIdStr, e)}
                            className="px-2 py-0.5 rounded-md text-[10px] font-semibold bg-amber-50 text-amber-700 border border-amber-200 hover:bg-amber-100 transition-colors"
                          >
                            👤 认领
                          </button>
                        )}
                      </div>

                      {/* 报告人与起止时间 */}
                      <div className="flex items-center justify-between gap-2 text-xs text-slate-500 pt-1">
                        <span className="truncate">
                          报告人 <b className="text-slate-700 font-medium">{iss.reporter.name}</b>
                        </span>
                        <div className="flex items-center gap-1.5 font-mono text-[11px] shrink-0">
                          {iss.dueDate ? (
                            <span
                              className={`inline-flex items-center gap-1 ${
                                overdue ? 'text-rose-600 font-semibold' : dueSoon ? 'text-amber-600 font-semibold' : 'text-slate-500'
                              }`}
                            >
                              {overdue ? (
                                <span className="px-1.5 py-0.2 rounded bg-rose-100 text-rose-700 font-sans text-[10px] font-semibold">逾期</span>
                              ) : dueSoon ? (
                                <span className="px-1.5 py-0.2 rounded bg-amber-100 text-amber-700 font-sans text-[10px] font-semibold">临期</span>
                              ) : null}
                              <span>截止 {iss.dueDate}</span>
                            </span>
                          ) : (
                            <span className="text-slate-400">始于 {iss.startDate || (iss.createdAt || '').slice(0, 10) || '-'}</span>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* 卡片底部操作区 */}
                    <div className="pt-3 border-t border-slate-100 flex items-center justify-end gap-1.5 flex-wrap">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          if (canAddSub) onOpenCreate(iss);
                        }}
                        disabled={!canAddSub}
                        title={
                          canAddSub
                            ? '为当前工单添加原子子单'
                            : !isIssueCreator
                              ? `仅创建人（${iss.reporter?.name || '报告人'}）可添加子单`
                              : iss.isDone
                                ? '已关闭工单不可再建子单'
                                : '已达最大层级上限(3级)'
                        }
                        className={`px-2.5 py-1 rounded-lg text-xs font-medium transition-colors ${
                          canAddSub
                            ? 'bg-indigo-50 hover:bg-indigo-100 text-indigo-700'
                            : 'bg-slate-50 text-slate-300 cursor-not-allowed'
                        }`}
                      >
                        + 子单
                      </button>
                      <button
                        type="button"
                        onClick={(e) => duplicateIssue(issueIdStr, e)}
                        className="px-2.5 py-1 rounded-lg text-slate-600 hover:bg-emerald-50 hover:text-emerald-700 text-xs font-medium transition-colors"
                      >
                        复制
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenDetail(issueIdStr);
                        }}
                        className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200/80 text-slate-700 text-xs font-medium transition-colors"
                      >
                        详情
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="soft-card rounded-2xl overflow-hidden">
              <Pagination
                total={activeRows.length}
                page={page}
                pageSize={pageSize}
                onPageChange={setPage}
                onPageSizeChange={setPageSize}
                pageSizeOptions={[6, 9, 18]}
              />
            </div>
          </div>
        )
      ) : (
        <div className="soft-card rounded-2xl py-16 px-4 text-center">
          <div className="w-12 h-12 rounded-2xl bg-indigo-50 text-indigo-400 flex items-center justify-center mx-auto mb-3">
            <svg className="w-6 h-6" fill="none" stroke="currentColor" strokeWidth="1.8" viewBox="0 0 24 24">
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"
              />
            </svg>
          </div>
          <p className="text-sm font-semibold text-slate-700">
            {scope === 'unassigned' ? '待认领池是空的，大家都把活接完啦' : '没有找到符合条件的工单'}
          </p>
          <p className="text-xs text-slate-400 mt-1">尝试调整筛选条件，或直接新建一张工单</p>
          <div className="mt-4 flex items-center justify-center gap-2">
            <button
              onClick={resetFilters}
              className="px-3.5 py-1.5 text-xs font-semibold text-indigo-600 bg-indigo-50 hover:bg-indigo-100 rounded-xl transition-colors"
            >
              清除全部筛选
            </button>
            <button
              onClick={() => onOpenCreate()}
              className="px-3.5 py-1.5 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 rounded-xl transition-colors"
            >
              + 新增工单
            </button>
          </div>
        </div>
      )}

      {/* 批量分发浮动操作条 */}
      {selectedKeys.length > 0 && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 lg:left-[calc(50%+8rem)] z-30 transition-all duration-200">
          <div className="bg-white/95 backdrop-blur-md text-slate-800 px-4 py-2 rounded-2xl shadow-lg shadow-indigo-500/15 border border-indigo-200/80 ring-1 ring-white/80 flex items-center gap-3.5">
            <div className="flex items-center gap-2 text-xs">
              <span className="min-w-5 h-5 px-1.5 rounded-full bg-gradient-to-br from-indigo-500 to-violet-600 text-white text-[11px] font-bold flex items-center justify-center shadow-xs">
                {selectedKeys.length}
              </span>
              <span className="text-slate-700 font-semibold">条工单已选</span>
            </div>
            <div className="h-4 w-px bg-slate-200" />
            <button
              onClick={() => onOpenBatch(selectedKeys)}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 active:scale-[0.98] text-white text-xs font-semibold rounded-xl shadow-sm shadow-indigo-200 transition-all"
            >
              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0z"
                />
              </svg>
              批量分发
            </button>
            <button
              onClick={() => setSelectedKeys([])}
              className="text-xs font-medium text-slate-500 hover:text-slate-800 hover:bg-slate-100 px-2.5 py-1.5 rounded-xl transition-colors"
            >
              取消选择
            </button>
          </div>
        </div>
      )}

      {/* 行内状态枚举下拉浮层（鼠标离开后提交变更并写入操作记录） */}
      {statusMenu &&
        createPortal(
          <div
            ref={statusMenuRef}
            onMouseEnter={clearLeaveTimer}
            onMouseLeave={scheduleLeaveCommit}
            style={{
              position: 'fixed',
              top: `${Math.min(statusMenu.rect.bottom + 4, window.innerHeight - 240)}px`,
              left: `${Math.min(statusMenu.rect.left, window.innerWidth - 180)}px`,
              minWidth: '148px',
            }}
            className="z-[90] bg-white rounded-xl shadow-xl shadow-slate-900/15 border border-slate-200/90 p-1.5 space-y-0.5"
          >
            <div className="px-2 py-1 text-[10px] font-semibold text-slate-400 border-b border-slate-100 mb-1">
              选择状态（移出保存）
            </div>
            {inlineStatusOptions.map((opt) => {
              const selected = opt.value === statusMenu.pendingStatus;
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setStatusMenu((prev) => (prev ? { ...prev, pendingStatus: opt.value } : null));
                  }}
                  className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-xs text-left transition-colors cursor-pointer ${
                    selected ? 'bg-indigo-50 text-indigo-700 font-semibold' : 'text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <span className="flex items-center gap-1.5 truncate">
                    <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${opt.dotClass || 'bg-slate-400'}`} />
                    <span className="truncate">{opt.label}</span>
                  </span>
                  {selected && (
                    <svg className="w-3.5 h-3.5 text-indigo-600 shrink-0" fill="none" stroke="currentColor" strokeWidth="2.5" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                    </svg>
                  )}
                </button>
              );
            })}
          </div>,
          document.body,
        )}

      {/* 行内「未指派」快捷选人浮层 */}
      {assigneeMenu &&
        createPortal(
          <div
            ref={assigneeMenuRef}
            onClick={(e) => e.stopPropagation()}
            style={{
              position: 'fixed',
              top: `${Math.max(16, Math.min(assigneeMenu.rect.bottom + 6, window.innerHeight - 420))}px`,
              left: `${Math.max(16, Math.min(assigneeMenu.rect.left - 80, window.innerWidth - 400))}px`,
              width: '380px',
              maxWidth: 'calc(100vw - 32px)',
            }}
            className="z-[90] bg-white rounded-2xl shadow-2xl shadow-slate-900/20 border border-slate-200/90 p-3.5 space-y-3"
          >
            <div className="flex items-center justify-between pb-2 border-b border-slate-100">
              <div className="text-xs font-bold text-slate-800 truncate">
                快捷指派处理人 · #{assigneeMenu.issue.id}
              </div>
              <button
                type="button"
                onClick={() => {
                  setAssigneeMenu(null);
                  assigneeTriggerRef.current = null;
                }}
                className="text-slate-400 hover:text-slate-700 text-sm leading-none px-1"
              >
                ×
              </button>
            </div>
            <div className="max-h-[300px] overflow-y-auto pr-0.5">
              <UnifiedPeoplePicker
                employees={employees}
                projects={projects}
                tags={tags}
                scopeProjectId={assigneeMenu.issue.projectId}
                selected={assigneeMenu.pendingAssignees}
                onChange={(next) =>
                  setAssigneeMenu((prev) => (prev ? { ...prev, pendingAssignees: next } : null))
                }
                label="选择处理人（可多选）"
              />
            </div>
            <div className="flex items-center justify-between gap-3 px-3 py-2 rounded-xl border border-slate-200/80 bg-slate-50/50">
              <div>
                <div className="text-xs font-semibold text-slate-700">是否发送消息通知</div>
                <div className="text-[11px] text-slate-400">开启后，保存时将通知所选指派人</div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={assigneeMenu.notifyEnabled}
                onClick={() =>
                  setAssigneeMenu((prev) => (prev ? { ...prev, notifyEnabled: !prev.notifyEnabled } : null))
                }
                className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full transition-colors ${
                  assigneeMenu.notifyEnabled ? 'bg-indigo-600' : 'bg-slate-200'
                }`}
              >
                <span
                  className={`pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white shadow-xs transition-transform mt-0.5 ${
                    assigneeMenu.notifyEnabled ? 'translate-x-4.5' : 'translate-x-0.5'
                  }`}
                />
              </button>
            </div>
            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => {
                  setAssigneeMenu(null);
                  assigneeTriggerRef.current = null;
                }}
                className="px-3 py-1.5 rounded-xl text-xs font-medium text-slate-600 hover:bg-slate-100"
              >
                取消
              </button>
              <button
                type="button"
                disabled={updatingAssigneeId === assigneeMenu.issue.id || assigneeMenu.pendingAssignees.length === 0}
                onClick={() =>
                  void commitInlineAssignees(assigneeMenu.issue, assigneeMenu.pendingAssignees, assigneeMenu.notifyEnabled)
                }
                className="px-3.5 py-1.5 rounded-xl text-xs font-semibold bg-indigo-600 hover:bg-indigo-700 text-white disabled:opacity-50"
              >
                {updatingAssigneeId === assigneeMenu.issue.id ? '指派中...' : '确认指派'}
              </button>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
};
