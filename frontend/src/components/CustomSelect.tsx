import React, {useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {createPortal} from 'react-dom';

export interface SelectOption {
  value: string;
  label: string;
  selectedLabel?: string;
  subLabel?: string;
  dotClass?: string;
  badgeClass?: string;
  dividerBefore?: boolean;
  indentLevel?: number;
  treePrefix?: string;
  rightTag?: string;
}

interface Props {
  value: string;
  options: SelectOption[];
  onChange: (val: string) => void;
  placeholder?: string;
  disabled?: boolean;
  /** 'md' 用于表单字段（全宽），'sm' 用于分页条等紧凑场景 */
  size?: 'sm' | 'md';
  searchable?: boolean;
  searchPlaceholder?: string;
  /** 可选自定义容器宽度类（如 w-full 或 w-auto） */
  className?: string;
  /** 下拉面板最小宽度，缺省跟随触发按钮宽度 */
  minPanelWidth?: number;
}

/**
 * 通用 Portal 下拉选择器（适用于表单与紧凑控件）：
 * - 通过 Portal 渲染至 document.body（z-[80]），在抽屉、弹窗、表格底部分页条内均不会被遮挡
 * - 当底部剩余视口空间不足时自动向上弹出（flip）
 */
export const CustomSelect: React.FC<Props> = ({
  value,
  options,
  onChange,
  placeholder = '请选择',
  disabled = false,
  size = 'md',
  searchable = false,
  searchPlaceholder = '搜索选项...',
  className = 'w-full',
  minPanelWidth,
}) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [pos, setPos] = useState<{ top: number; left: number; width: number; placeAbove: boolean } | null>(null);

  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const activeOption = useMemo(
    () => options.find((o) => o.value === value),
    [options, value],
  );

  const updatePosition = useCallback(() => {
    const btn = triggerRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const width = Math.max(rect.width, minPanelWidth || 0);
    const panelHeight = panelRef.current?.offsetHeight || Math.min(260, options.length * 36 + (searchable ? 52 : 16));
    const gap = 5;
    const margin = 10;

    let left = rect.left;
    if (left + width > window.innerWidth - margin) {
      left = Math.max(margin, window.innerWidth - width - margin);
    }
    if (left < margin) left = margin;

    const spaceBelow = window.innerHeight - rect.bottom;
    const spaceAbove = rect.top;
    const placeAbove = spaceBelow < panelHeight + gap + margin && spaceAbove > spaceBelow;
    const top = placeAbove ? Math.max(margin, rect.top - panelHeight - gap) : rect.bottom + gap;

    setPos({ top, left, width, placeAbove });
  }, [minPanelWidth, options.length, searchable]);

  useLayoutEffect(() => {
    if (!open) {
      setPos(null);
      return;
    }
    updatePosition();
    // 面板首次挂载后拿到精确高度再校准一次（防止向上弹出时偏移）
    const raf = window.requestAnimationFrame(updatePosition);
    return () => window.cancelAnimationFrame(raf);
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
        o.label.toLowerCase().includes(kw) ||
        (o.selectedLabel && o.selectedLabel.toLowerCase().includes(kw)) ||
        (o.subLabel && o.subLabel.toLowerCase().includes(kw)) ||
        String(o.value ?? '').toLowerCase().includes(kw),
    );
  }, [options, query]);

  const isSm = size === 'sm';

  return (
    <div className={`relative inline-block ${className}`}>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        onClick={() => !disabled && setOpen((v) => !v)}
        className={`w-full flex items-center justify-between gap-2 border text-xs transition-all select-none ${
          isSm ? 'h-7 px-2.5 rounded-lg' : 'h-8 px-2.5 rounded-xl'
        } ${
          disabled
            ? 'bg-slate-100 border-slate-200 text-slate-400 cursor-not-allowed'
            : open
              ? 'bg-white border-indigo-500 ring-2 ring-indigo-100 text-slate-900 shadow-xs cursor-pointer'
              : 'bg-slate-50/90 hover:bg-white border-slate-200 hover:border-indigo-300 text-slate-700 cursor-pointer'
        }`}
      >
        <span className="flex items-center gap-1.5 min-w-0 flex-1 text-left">
          {activeOption?.dotClass && (
            <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${activeOption.dotClass}`} />
          )}
          <span className={`truncate ${activeOption ? 'font-medium text-slate-800' : 'text-slate-400'}`}>
            {activeOption ? activeOption.selectedLabel || activeOption.label : placeholder}
          </span>
        </span>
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
      </button>

      {open &&
        createPortal(
          <div
            ref={panelRef}
            style={{
              position: 'fixed',
              top: pos ? `${pos.top}px` : '-9999px',
              left: pos ? `${pos.left}px` : '-9999px',
              width: pos ? `${pos.width}px` : undefined,
            }}
            className="z-[80] bg-white rounded-xl shadow-xl shadow-slate-900/12 border border-slate-200/90 overflow-hidden"
          >
            {searchable && (
              <div className="p-2 border-b border-slate-100 bg-slate-50/70">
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
                    className="w-full pl-8 pr-6 py-1 text-xs bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100 placeholder:text-slate-400"
                  />
                  {query && (
                    <button
                      type="button"
                      onClick={() => setQuery('')}
                      className="absolute right-1.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                    >
                      <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth="2.2" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                      </svg>
                    </button>
                  )}
                </div>
              </div>
            )}

            <div className="max-h-60 overflow-y-auto p-1 space-y-0.5">
              {filteredOptions.length === 0 ? (
                <div className="py-5 text-center text-xs text-slate-400">无匹配选项</div>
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
                        style={opt.indentLevel ? { paddingLeft: `${10 + opt.indentLevel * 18}px` } : undefined}
                        className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-left text-xs transition-colors cursor-pointer ${
                          selected
                            ? 'bg-indigo-50/90 text-indigo-700 font-semibold'
                            : 'text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        <span className="flex items-center gap-1.5 min-w-0 flex-1">
                          {opt.treePrefix && (
                            <span className="text-slate-300 font-mono text-[11px] shrink-0">{opt.treePrefix}</span>
                          )}
                          {opt.badgeClass ? (
                            <span className={`px-1.5 py-0.2 rounded-md border text-[11px] font-semibold shrink-0 ${opt.badgeClass}`}>
                              {opt.label}
                            </span>
                          ) : (
                            <>
                              {opt.dotClass && <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${opt.dotClass}`} />}
                              <span className="truncate">{opt.label}</span>
                            </>
                          )}
                          {opt.subLabel && (
                            <span className="text-[10px] text-slate-400 font-normal truncate">{opt.subLabel}</span>
                          )}
                        </span>
                        <span className="flex items-center gap-1.5 shrink-0">
                          {opt.rightTag && (
                            <span className="px-1.5 py-0.5 rounded-md bg-slate-100 text-slate-500 text-[10px] font-medium">
                              {opt.rightTag}
                            </span>
                          )}
                          {selected && (
                            <svg className="w-3.5 h-3.5 text-indigo-600 shrink-0" fill="none" stroke="currentColor" strokeWidth="2.5" viewBox="0 0 24 24">
                              <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                            </svg>
                          )}
                        </span>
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
