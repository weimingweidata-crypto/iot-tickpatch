import React, {useCallback, useEffect, useLayoutEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {api} from '../api/client';
import {Employee} from '../types';

interface EmployeesPageResponse {
  items: Employee[];
  total: number;
  page: number;
  pageSize: number;
  hasMore: boolean;
}

interface Props {
  /** 前缀标签，默认“经办人” */
  prefix?: string;
  value: string;
  onChange: (employeeId: string) => void;
  /** 本地已加载员工列表（用于在未展开弹窗时立即渲染已选人员头像与姓名） */
  employees?: Employee[];
  /** 代表“全部”的值，默认 'ALL' */
  allValue?: string;
  /** 每页条数，默认 8 */
  pageSize?: number;
  align?: 'left' | 'right';
}

/**
 * 人员分页搜索下拉组件：
 * - 通过 Portal 渲染至 document.body，永不被表格/卡片层叠上下文遮挡
 * - 展开后实时请求后端 /api/employees?page=N&pageSize=8&q=... 支持按姓名/登录名/工号/部门搜索
 * - 底部提供标准页码分页（上一页 / 当前页 / 总页数 / 下一页）
 */
export const EmployeeFilterSelect: React.FC<Props> = ({
  prefix = '经办人',
  value,
  onChange,
  employees = [],
  allValue = 'ALL',
  pageSize = 8,
  align = 'left',
}) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [items, setItems] = useState<Employee[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [selectedCache, setSelectedCache] = useState<Employee | null>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const reqSeqRef = useRef(0);

  const isFiltered = value !== allValue;
  const selectedEmp =
    (isFiltered && employees.find((e) => e.id === value)) ||
    (isFiltered && selectedCache?.id === value ? selectedCache : null) ||
    (isFiltered ? items.find((e) => e.id === value) || null : null);

  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  const updatePosition = useCallback(() => {
    const btn = triggerRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const panelWidth = panelRef.current?.offsetWidth || 288;
    const gap = 6;
    const margin = 12;
    let left = align === 'right' ? rect.right - panelWidth : rect.left;
    if (left + panelWidth > window.innerWidth - margin) {
      left = Math.max(margin, window.innerWidth - panelWidth - margin);
    }
    if (left < margin) left = margin;
    const top = rect.bottom + gap;
    setPos({ top, left });
  }, [align]);

  useLayoutEffect(() => {
    if (!open) {
      setPos(null);
      return;
    }
    updatePosition();
  }, [open, updatePosition]);

  const fetchPage = useCallback(
    async (targetPage: number, qVal: string) => {
      const seq = ++reqSeqRef.current;
      setLoading(true);
      try {
        const params = new URLSearchParams({
          include_inactive: 'false',
          page: String(targetPage),
          pageSize: String(pageSize),
        });
        if (qVal.trim()) params.set('q', qVal.trim());
        if (isFiltered && !qVal.trim()) params.set('priorityIds', value);

        const res = await api.get<EmployeesPageResponse>(`/api/employees?${params.toString()}`);
        if (seq !== reqSeqRef.current) return;
        setItems(res.items || []);
        setTotal(res.total ?? (res.items || []).length);
        setPage(targetPage);
      } catch {
        if (seq === reqSeqRef.current) {
          setItems([]);
          setTotal(0);
        }
      } finally {
        if (seq === reqSeqRef.current) setLoading(false);
      }
    },
    [pageSize, isFiltered, value],
  );

  // 打开弹窗时聚焦搜索框，并监听点击外部 / ESC / 滚动定位
  useEffect(() => {
    if (!open) {
      setQuery('');
      setPage(1);
      return;
    }
    window.setTimeout(() => inputRef.current?.focus(), 20);
    const onDocClick = (e: MouseEvent) => {
      const target = e.target as Node;
      if (triggerRef.current?.contains(target) || panelRef.current?.contains(target)) {
        return;
      }
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
      }
    };
    const onScrollOrResize = () => updatePosition();
    document.addEventListener('mousedown', onDocClick);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', onScrollOrResize);
    window.addEventListener('scroll', onScrollOrResize, true);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', onScrollOrResize);
      window.removeEventListener('scroll', onScrollOrResize, true);
    };
  }, [open, updatePosition]);

  // 搜索词变化时防抖请求第 1 页
  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => {
      fetchPage(1, query);
    }, query ? 200 : 0);
    return () => window.clearTimeout(timer);
  }, [open, query, fetchPage]);

  const handleSelect = (emp: Employee | null) => {
    if (emp) {
      setSelectedCache(emp);
      onChange(emp.id);
    } else {
      setSelectedCache(null);
      onChange(allValue);
    }
    setOpen(false);
  };

  return (
    <div className="relative inline-block">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        className={`group inline-flex items-center gap-1.5 h-8 pl-2.5 pr-2 rounded-xl border text-xs transition-all select-none cursor-pointer ${
          open
            ? 'bg-white border-indigo-500 ring-2 ring-indigo-100 text-indigo-700 shadow-xs'
            : isFiltered
              ? 'bg-indigo-50/80 border-indigo-200/90 text-indigo-700 hover:bg-indigo-50 hover:border-indigo-300'
              : 'bg-white border-slate-200/90 text-slate-700 hover:border-indigo-300 hover:bg-slate-50/70 shadow-2xs'
        }`}
      >
        <span className={`font-medium ${isFiltered ? 'text-indigo-500/90' : 'text-slate-400'}`}>
          {prefix}
        </span>
        <span className={isFiltered ? 'text-indigo-300' : 'text-slate-200'}>|</span>
        {isFiltered && selectedEmp && (
          <span
            className={`w-4 h-4 rounded-full ${selectedEmp.avatarBg || 'bg-indigo-600'} text-white text-[9px] font-bold inline-flex items-center justify-center shrink-0`}
          >
            {selectedEmp.name[0]}
          </span>
        )}
        <span className={`font-semibold max-w-[104px] truncate ${isFiltered ? 'text-indigo-700' : 'text-slate-700'}`}>
          {isFiltered ? selectedEmp?.name || value : '全部'}
        </span>

        {isFiltered ? (
          <span
            role="button"
            aria-label={`清除${prefix}筛选`}
            title={`清除${prefix}筛选`}
            onClick={(e) => {
              e.stopPropagation();
              handleSelect(null);
            }}
            className="ml-0.5 w-4 h-4 rounded-full inline-flex items-center justify-center text-indigo-400 hover:text-rose-600 hover:bg-rose-50 transition-colors"
          >
            <svg className="w-3 h-3" fill="none" stroke="currentColor" strokeWidth="2.4" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </span>
        ) : (
          <svg
            className={`w-3.5 h-3.5 text-slate-400 group-hover:text-indigo-500 transition-transform duration-150 shrink-0 ${
              open ? 'rotate-180 text-indigo-500' : ''
            }`}
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            viewBox="0 0 24 24"
          >
            <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
          </svg>
        )}
      </button>

      {open &&
        createPortal(
          <div
            ref={panelRef}
            style={{
              position: 'fixed',
              top: pos ? `${pos.top}px` : '-9999px',
              left: pos ? `${pos.left}px` : '-9999px',
            }}
            className="z-[70] w-72 bg-white rounded-2xl shadow-xl shadow-slate-900/12 border border-slate-200/90 overflow-hidden"
          >
            {/* 顶部搜索栏 */}
            <div className="p-2.5 border-b border-slate-100 bg-slate-50/70">
              <div className="relative">
                <svg
                  className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  viewBox="0 0 24 24"
                >
                  <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
                </svg>
                <input
                  ref={inputRef}
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="搜索姓名、登录名、工号或部门..."
                  className="w-full pl-8 pr-7 py-1.5 text-xs bg-white border border-slate-200 rounded-xl focus:outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100 placeholder:text-slate-400"
                />
                {query && (
                  <button
                    type="button"
                    onClick={() => setQuery('')}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                  >
                    <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth="2.2" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                    </svg>
                  </button>
                )}
              </div>
            </div>

            {/* 快捷“全部”项 */}
            <div className="px-1.5 pt-1.5 pb-1 border-b border-slate-100">
              <button
                type="button"
                onClick={() => handleSelect(null)}
                className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-xl text-xs transition-colors cursor-pointer ${
                  !isFiltered
                    ? 'bg-indigo-50/90 text-indigo-700 font-semibold'
                    : 'text-slate-600 hover:bg-slate-50'
                }`}
              >
                <span className="flex items-center gap-2">
                  <span className="w-5 h-5 rounded-full bg-slate-100 text-slate-500 inline-flex items-center justify-center text-[10px]">
                    全
                  </span>
                  <span>全部{prefix}</span>
                </span>
                {!isFiltered && (
                  <svg className="w-3.5 h-3.5 text-indigo-600 shrink-0" fill="none" stroke="currentColor" strokeWidth="2.5" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                  </svg>
                )}
              </button>
            </div>

            {/* 人员分页列表 */}
            <div className="p-1.5 min-h-[210px] max-h-[272px] overflow-y-auto space-y-0.5">
              {loading ? (
                <div className="py-12 flex items-center justify-center gap-2 text-xs text-slate-400">
                  <span className="w-3.5 h-3.5 rounded-full border-2 border-indigo-400 border-t-transparent animate-spin" />
                  <span>正在加载人员...</span>
                </div>
              ) : items.length === 0 ? (
                <div className="py-12 text-center text-xs text-slate-400">
                  {query.trim() ? `未找到匹配「${query.trim()}」的在职人员` : '暂无可选人员'}
                </div>
              ) : (
                items.map((emp) => {
                  const selected = value === emp.id;
                  return (
                    <button
                      key={emp.id}
                      type="button"
                      onClick={() => handleSelect(emp)}
                      className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl text-left transition-colors cursor-pointer ${
                        selected
                          ? 'bg-indigo-50/90 text-indigo-700'
                          : 'text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      <div className="flex items-center gap-2 min-w-0 flex-1">
                        <span
                          className={`w-6 h-6 rounded-full ${emp.avatarBg || 'bg-indigo-600'} text-white text-[10px] font-bold flex items-center justify-center shrink-0`}
                        >
                          {emp.name[0]}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span className={`text-xs truncate ${selected ? 'font-semibold text-indigo-700' : 'font-medium text-slate-800'}`}>
                              {emp.name}
                            </span>
                            {emp.username && (
                              <span className="text-[10px] font-mono text-slate-400 truncate">{emp.username}</span>
                            )}
                          </div>
                          <div className="text-[10px] text-slate-400 truncate">
                            {emp.department || '未分配部门'}
                            {emp.role ? ` · ${emp.role}` : ''}
                          </div>
                        </div>
                      </div>
                      {selected && (
                        <svg className="w-3.5 h-3.5 text-indigo-600 shrink-0" fill="none" stroke="currentColor" strokeWidth="2.5" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                        </svg>
                      )}
                    </button>
                  );
                })
              )}
            </div>

            {/* 底部分页条 */}
            <div className="px-2.5 py-2 border-t border-slate-100 bg-slate-50/70 flex items-center justify-between text-[11px] text-slate-500">
              <span>
                共 <b className="text-slate-700 font-semibold">{total}</b> 人
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={loading || page <= 1}
                  onClick={() => fetchPage(page - 1, query)}
                  className="px-2 py-0.5 rounded-lg border border-slate-200 bg-white text-slate-600 hover:border-indigo-300 hover:text-indigo-600 disabled:opacity-40 disabled:hover:border-slate-200 disabled:hover:text-slate-600 transition-colors cursor-pointer disabled:cursor-not-allowed"
                >
                  上一页
                </button>
                <span className="font-mono text-[11px] text-slate-600 min-w-[38px] text-center">
                  {page}/{totalPages}
                </span>
                <button
                  type="button"
                  disabled={loading || page >= totalPages}
                  onClick={() => fetchPage(page + 1, query)}
                  className="px-2 py-0.5 rounded-lg border border-slate-200 bg-white text-slate-600 hover:border-indigo-300 hover:text-indigo-600 disabled:opacity-40 disabled:hover:border-slate-200 disabled:hover:text-slate-600 transition-colors cursor-pointer disabled:cursor-not-allowed"
                >
                  下一页
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
};
