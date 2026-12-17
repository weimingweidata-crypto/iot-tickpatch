import React, {useEffect, useMemo, useRef, useState} from 'react';
import {Project} from '../types';

export interface ProjectTreeNode {
  project: Project;
  depth: number;
  children: ProjectTreeNode[];
}

/** 将扁平项目列表构建为多级父子组织树 */
export function buildProjectTree(projects: Project[]): ProjectTreeNode[] {
  const byId = new Map<string, Project>();
  projects.forEach((p) => byId.set(p.id, p));

  const childrenMap = new Map<string | null, Project[]>();
  projects.forEach((p) => {
    const pid = p.parentId && byId.has(p.parentId) && p.parentId !== p.id ? p.parentId : null;
    const list = childrenMap.get(pid) || [];
    list.push(p);
    childrenMap.set(pid, list);
  });

  const visited = new Set<string>();
  const build = (parentId: string | null, depth: number): ProjectTreeNode[] => {
    const list = childrenMap.get(parentId) || [];
    const out: ProjectTreeNode[] = [];
    for (const p of list) {
      if (visited.has(p.id)) continue;
      visited.add(p.id);
      out.push({
        project: p,
        depth,
        children: build(p.id, depth + 1),
      });
    }
    return out;
  };

  const roots = build(null, 0);
  // 兜底处理异常环状节点
  for (const p of projects) {
    if (!visited.has(p.id)) {
      visited.add(p.id);
      roots.push({ project: p, depth: 0, children: [] });
    }
  }
  return roots;
}

/** 获取某个项目及其全部子孙项目 ID（编辑上级项目时防止成环） */
export function getDescendantProjectIds(projects: Project[], rootId: string): Set<string> {
  const result = new Set<string>([String(rootId)]);
  let added = true;
  while (added) {
    added = false;
    for (const p of projects) {
      const pid = p.parentId != null ? String(p.parentId) : null;
      const sid = String(p.id);
      if (pid && result.has(pid) && !result.has(sid)) {
        result.add(sid);
        added = true;
      }
    }
  }
  return result;
}

/** 返回项目的层级路径文本，如「车联网 App / 蓝牙模块」 */
export function getProjectPathLabel(projects: Project[], projectId: string | null | undefined): string {
  if (!projectId) return '';
  const byId = new Map(projects.map((p) => [String(p.id), p]));
  const names: string[] = [];
  const seen = new Set<string>();
  let cur = byId.get(String(projectId));
  while (cur && !seen.has(String(cur.id))) {
    seen.add(String(cur.id));
    names.unshift(cur.name);
    cur = cur.parentId ? byId.get(String(cur.parentId)) : undefined;
  }
  return names.join(' / ');
}

interface SingleProps {
  mode: 'single';
  projects: Project[];
  value: string | null;
  onChange: (next: string | null) => void;
  excludeIds?: Set<string> | string[];
  placeholder?: string;
  emptyOptionLabel?: string;
  allowEmpty?: boolean;
  disabled?: boolean;
}

interface MultiProps {
  mode: 'multiple';
  projects: Project[];
  value: string[];
  onChange: (next: string[]) => void;
  excludeIds?: Set<string> | string[];
  placeholder?: string;
  disabled?: boolean;
}

type Props = SingleProps | MultiProps;

