import React, {useMemo, useState} from 'react';
import {Employee} from '../types';

export interface OrgTreeNode {
  id: string;
  parentId: string | null;
  name: string;
  fullPath: string;
  depth: number;
  count: number;
  children: OrgTreeNode[];
}

function buildFallbackTreeFromEmployees(employees: Employee[]): OrgTreeNode[] {
  const pathCount = new Map<string, number>();
  const allPaths = new Set<string>();
  for (const e of employees) {
    if (e.status !== 'active') continue;
    const raw = (e.department || '未分配部门').trim();
    const parts = raw.split('/').map((s) => s.trim()).filter(Boolean);
    let cur = '';
    for (const part of parts) {
      cur = cur ? `${cur}/${part}` : part;
      allPaths.add(cur);
      pathCount.set(cur, (pathCount.get(cur) || 0) + 1);
    }
  }
  const nodeMap = new Map<string, OrgTreeNode>();
  const sortedPaths = Array.from(allPaths).sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b));
  const roots: OrgTreeNode[] = [];
  for (const fullPath of sortedPaths) {
    const parts = fullPath.split('/');
    const name = parts[parts.length - 1];
    const parentPath = parts.length > 1 ? parts.slice(0, -1).join('/') : null;
    const node: OrgTreeNode = {
      id: `dept_${fullPath}`,
      parentId: parentPath ? `dept_${parentPath}` : null,
      name,
      fullPath,
      depth: parts.length - 1,
      count: pathCount.get(fullPath) || 0,
      children: [],
    };
    nodeMap.set(fullPath, node);
    if (parentPath && nodeMap.has(parentPath)) {
      nodeMap.get(parentPath)!.children.push(node);
    } else {
      roots.push(node);
    }
  }
  return roots;
}

interface Props {
  employees: Employee[];
  selectedIds: string[];
  onSelectEmployees: (empIds: string[]) => void;
  onDeselectEmployees?: (empIds: string[]) => void;
  maxHeightClass?: string;
}

