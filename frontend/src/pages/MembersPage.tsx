import React, {useEffect, useMemo, useRef, useState} from 'react';
import {api} from '../api/client';
import {DateRangePicker} from '../components/DatePicker';
import {MemberEditModal} from '../components/MemberEditModal';
import {FilterOption, FilterSelect} from '../components/FilterSelect';
import {Pagination} from '../components/Pagination';
import {Employee, Tag} from '../types';
import {TAG_STYLES} from '../utils/constants';

// 静态声明头像底色映射，防止 Tailwind 构建裁剪后端动态下发的色值类
const SAFE_AVATAR_BG: Record<string, string> = {
  'bg-indigo-600': 'bg-indigo-600',
  'bg-blue-600': 'bg-blue-600',
  'bg-emerald-600': 'bg-emerald-600',
  'bg-violet-600': 'bg-violet-600',
  'bg-amber-600': 'bg-amber-600',
  'bg-rose-600': 'bg-rose-600',
  'bg-sky-600': 'bg-sky-600',
  'bg-teal-600': 'bg-teal-600',
};

interface Props {
  employees: Employee[];
  tags: Tag[];
  stale: boolean;
  canEdit: boolean;
  onRefresh: (msg?: string) => void;
}

export const MembersPage: React.FC<Props> = ({ employees, tags, stale, canEdit, onRefresh }) => {
  const [members, setMembers] = useState<Employee[]>(employees.slice(0, 10));
  const [total, setTotal] = useState<number>(employees.length);
  const [isStale, setIsStale] = useState<boolean>(stale);
  const [search, setSearch] = useState('');
  const [tagFilter, setTagFilter] = useState('ALL');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [syncing, setSyncing] = useState(false);
  const [editing, setEditing] = useState<Employee | null>(null);
  const reqSeqRef = useRef(0);

  const fetchMembers = async (targetPage = page, targetSize = pageSize) => {
    const seq = ++reqSeqRef.current;
    const params = new URLSearchParams({
      include_inactive: 'true',
      page: String(targetPage),
      pageSize: String(targetSize),
    });
    if (search.trim()) params.set('q', search.trim());
    if (tagFilter !== 'ALL') params.set('tagId', tagFilter);
    if (startDate) params.set('startDate', startDate);
    if (endDate) params.set('endDate', endDate);
    try {
      const res = await api.get<{ items: Employee[]; total: number; stale: boolean }>(
        `/api/employees?${params.toString()}`,
        { fresh: true }
      );
      if (seq !== reqSeqRef.current) return;
      const items = res.items || [];
      setMembers(items);
      setTotal(typeof res.total === 'number' ? res.total : items.length);
      setIsStale(Boolean(res.stale));
    } catch {
      // 保留已有列表展示
    }
  };

  // 进入「人员管理」、翻页、切换每页条数或筛选条件变化时，按页面分页参数请求后端 /api/employees
  useEffect(() => {
    const timer = window.setTimeout(() => {
      fetchMembers(page, pageSize);
    }, search ? 180 : 0);
    return () => window.clearTimeout(timer);
  }, [page, pageSize, search, tagFilter, startDate, endDate]);

  const handleManualSync = async () => {
    setSyncing(true);
    try {
      const res = await api.post<{ deletedInactive?: number }>('/api/employees/refresh');
      await fetchMembers(page, pageSize);
      const removed = res?.deletedInactive ?? 0;
      onRefresh(removed > 0 ? `员工数据同步成功，已清理 ${removed} 名离职人员` : '员工数据同步成功');
    } catch (err) {
      console.error('Manual sync failed:', err);
      onRefresh('员工数据同步失败，请检查服务连接');
    } finally {
      setSyncing(false);
    }
  };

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
    <div className="space-y-2.5">
      {/* 工具栏 */}
      <div className="soft-card relative z-20 p-2.5 rounded-2xl flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-[200px] max-w-sm">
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
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder="搜索姓名或标签..."
            className="w-full h-8 pl-9 pr-3 text-xs bg-white border border-slate-200/90 rounded-xl focus:outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 transition-all placeholder:text-slate-400 shadow-2xs"
          />
        </div>

        <FilterSelect
          prefix="标签"
          value={tagFilter}
          options={tagOptions}
          onChange={(val) => {
            setTagFilter(val);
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
          title="按加入日期筛选（最小单位：天）"
          onChange={(s, e) => {
            setStartDate(s);
            setEndDate(e);
            setPage(1);
          }}
        />

        <button
          onClick={handleManualSync}
          disabled={syncing}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-indigo-50 text-indigo-700 hover:bg-indigo-100 disabled:opacity-50 text-xs font-semibold rounded-xl border border-indigo-200 transition-all"
        >
          <svg className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
          </svg>
          {syncing ? '同步中...' : '手动同步员工'}
        </button>

        <div className="ml-auto flex items-center gap-2 text-xs text-slate-500 font-medium">
          {isStale && <span className="px-2 py-0.5 rounded-full bg-amber-50 text-amber-700 border border-amber-200 text-[11px]">缓存数据</span>}
          <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-500 text-[11px]">组织架构只读同步</span>
          <span>
            共 <span className="text-slate-900 font-semibold">{total}</span> 名成员
          </span>
        </div>
      </div>

      {/* 成员数据表格：目录只读同步；负责人可编辑职位 / 标签 / MCP */}
      <div className="soft-card rounded-2xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse min-w-[840px]">
            <thead>
              <tr className="bg-slate-50/80 border-b border-slate-200/80 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                <th className="py-3 pl-5 pr-3 w-56">成员</th>
                <th className="py-3 px-3 w-36">所属部门</th>
                <th className="py-3 px-3 w-28">职位</th>
                <th className="py-3 px-3">标签</th>
                <th className="py-3 px-3 w-48">参与项目</th>
                <th className="py-3 pl-3 pr-5 w-36 text-right">名下工单</th>
                <th className="py-3 pl-3 pr-5 w-24 text-right whitespace-nowrap">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {members.map((e) => (
                <tr key={e.id} className={e.status === 'inactive' ? 'bg-rose-50/40' : 'hover:bg-indigo-50/30 transition-colors'}>
                  <td className="py-3 pl-5 pr-3">
                    <div className="flex items-center gap-2.5">
                      <span
                        className={`w-8 h-8 rounded-full ${SAFE_AVATAR_BG[e.avatarBg] || 'bg-indigo-600'} text-white text-xs font-bold flex items-center justify-center shrink-0`}
                      >
                        {e.name[0]}
                      </span>
                      <div className="min-w-0">
                        <div className="font-semibold text-slate-900 flex items-center gap-1.5">
                          <span>{e.name}</span>
                          {e.status === 'inactive' && (
                            <span className="text-[10px] px-1.5 py-0.5 bg-rose-100 text-rose-700 rounded font-medium">已离职</span>
                          )}
                        </div>
                        <div className="text-[11px] text-slate-400 font-mono truncate">
                          {e.loginName} · {e.employeeNo}
                        </div>
                      </div>
                    </div>
                  </td>
                  <td className="py-3 px-3 text-xs text-slate-600">{e.department}</td>
                  <td className="py-3 px-3 text-xs text-slate-700 font-medium">{e.role}</td>
                  <td className="py-3 px-3">
                    <div className="flex flex-wrap gap-1.5">
                      {e.tagIds.map((tid) => {
                        const t = tags.find((x) => x.id === tid);
                        return t ? (
                          <span
                            key={tid}
                            className={`px-2 py-0.5 rounded-md border text-[11px] font-semibold ${TAG_STYLES[t.color % TAG_STYLES.length]}`}
                          >
                            {t.name}
                          </span>
                        ) : null;
                      })}
                      {e.tagIds.length === 0 && <span className="text-xs text-slate-300">-</span>}
                    </div>
                  </td>
                  <td className="py-3 px-3">
                    <div className="flex flex-wrap gap-1">
                      {e.projects.map((p) => (
                        <span
                          key={p.id}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 text-[11px] font-medium"
                        >
                          <span className={`w-1.5 h-1.5 rounded-full ${p.color}`} />
                          {p.name}
                        </span>
                      ))}
                      {e.projects.length === 0 && <span className="text-xs text-slate-300">-</span>}
                    </div>
                  </td>
                  <td className="py-3 pl-3 pr-5 text-right text-xs font-mono text-slate-700">
                    <span className="font-semibold">{e.issueCount}</span>
                    {e.openIssueCount > 0 && (
                      <span className={`ml-1.5 text-[11px] font-sans ${e.status === 'inactive' ? 'text-rose-600 font-semibold' : 'text-slate-400'}`}>
                        ({e.openIssueCount} 未闭环)
                      </span>
                    )}
                  </td>
                  <td className="py-3 pl-3 pr-5 text-right whitespace-nowrap">
                    {canEdit && e.status === 'active' && (
                      <button
                        type="button"
                        onClick={() => setEditing(e)}
                        className="px-2.5 py-1 rounded-lg text-indigo-600 hover:bg-indigo-50 text-xs font-medium transition-colors"
                      >
                        编辑
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {total === 0 ? (
          <div className="py-16 px-4 text-center">
            <div className="w-12 h-12 rounded-full bg-slate-100 text-slate-400 flex items-center justify-center mx-auto mb-3">
              <svg className="w-6 h-6" fill="none" stroke="currentColor" strokeWidth="1.8" viewBox="0 0 24 24">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0z"
                />
              </svg>
            </div>
            <p className="text-sm font-medium text-slate-700">没有找到符合条件的成员</p>
            <p className="text-xs text-slate-400 mt-1">尝试调整搜索或筛选条件</p>
          </div>
        ) : (
          <Pagination
            total={total}
            page={page}
            pageSize={pageSize}
            onPageChange={setPage}
            onPageSizeChange={(size) => {
              setPageSize(size);
              setPage(1);
            }}
          />
        )}
      </div>

      {editing && (
        <MemberEditModal
          employee={editing}
          tags={tags}
          onClose={() => setEditing(null)}
          onSaved={(msg) => {
            setEditing(null);
            fetchMembers(page, pageSize);
            onRefresh(msg);
          }}
        />
      )}
    </div>
  );
};
