import React, {useEffect, useRef, useState} from 'react';
import {api} from '../api/client';
import {DateRangePicker} from '../components/DatePicker';
import {DrillCriteria, Employee, Project, StatsResponse, Tag, WorkflowNode, WorkflowTemplate} from '../types';
import {
    collectGlobalStatusNodes,
    getDefaultDateRange,
    getStatusMeta,
    getTypeMeta,
    PRIORITY_META,
    TAG_STYLES,
    TYPE_META
} from '../utils/constants';

interface Props {
  projectId: string;
  projects: Project[];
  employees: Employee[];
  tags: Tag[];
  workflowTemplates?: WorkflowTemplate[];
  statusEnums?: WorkflowNode[];
  onResetProject?: () => void;
  onDrillDown: (criteria: Omit<DrillCriteria, 'seq'>, toastMsg?: string) => void;
}

function formatDurationHours(hours: number | null | undefined): string {
  if (hours == null || Number.isNaN(hours)) return '-';
  if (hours < 24) return `${hours.toFixed(1)}h`;
  return `${(hours / 24).toFixed(1)}天`;
}

function offsetYmd(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export const StatsPage: React.FC<Props> = ({ projectId, projects, employees, tags, workflowTemplates = [], statusEnums = [], onResetProject, onDrillDown }) => {
  const defaultRange = getDefaultDateRange();
  const [rootOnly, setRootOnly] = useState(false);
  const [range, setRange] = useState<'ALL' | '7D' | '30D' | 'MONTH'>('ALL');
  const [startDate, setStartDate] = useState(defaultRange.startDate);
  const [endDate, setEndDate] = useState(defaultRange.endDate);
  const [memberMode, setMemberMode] = useState<'assignee' | 'reporter'>('assignee');
  const [stats, setStats] = useState<StatsResponse | null>(null);
  const reqSeqRef = useRef(0);

  const hasFilter =
    rootOnly ||
    range !== 'ALL' ||
    Boolean(startDate) ||
    Boolean(endDate) ||
    memberMode !== 'assignee' ||
    Boolean(projectId && projectId !== 'ALL');

  const resetFilters = () => {
    setRootOnly(false);
    setRange('ALL');
    setStartDate('');
    setEndDate('');
    setMemberMode('assignee');
    onResetProject?.();
  };

  useEffect(() => {
    const seq = ++reqSeqRef.current;
    const q = new URLSearchParams({ projectId, rootOnly: String(rootOnly), range, memberMode });
    if (startDate) q.set('startDate', startDate);
    if (endDate) q.set('endDate', endDate);
    api.get<StatsResponse>(`/api/stats?${q.toString()}`).then((res) => {
      if (seq === reqSeqRef.current) setStats(res);
    });
  }, [projectId, rootOnly, range, startDate, endDate, memberMode]);

  if (!stats) return <div className="text-xs text-slate-400 p-4">加载统计看板中...</div>;

  // 计算与后端 stats 完全一致的起止时间，下钻时透传给工单列表
  const effectiveStartDate =
    startDate ||
    (range === '7D'
      ? offsetYmd(-6)
      : range === '30D'
        ? offsetYmd(-29)
        : range === 'MONTH'
          ? `${offsetYmd(0).slice(0, 7)}-01`
          : '');
  const effectiveEndDate = endDate || '';

  const drill = (partial: Omit<DrillCriteria, 'seq'>, toastMsg?: string) => {
    onDrillDown(
      {
        projectId,
        rootOnly,
        startDate: effectiveStartDate,
        endDate: effectiveEndDate,
        ...partial,
      },
      toastMsg,
    );
  };

  const total = stats.kpi.total;
  const openBacklog = stats.kpi.open + stats.kpi.inProgress;
  const avgHoursList = stats.members.filter((m) => m.avgHours > 0).map((m) => m.avgHours);
  const overallAvgHours = avgHoursList.length ? avgHoursList.reduce((a, b) => a + b, 0) / avgHoursList.length : null;
  const maxTrend = Math.max(1, ...stats.trend10d.flatMap((d) => [d.created, d.resolved]));

  const segOn = 'px-3 py-1 rounded-lg text-xs font-semibold bg-white text-indigo-700 shadow-2xs transition-all';
  const segOff = 'px-3 py-1 rounded-lg text-xs font-medium text-slate-500 hover:text-slate-800 transition-all';

  const kpis = [
    {
      label: '工单总数',
      value: total,
      sub: rootOnly ? '仅统计根工单' : '含所有原子工单',
      color: 'text-slate-900',
      badgeBg: 'bg-slate-100 text-slate-600',
      click: () => drill({ status: 'ALL', scope: 'all' }, '已查看当前统计范围全部工单'),
    },
    {
      label: '未关闭积压',
      value: openBacklog,
      sub: '待处理 + 处理中',
      color: 'text-indigo-600',
      badgeBg: 'bg-indigo-50 text-indigo-600',
      click: () => drill({ status: 'UNCLOSED', scope: 'all' }, `已下钻至未关闭积压工单（${openBacklog} 条）`),
    },
    {
      label: '已解决 / 关闭',
      value: stats.kpi.done,
      sub: total ? `闭环率 ${Math.round(stats.kpi.completionRate)}%` : '暂无数据',
      color: 'text-emerald-600',
      badgeBg: 'bg-emerald-50 text-emerald-600',
      click: () => drill({ status: 'DONE', scope: 'all' }, `已下钻至已解决 / 关闭工单（${stats.kpi.done} 条）`),
    },
    {
      label: '逾期预警',
      value: stats.kpi.overdue,
      sub: '超截止日未关闭',
      color: stats.kpi.overdue > 0 ? 'text-rose-600' : 'text-slate-700',
      badgeBg: stats.kpi.overdue > 0 ? 'bg-rose-50 text-rose-600' : 'bg-slate-100 text-slate-500',
      click: () => drill({ status: 'ALL', scope: 'overdue' }, `已下钻至逾期工单（${stats.kpi.overdue} 条）`),
    },
    {
      label: '平均处理耗时',
      value: formatDurationHours(overallAvgHours),
      sub: '创建到解决均值',
      color: 'text-violet-600',
      badgeBg: 'bg-violet-50 text-violet-600',
      click: () => drill({ status: 'DONE', scope: 'all' }, '已查看已闭环工单耗时明细'),
    },
  ];

  // 统一采用全局状态枚举展示；若统计数据中存在已删除的历史状态则动态补出
  const globalNodes = collectGlobalStatusNodes(workflowTemplates, statusEnums);
  const globalNodeSet = new Set(globalNodes.map((n) => n.status));
  const statusEntries: { key: string; cnt: number; isMixed: boolean }[] = [];
  const seenStatus = new Set<string>();
  globalNodes.forEach((n) => {
    const cnt = stats.distributions.status[n.status] ?? 0;
    if (cnt > 0 && !seenStatus.has(n.status)) {
      seenStatus.add(n.status);
      statusEntries.push({ key: n.status, cnt, isMixed: false });
    }
  });
  Object.entries(stats.distributions.status).forEach(([k, cnt]) => {
    if (cnt > 0 && !globalNodeSet.has(k) && !seenStatus.has(k)) {
      seenStatus.add(k);
      statusEntries.push({ key: k, cnt, isMixed: true });
    }
  });
  statusEntries.sort((a, b) => b.cnt - a.cnt);

  // 合并状态编排模板中的全部工单类型 + 实际数据中出现的类型
  const allTypeKeys: string[] = [];
  const seenType = new Set<string>();
  const addTypeKey = (tKey: string) => {
    if (tKey && !seenType.has(tKey)) {
      seenType.add(tKey);
      allTypeKeys.push(tKey);
    }
  };
  if (workflowTemplates.length > 0) {
    workflowTemplates.forEach((tpl) => addTypeKey(tpl.issueType));
  } else {
    Object.keys(TYPE_META).forEach(addTypeKey);
  }
  Object.keys(stats.distributions.type).forEach(addTypeKey);

  // 6 列标签卡片（严格对齐去重后的工单数 + 未关闭数，隐藏统计均为 0 的标签）
  const tagCards = tags
    .map((t) => {
      const cnt = stats.distributions.tag[t.name] ?? 0;
      const openCnt = stats.distributions.tagOpen?.[t.name] ?? 0;
      return { tag: t, total: cnt, open: openCnt };
    })
    .filter((item) => item.total > 0 || item.open > 0)
    .sort((a, b) => b.total - a.total);

  return (
    <div className="space-y-2.5">
      {/* 统计口径与时间周期工具栏 */}
      <div className="soft-card relative z-20 p-2.5 rounded-2xl flex flex-wrap items-center gap-2.5">
        <div className="inline-flex items-center p-1 rounded-xl bg-slate-100/90 border border-slate-200/70">
          <button onClick={() => setRootOnly(false)} className={!rootOnly ? segOn : segOff}>
            含原子工单
          </button>
          <button onClick={() => setRootOnly(true)} className={rootOnly ? segOn : segOff}>
            仅根工单
          </button>
        </div>

        <div className="inline-flex items-center p-1 rounded-xl bg-slate-100/90 border border-slate-200/70">
          {([
            ['ALL', '全部时间'],
            ['7D', '近 7 天'],
            ['30D', '近 30 天'],
            ['MONTH', '本月'],
          ] as const).map(([r, lbl]) => (
            <button
              key={r}
              onClick={() => {
                setRange(r);
                setStartDate('');
                setEndDate('');
              }}
              className={range === r && !startDate && !endDate ? segOn : segOff}
            >
              {lbl}
            </button>
          ))}
        </div>

        <DateRangePicker
          prefix="时间"
          startDate={startDate}
          endDate={endDate}
          title="按开始日期与结束日期筛选（最小单位：天）"
          onChange={(s, e) => {
            setStartDate(s);
            setEndDate(e);
            setRange('ALL');
          }}
        />

        <button
          type="button"
          onClick={resetFilters}
          title="重置统计口径、时间范围、人员维度及所属项目"
          className={`inline-flex items-center gap-1 h-8 px-2.5 rounded-xl text-xs font-semibold border transition-colors cursor-pointer ${
            hasFilter
              ? 'text-indigo-600 bg-indigo-50/70 border-indigo-200 hover:bg-indigo-100 hover:text-indigo-800'
              : 'text-slate-600 bg-white border-slate-200 hover:border-indigo-300 hover:text-indigo-600 hover:bg-indigo-50/40'
          }`}
        >
          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
          </svg>
          重置
        </button>

        <div className="ml-auto inline-flex items-center gap-1.5 text-xs text-indigo-600 bg-indigo-50/70 border border-indigo-100 px-3 py-1.5 rounded-xl font-medium">
          <span>💡 点击任意 KPI 卡片、分布条或成员行，均可下钻查看对应工单明细</span>
        </div>
      </div>

      {/* 5 张 KPI 卡片 */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3.5">
        {kpis.map((k) => (
          <button
            key={k.label}
            onClick={k.click}
            className="soft-card soft-card-hover p-4 rounded-2xl text-left flex flex-col justify-between cursor-pointer"
          >
            <div className="text-xs font-semibold text-slate-500">{k.label}</div>
            <div className="mt-2.5 flex items-baseline justify-between gap-2">
              <span className={`text-2xl font-bold tracking-tight ${k.color}`}>{k.value}</span>
              <span className={`text-[10px] font-medium px-2 py-0.5 rounded-full ${k.badgeBg} truncate`}>{k.sub}</span>
            </div>
          </button>
        ))}
      </div>

      {/* 近 10 天趋势 + 按项目分布 */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
        <div className="soft-card p-5 rounded-2xl">
          <h3 className="text-sm font-bold text-slate-800 mb-4 flex items-center justify-between">
            <span>近 10 天新建 vs 解决趋势</span>
            <div className="flex items-center gap-3 text-[11px] font-medium text-slate-500">
              <span className="inline-flex items-center gap-1">
                <span className="w-2.5 h-2.5 rounded-xs bg-indigo-500" />
                新建
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="w-2.5 h-2.5 rounded-xs bg-emerald-500" />
                解决/关闭
              </span>
            </div>
          </h3>
          <div className="h-44 flex items-end gap-2 pt-4">
            {stats.trend10d.map((t) => {
              const cH = Math.round((t.created / maxTrend) * 100);
              const rH = Math.round((t.resolved / maxTrend) * 100);
              return (
                <div key={t.date} className="flex-1 flex flex-col items-center gap-1.5 h-full justify-end">
                  <div className="w-full flex items-end justify-center gap-1 h-32">
                    <div
                      title={`${t.date} 新建 ${t.created} 条`}
                      className="w-2.5 sm:w-3.5 rounded-t-md bg-indigo-500/90 hover:bg-indigo-600 transition-all"
                      style={{ height: `${Math.max(t.created ? 10 : 2, cH)}%` }}
                    />
                    <div
                      title={`${t.date} 解决 ${t.resolved} 条`}
                      className="w-2.5 sm:w-3.5 rounded-t-md bg-emerald-400/90 hover:bg-emerald-500 transition-all"
                      style={{ height: `${Math.max(t.resolved ? 10 : 2, rH)}%` }}
                    />
                  </div>
                  <span className="text-[10px] font-mono text-slate-400">{t.date.slice(5)}</span>
                </div>
              );
            })}
          </div>
        </div>

        <div className="soft-card p-5 rounded-2xl">
          <h3 className="text-sm font-bold text-slate-800 mb-4 flex items-center justify-between">
            <span>按项目分布</span>
            <span className="text-xs font-normal text-slate-400">点击下钻至对应项目</span>
          </h3>
          <div className="space-y-3 max-h-[236px] overflow-y-auto pr-1.5">
            {projects.length > 0 ? (
              projects.map((p) => {
                const cnt = stats.distributions.project[p.id] ?? 0;
                const pct = total ? Math.round((cnt / total) * 100) : 0;
                return (
                  <button
                    key={p.id}
                    onClick={() => drill({ projectId: p.id }, `已下钻至项目「${p.name}」（${cnt} 条）`)}
                    className="w-full text-left group"
                  >
                    <div className="flex items-center justify-between text-xs mb-1">
                      <span className="font-medium text-slate-700 group-hover:text-indigo-700 flex items-center gap-1.5">
                        <span className={`w-2 h-2 rounded-full ${p.color}`} />
                        {p.name}
                      </span>
                      <span className="text-slate-500 font-mono">
                        {cnt} <span className="text-slate-400">({pct}%)</span>
                      </span>
                    </div>
                    <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
                      <div className={`h-full ${p.color} rounded-full transition-all duration-300`} style={{ width: `${pct}%` }} />
                    </div>
                  </button>
                );
              })
            ) : (
              <p className="text-xs text-slate-400">当前账号暂未关联任何项目</p>
            )}
          </div>
        </div>
      </div>

      {/* 三维交叉分布（状态 / 类型 / 优先级） */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        <div className="soft-card p-5 rounded-2xl">
          <h3 className="text-sm font-bold text-slate-800 mb-4 flex items-center justify-between">
            <span>按状态分布</span>
            <span className="text-[11px] font-normal text-slate-400">点击下钻</span>
          </h3>
          <div className="space-y-3 max-h-[236px] overflow-y-auto pr-1.5">
            {statusEntries.length === 0 ? (
              <div className="py-8 text-center text-xs text-slate-400">暂无状态分布数据</div>
            ) : (
              statusEntries.map(({ key: k, cnt, isMixed }) => {
                const st = getStatusMeta(k, projects, projectId !== 'ALL' ? projectId : null, workflowTemplates, false, undefined, statusEnums);
                const pct = total ? Math.round((cnt / total) * 100) : 0;
                return (
                  <button
                    key={k}
                    onClick={() => drill({ status: k }, `已下钻至状态「${st.label}」（${cnt} 条）`)}
                    className="w-full text-left group"
                  >
                    <div className="flex items-center justify-between text-xs mb-1">
                      <span className="font-medium text-slate-700 group-hover:text-indigo-700 inline-flex items-center gap-1.5">
                        <span>{st.label}</span>
                        {isMixed && (
                          <span className="text-[10px] px-1.5 py-0.2 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200/70 font-normal">
                            历史状态
                          </span>
                        )}
                      </span>
                      <span className="text-slate-500 font-mono">
                        {cnt} <span className="text-slate-400">({pct}%)</span>
                      </span>
                    </div>
                    <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
                      <div className={`h-full ${st.bar} rounded-full transition-all duration-300`} style={{ width: `${pct}%` }} />
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>

        <div className="soft-card p-5 rounded-2xl">
          <h3 className="text-sm font-bold text-slate-800 mb-4 flex items-center justify-between">
            <span>按工单类型</span>
            <span className="text-[11px] font-normal text-slate-400">点击下钻</span>
          </h3>
          <div className="space-y-3 max-h-[236px] overflow-y-auto pr-1.5">
            {allTypeKeys.map((k) => {
              const cnt = stats.distributions.type[k] ?? 0;
              const pct = total ? Math.round((cnt / total) * 100) : 0;
              const m = getTypeMeta(k, workflowTemplates);
              return (
                <button
                  key={k}
                  onClick={() => drill({ type: k }, `已下钻至类型「${m.full}」（${cnt} 条）`)}
                  className="w-full text-left group"
                >
                  <div className="flex items-center justify-between text-xs mb-1">
                    <span className="font-medium text-slate-700 group-hover:text-indigo-700">{m.full}</span>
                    <span className="text-slate-500 font-mono">
                      {cnt} <span className="text-slate-400">({pct}%)</span>
                    </span>
                  </div>
                  <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
                    <div className={`h-full ${m.bar} rounded-full transition-all duration-300`} style={{ width: `${pct}%` }} />
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        <div className="soft-card p-5 rounded-2xl">
          <h3 className="text-sm font-bold text-slate-800 mb-4 flex items-center justify-between">
            <span>按优先级分布</span>
            <span className="text-[11px] font-normal text-slate-400">点击下钻</span>
          </h3>
          <div className="space-y-3 max-h-[236px] overflow-y-auto pr-1.5">
            {(() => {
              const priorityEntries = (['P0', 'P1', 'P2', 'P3'] as const)
                .map((k) => ({ key: k, cnt: stats.distributions.priority[k] ?? 0 }))
                .filter((x) => x.cnt > 0);
              if (priorityEntries.length === 0) {
                return <div className="py-8 text-center text-xs text-slate-400">暂无优先级分布数据</div>;
              }
              return priorityEntries.map(({ key: k, cnt }) => {
                const pct = total ? Math.round((cnt / total) * 100) : 0;
                const m = PRIORITY_META[k];
                return (
                  <button
                    key={k}
                    onClick={() => drill({ priority: k }, `已下钻至优先级「${m.full}」（${cnt} 条）`)}
                    className="w-full text-left group"
                  >
                    <div className="flex items-center justify-between text-xs mb-1">
                      <span className="font-medium text-slate-700 group-hover:text-indigo-700">{m.full}</span>
                      <span className="text-slate-500 font-mono">
                        {cnt} <span className="text-slate-400">({pct}%)</span>
                      </span>
                    </div>
                    <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
                      <div className={`h-full ${m.bar} rounded-full transition-all duration-300`} style={{ width: `${pct}%` }} />
                    </div>
                  </button>
                );
              });
            })()}
          </div>
        </div>

      </div>

      {/* 按标签分布（6 列卡片网格，与原型完全一致） */}
      <div className="soft-card p-5 rounded-2xl">
        <h3 className="text-sm font-bold text-slate-800 mb-3 flex items-center justify-between">
          <span>按标签分布</span>
          <span className="text-xs font-normal text-slate-400">统计经办人所属标签的工单负载，点击胶囊下钻</span>
        </h3>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 max-h-[168px] overflow-y-auto pr-1.5">
          {tagCards.length > 0 ? (
            tagCards.map(({ tag, total: tTotal, open }) => (
              <button
                key={tag.id}
                onClick={() => drill({ tagId: tag.id }, `已下钻至标签「${tag.name}」相关工单（${tTotal} 条）`)}
                className="p-3 rounded-xl border border-slate-200/80 bg-white hover:border-indigo-300 hover:bg-indigo-50/30 transition-all text-left"
              >
                <div className="flex items-center justify-between gap-1">
                  <span className={`px-2 py-0.5 rounded-full text-[11px] font-semibold border ${TAG_STYLES[tag.color % TAG_STYLES.length]}`}>
                    {tag.name}
                  </span>
                  <span className="text-sm font-bold text-slate-800 font-mono">{tTotal}</span>
                </div>
                <div className="mt-2 text-[11px] text-slate-400">
                  未关闭 <b className="text-slate-600">{open}</b> 条
                </div>
              </button>
            ))
          ) : (
            <p className="text-xs text-slate-400 col-span-full">暂无标签数据 · 请在人员管理为成员配置标签</p>
          )}
        </div>
      </div>

      {/* 人员维度统计表 */}
      <div className="soft-card rounded-2xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-slate-900">人员维度工单统计</h3>
            <p className="text-xs text-slate-500 mt-0.5">支持按经办人 / 报告人切换；点击任意成员行直接下钻查看名下工单</p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="inline-flex items-center p-1 rounded-xl bg-slate-100 border border-slate-200/70">
              <button onClick={() => setMemberMode('assignee')} className={memberMode === 'assignee' ? segOn : segOff}>
                按经办人
              </button>
              <button onClick={() => setMemberMode('reporter')} className={memberMode === 'reporter' ? segOn : segOff}>
                按报告人
              </button>
            </div>
            <div className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-50 border border-amber-200/70 text-amber-800 text-xs">
              <span>多人协同按经办人次计入</span>
            </div>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse min-w-[820px]">
            <thead>
              <tr className="bg-slate-50/80 border-b border-slate-200/80 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                <th className="py-3 pl-5 pr-3">团队成员</th>
                <th className="py-3 px-3 text-center">工单总数</th>
                <th className="py-3 px-3 text-center">待处理</th>
                <th className="py-3 px-3 text-center">处理中</th>
                <th className="py-3 px-3 text-center">已完成</th>
                <th className="py-3 px-3 text-center">已逾期</th>
                <th className="py-3 px-3 text-center">平均耗时</th>
                <th className="py-3 pl-3 pr-5 w-48">闭环完成率</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {stats.members.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-10 text-center text-xs text-slate-400">
                    当前筛选范围内暂无关联人员工单数据
                  </td>
                </tr>
              ) : (
                stats.members.map((m) => {
                const emp = employees.find((e) => e.id === m.employeeId);
                return (
                  <tr
                    key={m.employeeId}
                    onClick={() =>
                      memberMode === 'reporter'
                        ? drill({ reporterId: m.employeeId }, `已下钻至 ${m.name} 报告的工单（${m.total} 条）`)
                        : drill({ assigneeId: m.employeeId }, `已下钻至 ${m.name} 名下的工单（${m.total} 条）`)
                    }
                    className="hover:bg-indigo-50/50 cursor-pointer transition-colors group"
                  >
                    <td className="py-3 pl-5 pr-3">
                      <div className="flex items-center gap-2.5">
                        <div className={`w-8 h-8 rounded-full ${m.avatarBg} text-white text-xs font-bold flex items-center justify-center shrink-0`}>
                          {m.name[0]}
                        </div>
                        <div>
                          <div className="font-semibold text-slate-900 group-hover:text-indigo-700 transition-colors">{m.name}</div>
                          <div className="text-[11px] text-slate-400">
                            {emp?.department ? `${emp.department} · ` : ''}
                            {emp?.role || ''}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="py-3 px-3 text-center font-semibold text-slate-800">{m.total}</td>
                    <td className="py-3 px-3 text-center text-slate-600">{m.open}</td>
                    <td className="py-3 px-3 text-center text-blue-600 font-medium">{m.inProgress}</td>
                    <td className="py-3 px-3 text-center text-emerald-600 font-medium">{m.done}</td>
                    <td className="py-3 px-3 text-center">
                      {m.overdue > 0 ? (
                        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold bg-rose-100 text-rose-700">
                          {m.overdue}
                        </span>
                      ) : (
                        <span className="text-slate-300">0</span>
                      )}
                    </td>
                    <td className="py-3 px-3 text-center text-xs font-mono text-slate-600">{formatDurationHours(m.avgHours)}</td>
                    <td className="py-3 pl-3 pr-5">
                      <div className="flex items-center gap-2.5">
                        <div className="flex-1 h-2 bg-slate-100 rounded-full overflow-hidden">
                          <div className="h-full bg-emerald-500 rounded-full transition-all" style={{ width: `${m.completionRate}%` }} />
                        </div>
                        <span className="text-xs font-mono font-medium text-slate-600 w-9 text-right">{Math.round(m.completionRate)}%</span>
                      </div>
                    </td>
                  </tr>
                );
              }))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