export const OrgPeopleTreePanel: React.FC<Props> = ({
  employees,
  selectedIds,
  onSelectEmployees,
  onDeselectEmployees,
  maxHeightClass = 'max-h-52',
}) => {
  const [kw, setKw] = useState('');
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});

  const activeEmps = useMemo(() => employees.filter((e) => e.status === 'active'), [employees]);
  const selectedSet = useMemo(() => new Set(selectedIds.map(String)), [selectedIds]);

  // 暂不调用 /api/org/tree 接口，直接基于已加载的员工部门字段在前端构建组织树
  const effectiveTree = useMemo(() => buildFallbackTreeFromEmployees(activeEmps), [activeEmps]);

  // 某个部门路径下的全部在职人员（包含所有下级子部门）
  const getDeptAllEmps = (fullPath: string): Employee[] => {
    const prefix = `${fullPath}/`;
    return activeEmps.filter((e) => {
      const d = (e.department || '').trim();
      return d === fullPath || d.startsWith(prefix);
    });
  };

  // 直属该部门的在职人员
  const getDeptDirectEmps = (fullPath: string): Employee[] => {
    return activeEmps.filter((e) => (e.department || '').trim() === fullPath);
  };

  const query = kw.trim().toLowerCase();

  const matchesEmp = (e: Employee): boolean => {
    if (!query) return true;
    return (
      e.name.toLowerCase().includes(query) ||
      (e.username || e.loginName || '').toLowerCase().includes(query) ||
      (e.employeeNo || '').toLowerCase().includes(query) ||
      (e.department || '').toLowerCase().includes(query) ||
      (e.role || '').toLowerCase().includes(query)
    );
  };

  const nodeHasMatch = (node: OrgTreeNode): boolean => {
    if (!query) return true;
    if (node.name.toLowerCase().includes(query) || node.fullPath.toLowerCase().includes(query)) return true;
    if (getDeptDirectEmps(node.fullPath).some(matchesEmp)) return true;
    return node.children.some(nodeHasMatch);
  };

  const handleToggleDept = (fullPath: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const deptEmps = getDeptAllEmps(fullPath);
    if (deptEmps.length === 0) return;
    const allIds = deptEmps.map((emp) => String(emp.id));
    const unselectedIds = allIds.filter((id) => !selectedSet.has(id));
    if (unselectedIds.length > 0) {
      onSelectEmployees(unselectedIds);
    } else if (onDeselectEmployees) {
      onDeselectEmployees(allIds);
    }
  };

  const handleToggleSingle = (empId: string) => {
    const sid = String(empId);
    if (selectedSet.has(sid)) {
      onDeselectEmployees?.([sid]);
    } else {
      onSelectEmployees([sid]);
    }
  };

  const renderNode = (node: OrgTreeNode): React.ReactNode => {
    if (!nodeHasMatch(node)) return null;
    const deptAll = getDeptAllEmps(node.fullPath);
    const directEmps = getDeptDirectEmps(node.fullPath).filter(
      (e) => !query || matchesEmp(e) || node.name.toLowerCase().includes(query) || node.fullPath.toLowerCase().includes(query),
    );
    const visibleChildren = node.children.filter(nodeHasMatch);
    const hasSub = visibleChildren.length > 0 || directEmps.length > 0;
    const isExpanded = query ? true : !collapsed[node.id];

    const selectedInDept = deptAll.filter((e) => selectedSet.has(String(e.id))).length;
    const allSelected = deptAll.length > 0 && selectedInDept === deptAll.length;
    const partialSelected = selectedInDept > 0 && !allSelected;

    return (
      <div key={node.id}>
        <div
          onClick={() => {
            if (hasSub) setCollapsed((prev) => ({ ...prev, [node.id]: !prev[node.id] }));
          }}
          style={{ paddingLeft: `${6 + node.depth * 14}px` }}
          className="flex items-center justify-between gap-2 pr-2 py-1.5 rounded-lg hover:bg-indigo-50/50 cursor-pointer transition-colors"
        >
          <div className="flex items-center gap-1.5 min-w-0 flex-1">
            {hasSub ? (
              <svg
                className={`w-3.5 h-3.5 text-slate-400 shrink-0 transition-transform ${isExpanded ? 'rotate-90' : ''}`}
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                viewBox="0 0 24 24"
              >
                <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
              </svg>
            ) : (
              <span className="w-3.5 shrink-0" />
            )}
            <svg className="w-3.5 h-3.5 text-indigo-500 shrink-0" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" d="M3 7a2 2 0 012-2h4l2 2h6a2 2 0 012 2v6a2 2 0 01-2 2H5a2 2 0 01-2-2V7z" />
            </svg>
            <span className="text-xs font-semibold text-slate-800 truncate">{node.name}</span>
            <span className="text-[10px] text-slate-400 shrink-0">
              ({deptAll.length}人{selectedInDept > 0 ? ` · 已选${selectedInDept}` : ''})
            </span>
          </div>

          {deptAll.length > 0 && (
            <button
              type="button"
              onClick={(e) => handleToggleDept(node.fullPath, e)}
              className={`px-2 py-0.5 rounded-md text-[10px] font-semibold border shrink-0 transition-colors ${
                allSelected
                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-rose-50 hover:text-rose-600 hover:border-rose-200'
                  : partialSelected
                    ? 'bg-indigo-50 text-indigo-700 border-indigo-200 hover:bg-indigo-600 hover:text-white'
                    : 'bg-white text-indigo-600 border-indigo-200 hover:bg-indigo-600 hover:text-white'
              }`}
              title={allSelected ? '取消全选该部门人员' : '将该部门及子部门下全部人员添加进来'}
            >
              {allSelected ? (onDeselectEmployees ? '已全选' : '✓ 已全选') : `+ 全选部门`}
            </button>
          )}
        </div>

        {isExpanded && (
          <div>
            {directEmps.length > 0 && (
              <div
                style={{ paddingLeft: `${24 + node.depth * 14}px` }}
                className="flex flex-wrap gap-1.5 py-1 pr-2"
              >
                {directEmps.map((emp) => {
                  const sel = selectedSet.has(String(emp.id));
                  return (
                    <button
                      key={emp.id}
                      type="button"
                      onClick={() => handleToggleSingle(String(emp.id))}
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-lg border text-[11px] transition-colors ${
                        sel
                          ? 'border-indigo-500 bg-indigo-50 text-indigo-700 font-semibold'
                          : 'border-slate-200 bg-white text-slate-700 hover:border-indigo-400 hover:text-indigo-700'
                      }`}
                    >
                      <span className={`w-4 h-4 rounded-full ${emp.avatarBg} text-white text-[9px] font-bold flex items-center justify-center`}>
                        {emp.name[0]}
                      </span>
                      <span>{sel ? `✓ ${emp.name}` : `+ ${emp.name}`}</span>
                    </button>
                  );
                })}
              </div>
            )}
            {visibleChildren.map((child) => renderNode(child))}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-2">
      <input
        type="text"
        value={kw}
        onChange={(e) => setKw(e.target.value)}
        placeholder="搜索部门名称或成员姓名，点击「+ 全选部门」可一键添加部门全员..."
        className="w-full px-2.5 py-1 text-xs bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-indigo-400"
      />
      <div className={`${maxHeightClass} overflow-y-auto bg-white rounded-lg border border-slate-200/80 p-1.5 space-y-0.5`}>
        {effectiveTree.length > 0 ? (
          effectiveTree.map((root) => renderNode(root))
        ) : (
          <div className="py-4 text-center text-[11px] text-slate-400">暂无组织架构数据</div>
        )}
      </div>
    </div>
  );
};
