import React, {useEffect, useMemo, useRef, useState} from 'react';
import {api, getOperatorId} from '../api/client';
import {DateRangePicker} from '../components/DatePicker';
import {EmployeeFilterSelect} from '../components/EmployeeFilterSelect';
import {FilterOption, FilterSelect} from '../components/FilterSelect';
import {Employee, Issue, Project, Tag, WorkflowNode, WorkflowTemplate} from '../types';
import {
    collectGlobalStatusNodes,
    getDefaultDateRange,
    getSafeNodeLabel,
    getStatusMeta,
    getTypeMeta,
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
  onOpenDetail: (key: string) => void;
}

function parseYmd(ymd?: string | null): Date | null {
  if (!ymd) return null;
  const parts = String(ymd).slice(0, 10).split('-').map(Number);
  if (parts.length !== 3 || parts.some(isNaN)) return null;
  return new Date(parts[0], parts[1] - 1, parts[2]);
}

function formatYmd(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function diffDays(a: Date, b: Date): number {
  return Math.round((b.getTime() - a.getTime()) / 86400000);
}

type GanttRow =
  | { kind: 'GROUP'; key: string; label: string; dot: string; count: number; collapsed: boolean }
  | { kind: 'ISSUE'; issue: Issue; depth: number };

const MENU_ID = 'gantt';

interface PersistedGanttFilters extends Record<string, unknown> {
  groupBy: 'TREE' | 'PROJECT' | 'ASSIGNEE';
  zoom: 'DAY' | 'WEEK';
  rootOnly: boolean;
  status: string;
  type: string;
  assigneeId: string;
  tagId: string;
  startDate: string;
  endDate: string;
}

export const GanttPage: React.FC<Props> = ({ projectId, projects, employees, tags, workflowTemplates = [], statusEnums = [], onOpenDetail }) => {
  const currentUserId = getOperatorId();
  const defaultRange = getDefaultDateRange();
  const initialSavedRef = useRef<Partial<PersistedGanttFilters> | null | undefined>(undefined);
  if (initialSavedRef.current === undefined) {
    initialSavedRef.current = loadMenuFilters<PersistedGanttFilters>(MENU_ID, currentUserId);
  }
  const saved = initialSavedRef.current;

  const [groupBy, setGroupBy] = useState<'TREE' | 'PROJECT' | 'ASSIGNEE'>(
    saved?.groupBy === 'PROJECT' || saved?.groupBy === 'ASSIGNEE' || saved?.groupBy === 'TREE' ? saved.groupBy : 'TREE',
  );
  const [zoom, setZoom] = useState<'DAY' | 'WEEK'>(saved?.zoom === 'WEEK' ? 'WEEK' : 'DAY');
  const [rootOnly, setRootOnly] = useState(Boolean(saved?.rootOnly));
  const [status, setStatus] = useState(saved?.status || 'ALL');
  const [type, setType] = useState(saved?.type || 'ALL');
  const [assigneeId, setAssigneeId] = useState(saved?.assigneeId || 'ALL');
  const [tagId, setTagId] = useState(saved?.tagId || 'ALL');
  const [startDate, setStartDate] = useState(saved?.startDate !== undefined ? saved.startDate : defaultRange.startDate);
  const [endDate, setEndDate] = useState(saved?.endDate !== undefined ? saved.endDate : defaultRange.endDate);
  const [items, setItems] = useState<Issue[]>([]);
  const [todayStr, setTodayStr] = useState(() => formatYmd(new Date()));
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(new Set());
  const [expandedIds, setExpandedIds] = useState<Set<number>>(new Set());

  const reqSeqRef = useRef(0);
  const scrollRef = useRef<HTMLDivElement>(null);
  const todayMarkerRef = useRef<HTMLDivElement>(null);
  // 首次挂载无历史缓存或点击重置后，不立即回写默认空值到 localStorage
  const skipPersistRef = useRef<boolean>(!saved);

  useEffect(() => {
    if (skipPersistRef.current) {
      skipPersistRef.current = false;
      return;
    }
    saveMenuFilters<PersistedGanttFilters>(MENU_ID, currentUserId, {
      groupBy,
      zoom,
      rootOnly,
      status,
      type,
      assigneeId,
      tagId,
      startDate,
      endDate,
    });
  }, [currentUserId, groupBy, zoom, rootOnly, status, type, assigneeId, tagId, startDate, endDate]);

  useEffect(() => {
    const seq = ++reqSeqRef.current;
    const q = new URLSearchParams({
      projectId,
      groupBy,
      rootOnly: String(rootOnly),
      status,
      type,
      assigneeId,
      tagId,
    });
    api.get<{ items: Issue[]; today: string }>(`/api/gantt?${q.toString()}`).then((res) => {
      if (seq !== reqSeqRef.current) return;
      setItems(res.items);
      if (res.today) setTodayStr(res.today);
    });
  }, [projectId, groupBy, rootOnly, status, type, assigneeId, tagId]);

  // 本地日期范围过滤
  const filteredItems = useMemo(() => {
    if (!startDate && !endDate) return items;
    return items.filter((i) => {
      const s = i.startDate || (i.createdAt || '').slice(0, 10);
      const e = i.dueDate || s;
      if (startDate && e && e < startDate) return false;
      if (endDate && s && s > endDate) return false;
      return true;
    });
  }, [items, startDate, endDate]);

  const byId = useMemo(() => new Map(filteredItems.map((i) => [i.id, i])), [filteredItems]);
  const childrenMap = useMemo(() => {
    const m = new Map<number, Issue[]>();
    filteredItems.forEach((i) => {
      if (i.parentIssueId && byId.has(i.parentIssueId)) {
        const arr = m.get(i.parentIssueId) || [];
        arr.push(i);
        m.set(i.parentIssueId, arr);
      }
    });
    return m;
  }, [filteredItems, byId]);

  const rows: GanttRow[] = useMemo(() => {
    const out: GanttRow[] = [];
    if (groupBy === 'TREE') {
      const walk = (iss: Issue, depth: number) => {
        out.push({ kind: 'ISSUE', issue: iss, depth });
        if (expandedIds.has(iss.id)) {
          (childrenMap.get(iss.id) || []).forEach((c) => walk(c, depth + 1));
        }
      };
      filteredItems.filter((i) => !i.parentIssueId || !byId.has(i.parentIssueId)).forEach((r) => walk(r, 0));
    } else if (groupBy === 'PROJECT') {
      projects.forEach((p) => {
        const list = filteredItems.filter((i) => i.projectId === p.id);
        if (!list.length) return;
        const gKey = `proj:${p.id}`;
        const collapsed = collapsedGroups.has(gKey);
        out.push({ kind: 'GROUP', key: gKey, label: `${p.name} (#${p.id})`, dot: p.color, count: list.length, collapsed });
        if (!collapsed) list.forEach((i) => out.push({ kind: 'ISSUE', issue: i, depth: i.parentIssueId ? 1 : 0 }));
      });
    } else {
      employees
        .filter((u) => u.status === 'active')
        .forEach((u) => {
          const list = filteredItems.filter((i) => i.assignees.some((a) => a.id === u.id));
          if (!list.length) return;
          const gKey = `user:${u.id}`;
          const collapsed = collapsedGroups.has(gKey);
          out.push({ kind: 'GROUP', key: gKey, label: `${u.name} · ${u.role}`, dot: u.avatarBg, count: list.length, collapsed });
          if (!collapsed) list.forEach((i) => out.push({ kind: 'ISSUE', issue: i, depth: 0 }));
        });
      const unassigned = filteredItems.filter((i) => i.assignees.length === 0);
      if (unassigned.length) {
        const gKey = 'user:unassigned';
        const collapsed = collapsedGroups.has(gKey);
        out.push({ kind: 'GROUP', key: gKey, label: '未指派 / 待认领池', dot: 'bg-slate-400', count: unassigned.length, collapsed });
        if (!collapsed) unassigned.forEach((i) => out.push({ kind: 'ISSUE', issue: i, depth: 0 }));
      }
    }
    return out;
  }, [groupBy, filteredItems, expandedIds, childrenMap, byId, projects, employees, collapsedGroups]);

  // 时间轴边界计算
  const today = useMemo(() => parseYmd(todayStr) || new Date(), [todayStr]);
  const { spans, minDate, totalDays, daysArr } = useMemo(() => {
    const spMap = new Map<number, { start: Date; end: Date; estimated: boolean }>();
    let minD = new Date(today.getTime() - 5 * 86400000);
    let maxD = new Date(today.getTime() + 12 * 86400000);

    filteredItems.forEach((i) => {
      let s = parseYmd(i.startDate) || parseYmd(i.ganttStart) || parseYmd(i.createdAt) || new Date(today);
      let e = parseYmd(i.dueDate) || parseYmd(i.ganttEnd);
      let estimated = false;
      if (!e) {
        e = new Date(s.getTime() + 3 * 86400000);
        estimated = true;
      }
      if (e < s) {
        const tmp = s;
        s = e;
        e = tmp;
      }
      spMap.set(i.id, { start: s, end: e, estimated });
      if (s < minD) minD = new Date(s);
      if (e > maxD) maxD = new Date(e);
    });

    minD = new Date(minD.getTime() - 2 * 86400000);
    maxD = new Date(maxD.getTime() + 4 * 86400000);
    const total = Math.max(14, diffDays(minD, maxD) + 1);
    const arr = Array.from({ length: total }, (_, idx) => {
      const d = new Date(minD.getTime() + idx * 86400000);
      const ymd = formatYmd(d);
      return {
        d,
        ymd,
        isToday: ymd === formatYmd(today),
        isWeekend: d.getDay() === 0 || d.getDay() === 6,
        idx,
      };
    });
    return { spans: spMap, minDate: minD, totalDays: total, daysArr: arr };
  }, [filteredItems, today]);

  const dayWidth = zoom === 'WEEK' ? 24 : 44;
  const timelineWidth = totalDays * dayWidth;
  const todayOffsetPx = diffDays(minDate, today) * dayWidth + dayWidth / 2;

  const scrollToToday = () => {
    if (scrollRef.current && todayMarkerRef.current) {
      const left = Math.max(0, todayMarkerRef.current.offsetLeft - scrollRef.current.clientWidth * 0.35);
      scrollRef.current.scrollTo({ left, behavior: 'smooth' });
    }
  };

  useEffect(() => {
    const t = window.setTimeout(scrollToToday, 80);
    return () => window.clearTimeout(t);
  }, [zoom, items.length]);

  const toggleGroup = (k: string) => {
    setCollapsedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(k)) next.delete(k);
      else next.add(k);
      return next;
    });
  };

  const toggleExpand = (id: number) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const resetFilters = () => {
    skipPersistRef.current = true;
    clearMenuFilters(MENU_ID, currentUserId);
    setGroupBy('TREE');
    setZoom('DAY');
    setStatus('ALL');
    setType('ALL');
    setAssigneeId('ALL');
    setTagId('ALL');
    setRootOnly(false);
    setStartDate('');
    setEndDate('');
  };

  const hasFilter = status !== 'ALL' || type !== 'ALL' || assigneeId !== 'ALL' || tagId !== 'ALL' || rootOnly || !!startDate || !!endDate;
  const segOn = 'px-3 py-1 rounded-lg text-xs font-semibold bg-white text-indigo-700 shadow-2xs transition-all';
  const segOff = 'px-3 py-1 rounded-lg text-xs font-medium text-slate-500 hover:text-slate-800 transition-all';
  const soonLimit = formatYmd(new Date(today.getTime() + 2 * 86400000));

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
    if (status === 'ALL') return;
    if (statusEnums.length === 0 && workflowTemplates.length === 0) return;
    const inGlobal = globalStatusNodes.some((n) => n.status === status);
    const inExtra = extraHistoryStatuses.some((x) => x.status === status);
    if (!inGlobal && !inExtra) {
      setStatus('ALL');
    }
  }, [statusEnums.length, workflowTemplates.length, globalStatusNodes, extraHistoryStatuses, status]);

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

  const typeOptions = useMemo<FilterOption[]>(() => {
    const base: FilterOption[] = [{ value: 'ALL', label: '全部类型' }];
    if (workflowTemplates.length > 0) {
      workflowTemplates.forEach((tpl) => {
        const meta = getTypeMeta(tpl.issueType, workflowTemplates);
        base.push({
          value: tpl.issueType,
          label: tpl.name,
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
          subLabel: v.full !== v.label ? v.full : undefined,
          badgeClass: v.cls,
          dotClass: v.bar,
        });
      });
    }
    if (type !== 'ALL' && !base.some((o) => o.value === type)) {
      const meta = getTypeMeta(type, workflowTemplates);
      base.push({ value: type, label: meta.label, subLabel: type, badgeClass: meta.cls, dotClass: meta.bar });
    }
    return base;
  }, [workflowTemplates, type]);

  const tagOptions = useMemo<FilterOption[]>(
    () => [
      { value: 'ALL', label: '全部标签' },
      ...tags.map((t) => ({
        value: t.id,
        label: t.name,
        subLabel: t.group,
        badgeClass: TAG_STYLES[t.color % TAG_STYLES.length],
      })),
    ],
    [tags],
  );

  return (
    <div className="space-y-2">
      {/* 甘特图控制栏 */}
      <div className="soft-card relative z-20 p-2.5 rounded-2xl space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          {/* 分组维度切换 */}
          <div className="inline-flex items-center p-1 rounded-xl bg-slate-100/90 border border-slate-200/70">
            {([
              ['TREE', '父子树形'],
              ['PROJECT', '按项目'],
              ['ASSIGNEE', '按经办人'],
            ] as const).map(([k, lbl]) => (
              <button key={k} onClick={() => setGroupBy(k)} className={groupBy === k ? segOn : segOff}>
                {lbl}
              </button>
            ))}
          </div>

          {/* 时间粒度 */}
          <div className="inline-flex items-center p-1 rounded-xl bg-slate-100/90 border border-slate-200/70">
            <button onClick={() => setZoom('DAY')} className={zoom === 'DAY' ? segOn : segOff}>
              日视图
            </button>
            <button onClick={() => setZoom('WEEK')} className={zoom === 'WEEK' ? segOn : segOff}>
              周视图
            </button>
          </div>

          <button
            onClick={() => setRootOnly(!rootOnly)}
            className={
              rootOnly
                ? 'px-3 py-1.5 rounded-xl text-xs font-semibold border bg-indigo-600 border-indigo-600 text-white transition-all'
                : 'px-3 py-1.5 rounded-xl text-xs font-semibold border border-slate-200 bg-white text-slate-600 hover:border-indigo-300 transition-all'
            }
          >
            仅根工单
          </button>

          <button
            onClick={scrollToToday}
            className="px-3 py-1.5 rounded-xl text-xs font-semibold border border-indigo-200 bg-indigo-50/70 text-indigo-700 hover:bg-indigo-100 transition-colors"
          >
            定位今天
          </button>

          {/* 图例 */}
          <div className="ml-auto flex flex-wrap items-center gap-3 text-[11px] text-slate-500">
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-indigo-500" />
              进行中 / 待处理
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-amber-400" />
              临期（≤2天）
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-rose-500" />
              已逾期
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-emerald-500" />
              已解决 / 已关闭
            </span>
          </div>
        </div>

        {/* 甘特图多维筛选 */}
        <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100">
          <FilterSelect prefix="类型" value={type} options={typeOptions} onChange={setType} panelWidthClass="w-48" />

          <FilterSelect prefix="状态" value={status} options={statusOptions} onChange={setStatus} panelWidthClass="w-60" />

          <EmployeeFilterSelect prefix="经办人" value={assigneeId} employees={employees} onChange={setAssigneeId} pageSize={8} />

          <FilterSelect
            prefix="标签"
            value={tagId}
            options={tagOptions}
            onChange={setTagId}
            searchable
            searchPlaceholder="搜索标签名称或分组..."
            panelWidthClass="w-56"
          />

          <DateRangePicker
            prefix="时间"
            startDate={startDate}
            endDate={endDate}
            title="按排期起止日期筛选（最小单位：天）"
            onChange={(s, e) => {
              setStartDate(s);
              setEndDate(e);
            }}
          />

          {hasFilter && (
            <button
              onClick={resetFilters}
              className="text-xs font-semibold text-indigo-600 hover:bg-indigo-50 px-2.5 py-1.5 rounded-xl transition-colors"
            >
              ✕ 重置
            </button>
          )}

          <span className="ml-auto text-xs text-slate-500">
            展示 <b className="text-slate-800">{filteredItems.length}</b> 条排期 · 点击时间条直达工单详情
          </span>
        </div>
      </div>

      {/* 甘特图主体 */}
      <div className="soft-card rounded-2xl overflow-hidden">
        {filteredItems.length === 0 ? (
          <div className="py-16 text-center">
            <p className="text-sm font-semibold text-slate-700">当前筛选条件下暂无甘特图排期</p>
            <p className="text-xs text-slate-400 mt-1">试试调整筛选条件，或新建一条带截止日期的工单</p>
            <button
              onClick={resetFilters}
              className="mt-3 px-3.5 py-1.5 rounded-xl text-xs font-semibold text-indigo-600 bg-indigo-50 hover:bg-indigo-100"
            >
              重置筛选
            </button>
          </div>
        ) : (
          <div className="flex">
            {/* 左侧固定工单结构列 */}
            <div className="w-72 sm:w-80 shrink-0 border-r border-slate-200/80 bg-white">
              <div className="h-11 px-3 flex items-center justify-between border-b border-slate-200/80 bg-slate-50/70 text-[11px] font-semibold text-slate-500">
                <span>工单 / 层级结构</span>
                <span>预警</span>
              </div>
              <div>
                {rows.map((row) => {
                  if (row.kind === 'GROUP') {
                    return (
                      <div
                        key={row.key}
                        onClick={() => toggleGroup(row.key)}
                        className="h-9 px-3 flex items-center gap-2 bg-slate-50/90 border-b border-slate-100 cursor-pointer hover:bg-slate-100/80 transition-colors"
                      >
                        <svg
                          className={`w-3.5 h-3.5 text-slate-400 transition-transform ${row.collapsed ? '' : 'rotate-90'}`}
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2.5"
                          viewBox="0 0 24 24"
                        >
                          <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
                        </svg>
                        <span className={`w-2.5 h-2.5 rounded-full ${row.dot} shrink-0`} />
                        <span className="text-xs font-semibold text-slate-800 truncate">{row.label}</span>
                        <span className="ml-auto text-[10px] px-1.5 py-0.5 rounded-full bg-white text-slate-500 border border-slate-200/70">
                          {row.count}
                        </span>
                      </div>
                    );
                  }
                  const i = row.issue;
                  const kids = childrenMap.get(i.id) || [];
                  const expanded = expandedIds.has(i.id);
                  const overdue = Boolean(i.dueDate && i.dueDate < todayStr && !i.isDone);
                  const dueSoon = Boolean(i.dueDate && !overdue && i.dueDate >= todayStr && i.dueDate <= soonLimit && !i.isDone);
                  const st = getStatusMeta(i.status, projects, i.projectId, workflowTemplates, i.useProjectWorkflow ?? true, i.type, statusEnums);
                  return (
                    <div
                      key={i.key}
                      className="h-11 px-3 flex items-center gap-1.5 border-b border-slate-100 hover:bg-indigo-50/30 transition-colors"
                    >
                      <div className="flex items-center gap-1 min-w-0 flex-1" style={{ paddingLeft: `${row.depth * 14}px` }}>
                        {groupBy === 'TREE' && kids.length > 0 ? (
                          <button
                            onClick={() => toggleExpand(i.id)}
                            className="w-4 h-4 inline-flex items-center justify-center rounded text-slate-400 hover:text-indigo-600 shrink-0"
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
                          <span className="w-3.5 shrink-0" />
                        )}
                        <span className={`w-1.5 h-1.5 rounded-full ${st.dot} shrink-0`} />
                        <button
                          onClick={() => onOpenDetail(String(i.id))}
                          className="font-mono text-[11px] font-semibold text-slate-500 hover:text-indigo-600 shrink-0"
                        >
                          #{i.id}
                        </button>
                        <button
                          onClick={() => onOpenDetail(String(i.id))}
                          title={i.title}
                          className="text-xs font-medium text-slate-800 hover:text-indigo-700 truncate text-left"
                        >
                          {i.title}
                        </button>
                      </div>
                      {overdue ? (
                        <span className="px-1.5 py-0.5 rounded bg-rose-100 text-rose-700 text-[10px] font-semibold shrink-0">逾期</span>
                      ) : dueSoon ? (
                        <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-700 text-[10px] font-semibold shrink-0">临期</span>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </div>

            {/* 右侧可横向滚动的时间轴 */}
            <div ref={scrollRef} className="flex-1 overflow-x-auto bg-white">
              <div style={{ width: timelineWidth }} className="relative">
                {/* 刻度头 */}
                <div className="flex border-b border-slate-200/80 bg-slate-50/60 sticky top-0 z-10">
                  {daysArr.map(({ d, isToday, isWeekend, idx, ymd }) => {
                    const showLabel = zoom === 'DAY' || d.getDay() === 1 || idx === 0 || isToday;
                    const label =
                      zoom === 'DAY'
                        ? `${d.getMonth() + 1}/${d.getDate()}`
                        : d.getDay() === 1 || idx === 0
                          ? `${d.getMonth() + 1}/${d.getDate()}`
                          : isToday
                            ? '今'
                            : '';
                    const wk = ['日', '一', '二', '三', '四', '五', '六'][d.getDay()];
                    return (
                      <div
                        key={ymd}
                        style={{ width: dayWidth }}
                        className={`shrink-0 h-11 flex flex-col items-center justify-center border-r border-slate-100 text-[10px] select-none ${
                          isToday ? 'bg-indigo-50 text-indigo-700 font-bold' : isWeekend ? 'bg-slate-50/90 text-slate-400' : 'text-slate-500'
                        }`}
                      >
                        <span>{showLabel ? label : ''}</span>
                        {zoom === 'DAY' && <span className="text-[9px] opacity-70">周{wk}</span>}
                      </div>
                    );
                  })}
                </div>

                {/* 网格 + 今日标线 + 排期条 */}
                <div className="relative">
                  <div className="absolute inset-0 flex pointer-events-none">
                    {daysArr.map(({ ymd, isToday, isWeekend }) => (
                      <div
                        key={ymd}
                        style={{ width: dayWidth }}
                        className={`shrink-0 h-full border-r border-slate-100/80 ${
                          isToday ? 'bg-indigo-50/35' : isWeekend ? 'bg-slate-50/50' : ''
                        }`}
                      />
                    ))}
                  </div>

                  {/* 今日红线 */}
                  <div
                    ref={todayMarkerRef}
                    style={{ left: todayOffsetPx }}
                    className="absolute top-0 bottom-0 w-0.5 bg-rose-500/80 z-10 pointer-events-none"
                  >
                    <span className="absolute -top-5 -translate-x-1/2 px-1.5 py-0.5 rounded bg-rose-500 text-white text-[9px] font-bold">
                      今天
                    </span>
                  </div>

                  {/* 时间条行 */}
                  <div className="relative z-[1]">
                    {rows.map((row) => {
                      if (row.kind === 'GROUP') {
                        return <div key={row.key} className="h-9 border-b border-slate-100 bg-slate-50/40 relative" />;
                      }
                      const i = row.issue;
                      const sp = spans.get(i.id);
                      if (!sp) return <div key={i.key} className="h-11 border-b border-slate-100" />;
                      const startIdx = diffDays(minDate, sp.start);
                      const durationDays = Math.max(1, diffDays(sp.start, sp.end) + 1);
                      const leftPx = startIdx * dayWidth + 3;
                      const widthPx = Math.max(dayWidth - 6, durationDays * dayWidth - 6);
                      const overdue = Boolean(i.dueDate && i.dueDate < todayStr && !i.isDone);
                      const dueSoon = Boolean(i.dueDate && !overdue && i.dueDate >= todayStr && i.dueDate <= soonLimit && !i.isDone);
                      const barColor = i.isDone
                        ? 'bg-gradient-to-r from-emerald-500 to-teal-500 text-white'
                        : overdue
                          ? 'bg-gradient-to-r from-rose-500 to-pink-500 text-white'
                          : dueSoon
                            ? 'bg-gradient-to-r from-amber-400 to-orange-500 text-white'
                            : i.status === 'IN_PROGRESS'
                              ? 'bg-gradient-to-r from-indigo-500 to-violet-500 text-white'
                              : 'bg-slate-400 text-white';
                      const primary = i.assignees.find((a) => a.isPrimary) || i.assignees[0];
                      const ownerName = primary ? primary.name : '待认领';
                      const subProg =
                        i.childrenProgress.total > 0 ? ` · ${i.childrenProgress.closed}/${i.childrenProgress.total}` : '';
                      const tipText = `#${i.id} ${i.title}\n起止：${formatYmd(sp.start)} ~ ${formatYmd(sp.end)}${
                        sp.estimated ? '（未设截止，按3天预估）' : ''
                      }\n经办人：${ownerName}`;

                      return (
                        <div key={i.id} className="h-11 border-b border-slate-100 relative flex items-center">
                          <button
                            onClick={() => onOpenDetail(String(i.id))}
                            title={tipText}
                            style={{ left: leftPx, width: widthPx }}
                            className={`gantt-bar absolute h-6 rounded-lg px-2 flex items-center justify-between gap-1.5 text-[11px] font-medium shadow-xs cursor-pointer overflow-hidden ${barColor} ${
                              sp.estimated ? 'opacity-80 border border-dashed border-white/70' : ''
                            }`}
                          >
                            <span className="truncate">
                              {ownerName}
                              {subProg}
                            </span>
                            <span className="text-[10px] opacity-85 font-mono shrink-0">{i.dueDate ? i.dueDate.slice(5) : '预估'}</span>
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
