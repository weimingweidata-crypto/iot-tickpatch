import React, {useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {createPortal} from 'react-dom';

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function toYmd(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function parseYmd(s?: string | null): Date | null {
  if (!s) return null;
  const parts = s.slice(0, 10).split('-').map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return null;
  return new Date(parts[0], parts[1] - 1, parts[2]);
}

function addDays(base: Date, days: number): Date {
  return new Date(base.getFullYear(), base.getMonth(), base.getDate() + days);
}

function addMonths(base: Date, months: number): Date {
  return new Date(base.getFullYear(), base.getMonth() + months, base.getDate());
}

const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'];

function buildCalendarGrid(year: number, month: number): { ymd: string; day: number; inMonth: boolean }[] {
  const firstDay = new Date(year, month, 1);
  // 周一=0 ... 周日=6
  const startOffset = (firstDay.getDay() + 6) % 7;
  const gridStart = new Date(year, month, 1 - startOffset);
  const cells: { ymd: string; day: number; inMonth: boolean }[] = [];
  for (let i = 0; i < 42; i++) {
    const cur = new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + i);
    cells.push({
      ymd: toYmd(cur),
      day: cur.getDate(),
      inMonth: cur.getMonth() === month && cur.getFullYear() === year,
    });
  }
  return cells;
}

const CalendarIcon: React.FC<{ className?: string }> = ({ className = 'w-3.5 h-3.5' }) => (
  <svg className={className} fill="none" stroke="currentColor" strokeWidth="1.9" viewBox="0 0 24 24">
    <path
      strokeLinecap="round"
      strokeLinejoin="round"
      d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z"
    />
  </svg>
);

/* =========================================================================
 * 1. DateRangePicker：筛选栏日期区间选择器（左侧快捷预设 + 右侧精致月历）
 * ========================================================================= */
interface DateRangePickerProps {
  startDate: string;
  endDate: string;
  onChange: (start: string, end: string) => void;
  prefix?: string;
  title?: string;
  align?: 'left' | 'right';
}

export const DateRangePicker: React.FC<DateRangePickerProps> = ({
  startDate,
  endDate,
  onChange,
  prefix = '时间',
  title = '按日期范围筛选（最小单位：天）',
  align = 'left',
}) => {
  const today = useMemo(() => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), now.getDate());
  }, []);
  const todayYmd = useMemo(() => toYmd(today), [today]);

  const [open, setOpen] = useState(false);
  const [viewYear, setViewYear] = useState(() => (parseYmd(endDate) || parseYmd(startDate) || today).getFullYear());
  const [viewMonth, setViewMonth] = useState(() => (parseYmd(endDate) || parseYmd(startDate) || today).getMonth());
  // 正在点选起点时的临时态
  const [pickingStart, setPickingStart] = useState<string | null>(null);
  const [hoverYmd, setHoverYmd] = useState<string | null>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const hasValue = Boolean(startDate || endDate);

  const updatePosition = useCallback(() => {
    const btn = triggerRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const panelWidth = panelRef.current?.offsetWidth || 384;
    const panelHeight = panelRef.current?.offsetHeight || 340;
    const gap = 6;
    const margin = 12;

    let left = align === 'right' ? rect.right - panelWidth : rect.left;
    if (left + panelWidth > window.innerWidth - margin) {
      left = Math.max(margin, window.innerWidth - panelWidth - margin);
    }
    if (left < margin) left = margin;

    const spaceBelow = window.innerHeight - rect.bottom;
    const placeAbove = spaceBelow < panelHeight + gap + margin && rect.top > spaceBelow;
    const top = placeAbove ? Math.max(margin, rect.top - panelHeight - gap) : rect.bottom + gap;
    setPos({ top, left });
  }, [align]);

  useLayoutEffect(() => {
    if (!open) {
      setPos(null);
      return;
    }
    const anchor = parseYmd(endDate) || parseYmd(startDate) || today;
    setViewYear(anchor.getFullYear());
    setViewMonth(anchor.getMonth());
    setPickingStart(null);
    setHoverYmd(null);
    updatePosition();
    const raf = window.requestAnimationFrame(updatePosition);
    return () => window.cancelAnimationFrame(raf);
  }, [open, startDate, endDate, today, updatePosition]);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      const target = e.target as Node;
      if (triggerRef.current?.contains(target) || panelRef.current?.contains(target)) return;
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

  const cells = useMemo(() => buildCalendarGrid(viewYear, viewMonth), [viewYear, viewMonth]);

  const shiftMonth = (delta: number) => {
    const next = new Date(viewYear, viewMonth + delta, 1);
    setViewYear(next.getFullYear());
    setViewMonth(next.getMonth());
  };

  const presets = useMemo(
    () => [
      { label: '今天', start: todayYmd, end: todayYmd },
      { label: '近 7 天', start: toYmd(addDays(today, -6)), end: todayYmd },
      { label: '近 30 天', start: toYmd(addDays(today, -29)), end: todayYmd },
      { label: '近 3 个月', start: toYmd(addMonths(today, -3)), end: todayYmd },
      { label: '近半年', start: toYmd(addMonths(today, -6)), end: todayYmd },
      { label: '本月', start: `${today.getFullYear()}-${pad2(today.getMonth() + 1)}-01`, end: todayYmd },
    ],
    [today, todayYmd],
  );

  // 计算高亮预览区间
  const [rangeStart, rangeEnd] = useMemo(() => {
    if (pickingStart) {
      if (hoverYmd) {
        return pickingStart <= hoverYmd ? [pickingStart, hoverYmd] : [hoverYmd, pickingStart];
      }
      return [pickingStart, pickingStart];
    }
    return [startDate || '', endDate || ''];
  }, [pickingStart, hoverYmd, startDate, endDate]);

  const handleDayClick = (ymd: string) => {
    if (!pickingStart) {
      setPickingStart(ymd);
      setHoverYmd(ymd);
    } else {
      const [s, e] = pickingStart <= ymd ? [pickingStart, ymd] : [ymd, pickingStart];
      setPickingStart(null);
      setHoverYmd(null);
      onChange(s, e);
      setOpen(false);
    }
  };

  const displayText = hasValue
    ? `${startDate || '不限'} ~ ${endDate || '不限'}`
    : '全部时间';

  return (
    <div className="relative inline-block">
      <button
        ref={triggerRef}
        type="button"
        title={title}
        onClick={() => setOpen((v) => !v)}
        className={`group inline-flex items-center gap-1.5 h-8 pl-2.5 pr-2 rounded-xl border text-xs transition-all select-none cursor-pointer ${
          open
            ? 'bg-white border-indigo-500 ring-2 ring-indigo-100 text-indigo-700 shadow-xs'
            : hasValue
              ? 'bg-indigo-50/75 border-indigo-200/90 text-indigo-700 hover:bg-indigo-50 hover:border-indigo-300'
              : 'bg-white border-slate-200/90 text-slate-700 hover:border-indigo-300 hover:bg-slate-50/70 shadow-2xs'
        }`}
      >
        <CalendarIcon className={`w-3.5 h-3.5 shrink-0 ${hasValue || open ? 'text-indigo-500' : 'text-slate-400'}`} />
        <span className={`font-medium ${hasValue ? 'text-indigo-500/90' : 'text-slate-400'}`}>{prefix}</span>
        <span className={hasValue ? 'text-indigo-300' : 'text-slate-200'}>|</span>
        <span className={`font-mono text-[11.5px] font-semibold ${hasValue ? 'text-indigo-700' : 'text-slate-500 font-sans font-medium'}`}>
          {displayText}
        </span>

        {hasValue ? (
          <span
            role="button"
            aria-label="清空日期筛选"
            title="清空日期筛选"
            onClick={(e) => {
              e.stopPropagation();
              onChange('', '');
              setOpen(false);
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
            className="z-[80] bg-white rounded-2xl shadow-xl shadow-slate-900/12 border border-slate-200/90 overflow-hidden flex"
          >
            {/* 左侧快捷范围 */}
            <div className="w-24 border-r border-slate-100 bg-slate-50/70 p-2 flex flex-col gap-0.5 shrink-0">
              <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">快捷区间</div>
              {presets.map((p) => {
                const active = !pickingStart && startDate === p.start && endDate === p.end;
                return (
                  <button
                    key={p.label}
                    type="button"
                    onClick={() => {
                      onChange(p.start, p.end);
                      setOpen(false);
                    }}
                    className={`w-full text-left px-2.5 py-1.5 rounded-lg text-xs transition-colors cursor-pointer ${
                      active
                        ? 'bg-indigo-600 text-white font-semibold shadow-2xs'
                        : 'text-slate-600 hover:bg-indigo-50 hover:text-indigo-700 font-medium'
                    }`}
                  >
                    {p.label}
                  </button>
                );
              })}
            </div>

            {/* 右侧月历面板 */}
            <div className="w-[272px] p-3 flex flex-col">
              {/* 年月导航头 */}
              <div className="flex items-center justify-between mb-2.5">
                <div className="flex items-center gap-0.5">
                  <button
                    type="button"
                    onClick={() => setViewYear((y) => y - 1)}
                    title="上一年"
                    className="w-6 h-6 rounded-lg inline-flex items-center justify-center text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 transition-colors cursor-pointer"
                  >
                    «
                  </button>
                  <button
                    type="button"
                    onClick={() => shiftMonth(-1)}
                    title="上一月"
                    className="w-6 h-6 rounded-lg inline-flex items-center justify-center text-slate-500 hover:text-indigo-600 hover:bg-indigo-50 transition-colors cursor-pointer"
                  >
                    ‹
                  </button>
                </div>
                <span className="text-xs font-bold text-slate-800 tracking-wide">
                  {viewYear} 年 {viewMonth + 1} 月
                </span>
                <div className="flex items-center gap-0.5">
                  <button
                    type="button"
                    onClick={() => shiftMonth(1)}
                    title="下一月"
                    className="w-6 h-6 rounded-lg inline-flex items-center justify-center text-slate-500 hover:text-indigo-600 hover:bg-indigo-50 transition-colors cursor-pointer"
                  >
                    ›
                  </button>
                  <button
                    type="button"
                    onClick={() => setViewYear((y) => y + 1)}
                    title="下一年"
                    className="w-6 h-6 rounded-lg inline-flex items-center justify-center text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 transition-colors cursor-pointer"
                  >
                    »
                  </button>
                </div>
              </div>

              {/* 星期表头 */}
              <div className="grid grid-cols-7 mb-1">
                {WEEKDAYS.map((w) => (
                  <div key={w} className="h-6 flex items-center justify-center text-[11px] font-semibold text-slate-400">
                    {w}
                  </div>
                ))}
              </div>

              {/* 日期格子 */}
              <div className="grid grid-cols-7 gap-y-0.5">
                {cells.map((c) => {
                  const isStart = Boolean(rangeStart && c.ymd === rangeStart);
                  const isEnd = Boolean(rangeEnd && c.ymd === rangeEnd);
                  const isEdge = isStart || isEnd;
                  const inRange = Boolean(rangeStart && rangeEnd && c.ymd > rangeStart && c.ymd < rangeEnd);
                  const isToday = c.ymd === todayYmd;

                  return (
                    <button
                      key={c.ymd}
                      type="button"
                      onClick={() => handleDayClick(c.ymd)}
                      onMouseEnter={() => pickingStart && setHoverYmd(c.ymd)}
                      className={`relative h-8 text-xs font-medium transition-colors flex items-center justify-center cursor-pointer ${
                        isEdge
                          ? 'bg-indigo-600 text-white font-semibold rounded-lg shadow-xs z-10'
                          : inRange
                            ? 'bg-indigo-50 text-indigo-700 font-medium rounded-none'
                            : c.inMonth
                              ? 'text-slate-700 hover:bg-slate-100 rounded-lg'
                              : 'text-slate-300 hover:bg-slate-50 rounded-lg'
                      }`}
                    >
                      <span>{c.day}</span>
                      {isToday && !isEdge && (
                        <span className="absolute bottom-1 w-1 h-1 rounded-full bg-indigo-500" />
                      )}
                    </button>
                  );
                })}
              </div>

              {/* 底部状态提示 + 操作 */}
              <div className="mt-2.5 pt-2 border-t border-slate-100 flex items-center justify-between text-[11px]">
                <span className="text-slate-400">
                  {pickingStart ? (
                    <span className="text-indigo-600 font-medium">请选择结束日期</span>
                  ) : hasValue ? (
                    <span className="font-mono text-slate-500">
                      {startDate || '不限'} ~ {endDate || '不限'}
                    </span>
                  ) : (
                    '点击选择起止日期'
                  )}
                </span>
                <div className="flex items-center gap-2">
                  {hasValue && (
                    <button
                      type="button"
                      onClick={() => {
                        onChange('', '');
                        setPickingStart(null);
                        setOpen(false);
                      }}
                      className="text-slate-400 hover:text-rose-600 font-medium cursor-pointer"
                    >
                      清空
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setViewYear(today.getFullYear());
                      setViewMonth(today.getMonth());
                    }}
                    className="text-indigo-600 hover:text-indigo-800 font-semibold cursor-pointer"
                  >
                    回本月
                  </button>
                </div>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
};

/* =========================================================================
 * 2. DatePicker：单日期选择器（用于表单开始时间 / 截止日期）
 * ========================================================================= */
interface DatePickerProps {
  value: string;
  onChange: (ymd: string) => void;
  placeholder?: string;
  required?: boolean;
  clearable?: boolean;
  disabled?: boolean;
  className?: string;
}

export const DatePicker: React.FC<DatePickerProps> = ({
  value,
  onChange,
  placeholder = '选择日期',
  required = false,
  clearable = true,
  disabled = false,
  className = 'w-full',
}) => {
  const today = useMemo(() => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), now.getDate());
  }, []);
  const todayYmd = useMemo(() => toYmd(today), [today]);

  const [open, setOpen] = useState(false);
  const [viewYear, setViewYear] = useState(() => (parseYmd(value) || today).getFullYear());
  const [viewMonth, setViewMonth] = useState(() => (parseYmd(value) || today).getMonth());
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const updatePosition = useCallback(() => {
    const btn = triggerRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const panelWidth = panelRef.current?.offsetWidth || 272;
    const panelHeight = panelRef.current?.offsetHeight || 310;
    const gap = 5;
    const margin = 10;

    let left = rect.left;
    if (left + panelWidth > window.innerWidth - margin) {
      left = Math.max(margin, window.innerWidth - panelWidth - margin);
    }
    if (left < margin) left = margin;

    const spaceBelow = window.innerHeight - rect.bottom;
    const placeAbove = spaceBelow < panelHeight + gap + margin && rect.top > spaceBelow;
    const top = placeAbove ? Math.max(margin, rect.top - panelHeight - gap) : rect.bottom + gap;
    setPos({ top, left });
  }, []);

  useLayoutEffect(() => {
    if (!open) {
      setPos(null);
      return;
    }
    const anchor = parseYmd(value) || today;
    setViewYear(anchor.getFullYear());
    setViewMonth(anchor.getMonth());
    updatePosition();
    const raf = window.requestAnimationFrame(updatePosition);
    return () => window.cancelAnimationFrame(raf);
  }, [open, value, today, updatePosition]);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      const target = e.target as Node;
      if (triggerRef.current?.contains(target) || panelRef.current?.contains(target)) return;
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

  const cells = useMemo(() => buildCalendarGrid(viewYear, viewMonth), [viewYear, viewMonth]);

  const shiftMonth = (delta: number) => {
    const next = new Date(viewYear, viewMonth + delta, 1);
    setViewYear(next.getFullYear());
    setViewMonth(next.getMonth());
  };

  return (
    <div className={`relative inline-block ${className}`}>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        onClick={() => !disabled && setOpen((v) => !v)}
        className={`w-full h-8 px-2.5 flex items-center justify-between gap-1.5 rounded-xl border text-xs transition-all select-none ${
          disabled
            ? 'bg-slate-100 border-slate-200 text-slate-400 cursor-not-allowed'
            : open
              ? 'bg-white border-indigo-500 ring-2 ring-indigo-100 text-slate-900 shadow-xs cursor-pointer'
              : 'bg-slate-50/90 hover:bg-white border-slate-200 hover:border-indigo-300 text-slate-700 cursor-pointer'
        }`}
      >
        <span className="flex items-center gap-1.5 min-w-0">
          <CalendarIcon className={`w-3.5 h-3.5 shrink-0 ${value ? 'text-indigo-500' : 'text-slate-400'}`} />
          <span className={`truncate ${value ? 'font-mono font-medium text-slate-800' : 'text-slate-400'}`}>
            {value || placeholder}
          </span>
        </span>
        {value && clearable && !required && !disabled ? (
          <span
            role="button"
            aria-label="清空日期"
            onClick={(e) => {
              e.stopPropagation();
              onChange('');
            }}
            className="w-4 h-4 rounded-full inline-flex items-center justify-center text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors shrink-0"
          >
            <svg className="w-3 h-3" fill="none" stroke="currentColor" strokeWidth="2.4" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </span>
        ) : (
          <svg
            className={`w-3.5 h-3.5 text-slate-400 shrink-0 transition-transform duration-150 ${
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
            className="z-[80] w-[272px] bg-white rounded-2xl shadow-xl shadow-slate-900/12 border border-slate-200/90 p-3"
          >
            {/* 年月导航 */}
            <div className="flex items-center justify-between mb-2.5">
              <div className="flex items-center gap-0.5">
                <button
                  type="button"
                  onClick={() => setViewYear((y) => y - 1)}
                  title="上一年"
                  className="w-6 h-6 rounded-lg inline-flex items-center justify-center text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 transition-colors cursor-pointer"
                >
                  «
                </button>
                <button
                  type="button"
                  onClick={() => shiftMonth(-1)}
                  title="上一月"
                  className="w-6 h-6 rounded-lg inline-flex items-center justify-center text-slate-500 hover:text-indigo-600 hover:bg-indigo-50 transition-colors cursor-pointer"
                >
                  ‹
                </button>
              </div>
              <span className="text-xs font-bold text-slate-800 tracking-wide">
                {viewYear} 年 {viewMonth + 1} 月
              </span>
              <div className="flex items-center gap-0.5">
                <button
                  type="button"
                  onClick={() => shiftMonth(1)}
                  title="下一月"
                  className="w-6 h-6 rounded-lg inline-flex items-center justify-center text-slate-500 hover:text-indigo-600 hover:bg-indigo-50 transition-colors cursor-pointer"
                >
                  ›
                </button>
                <button
                  type="button"
                  onClick={() => setViewYear((y) => y + 1)}
                  title="下一年"
                  className="w-6 h-6 rounded-lg inline-flex items-center justify-center text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 transition-colors cursor-pointer"
                >
                  »
                </button>
              </div>
            </div>

            {/* 星期头 */}
            <div className="grid grid-cols-7 mb-1">
              {WEEKDAYS.map((w) => (
                <div key={w} className="h-6 flex items-center justify-center text-[11px] font-semibold text-slate-400">
                  {w}
                </div>
              ))}
            </div>

            {/* 日期格子 */}
            <div className="grid grid-cols-7 gap-y-0.5">
              {cells.map((c) => {
                const selected = c.ymd === value;
                const isToday = c.ymd === todayYmd;
                return (
                  <button
                    key={c.ymd}
                    type="button"
                    onClick={() => {
                      onChange(c.ymd);
                      setOpen(false);
                    }}
                    className={`relative h-8 rounded-lg text-xs font-medium transition-colors flex items-center justify-center cursor-pointer ${
                      selected
                        ? 'bg-indigo-600 text-white font-semibold shadow-xs'
                        : isToday
                          ? 'bg-indigo-50 text-indigo-700 font-semibold ring-1 ring-inset ring-indigo-200 hover:bg-indigo-100'
                          : c.inMonth
                            ? 'text-slate-700 hover:bg-slate-100'
                            : 'text-slate-300 hover:bg-slate-50'
                    }`}
                  >
                    {c.day}
                  </button>
                );
              })}
            </div>

            {/* 底部快捷选择 */}
            <div className="mt-2.5 pt-2 border-t border-slate-100 flex items-center justify-between text-[11px]">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    onChange(todayYmd);
                    setOpen(false);
                  }}
                  className="px-2 py-0.5 rounded-md bg-indigo-50 hover:bg-indigo-100 text-indigo-700 font-semibold transition-colors cursor-pointer"
                >
                  今天
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onChange(toYmd(addDays(today, 1)));
                    setOpen(false);
                  }}
                  className="px-2 py-0.5 rounded-md bg-slate-100 hover:bg-slate-200/80 text-slate-600 font-medium transition-colors cursor-pointer"
                >
                  明天
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onChange(toYmd(addDays(today, 3)));
                    setOpen(false);
                  }}
                  className="px-2 py-0.5 rounded-md bg-slate-100 hover:bg-slate-200/80 text-slate-600 font-medium transition-colors cursor-pointer"
                >
                  3天后
                </button>
              </div>
              {value && clearable && !required && (
                <button
                  type="button"
                  onClick={() => {
                    onChange('');
                    setOpen(false);
                  }}
                  className="text-slate-400 hover:text-rose-600 font-medium cursor-pointer"
                >
                  清空
                </button>
              )}
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
};
