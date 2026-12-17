import React, {useEffect, useMemo, useRef, useState} from 'react';
import {api} from '../api/client';
import {DateRangePicker} from '../components/DatePicker';
import {EmployeeFilterSelect} from '../components/EmployeeFilterSelect';
import {FilterOption, FilterSelect} from '../components/FilterSelect';
import {Pagination} from '../components/Pagination';
import {buildProjectTree, ProjectTreeNode} from '../components/ProjectTreeSelect';
import {AuditLog, Employee, Project} from '../types';
import {formatLocalDateTime, getDefaultDateRange} from '../utils/constants';

interface Props {
  employees: Employee[];
  projects: Project[];
  selectedProjectId?: string;
  isSuperAdmin?: boolean;
  onOpenIssueKey: (key: string) => void;
}

const ACTION_BADGE: Record<string, { label: string; cls: string }> = {
  CREATE: { label: '新增', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  UPDATE: { label: '更新', cls: 'bg-indigo-50 text-indigo-700 border-indigo-200' },
  DELETE: { label: '删除', cls: 'bg-rose-50 text-rose-700 border-rose-200' },
};

const MODULE_META: Record<string, { label: string; cls: string }> = {
  ISSUE:    { label: '工单', cls: 'bg-indigo-50 text-indigo-700' },
  PROJECT:  { label: '项目', cls: 'bg-violet-50 text-violet-700' },
  TAG:      { label: '标签', cls: 'bg-amber-50 text-amber-700' },
  WORKFLOW: { label: '状态配置', cls: 'bg-emerald-50 text-emerald-700' },
  MEMBER:   { label: '人员', cls: 'bg-teal-50 text-teal-700' },
  CONFIG:   { label: '系统配置', cls: 'bg-sky-50 text-sky-700' },
};

export const AuditLogPage: React.FC<Props> = ({ employees, projects, selectedProjectId = 'ALL', isSuperAdmin = false, onOpenIssueKey }) => {
  const defaultRange = getDefaultDateRange();
  const [items, setItems] = useState<AuditLog[]>([]);
  const [q, setQ] = useState('');
  const [projectFilter, setProjectFilter] = useState(selectedProjectId || 'ALL');
  const [action, setAction] = useState('ALL');
  const [module, setModule] = useState('ALL');
  const [operatorId, setOperatorId] = useState('ALL');
  const [startDate, setStartDate] = useState(defaultRange.startDate);
  const [endDate, setEndDate] = useState(defaultRange.endDate);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const reqSeqRef = useRef(0);

  useEffect(() => {
    setProjectFilter(selectedProjectId || 'ALL');
  }, [selectedProjectId]);

  useEffect(() => {
    const seq = ++reqSeqRef.current;
    setPage(1);
    const params = new URLSearchParams();
    if (q) params.set('q', q);
    if (projectFilter !== 'ALL') params.set('projectId', projectFilter);
    if (action !== 'ALL') params.set('action', action);
    if (module !== 'ALL') params.set('module', module);
    if (isSuperAdmin && operatorId !== 'ALL') params.set('operatorId', operatorId);
    params.set('limit', '100');
    api.get<{ items: AuditLog[] }>(`/api/audit-logs?${params.toString()}`).then((r) => {
      if (seq === reqSeqRef.current) setItems(r.items);
    });
  }, [q, projectFilter, action, module, operatorId, isSuperAdmin]);

  useEffect(() => {
    setPage(1);
  }, [startDate, endDate]);

  const filtered = items.filter((row) => {
    const d = row.createdAt?.slice(0, 10) || '';
    if (startDate && d < startDate) return false;
    if (endDate && d > endDate) return false;
    return true;
  });

  const paged = filtered.slice((page - 1) * pageSize, page * pageSize);
  const hasFilter = q !== '' || projectFilter !== 'ALL' || action !== 'ALL' || module !== 'ALL' || operatorId !== 'ALL' || !!startDate || !!endDate;

  const reset = () => {
    setQ('');
    setProjectFilter('ALL');
    setAction('ALL');
    setModule('ALL');
    setOperatorId('ALL');
    setStartDate('');
    setEndDate('');
  };

  const actionOptions = useMemo<FilterOption[]>(
    () => [
      { value: 'ALL', label: '全部操作' },
      { value: 'CREATE', label: '新增', badgeClass: ACTION_BADGE.CREATE.cls, dotClass: 'bg-emerald-500' },
      { value: 'UPDATE', label: '更新', badgeClass: ACTION_BADGE.UPDATE.cls, dotClass: 'bg-indigo-500' },
      { value: 'DELETE', label: '删除', badgeClass: ACTION_BADGE.DELETE.cls, dotClass: 'bg-rose-500' },
    ],
    [],
  );

  const moduleOptions = useMemo<FilterOption[]>(
    () => [
      { value: 'ALL', label: '全部模块' },
      { value: 'ISSUE', label: '工单', dotClass: 'bg-slate-400' },
      { value: 'PROJECT', label: '项目', dotClass: 'bg-violet-500' },
      { value: 'TAG', label: '标签', dotClass: 'bg-amber-500' },
      { value: 'CONFIG', label: '系统配置', dotClass: 'bg-sky-500' },
    ],
    [],
  );

  const projectOptions = useMemo<FilterOption[]>(() => {
    const opts: FilterOption[] = [{ value: 'ALL', label: '全部项目' }];
    const tree = buildProjectTree(projects);
    const walk = (nodes: ProjectTreeNode[]) => {
      nodes.forEach((n) => {
        const p = n.project;
        const prefix = n.depth > 0 ? `${'└ '.padStart(n.depth * 2 + 2, '　')}` : '';
        opts.push({
          value: String(p.id),
          label: `${prefix}${p.name}`,
          shortLabel: p.name,
          subLabel: `#${p.id}`,
          dotClass: p.color || 'bg-indigo-500',
        });
        if (n.children.length > 0) walk(n.children);
      });
    };
    walk(tree);
    return opts;
  }, [projects]);

  return (
    <div className="space-y-2.5">
      <div className="soft-card relative z-20 p-2.5 rounded-2xl flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-[200px] max-w-xs">
          <svg
            className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            viewBox="0 0 24 24"
          >
            <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
          </svg>
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="搜索对象、操作摘要或操作人..."
            className="w-full h-8 pl-9 pr-3 text-xs bg-white border border-slate-200/90 rounded-xl focus:outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 transition-all placeholder:text-slate-400 shadow-2xs"
          />
        </div>
        <FilterSelect
          prefix="所属项目"
          value={projectFilter}
          options={projectOptions}
          onChange={setProjectFilter}
          panelWidthClass="w-64"
          searchable
          searchPlaceholder="搜索项目名称或 #ID..."
        />
        <FilterSelect prefix="操作类型" value={action} options={actionOptions} onChange={setAction} panelWidthClass="w-44" />
        <FilterSelect prefix="所属模块" value={module} options={moduleOptions} onChange={setModule} panelWidthClass="w-44" />
        {isSuperAdmin && (
          <EmployeeFilterSelect prefix="操作人" value={operatorId} employees={employees} onChange={setOperatorId} pageSize={8} />
        )}
        <DateRangePicker
          prefix="时间"
          startDate={startDate}
          endDate={endDate}
          title="按操作日期筛选（最小单位：天）"
          onChange={(s, e) => {
            setStartDate(s);
            setEndDate(e);
          }}
        />
        {hasFilter && (
          <button onClick={reset} className="text-xs font-semibold text-indigo-600 hover:bg-indigo-50 px-2.5 py-1.5 rounded-xl transition-colors">
            ✕ 重置
          </button>
        )}
        <span className="ml-auto text-xs text-slate-500 font-medium">
          共 <b className="text-slate-900">{filtered.length}</b> 条记录
        </span>
      </div>

      <div className="soft-card rounded-2xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse min-w-[880px]">
            <thead>
              <tr className="bg-slate-50/80 border-b border-slate-200/80 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                <th className="py-3 pl-5 pr-3 w-40">操作时间</th>
                <th className="py-3 px-3 w-36">操作人</th>
                <th className="py-3 px-3 w-24">操作类型</th>
                <th className="py-3 px-3 w-24">所属模块</th>
                <th className="py-3 px-3 w-64">关联对象</th>
                <th className="py-3 pl-3 pr-5">操作详情</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {paged.map((row) => {
                const ab = ACTION_BADGE[row.action] || ACTION_BADGE.UPDATE;
                const mm = MODULE_META[row.module] || MODULE_META.CONFIG;
                const emp = employees.find((e) => e.id === row.operatorId);
                const isSingleIssue = row.module === 'ISSUE' && row.targetKey !== 'BATCH';
                const issueBadge = row.targetIssueId != null ? `工单 #${row.targetIssueId}` : `工单 ${row.targetKey}`;
                return (
                  <tr key={row.id} className="hover:bg-indigo-50/30 transition-colors">
                    <td className="py-3 pl-5 pr-3 text-xs font-mono text-slate-500 whitespace-nowrap">
                      {formatLocalDateTime(row.createdAt)}
                    </td>
                    <td className="py-3 px-3 whitespace-nowrap">
                      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700">
                        <span
                          className={`w-5 h-5 rounded-full ${emp?.avatarBg || 'bg-indigo-600'} text-white text-[10px] font-bold flex items-center justify-center shrink-0`}
                        >
                          {(row.operatorName || emp?.name || '系')[0]}
                        </span>
                        <span>{row.operatorName || emp?.name || row.operatorId}</span>
                      </span>
                    </td>
                    <td className="py-3 px-3 whitespace-nowrap">
                      <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold border ${ab.cls}`}>
                        {ab.label}
                      </span>
                    </td>
                    <td className="py-3 px-3 whitespace-nowrap">
                      <span className={`inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-medium ${mm.cls}`}>{mm.label}</span>
                    </td>
                    <td className="py-3 px-3 text-xs">
                      {isSingleIssue ? (
                        <button
                          type="button"
                          onClick={() => onOpenIssueKey(row.targetIssueId != null ? String(row.targetIssueId) : row.targetKey)}
                          title={row.targetName ? `${issueBadge}：${row.targetName}（点击查看工单详情）` : '点击查看工单详情'}
                          className="group inline-flex items-center gap-1.5 max-w-[240px] text-left"
                        >
                          <span className="px-1.5 py-0.5 rounded bg-indigo-50 border border-indigo-200/80 font-mono text-[11px] font-semibold text-indigo-700 group-hover:bg-indigo-100 shrink-0">
                            {issueBadge}
                          </span>
                          {row.targetName && (
                            <span className="text-slate-700 group-hover:text-indigo-700 group-hover:underline truncate">
                              {row.targetName}
                            </span>
                          )}
                        </button>
                      ) : (
                        <div className="inline-flex items-center gap-1.5 max-w-[240px]" title={row.targetName || row.targetKey}>
                          <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 text-[11px] font-medium shrink-0">
                            {row.module === 'PROJECT'
                              ? `项目 #${row.targetKey}`
                              : row.targetKey === 'BATCH'
                                ? '批量工单'
                                : mm.label}
                          </span>
                          <span className="text-slate-700 truncate">{row.targetName || row.targetKey}</span>
                        </div>
                      )}
                    </td>
                    <td className="py-3 pl-3 pr-5 text-xs text-slate-600 leading-relaxed">{row.summary}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {filtered.length === 0 ? (
          <div className="py-16 px-4 text-center">
            <p className="text-sm font-medium text-slate-700">暂无符合条件的操作记录</p>
            <p className="text-xs text-slate-400 mt-1">平台内所有新增、更新、删除操作都会实时记录在此</p>
          </div>
        ) : (
          <Pagination total={filtered.length} page={page} pageSize={pageSize} onPageChange={setPage} onPageSizeChange={setPageSize} />
        )}
      </div>
    </div>
  );
};
