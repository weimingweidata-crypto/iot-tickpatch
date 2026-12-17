import React, {useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {Issue, Project} from '../types';

const GLOBAL_STORAGE_KEY = 'tp_custom_version_tags';
const GLOBAL_HIDDEN_KEY = 'tp_hidden_version_tags_v1';
const PROJECT_STORAGE_PREFIX = 'tp_project_version_tags_v1:';
const PROJECT_HIDDEN_PREFIX = 'tp_project_version_hidden_v1:';

function loadStringList(storageKey: string): string[] {
  try {
    const raw = localStorage.getItem(storageKey);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed)
      ? parsed.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
      : [];
  } catch {
    return [];
  }
}

function saveStringList(storageKey: string, list: string[]) {
  try {
    localStorage.setItem(storageKey, JSON.stringify(list.slice(0, 80)));
  } catch {
    // ignore storage quota errors
  }
}

function getStorageKeys(scopeKey?: string) {
  if (scopeKey && String(scopeKey).trim()) {
    const s = String(scopeKey).trim();
    return {
      listKey: `${PROJECT_STORAGE_PREFIX}${s}`,
      hiddenKey: `${PROJECT_HIDDEN_PREFIX}${s}`,
    };
  }
  return {
    listKey: GLOBAL_STORAGE_KEY,
    hiddenKey: GLOBAL_HIDDEN_KEY,
  };
}

/** 记录某项目使用过的版本号（最新置顶，并自动取消该版本的隐藏标记） */
export function rememberProjectVersion(projectId: string | number | null | undefined, version: string) {
  const trimmed = (version || '').trim().slice(0, 64);
  if (!trimmed) return;
  const { listKey, hiddenKey } = getStorageKeys(
    projectId != null && String(projectId).trim() ? String(projectId) : undefined,
  );
  const prev = loadStringList(listKey);
  saveStringList(listKey, [trimmed, ...prev.filter((v) => v !== trimmed)]);
  const hidden = loadStringList(hiddenKey);
  if (hidden.includes(trimmed)) {
    saveStringList(hiddenKey, hidden.filter((v) => v !== trimmed));
  }
}

/** 批量记录某项目下的版本号列表（列表顺序越靠前越新） */
export function rememberProjectVersions(projectId: string | number | null | undefined, versions: string[]) {
  const cleaned = Array.from(new Set(versions.map((v) => (v || '').trim().slice(0, 64)).filter(Boolean)));
  if (!cleaned.length) return;
  const { listKey, hiddenKey } = getStorageKeys(
    projectId != null && String(projectId).trim() ? String(projectId) : undefined,
  );
  const prev = loadStringList(listKey);
  const merged = [...cleaned, ...prev.filter((v) => !cleaned.includes(v))];
  saveStringList(listKey, merged);
  const hidden = loadStringList(hiddenKey);
  const nextHidden = hidden.filter((v) => !cleaned.includes(v));
  if (nextHidden.length !== hidden.length) {
    saveStringList(hiddenKey, nextHidden);
  }
}

/**
 * 按所属项目提取对应版本号列表（按最新优先排序，去重并过滤已删除版本）：
 * 1. 项目当前配置的版本号（project.versionTag）
 * 2. 该项目下本地维护的版本号列表
 * 3. 全局自定义版本号列表（兼容新建项目时添加的版本，保证与项目版本下拉完全一致）
 * 4. 该项目下工单使用过的版本号（按工单 updatedAt / createdAt / id 倒序）
 */
export function getProjectVersions(
  projectId: string | number | null | undefined,
  projects: Project[],
  allIssues: Issue[],
): string[] {
  const hasPid = projectId != null && String(projectId).trim().length > 0 && String(projectId).toUpperCase() !== 'ALL';
  const pidStr = hasPid ? String(projectId).trim() : '';

  const globalHidden = loadStringList(GLOBAL_HIDDEN_KEY);
  const { listKey, hiddenKey } = getStorageKeys(hasPid ? pidStr : undefined);
  const hiddenSet = new Set<string>([...globalHidden, ...(hasPid ? loadStringList(hiddenKey) : [])]);

  const seen = new Set<string>();
  const result: string[] = [];
  const push = (v?: string | null) => {
    const t = (v || '').trim();
    if (!t || seen.has(t) || hiddenSet.has(t)) return;
    seen.add(t);
    result.push(t);
  };

  if (hasPid) {
    const proj = projects.find((p) => String(p.id) === pidStr);
    if (proj?.versionTag) push(proj.versionTag);
    loadStringList(listKey).forEach(push);
    loadStringList(GLOBAL_STORAGE_KEY).forEach(push);

    const projIssues = allIssues
      .filter((i) => String(i.projectId) === pidStr && (i.versionTag || '').trim().length > 0)
      .sort((a, b) => {
        const ta = a.updatedAt || a.createdAt || '';
        const tb = b.updatedAt || b.createdAt || '';
        if (tb !== ta) return tb.localeCompare(ta);
        return b.id - a.id;
      });
    projIssues.forEach((i) => push(i.versionTag));
  } else {
    loadStringList(GLOBAL_STORAGE_KEY).forEach(push);
    projects.forEach((p) => push(p.versionTag));
    allIssues.forEach((i) => push(i.versionTag));
  }

  return result;
}

