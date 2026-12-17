import React, {useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {createPortal} from 'react-dom';

export interface FilterOption {
  value: string;
  label: string;
  /** 选中后展示在触发按钮上的精简文案（缺省时取 label） */
  shortLabel?: string;
  /** 可选副标题/说明 */
  subLabel?: string;
  /** 可选小圆点 Tailwind 背景色类，如 bg-emerald-500 */
  dotClass?: string;
  /** 可选胶囊徽章样式类，如 bg-rose-50 text-rose-700 border-rose-200 */
  badgeClass?: string;
  /** 可选右侧来源/类型标签 */
  rightTag?: string;
  rightTagClass?: string;
  /** 可选上方分组分隔线 */
  dividerBefore?: boolean;
}

interface Props {
  /** 前缀标签，如“状态”“优先级” */
  prefix: string;
  value: string;
  options: FilterOption[];
  onChange: (val: string) => void;
  /** 代表“全部/未筛选”的值，默认 'ALL' */
  allValue?: string;
  /** 下拉面板宽度类，默认 'w-56' */
  panelWidthClass?: string;
  /** 是否在下拉内开启搜索框（如标签较多时开启） */
  searchable?: boolean;
  searchPlaceholder?: string;
  /** 右对齐还是左对齐 */
  align?: 'left' | 'right';
  /** 是否禁用（如前置条件未满足） */
  disabled?: boolean;
  /** 禁用时的占位文案 */
  disabledLabel?: string;
  /** 禁用时的悬浮提示 */
  disabledTitle?: string;
}

export const FilterSelect: React.FC<Props> = ({
  prefix,
  value,
  options,
  onChange,
  allValue = 'ALL',
  panelWidthClass = 'w-56',
  searchable = false,
  searchPlaceholder = '搜索选项...',
  align = 'left',
  disabled = false,
  disabledLabel = '请先选择前置项',
  disabledTitle,
}) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const isFiltered = value !== allValue;
  const activeOption = useMemo(
    () => options.find((o) => o.value === value),
    [options, value],
  );

  const updatePosition = useCallback(() => {
    const btn = triggerRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const panelWidth = panelRef.current?.offsetWidth || 224;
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

  useEffect(() => {
    if (!open) {
      setQuery('');
      return;
    }
    if (searchable) {
      window.setTimeout(() => inputRef.current?.focus(), 20);
    }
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
  }, [open, searchable, updatePosition]);

  const filteredOptions = useMemo(() => {
    const kw = query.trim().toLowerCase();
    if (!kw) return options;
    return options.filter(
      (o) =>
        o.value === allValue ||
        o.label.toLowerCase().includes(kw) ||
        (o.subLabel && o.subLabel.toLowerCase().includes(kw)),
    );
  }, [options, query, allValue]);

  const displayLabel = disabled
    ? disabledLabel
    : isFiltered
      ? activeOption?.shortLabel || activeOption?.label || value
      : '全部';

  return (
    <div className="relative inline-block">
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        title={disabled ? disabledTitle || disabledLabel : undefined}
        onClick={() => {
          if (disabled) return;
          setOpen((v) => !v);
        }}
        className={`group inline-flex items-center gap-1.5 h-8 pl-2.5 pr-2 rounded-xl border text-xs transition-all select-none ${
          disabled
            ? 'bg-slate-50/90 border-slate-200/70 text-slate-400 cursor-not-allowed'
            : open
              ? 'bg-white border-indigo-500 ring-2 ring-indigo-100 text-indigo-700 shadow-xs cursor-pointer'
              : isFiltered
                ? 'bg-indigo-50/80 border-indigo-200/90 text-indigo-700 hover:bg-indigo-50 hover:border-indigo-300 cursor-pointer'
                : 'bg-white border-slate-200/90 text-slate-700 hover:border-indigo-300 hover:bg-slate-50/70 shadow-2xs cursor-pointer'
        }`}
      >
        <span className={`font-medium ${disabled ? 'text-slate-400' : isFiltered ? 'text-indigo-500/90' : 'text-slate-400'}`}>
          {prefix}
        </span>
        <span className={disabled ? 'text-slate-200' : isFiltered ? 'text-indigo-300' : 'text-slate-200'}>|</span>
        {!disabled && isFiltered && activeOption?.dotClass && (
          <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${activeOption.dotClass}`} />
        )}
        <span
          className={`max-w-[116px] truncate ${
            disabled ? 'font-normal text-slate-400' : isFiltered ? 'font-semibold text-indigo-700' : 'font-semibold text-slate-700'
          }`}
        >
          {displayLabel}
        </span>

        {!disabled && isFiltered ? (
          <span
            role="button"
            aria-label={`清除${prefix}筛选`}
            title={`清除${prefix}筛选`}
            onClick={(e) => {
              e.stopPropagation();
              onChange(allValue);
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

      {open && !disabled &&
        createPortal(
          <div
            ref={panelRef}
            style={{
              position: 'fixed',
              top: pos ? `${pos.top}px` : '-9999px',
              left: pos ? `${pos.left}px` : '-9999px',
            }}
            className={`z-[70] ${panelWidthClass} bg-white rounded-2xl shadow-xl shadow-slate-900/12 border border-slate-200/90 overflow-hidden`}
          >
            {searchable && (
              <div className="p-2 border-b border-slate-100 bg-slate-50/60">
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
                    placeholder={searchPlaceholder}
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
            )}

            <div className="max-h-64 overflow-y-auto p-1.5 space-y-0.5">
              {filteredOptions.length === 0 ? (
                <div className="py-6 text-center text-xs text-slate-400">没有匹配的选项</div>
              ) : (
                filteredOptions.map((opt) => {
                  const selected = opt.value === value;
                  return (
                    <React.Fragment key={opt.value}>
                      {opt.dividerBefore && <div className="my-1 border-t border-slate-100" />}
                      <button
                        type="button"
                        onClick={() => {
                          onChange(opt.value);
                          setOpen(false);
                        }}
                        className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl text-left text-xs transition-colors cursor-pointer ${
                          selected
                            ? 'bg-indigo-50/90 text-indigo-700 font-semibold'
                            : 'text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        <div className="flex items-center gap-2 min-w-0 flex-1">
                          {opt.badgeClass ? (
                            <span className={`px-2 py-0.5 rounded-md border text-[11px] font-semibold shrink-0 ${opt.badgeClass}`}>
                              {opt.label}
                            </span>
                          ) : (
                            <>
                              {opt.dotClass && (
                                <span className={`w-2 h-2 rounded-full shrink-0 ${opt.dotClass}`} />
                              )}
                              <span className="truncate">{opt.label}</span>
                            </>
                          )}
                          {opt.subLabel && (
                            <span className="text-[10px] text-slate-400 font-normal truncate">{opt.subLabel}</span>
                          )}
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {opt.rightTag && (
                            <span
                              className={`px-1.5 py-0.5 rounded-md border text-[10px] font-medium leading-tight ${
                                opt.rightTagClass || 'bg-slate-50 text-slate-500 border-slate-200'
                              }`}
                            >
                              {opt.rightTag}
                            </span>
                          )}
                          {selected && (
                            <svg className="w-3.5 h-3.5 text-indigo-600 shrink-0" fill="none" stroke="currentColor" strokeWidth="2.5" viewBox="0 0 24 24">
                              <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                            </svg>
                          )}
                        </div>
                      </button>
                    </React.Fragment>
                  );
                })
              )}
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
};