export const ProjectTreeSelect: React.FC<Props> = (props) => {
  const { projects, mode, disabled = false } = props;
  const [open, setOpen] = useState(false);
  const [kw, setKw] = useState('');
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const rootRef = useRef<HTMLDivElement>(null);

  const excludeSet = useMemo(() => {
    if (!props.excludeIds) return new Set<string>();
    return props.excludeIds instanceof Set ? props.excludeIds : new Set(props.excludeIds);
  }, [props.excludeIds]);

  const tree = useMemo(() => buildProjectTree(projects), [projects]);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [open]);

  const filterTree = (nodes: ProjectTreeNode[], query: string): ProjectTreeNode[] => {
    const q = query.trim().toLowerCase();
    const out: ProjectTreeNode[] = [];
    for (const n of nodes) {
      if (excludeSet.has(n.project.id)) continue;
      const filteredKids = filterTree(n.children, query);
      const rawNum = q.startsWith('#') ? q.slice(1) : q;
      const hitSelf =
        !q ||
        rawNum === String(n.project.id) ||
        n.project.name.toLowerCase().includes(q) ||
        n.project.code.toLowerCase().includes(q) ||
        (n.project.versionTag || '').toLowerCase().includes(q);
      if (hitSelf || filteredKids.length > 0) {
        out.push({ ...n, children: filteredKids });
      }
    }
    return out;
  };

  const visibleTree = useMemo(() => filterTree(tree, kw), [tree, kw, excludeSet]);

  const toggleExpand = (pid: string, e: React.MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
    setCollapsed((prev) => ({ ...prev, [pid]: !prev[pid] }));
  };

  const renderNodes = (nodes: ProjectTreeNode[]): React.ReactNode =>
    nodes.map((node) => {
      const p = node.project;
      const hasKids = node.children.length > 0;
      const isExpanded = kw.trim() ? true : !collapsed[p.id];
      const isSelected = mode === 'single' ? String(props.value ?? '') === String(p.id) : props.value.some((x) => String(x) === String(p.id));
      const isPrimary = mode === 'multiple' && String(props.value[0] ?? '') === String(p.id);

      return (
        <div key={p.id}>
          <div
            onClick={() => {
              if (mode === 'single') {
                props.onChange(p.id);
                setOpen(false);
              } else {
                const cur = props.value;
                const exists = cur.some((x) => String(x) === String(p.id));
                props.onChange(exists ? cur.filter((x) => String(x) !== String(p.id)) : [...cur, p.id]);
              }
            }}
            style={{ paddingLeft: `${10 + node.depth * 18}px` }}
            className={`flex items-center justify-between gap-2 pr-3 py-1.5 text-xs cursor-pointer transition-colors ${
              isSelected ? 'bg-indigo-50/80 text-indigo-700 font-semibold' : 'text-slate-700 hover:bg-slate-50'
            }`}
          >
            <div className="flex items-center gap-1.5 min-w-0 flex-1">
              {hasKids ? (
                <button
                  type="button"
                  onClick={(e) => toggleExpand(p.id, e)}
                  className="w-4 h-4 rounded hover:bg-slate-200/70 text-slate-400 flex items-center justify-center shrink-0"
                  title={isExpanded ? '收起子项目' : '展开子项目'}
                >
                  <svg
                    className={`w-3 h-3 transition-transform ${isExpanded ? 'rotate-90' : ''}`}
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.2"
                    viewBox="0 0 24 24"
                  >
                    <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
                  </svg>
                </button>
              ) : (
                <span className="w-4 h-4 flex items-center justify-center shrink-0 text-slate-300">
                  {node.depth > 0 ? '└' : ''}
                </span>
              )}

              {mode === 'multiple' && (
                <input
                  type="checkbox"
                  checked={isSelected}
                  onChange={() => {}}
                  className="w-3.5 h-3.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 cursor-pointer shrink-0"
                />
              )}

              {hasKids ? (
                <svg className="w-3.5 h-3.5 text-indigo-500 shrink-0" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M3 7a2 2 0 012-2h4l2 2h6a2 2 0 012 2v6a2 2 0 01-2 2H5a2 2 0 01-2-2V7z" />
                </svg>
              ) : (
                <span className={`w-2 h-2 rounded-full ${p.color} shrink-0`} />
              )}

              <span className="truncate">{p.name}</span>
              <span className="font-mono text-[10px] text-slate-400 shrink-0">#{p.id}{p.versionTag ? ` · ${p.versionTag}` : ''}</span>
            </div>

            {isPrimary && mode === 'multiple' && props.value.length > 1 && (
              <span className="px-1.5 py-0.5 rounded bg-indigo-600 text-white text-[9px] shrink-0">主项目</span>
            )}
            {mode === 'single' && isSelected && (
              <span className="text-indigo-600 font-bold text-[11px] shrink-0">✓</span>
            )}
          </div>
          {hasKids && isExpanded && <div>{renderNodes(node.children)}</div>}
        </div>
      );
    });

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
        className={`w-full min-h-[36px] px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-lg hover:border-indigo-400 focus:outline-none focus:border-indigo-500 flex items-center justify-between gap-2 text-left transition-colors ${
          disabled ? 'opacity-70 cursor-not-allowed bg-slate-50' : 'cursor-pointer'
        }`}
      >
        <div className="flex flex-wrap items-center gap-1 flex-1 min-w-0">
          {mode === 'single' ? (
            props.value ? (() => {
              const matched = projects.find((x) => String(x.id) === String(props.value));
              const pathLabel = getProjectPathLabel(projects, props.value) || matched?.name || `#${props.value}`;
              return (
                <span className="inline-flex items-center gap-1.5 text-slate-800 font-medium truncate">
                  <span className={`w-2 h-2 rounded-full ${matched?.color || 'bg-indigo-500'} shrink-0`} />
                  <span className="truncate">{pathLabel}</span>
                  {matched && <span className="font-mono text-[10px] text-slate-400 shrink-0">#{matched.id}</span>}
                </span>
              );
            })() : (
              <span className="text-slate-400 truncate">
                {props.emptyOptionLabel || props.placeholder || '无（作为顶级项目）'}
              </span>
            )
          ) : props.value.length === 0 ? (
            <span className="text-slate-400 truncate">{props.placeholder || '请选择项目'}</span>
          ) : (
            props.value.map((pid, idx) => {
              const p = projects.find((x) => String(x.id) === String(pid));
              if (!p) return null;
              return (
                <span
                  key={String(pid)}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-xs font-medium bg-indigo-50 text-indigo-700 border border-indigo-200/80"
                >
                  <span className={`w-1.5 h-1.5 rounded-full ${p.color}`} />
                  <span>{p.name}</span>
                  <span className="font-mono text-[10px] text-indigo-500">#{p.id}</span>
                  {idx === 0 && props.value.length > 1 && (
                    <span className="px-1 rounded bg-indigo-600 text-white text-[9px]">主</span>
                  )}
                </span>
              );
            })
          )}
        </div>
        <svg className={`w-3.5 h-3.5 text-slate-400 shrink-0 transition-transform ${open ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
        </svg>
      </button>

      {open && !disabled && (
        <div className="absolute left-0 right-0 mt-1 z-40 bg-white rounded-xl shadow-xl border border-slate-200 overflow-hidden">
          <div className="p-2 border-b border-slate-100 bg-slate-50/70">
            <input
              type="text"
              value={kw}
              onChange={(e) => setKw(e.target.value)}
              placeholder="搜索项目名称 / 编号 / 版本..."
              className="w-full px-2.5 py-1 text-xs bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-indigo-400"
            />
          </div>
          <div className="max-h-56 overflow-y-auto py-1">
            {mode === 'single' && props.allowEmpty !== false && (
              <div
                onClick={() => {
                  props.onChange(null);
                  setOpen(false);
                }}
                className={`flex items-center justify-between px-3 py-1.5 text-xs cursor-pointer transition-colors ${
                  !props.value ? 'bg-indigo-50/80 text-indigo-700 font-semibold' : 'text-slate-500 hover:bg-slate-50'
                }`}
              >
                <span>{props.emptyOptionLabel || '无（作为顶级项目）'}</span>
                {!props.value && <span className="text-indigo-600 font-bold text-[11px]">✓</span>}
              </div>
            )}
            {visibleTree.length > 0 ? (
              renderNodes(visibleTree)
            ) : (
              <div className="py-4 text-center text-xs text-slate-400">未找到匹配的项目</div>
            )}
          </div>
          {mode === 'multiple' && (
            <div className="border-t border-slate-100 px-3 py-1.5 bg-slate-50/70 flex items-center justify-between">
              <span className="text-[10px] text-slate-400">按组织树展示 · 首选项为主编号前缀</span>
              <button
                type="button"
                onClick={() => props.onChange([])}
                className="text-[10px] font-medium text-slate-500 hover:text-rose-600 transition-colors"
              >
                清空选择
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