interface VersionSelectProps {
  value: string;
  onChange: (val: string) => void;
  /** 可选版本号列表（按最新优先排序） */
  options: string[];
  /** 可选作用域（传 projectId 则仅读写该项目的版本；不传则使用全局存储） */
  scopeKey?: string;
  /** 标记最新版本号（用于展示「最新」角标） */
  latestVersion?: string;
  /** 是否允许新增、编辑、删除版本号（项目管理页开启，工单详情/表单关闭） */
  allowManage?: boolean;
  /** 是否显示触发器右侧的一键清空按钮（默认跟随 allowManage） */
  allowClear?: boolean;
  /** 新增版本号时的回调（便于新建项目尚未生成 ID 时暂存版本列表） */
  onAddVersion?: (ver: string) => void;
  /** 'sm' 适配工单表单（h-8 rounded-xl），'md' 适配项目管理表单（h-[38px] rounded-xl） */
  size?: 'sm' | 'md';
  placeholder?: string;
  disabled?: boolean;
}

/**
 * 版本号下拉选择器：
 * - 展示关联项目下的所有版本号，最新版本号带「最新」标识
 * - allowManage=true（项目管理页）：支持底部「+ 新增版本号」以及每个版本的行内编辑与删除
 * - allowManage=false（工单详情/表单）：仅支持从项目已有版本中下拉选择，不提供新增/编辑/删除
 */
export const VersionSelect: React.FC<VersionSelectProps> = ({
  value,
  onChange,
  options,
  scopeKey,
  latestVersion,
  allowManage = false,
  allowClear,
  onAddVersion,
  size = 'md',
  placeholder = '请选择版本号',
  disabled = false,
}) => {
  const { listKey, hiddenKey } = useMemo(() => getStorageKeys(scopeKey), [scopeKey]);
  const canClear = allowClear ?? allowManage;

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [adding, setAdding] = useState(false);
  const [newVersion, setNewVersion] = useState('');
  const [editingTarget, setEditingTarget] = useState<string | null>(null);
  const [editingDraft, setEditingDraft] = useState('');
  const [customVersions, setCustomVersions] = useState<string[]>(() => loadStringList(listKey));
  const [hiddenVersions, setHiddenVersions] = useState<string[]>(() => loadStringList(hiddenKey));
  const [pos, setPos] = useState<{ top: number; left: number; width: number } | null>(null);

  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const addInputRef = useRef<HTMLInputElement>(null);
  const editInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setCustomVersions(loadStringList(listKey));
    setHiddenVersions(loadStringList(hiddenKey));
  }, [listKey, hiddenKey]);

  const hiddenSet = useMemo(() => new Set(hiddenVersions), [hiddenVersions]);

  const allVersions = useMemo(() => {
    const seen = new Set<string>();
    const merged: string[] = [];
    const push = (v: string, ignoreHidden = false) => {
      const t = (v || '').trim();
      if (!t || seen.has(t)) return;
      if (!ignoreHidden && hiddenSet.has(t)) return;
      seen.add(t);
      merged.push(t);
    };
    options.forEach((v) => push(v));
    customVersions.forEach((v) => push(v));
    if (value) push(value, true);
    return merged;
  }, [value, customVersions, options, hiddenSet]);

  const effectiveLatest = (latestVersion && !hiddenSet.has(latestVersion) ? latestVersion : allVersions[0] || '').trim();

  const filteredVersions = useMemo(() => {
    const kw = query.trim().toLowerCase();
    if (!kw) return allVersions;
    return allVersions.filter((v) => v.toLowerCase().includes(kw));
  }, [allVersions, query]);

  const updatePosition = useCallback(() => {
    const btn = triggerRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const width = rect.width;
    const panelHeight = panelRef.current?.offsetHeight || 260;
    const gap = 6;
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

    setPos({ top, left, width });
  }, []);

  useLayoutEffect(() => {
    if (!open) {
      setPos(null);
      return;
    }
    updatePosition();
    const raf = window.requestAnimationFrame(updatePosition);
    return () => window.cancelAnimationFrame(raf);
  }, [open, adding, editingTarget, filteredVersions.length, updatePosition]);

  useEffect(() => {
    if (!open) {
      setQuery('');
      setAdding(false);
      setNewVersion('');
      setEditingTarget(null);
      setEditingDraft('');
      return;
    }
    const onDocClick = (e: MouseEvent) => {
      const target = e.target as Node;
      if (triggerRef.current?.contains(target) || panelRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (editingTarget !== null) {
          setEditingTarget(null);
          setEditingDraft('');
        } else if (adding) {
          setAdding(false);
          setNewVersion('');
        } else {
          setOpen(false);
        }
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
  }, [open, adding, editingTarget, updatePosition]);

  useEffect(() => {
    if (adding) {
      window.setTimeout(() => addInputRef.current?.focus(), 20);
    }
  }, [adding]);

  useEffect(() => {
    if (editingTarget !== null) {
      window.setTimeout(() => {
        editInputRef.current?.focus();
        editInputRef.current?.select();
      }, 20);
    }
  }, [editingTarget]);

  const confirmAddVersion = () => {
    const trimmed = newVersion.trim().slice(0, 64);
    if (!trimmed) return;
    const nextCustom = [trimmed, ...customVersions.filter((v) => v !== trimmed)];
    setCustomVersions(nextCustom);
    saveStringList(listKey, nextCustom);
    if (hiddenSet.has(trimmed)) {
      const nextHidden = hiddenVersions.filter((v) => v !== trimmed);
      setHiddenVersions(nextHidden);
      saveStringList(hiddenKey, nextHidden);
    }
    onAddVersion?.(trimmed);
    onChange(trimmed);
    setNewVersion('');
    setAdding(false);
    setOpen(false);
  };

  const confirmEditVersion = () => {
    if (editingTarget === null) return;
    const oldVer = editingTarget;
    const nextVer = editingDraft.trim().slice(0, 64);
    if (!nextVer) return;
    if (nextVer === oldVer) {
      setEditingTarget(null);
      setEditingDraft('');
      return;
    }

    // 替换本地存储中的旧版本号（若原本来自 options，则加入并隐藏旧值）
    const replacedList = customVersions.includes(oldVer)
      ? customVersions.map((v) => (v === oldVer ? nextVer : v))
      : [nextVer, ...customVersions];
    const deduped = Array.from(new Set(replacedList));
    setCustomVersions(deduped);
    saveStringList(listKey, deduped);

    // 隐藏旧版本号，并确保新版本号未被隐藏
    const nextHidden = Array.from(new Set([...hiddenVersions.filter((v) => v !== nextVer), oldVer]));
    setHiddenVersions(nextHidden);
    saveStringList(hiddenKey, nextHidden);

    onAddVersion?.(nextVer);
    if (value === oldVer) {
      onChange(nextVer);
    }
    setEditingTarget(null);
    setEditingDraft('');
  };

  const handleDeleteVersion = (ver: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const nextCustom = customVersions.filter((v) => v !== ver);
    setCustomVersions(nextCustom);
    saveStringList(listKey, nextCustom);

    const nextHidden = Array.from(new Set([...hiddenVersions, ver]));
    setHiddenVersions(nextHidden);
    saveStringList(hiddenKey, nextHidden);

    if (editingTarget === ver) {
      setEditingTarget(null);
      setEditingDraft('');
    }
    if (value === ver) {
      onChange('');
    }
  };

  const isSm = size === 'sm';

  return (
    <div className="relative w-full">
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        onClick={() => !disabled && setOpen((v) => !v)}
        className={`w-full flex items-center justify-between gap-1.5 border transition-all select-none ${
          isSm ? 'h-8 px-2.5 text-xs rounded-xl' : 'h-[38px] px-3 text-sm rounded-xl'
        } ${
          disabled
            ? 'bg-slate-100 border-slate-200 text-slate-400 cursor-not-allowed'
            : open
              ? 'bg-white border-indigo-500 ring-2 ring-indigo-100 text-slate-900 shadow-xs cursor-pointer'
              : isSm
                ? 'bg-slate-50/90 hover:bg-white border-slate-200 hover:border-indigo-300 text-slate-800 cursor-pointer'
                : 'bg-white border-slate-200 hover:border-indigo-300 text-slate-800 cursor-pointer'
        }`}
      >
        <span className="flex items-center gap-1.5 min-w-0 flex-1 text-left">
          {value ? (
            <>
              <span className="w-1.5 h-1.5 rounded-full bg-indigo-500 shrink-0" />
              <span className={`truncate font-mono font-medium text-slate-800 ${isSm ? 'text-xs' : 'text-[13px]'}`}>
                {value}
              </span>
            </>
          ) : (
            <span className="truncate text-slate-400 text-xs">{placeholder}</span>
          )}
        </span>
        <span className="flex items-center gap-1 shrink-0">
          {value && !disabled && canClear && (
            <span
              role="button"
              tabIndex={-1}
              title="清空版本号"
              onClick={(e) => {
                e.stopPropagation();
                onChange('');
              }}
              className="w-4 h-4 rounded-full hover:bg-slate-200/70 text-slate-400 hover:text-slate-600 inline-flex items-center justify-center transition-colors"
            >
              <svg className="w-3 h-3" fill="none" stroke="currentColor" strokeWidth="2.2" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
              </svg>
            </span>
          )}
          <svg
            className={`w-3.5 h-3.5 text-slate-400 transition-transform duration-150 ${open ? 'rotate-180 text-indigo-500' : ''}`}
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            viewBox="0 0 24 24"
          >
            <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
          </svg>
        </span>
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
            className="z-[80] bg-white rounded-xl shadow-xl shadow-slate-900/12 border border-slate-200/90 ring-1 ring-slate-900/[0.04] overflow-hidden flex flex-col"
          >
            {/* 顶部搜索框（选项较多时展示） */}
            {allVersions.length > 5 && (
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
                    type="text"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="搜索版本号..."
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

            {/* 版本号列表 */}
            <div className="max-h-56 overflow-y-auto p-1.5 space-y-0.5">
              {filteredVersions.length === 0 ? (
                <div className="py-5 px-3 text-center">
                  <p className="text-xs text-slate-400">
                    {query.trim() ? '未找到匹配版本号' : '该项目暂无版本记录'}
                  </p>
                </div>
              ) : (
                filteredVersions.map((ver) => {
                  const selected = ver === value;
                  const isLatest = Boolean(effectiveLatest && ver === effectiveLatest);
                  const isEditingThis = allowManage && editingTarget === ver;

                  if (isEditingThis) {
                    return (
                      <div key={ver} className="flex items-center gap-1 px-1 py-1 rounded-lg bg-indigo-50/70">
                        <input
                          ref={editInputRef}
                          type="text"
                          maxLength={64}
                          value={editingDraft}
                          onChange={(e) => setEditingDraft(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              e.stopPropagation();
                              confirmEditVersion();
                            } else if (e.key === 'Escape') {
                              e.stopPropagation();
                              setEditingTarget(null);
                              setEditingDraft('');
                            }
                          }}
                          className="flex-1 min-w-0 h-7 px-2 text-xs font-mono bg-white border border-indigo-400 rounded-md focus:outline-none focus:ring-2 focus:ring-indigo-100"
                        />
                        <button
                          type="button"
                          title="保存修改"
                          disabled={!editingDraft.trim()}
                          onClick={confirmEditVersion}
                          className="h-7 w-7 rounded-md bg-indigo-600 hover:bg-indigo-700 disabled:opacity-45 text-white inline-flex items-center justify-center shrink-0 transition-colors cursor-pointer"
                        >
                          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth="2.5" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                          </svg>
                        </button>
                        <button
                          type="button"
                          title="取消编辑"
                          onClick={() => {
                            setEditingTarget(null);
                            setEditingDraft('');
                          }}
                          className="h-7 w-7 rounded-md text-slate-400 hover:text-slate-600 hover:bg-slate-200/70 inline-flex items-center justify-center shrink-0 transition-colors cursor-pointer"
                        >
                          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth="2.2" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                          </svg>
                        </button>
                      </div>
                    );
                  }

                  return (
                    <div
                      key={ver}
                      onClick={() => {
                        onChange(ver);
                        setOpen(false);
                      }}
                      className={`group w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-left transition-colors cursor-pointer ${
                        selected
                          ? 'bg-indigo-50 text-indigo-700'
                          : 'text-slate-700 hover:bg-slate-100/80'
                      }`}
                    >
                      <span className="flex items-center gap-2 min-w-0 flex-1">
                        <span
                          className={`w-1.5 h-1.5 rounded-full shrink-0 transition-colors ${
                            selected
                              ? 'bg-indigo-600'
                              : isLatest
                                ? 'bg-emerald-500'
                                : 'bg-slate-300 group-hover:bg-indigo-400'
                          }`}
                        />
                        <span className={`truncate font-mono text-xs ${selected ? 'font-semibold' : 'font-medium'}`}>
                          {ver}
                        </span>
                      </span>
                      <span className="flex items-center gap-1 shrink-0">
                        {isLatest && (
                          <span className="px-1.5 py-0.5 rounded-md bg-emerald-50 text-emerald-600 border border-emerald-200/70 text-[10px] font-sans font-medium leading-none">
                            最新
                          </span>
                        )}
                        {allowManage && (
                          <span className="inline-flex items-center gap-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
                            <button
                              type="button"
                              title="编辑版本号"
                              onClick={(e) => {
                                e.stopPropagation();
                                setAdding(false);
                                setEditingTarget(ver);
                                setEditingDraft(ver);
                              }}
                              className="w-6 h-6 rounded-md text-slate-400 hover:text-indigo-600 hover:bg-indigo-100/70 inline-flex items-center justify-center transition-colors cursor-pointer"
                            >
                              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z" />
                              </svg>
                            </button>
                            <button
                              type="button"
                              title="删除版本号"
                              onClick={(e) => handleDeleteVersion(ver, e)}
                              className="w-6 h-6 rounded-md text-slate-400 hover:text-rose-600 hover:bg-rose-50 inline-flex items-center justify-center transition-colors cursor-pointer"
                            >
                              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                              </svg>
                            </button>
                          </span>
                        )}
                        {selected && (
                          <svg className="w-3.5 h-3.5 text-indigo-600 shrink-0" fill="none" stroke="currentColor" strokeWidth="2.5" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                          </svg>
                        )}
                      </span>
                    </div>
                  );
                })
              )}
            </div>

            {/* 底部固定：新增自定义版本号（仅 allowManage=true 时展示） */}
            {allowManage && (
              <div className="border-t border-slate-100 bg-slate-50/60 p-1.5">
                {adding ? (
                  <div className="flex items-center gap-1.5">
                    <input
                      ref={addInputRef}
                      type="text"
                      maxLength={64}
                      value={newVersion}
                      onChange={(e) => setNewVersion(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          e.stopPropagation();
                          confirmAddVersion();
                        } else if (e.key === 'Escape') {
                          e.stopPropagation();
                          setAdding(false);
                          setNewVersion('');
                        }
                      }}
                      placeholder="输入版本号，如 v2.5.0"
                      className="flex-1 min-w-0 h-8 px-2.5 text-xs font-mono bg-white border border-indigo-400 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-100 placeholder:font-sans placeholder:text-slate-400"
                    />
                    <button
                      type="button"
                      disabled={!newVersion.trim()}
                      onClick={confirmAddVersion}
                      className="h-8 px-2.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-45 text-white text-xs font-semibold shrink-0 transition-colors cursor-pointer"
                    >
                      添加
                    </button>
                    <button
                      type="button"
                      title="取消"
                      onClick={() => {
                        setAdding(false);
                        setNewVersion('');
                      }}
                      className="h-8 w-7 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-200/70 inline-flex items-center justify-center shrink-0 transition-colors cursor-pointer"
                    >
                      <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth="2.2" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                      </svg>
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      setEditingTarget(null);
                      setEditingDraft('');
                      setNewVersion(query.trim());
                      setAdding(true);
                    }}
                    className="w-full h-8 flex items-center justify-center gap-1.5 px-2.5 rounded-lg text-xs font-medium text-indigo-600 bg-indigo-50/70 hover:bg-indigo-100/80 border border-dashed border-indigo-200/90 transition-colors cursor-pointer"
                  >
                    <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth="2.2" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" />
                    </svg>
                    <span>新增版本号</span>
                  </button>
                )}
              </div>
            )}
          </div>,
          document.body,
        )}
    </div>
  );
};
