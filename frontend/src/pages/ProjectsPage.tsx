import React, {useEffect, useMemo, useState} from 'react';
import {api, ApiError, getOperatorId} from '../api/client';
import {ConfirmDialog} from '../components/ConfirmDialog';
import {DateRangePicker} from '../components/DatePicker';
import {OrgPeopleTreePanel} from '../components/OrgPeopleTreePanel';
import {Pagination} from '../components/Pagination';
import {getDescendantProjectIds, getProjectPathLabel, ProjectTreeSelect} from '../components/ProjectTreeSelect';
import {
  getProjectVersions,
  rememberProjectVersion,
  rememberProjectVersions,
  VersionSelect
} from '../components/VersionSelect';
import {useRemoteEmployees} from '../hooks/useRemoteEmployees';
import {Employee, Issue, Project, Tag, WorkflowNode} from '../types';
import {getDefaultHalfYearDateRange, PROJECT_COLORS, TAG_STYLES} from '../utils/constants';

interface Props {
  projects: Project[];
  employees: Employee[];
  tags: Tag[];
  allIssues?: Issue[];
  selectedProjectId?: string;
  onClearProjectFilter?: () => void;
  detailProjectId?: string | null;
  onChangeDetailProjectId?: (projectId: string | null) => void;
  onRefresh: (msg?: string) => void;
  onSwitchToTags?: () => void;
  onViewProjectIssues?: (projectId: string) => void;
  onCreateIssue?: (projectId: string) => void;
}

export const ProjectsPage: React.FC<Props> = ({
  projects,
  employees,
  tags,
  allIssues = [],
  selectedProjectId = 'ALL',
  onClearProjectFilter,
  detailProjectId,
  onChangeDetailProjectId,
  onRefresh,
  onSwitchToTags,
  onViewProjectIssues,
  onCreateIssue,
}) => {
  const currentUserId = getOperatorId();
  const isProjectCreator = (p: Project) => {
    const ownerId = p.creatorId ?? p.interfaceUserId;
    return Boolean(ownerId && currentUserId && String(ownerId) === String(currentUserId));
  };
  const defaultRange = getDefaultHalfYearDateRange();
  const [search, setSearch] = useState('');
  const [startDate, setStartDate] = useState(defaultRange.startDate);
  const [endDate, setEndDate] = useState(defaultRange.endDate);
  const [viewMode, setViewMode] = useState<'card' | 'list'>(() => {
    try {
      return localStorage.getItem('tickpatch_projects_view_mode') === 'card' ? 'card' : 'list';
    } catch {
      return 'list';
    }
  });
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(() => new Set());
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(() => {
    try {
      return localStorage.getItem('tickpatch_projects_view_mode') === 'card' ? 9 : 20;
    } catch {
      return 20;
    }
  });

  const switchViewMode = (mode: 'card' | 'list') => {
    if (mode === viewMode) return;
    setViewMode(mode);
    setPage(1);
    setPageSize(mode === 'list' ? 20 : 9);
    try {
      localStorage.setItem('tickpatch_projects_view_mode', mode);
    } catch {
      // ignore storage errors
    }
  };

  const [editingProj, setEditingProj] = useState<Project | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [localDetailProjId, setLocalDetailProjId] = useState<string | null>(null);
  const activeDetailProjId = detailProjectId !== undefined ? detailProjectId : localDetailProjId;
  const detailProj = activeDetailProjId ? projects.find((p) => String(p.id) === String(activeDetailProjId)) || null : null;
  const setDetailProj = (p: Project | null) => {
    const nextId = p ? String(p.id) : null;
    if (onChangeDetailProjectId) onChangeDetailProjectId(nextId);
    else setLocalDetailProjId(nextId);
  };

  const [parentId, setParentId] = useState<string | null>(null);
  const [versionTag, setVersionTag] = useState('');
  const [draftVersions, setDraftVersions] = useState<string[]>([]);
  const [name, setName] = useState('');
  const [desc, setDesc] = useState('');
  const [color, setColor] = useState('bg-indigo-500');
  const [interfaceUserId, setInterfaceUserId] = useState<string | null>(null);
  const [memberIds, setMemberIds] = useState<string[]>([]);
  const [tagIds, setTagIds] = useState<string[]>([]);
  const [workflow, setWorkflow] = useState<WorkflowNode[]>([]);
  const [memberPickerTab, setMemberPickerTab] = useState<'tree' | 'flat'>('tree');
  const [memberSearch, setMemberSearch] = useState('');
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');
  const [nameDupInfo, setNameDupInfo] = useState<{ exists: boolean; conflictId: number | null; conflictName: string | null } | null>(null);
  const [checkingName, setCheckingName] = useState(false);

  // 删除项目确认弹窗状态
  const [deleteTarget, setDeleteTarget] = useState<Project | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteErr, setDeleteErr] = useState('');

  // 关联项目成员远程分页检索：优先将已关联成员置顶，实时请求后端 /api/employees 接口并支持滚动分页
  const {
    items: remoteMembers,
    total: remoteMemberTotal,
    loading: remoteMembersLoading,
    hasMore: remoteMembersHasMore,
    loadMore: loadMoreMembers,
  } = useRemoteEmployees({
    query: memberSearch,
    priorityIds: memberIds,
    pageSize: 10,
    enabled: drawerOpen,
  });

  useEffect(() => {
    setPage(1);
  }, [search, startDate, endDate, selectedProjectId]);

  // 本地即时查重（可见项目）+ 后端全局防抖查重（覆盖全部项目，含当前用户不可见项目）
  const localDuplicateProj = useMemo(() => {
    const clean = name.trim().toLowerCase();
    if (!clean) return null;
    return (
      projects.find(
        (p) =>
          p.name.trim().toLowerCase() === clean &&
          (!editingProj || String(p.id) !== String(editingProj.id)),
      ) || null
    );
  }, [name, projects, editingProj]);

  useEffect(() => {
    if (!drawerOpen) {
      setNameDupInfo(null);
      setCheckingName(false);
      return;
    }
    const clean = name.trim();
    if (!clean) {
      setNameDupInfo(null);
      setCheckingName(false);
      return;
    }
    if (localDuplicateProj) {
      setNameDupInfo({ exists: true, conflictId: Number(localDuplicateProj.id), conflictName: localDuplicateProj.name });
      setCheckingName(false);
      return;
    }
    let cancelled = false;
    setCheckingName(true);
    const timer = window.setTimeout(async () => {
      try {
        const qs = new URLSearchParams({ name: clean });
        if (editingProj) qs.set('excludeId', String(editingProj.id));
        const res = await api.get<{ exists: boolean; conflictId: number | null; conflictName: string | null }>(
          `/api/projects/check-name?${qs.toString()}`,
          { fresh: true },
        );
        if (!cancelled) setNameDupInfo(res);
      } catch {
        if (!cancelled) setNameDupInfo(null);
      } finally {
        if (!cancelled) setCheckingName(false);
      }
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [drawerOpen, name, editingProj?.id, localDuplicateProj]);

  const isNameDuplicate = Boolean(localDuplicateProj || nameDupInfo?.exists);
  const duplicateConflictId = localDuplicateProj ? localDuplicateProj.id : nameDupInfo?.conflictId;

  const populateFormFromProject = (p: Project) => {
    setEditingProj(p);
    setParentId(p.parentId ? String(p.parentId) : null);
    setVersionTag(p.versionTag || '');
    setDraftVersions([]);
    setName(p.name);
    setDesc(p.description || '');
    setColor(p.color);
    setInterfaceUserId(p.interfaceUserId ? String(p.interfaceUserId) : null);
    setMemberIds((p.memberIds || []).map(String));
    setTagIds((p.tagIds || []).map(String));
    setMemberSearch('');
    setWorkflow(p.workflow || []);
    setErr('');
  };

  // 当通过卡片点击、详情按钮或 URL (/projects/:id) 进入项目详情时，直接以可编辑抽屉打开
  useEffect(() => {
    if (detailProj) {
      populateFormFromProject(detailProj);
      setDrawerOpen(true);
    }
  }, [detailProj?.id]);

  const closeDrawer = () => {
    setDrawerOpen(false);
    setEditingProj(null);
    if (activeDetailProjId) setDetailProj(null);
  };

  const openCreate = (presetParentId: string | null = null) => {
    setEditingProj(null);
    setParentId(presetParentId ? String(presetParentId) : null);
    setVersionTag('');
    setDraftVersions([]);
    setName('');
    setDesc('');
    setColor('bg-indigo-500');
    const creatorId = getOperatorId();
    setInterfaceUserId(creatorId || null);
    setMemberIds(creatorId ? [creatorId] : []);
    setTagIds([]);
    setMemberSearch('');
    setWorkflow([
      { status: 'OPEN', label: '待处理', color: 'slate', category: 'TODO', isBuiltIn: true, enabled: true, userIds: [], primaryId: null },
      { status: 'IN_PROGRESS', label: '处理中', color: 'blue', category: 'IN_PROGRESS', isBuiltIn: true, enabled: true, userIds: [], primaryId: null },
      { status: 'RESOLVED', label: '已解决', color: 'emerald', category: 'DONE', isBuiltIn: true, enabled: true, userIds: [], primaryId: null },
      { status: 'CLOSED', label: '已关闭', color: 'zinc', category: 'DONE', isBuiltIn: true, enabled: true, userIds: [], primaryId: null },
    ]);
    setErr('');
    setDetailProj(null);
    setDrawerOpen(true);
  };

  const openEdit = (p: Project, e?: React.MouseEvent) => {
    e?.stopPropagation();
    populateFormFromProject(p);
    setDetailProj(p);
    setDrawerOpen(true);
  };

  const deleteProject = (p: Project, e: React.MouseEvent) => {
    e.stopPropagation();
    setDeleteErr('');
    setDeleteTarget(p);
  };

  const confirmDeleteProject = async () => {
    if (!deleteTarget) return;
    const p = deleteTarget;
    setDeleting(true);
    setDeleteErr('');
    try {
      await api.del(`/api/projects/${p.id}`);
      if (activeDetailProjId === p.id) setDetailProj(null);
      setDeleteTarget(null);
      onRefresh(`已删除项目「${p.name}」`);
    } catch (e2) {
      setDeleteErr(e2 instanceof ApiError ? e2.message : '该项目下仍有未关闭工单或子项目，暂不可删除');
    } finally {
      setDeleting(false);
    }
  };

  const removeProjectMembers = (idsToRemove: string[]) => {
    if (!idsToRemove.length) return;
    const rm = new Set(idsToRemove.map(String));
    setMemberIds((prev) => prev.filter((x) => !rm.has(String(x))));
    if (interfaceUserId && rm.has(String(interfaceUserId))) setInterfaceUserId(null);
  };

  const clearAllProjectMembers = () => {
    setMemberIds([]);
    setInterfaceUserId(null);
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    const cleanName = name.trim();
    if (!cleanName) {
      setErr('项目名称不能为空');
      return;
    }
    if (isNameDuplicate) {
      setErr(`项目名称「${cleanName}」已存在${duplicateConflictId ? `（#${duplicateConflictId}）` : ''}，请使用其他名称`);
      return;
    }
    setErr('');
    setSaving(true);
    const syncedWorkflow = workflow.map((node) => ({ ...node, userIds: [], primaryId: null }));
    try {
      if (editingProj) {
        await api.patch(`/api/projects/${editingProj.id}`, {
          parentId,
          name: name.trim(),
          versionTag: versionTag.trim(),
          description: desc,
          color,
          interfaceUserId,
          memberIds,
          tagIds,
          workflow: syncedWorkflow,
        });
        if (versionTag.trim()) rememberProjectVersion(editingProj.id, versionTag);
        onRefresh(`已更新项目 ${name}`);
      } else {
        const created = await api.post<Project>('/api/projects', {
          parentId,
          name: name.trim(),
          versionTag: versionTag.trim(),
          description: desc,
          color,
          interfaceUserId,
          memberIds,
          tagIds,
          workflow: syncedWorkflow,
        });
        if (created?.id) {
          rememberProjectVersions(created.id, [versionTag, ...draftVersions]);
        }
        onRefresh(`已创建${parentId ? '子' : ''}项目 ${name}`);
      }
      closeDrawer();
    } catch (e2) {
      setErr(e2 instanceof ApiError ? e2.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  const parentSelectableProjects = useMemo(
    () =>
      projects.filter((p) => {
        if (isProjectCreator(p)) return true;
        if (editingProj?.parentId && String(p.id) === String(editingProj.parentId)) return true;
        return false;
      }),
    [projects, currentUserId, editingProj?.parentId],
  );

  const selectedSidebarProj = useMemo(() => {
    if (!selectedProjectId || selectedProjectId === 'ALL') return null;
    return projects.find((p) => String(p.id) === String(selectedProjectId)) || null;
  }, [projects, selectedProjectId]);

  const list = useMemo(() => {
    const allowedIds =
      selectedProjectId && selectedProjectId !== 'ALL'
        ? getDescendantProjectIds(projects, String(selectedProjectId))
        : null;
    return projects.filter((p) => {
      if (allowedIds && !allowedIds.has(String(p.id))) {
        return false;
      }
      const kw = search.trim().toLowerCase();
      const rawNum = kw.startsWith('#') ? kw.slice(1) : kw;
      if (
        kw &&
        rawNum !== String(p.id) &&
        !p.name.toLowerCase().includes(kw) &&
        !p.code.toLowerCase().includes(kw) &&
        !(p.versionTag || '').toLowerCase().includes(kw) &&
        !(p.description || '').toLowerCase().includes(kw)
      ) {
        return false;
      }
      if (!allowedIds) {
        const d = p.createdAt?.slice(0, 10) || '';
        if (startDate && d < startDate) return false;
        if (endDate && d > endDate) return false;
      }
      return true;
    });
  }, [projects, selectedProjectId, search, startDate, endDate]);

  // 构建项目父子层级树（用于列表树形展开/折叠，以及卡片视图的父子就近排序与展示）
  const { allTreeRows, visibleListRows, expandableParentIds, allChildrenByParent } = useMemo(() => {
    const allChildMap = new Map<string, Project[]>();
    projects.forEach((p) => {
      if (p.parentId) {
        const pid = String(p.parentId);
        if (!allChildMap.has(pid)) allChildMap.set(pid, []);
        allChildMap.get(pid)!.push(p);
      }
    });

    const filteredIds = new Set(list.map((p) => String(p.id)));
    const childrenMap = new Map<string, Project[]>();
    const roots: Project[] = [];

    list.forEach((p) => {
      const pid = p.parentId ? String(p.parentId) : null;
      if (pid && filteredIds.has(pid) && pid !== String(p.id)) {
        if (!childrenMap.has(pid)) childrenMap.set(pid, []);
        childrenMap.get(pid)!.push(p);
      } else {
        roots.push(p);
      }
    });

    type TreeRow = {
      project: Project;
      depth: number;
      inListChildCount: number;
      totalChildCount: number;
      isOrphanChild: boolean;
    };

    const fullRows: TreeRow[] = [];
    const listRows: TreeRow[] = [];
    const visitedFull = new Set<string>();
    const visitedList = new Set<string>();

    const walkFull = (node: Project, depth: number) => {
      const id = String(node.id);
      if (visitedFull.has(id)) return;
      visitedFull.add(id);
      const kids = childrenMap.get(id) || [];
      const totalKids = allChildMap.get(id) || [];
      const isOrphanChild = !!node.parentId && !filteredIds.has(String(node.parentId));
      fullRows.push({
        project: node,
        depth,
        inListChildCount: kids.length,
        totalChildCount: totalKids.length,
        isOrphanChild,
      });
      kids.forEach((child) => walkFull(child, depth + 1));
    };

    const walkVisible = (node: Project, depth: number) => {
      const id = String(node.id);
      if (visitedList.has(id)) return;
      visitedList.add(id);
      const kids = childrenMap.get(id) || [];
      const totalKids = allChildMap.get(id) || [];
      const isOrphanChild = !!node.parentId && !filteredIds.has(String(node.parentId));
      listRows.push({
        project: node,
        depth,
        inListChildCount: kids.length,
        totalChildCount: totalKids.length,
        isOrphanChild,
      });
      if (!collapsedIds.has(id)) {
        kids.forEach((child) => walkVisible(child, depth + 1));
      }
    };

    roots.forEach((r) => walkFull(r, 0));
    list.forEach((p) => { if (!visitedFull.has(String(p.id))) walkFull(p, 0); });

    roots.forEach((r) => walkVisible(r, 0));
    list.forEach((p) => { if (!visitedList.has(String(p.id))) walkVisible(p, 0); });

    const parentIds = Array.from(childrenMap.keys());
    return {
      allTreeRows: fullRows,
      visibleListRows: listRows,
      expandableParentIds: parentIds,
      allChildrenByParent: allChildMap,
    };
  }, [projects, list, collapsedIds]);

  const toggleCollapse = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const allCollapsed = expandableParentIds.length > 0 && expandableParentIds.every((id) => collapsedIds.has(id));
  const toggleAllCollapse = () => {
    if (allCollapsed) setCollapsedIds(new Set());
    else setCollapsedIds(new Set(expandableParentIds));
  };

  const activeRows = viewMode === 'list' ? visibleListRows : allTreeRows;
  const pagedRows = activeRows.slice((page - 1) * pageSize, page * pageSize);

  return (
    <div className="space-y-2.5">
      {/* 工具栏 */}
      <div className="soft-card p-2.5 rounded-2xl flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-[220px] max-w-sm">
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
            onChange={(e) => setSearch(e.target.value)}
            placeholder="搜索项目名称、版本号或描述..."
            className="w-full pl-9 pr-3 py-1.5 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:bg-white focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 transition-all placeholder:text-slate-400"
          />
        </div>
        <DateRangePicker
          prefix="时间"
          startDate={startDate}
          endDate={endDate}
          title="默认展示最近半年创建的项目（最小单位：天）"
          onChange={(s, e) => {
            setStartDate(s);
            setEndDate(e);
          }}
        />
        {selectedSidebarProj && (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-indigo-50 border border-indigo-200/80 text-xs font-medium text-indigo-700">
            <span className={`w-2 h-2 rounded-full ${selectedSidebarProj.color} shrink-0`} />
            <span className="truncate max-w-[180px]">{selectedSidebarProj.name}</span>
            <span className="font-mono text-[10px] text-indigo-500">#{selectedSidebarProj.id}</span>
            {onClearProjectFilter && (
              <button
                type="button"
                onClick={onClearProjectFilter}
                title="查看全部项目"
                className="ml-0.5 text-indigo-400 hover:text-indigo-700 leading-none font-bold"
              >
                ×
              </button>
            )}
          </span>
        )}
        <div className="ml-auto text-xs text-slate-500 font-medium">
          共 <span className="text-slate-900 font-semibold">{list.length}</span> 个项目
        </div>
        {/* 视图切换：列表 / 卡片 */}
        <div
          className="inline-flex items-center p-0.5 rounded-xl bg-slate-100 border border-slate-200/80 shrink-0"
          role="group"
          aria-label="项目视图切换"
        >
          <button
            type="button"
            onClick={() => switchViewMode('list')}
            title="树形列表视图"
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium transition-all ${
              viewMode === 'list'
                ? 'bg-white text-indigo-700 shadow-2xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" d="M4 6h16M4 12h16M4 18h16" />
            </svg>
            列表
          </button>
          <button
            type="button"
            onClick={() => switchViewMode('card')}
            title="卡片视图"
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium transition-all ${
              viewMode === 'card'
                ? 'bg-white text-indigo-700 shadow-2xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" d="M4 6a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2H6a2 2 0 01-2-2V6zM14 6a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2h-2a2 2 0 01-2-2V6zM4 16a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2H6a2 2 0 01-2-2v-2zM14 16a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2h-2a2 2 0 01-2-2v-2z" />
            </svg>
            卡片
          </button>
        </div>
        <button
          onClick={() => openCreate(null)}
          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800 text-white text-sm font-medium rounded-xl shadow-sm transition-colors shrink-0"
        >
          <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="2.2" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" />
          </svg>
          新建项目
        </button>
      </div>

      {/* 项目展示区：卡片视图 / 树形列表视图 */}
      {pagedRows.length > 0 ? (
        <div className="space-y-2.5">
          {viewMode === 'list' ? (
            <div className="soft-card rounded-2xl overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200/80 bg-slate-50/70 text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                      <th className="py-2.5 pl-4 pr-3 min-w-[280px]">
                        <div className="flex items-center gap-2">
                          <span>项目名称（层级树）</span>
                          {expandableParentIds.length > 0 && (
                            <button
                              type="button"
                              onClick={toggleAllCollapse}
                              className="normal-case tracking-normal px-1.5 py-0.5 rounded bg-white border border-slate-200 text-[11px] font-medium text-slate-600 hover:text-indigo-600 hover:border-indigo-300 transition-colors"
                            >
                              {allCollapsed ? '全部展开' : '全部折叠'}
                            </button>
                          )}
                        </div>
                      </th>
                      <th className="py-2.5 px-3 whitespace-nowrap">版本号</th>
                      <th className="py-2.5 px-3 whitespace-nowrap">工单状态</th>
                      <th className="py-2.5 px-3 whitespace-nowrap">成员</th>
                      <th className="py-2.5 px-3 whitespace-nowrap">标签</th>
                      <th className="py-2.5 px-3 whitespace-nowrap">创建时间</th>
                      <th className="py-2.5 pl-3 pr-4 text-right whitespace-nowrap">操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-sm">
                    {pagedRows.map(({ project: p, depth, inListChildCount, totalChildCount, isOrphanChild }) => {
                      const projIssues = allIssues.filter((i) => String(i.projectId) === String(p.id));
                      const openCount = projIssues.filter((i) => !i.isDone).length;
                      const totalCount = Math.max(p.issueCount, projIssues.length);
                      const parentProj = p.parentId ? projects.find((x) => String(x.id) === String(p.parentId)) : null;
                      const isCollapsed = collapsedIds.has(String(p.id));

                      return (
                        <tr
                          key={p.id}
                          onClick={() => openEdit(p)}
                          className={`cursor-pointer transition-colors ${
                            depth > 0 ? 'bg-slate-50/45 hover:bg-indigo-50/35' : 'bg-white hover:bg-slate-50/80'
                          }`}
                        >
                          <td className="py-2.5 pl-4 pr-3">
                            <div className="flex items-center gap-2 min-w-0" style={{ paddingLeft: `${depth * 24}px` }}>
                              {depth > 0 && (
                                <span
                                  aria-hidden="true"
                                  className="w-3 h-3 border-l-2 border-b-2 border-slate-300/80 rounded-bl-sm -mt-2 shrink-0"
                                />
                              )}
                              {inListChildCount > 0 ? (
                                <button
                                  type="button"
                                  onClick={(e) => toggleCollapse(String(p.id), e)}
                                  title={isCollapsed ? '展开子项目' : '折叠子项目'}
                                  className="w-5 h-5 rounded-md flex items-center justify-center text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 transition-colors shrink-0"
                                >
                                  <svg
                                    className={`w-3.5 h-3.5 transition-transform ${isCollapsed ? '-rotate-90' : ''}`}
                                    fill="none"
                                    stroke="currentColor"
                                    strokeWidth="2.2"
                                    viewBox="0 0 24 24"
                                  >
                                    <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
                                  </svg>
                                </button>
                              ) : (
                                <span className="w-5 shrink-0" />
                              )}
                              <div className={`w-7 h-7 rounded-lg ${p.color} text-white flex items-center justify-center shrink-0 shadow-2xs`}>
                                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                                  <path strokeLinecap="round" strokeLinejoin="round" d="M3 7a2 2 0 012-2h4l2 2h6a2 2 0 012 2v6a2 2 0 01-2 2H5a2 2 0 01-2-2V7z" />
                                </svg>
                              </div>
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <span className="font-semibold text-slate-900 truncate max-w-[220px]">{p.name}</span>
                                  <span className="font-mono text-[11px] px-1.5 py-0.2 rounded bg-slate-100 text-slate-600 font-semibold shrink-0">
                                    #{p.id}
                                  </span>
                                  {totalChildCount > 0 && (
                                    <span className="text-[11px] px-1.5 py-0.2 rounded bg-emerald-50 text-emerald-700 font-medium shrink-0">
                                      {totalChildCount} 子项目
                                    </span>
                                  )}
                                  {isOrphanChild && parentProj && (
                                    <span className="text-[11px] px-1.5 py-0.2 rounded bg-indigo-50/70 text-indigo-700 font-medium shrink-0">
                                      上级：{parentProj.name}
                                    </span>
                                  )}
                                </div>
                                {p.description && (
                                  <div className="text-xs text-slate-400 truncate max-w-[340px] mt-0.5">
                                    {p.description}
                                  </div>
                                )}
                              </div>
                            </div>
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            {p.versionTag ? (
                              <span className="font-mono text-xs px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-600 font-semibold">
                                {p.versionTag}
                              </span>
                            ) : (
                              <span className="text-xs text-slate-400">-</span>
                            )}
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            <div className="flex items-center gap-2">
                              <span className="text-xs text-slate-600">
                                <b className="text-slate-900 font-semibold">{totalCount}</b> 单
                              </span>
                              <span
                                className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                                  openCount > 0 ? 'bg-amber-50 text-amber-700' : 'bg-emerald-50 text-emerald-700'
                                }`}
                              >
                                {openCount > 0 ? `${openCount} 未闭环` : '全部闭环'}
                              </span>
                            </div>
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap text-xs text-slate-600">
                            <b className="text-slate-900 font-semibold">{p.memberIds.length}</b> 人
                          </td>
                          <td className="py-2.5 px-3">
                            {p.tagIds.length > 0 ? (
                              <div className="flex flex-wrap gap-1 max-w-[180px]">
                                {p.tagIds.map((tid) => {
                                  const t = tags.find((x) => String(x.id) === String(tid));
                                  return t ? (
                                    <span
                                      key={tid}
                                      className={`px-2 py-0.2 rounded-full border text-[11px] font-medium ${TAG_STYLES[t.color % TAG_STYLES.length]}`}
                                    >
                                      {t.name}
                                    </span>
                                  ) : null;
                                })}
                              </div>
                            ) : (
                              <span className="text-xs text-slate-400">-</span>
                            )}
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap font-mono text-xs text-slate-500">
                            {p.createdAt?.slice(0, 10) || '-'}
                          </td>
                          <td className="py-2.5 pl-3 pr-4 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1">
                              {onCreateIssue && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onCreateIssue(String(p.id));
                                  }}
                                  className="px-2 py-1 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-xs font-medium transition-colors"
                                >
                                  + 工单
                                </button>
                              )}
                              {(() => {
                                const canAddChild = isProjectCreator(p);
                                return (
                                  <button
                                    type="button"
                                    disabled={!canAddChild}
                                    title={canAddChild ? '为当前项目创建子项目' : '仅父项目创建人可创建子项目'}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      if (canAddChild) openCreate(p.id);
                                    }}
                                    className={`px-2 py-1 rounded-lg text-xs font-medium transition-colors ${
                                      canAddChild
                                        ? 'bg-emerald-50 hover:bg-emerald-100 text-emerald-700'
                                        : 'bg-slate-50 text-slate-300 cursor-not-allowed'
                                    }`}
                                  >
                                    + 子项目
                                  </button>
                                );
                              })()}
                              <button
                                type="button"
                                onClick={(e) => openEdit(p, e)}
                                className="px-2 py-1 rounded-lg bg-slate-100 hover:bg-slate-200/80 text-slate-700 text-xs font-medium transition-colors"
                              >
                                详情
                              </button>
                              {onViewProjectIssues && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onViewProjectIssues(p.id);
                                  }}
                                  className="px-2 py-1 rounded-lg text-slate-600 hover:bg-slate-100 text-xs font-medium transition-colors"
                                >
                                  看缺陷
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={(e) => deleteProject(p, e)}
                                className="px-2 py-1 rounded-lg text-rose-500 hover:bg-rose-50 text-xs font-medium transition-colors"
                              >
                                删除
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
              {pagedRows.map(({ project: p, totalChildCount }) => {
                const projIssues = allIssues.filter((i) => String(i.projectId) === String(p.id));
                const openCount = projIssues.filter((i) => !i.isDone).length;
                const totalCount = Math.max(p.issueCount, projIssues.length);
                const parentProj = p.parentId ? projects.find((x) => String(x.id) === String(p.parentId)) : null;
                const directChildren = allChildrenByParent.get(String(p.id)) || [];
                const fullPath = parentProj ? getProjectPathLabel(projects, p.parentId!) : '';

                return (
                  <div
                    key={p.id}
                    onClick={() => openEdit(p)}
                    className={`soft-card soft-card-hover rounded-2xl p-4 flex flex-col justify-between gap-3 cursor-pointer ${
                      parentProj ? 'border-l-[3px] border-l-indigo-400/75' : ''
                    }`}
                  >
                    <div className="space-y-3">
                      {parentProj && (
                        <div className="flex items-center gap-1.5 text-[11px] text-indigo-700 bg-indigo-50/70 border border-indigo-100/80 rounded-lg px-2.5 py-1 -mt-0.5">
                          <span className="text-indigo-400 font-mono shrink-0">↳</span>
                          <span className="text-slate-500 shrink-0">上级：</span>
                          <button
                            type="button"
                            onClick={(e) => openEdit(parentProj, e)}
                            title={`点击查看上级项目：${fullPath}`}
                            className="font-medium text-indigo-700 hover:underline truncate text-left"
                          >
                            {fullPath}
                          </button>
                        </div>
                      )}

                      <div className="flex items-start justify-between gap-2.5">
                        <div className="flex items-center gap-3 min-w-0">
                          <div className={`w-10 h-10 rounded-xl ${p.color} text-white flex items-center justify-center shrink-0 shadow-xs`}>
                            <svg className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                              <path strokeLinecap="round" strokeLinejoin="round" d="M3 7a2 2 0 012-2h4l2 2h6a2 2 0 012 2v6a2 2 0 01-2 2H5a2 2 0 01-2-2V7z" />
                            </svg>
                          </div>
                          <div className="min-w-0">
                            <h3 className="font-bold text-base text-slate-900 truncate leading-snug">{p.name}</h3>
                            <div className="text-xs text-slate-400 font-mono truncate mt-0.5 flex items-center gap-1.5 flex-wrap">
                              <span className="px-1.5 py-0.2 rounded bg-slate-100 text-slate-600 font-semibold">#{p.id}</span>
                              {p.versionTag && (
                                <span className="px-1.5 py-0.2 rounded bg-indigo-50 text-indigo-600 font-semibold">{p.versionTag}</span>
                              )}
                              {totalChildCount > 0 && (
                                <span className="font-sans text-[11px] px-1.5 py-0.2 rounded bg-emerald-50 text-emerald-700 font-medium">
                                  {totalChildCount} 子项目
                                </span>
                              )}
                            </div>
                          </div>
                        </div>
                        <span
                          className={`px-2.5 py-1 rounded-full text-xs font-semibold shrink-0 ${
                            openCount > 0 ? 'bg-amber-50 text-amber-700' : 'bg-emerald-50 text-emerald-700'
                          }`}
                        >
                          {openCount > 0 ? `${openCount} 未闭环` : '全部闭环'}
                        </span>
                      </div>

                      <p className="text-sm text-slate-600 line-clamp-2 min-h-[2.5rem] leading-relaxed">
                        {p.description || '暂无项目描述'}
                      </p>

                      {directChildren.length > 0 && (
                        <div className="rounded-xl bg-slate-50/90 border border-slate-200/70 px-2.5 py-2 space-y-1.5">
                          <div className="text-[11px] font-medium text-slate-500 flex items-center justify-between">
                            <span>下属子项目</span>
                            <span className="text-emerald-700 font-semibold">{directChildren.length} 个</span>
                          </div>
                          <div className="flex flex-wrap gap-1.5">
                            {directChildren.slice(0, 3).map((child) => (
                              <button
                                key={child.id}
                                type="button"
                                onClick={(e) => openEdit(child, e)}
                                className="inline-flex items-center gap-1.5 max-w-full px-2 py-0.5 rounded-lg bg-white border border-slate-200/90 hover:border-indigo-300 hover:text-indigo-700 text-xs text-slate-700 transition-colors"
                              >
                                <span className={`w-2 h-2 rounded-full ${child.color} shrink-0`} />
                                <span className="truncate max-w-[130px] font-medium">{child.name}</span>
                                <span className="font-mono text-[10px] text-slate-400 shrink-0">#{child.id}</span>
                              </button>
                            ))}
                            {directChildren.length > 3 && (
                              <span className="inline-flex items-center px-2 py-0.5 rounded-lg bg-slate-200/70 text-[11px] text-slate-600 font-medium">
                                +{directChildren.length - 3}
                              </span>
                            )}
                          </div>
                        </div>
                      )}

                      <div className="flex flex-wrap gap-1.5 min-h-[24px]">
                        {p.tagIds.map((tid) => {
                          const t = tags.find((x) => String(x.id) === String(tid));
                          return t ? (
                            <span
                              key={tid}
                              className={`px-2.5 py-0.5 rounded-full border text-xs font-medium ${TAG_STYLES[t.color % TAG_STYLES.length]}`}
                            >
                              {t.name}
                            </span>
                          ) : null;
                        })}
                      </div>

                      <div className="flex items-center justify-between text-xs text-slate-500 pt-1">
                        <div className="flex items-center gap-3.5">
                          <span>
                            工单 <b className="text-slate-900 font-semibold">{totalCount}</b>
                          </span>
                          <span>
                            成员 <b className="text-slate-900 font-semibold">{p.memberIds.length}</b>
                          </span>
                        </div>
                        <span className="text-slate-400 font-mono">创建于 {p.createdAt?.slice(0, 10) || '-'}</span>
                      </div>
                    </div>

                    <div className="pt-3 border-t border-slate-100 flex items-center justify-end gap-1.5 flex-wrap">
                      {onCreateIssue && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onCreateIssue(String(p.id));
                          }}
                          className="px-2.5 py-1 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-xs font-medium transition-colors"
                        >
                          + 新建工单
                        </button>
                      )}
                      {(() => {
                        const canAddChild = isProjectCreator(p);
                        return (
                          <button
                            type="button"
                            disabled={!canAddChild}
                            title={canAddChild ? '为当前项目创建子项目' : '仅父项目创建人可创建子项目'}
                            onClick={(e) => {
                              e.stopPropagation();
                              if (canAddChild) openCreate(p.id);
                            }}
                            className={`px-2.5 py-1 rounded-lg text-xs font-medium transition-colors ${
                              canAddChild
                                ? 'bg-emerald-50 hover:bg-emerald-100 text-emerald-700'
                                : 'bg-slate-50 text-slate-300 cursor-not-allowed'
                            }`}
                          >
                            + 子项目
                          </button>
                        );
                      })()}
                      <button
                        type="button"
                        onClick={(e) => openEdit(p, e)}
                        className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200/80 text-slate-700 text-xs font-medium transition-colors"
                      >
                        详情
                      </button>
                      {onViewProjectIssues && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onViewProjectIssues(p.id);
                          }}
                          className="px-2.5 py-1 rounded-lg text-slate-600 hover:bg-slate-100 text-xs font-medium transition-colors"
                        >
                          看缺陷
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={(e) => deleteProject(p, e)}
                        className="px-2.5 py-1 rounded-lg text-rose-500 hover:bg-rose-50 text-xs font-medium transition-colors"
                      >
                        删除
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          <div className="soft-card rounded-2xl overflow-hidden">
            <Pagination
              total={activeRows.length}
              page={page}
              pageSize={pageSize}
              onPageChange={setPage}
              onPageSizeChange={setPageSize}
              pageSizeOptions={viewMode === 'list' ? [10, 20, 50] : [6, 9, 18]}
            />
          </div>
        </div>
      ) : (
        <div className="soft-card py-16 px-4 text-center rounded-2xl">
          <div className="w-12 h-12 rounded-full bg-slate-100 text-slate-400 flex items-center justify-center mx-auto mb-3">
            <svg className="w-6 h-6" fill="none" stroke="currentColor" strokeWidth="1.8" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" d="M3 7a2 2 0 012-2h4l2 2h6a2 2 0 012 2v6a2 2 0 01-2 2H5a2 2 0 01-2-2V7z" />
            </svg>
          </div>
          <p className="text-sm font-medium text-slate-700">没有找到符合条件的项目</p>
          <p className="text-xs text-slate-400 mt-1">尝试调整搜索关键字或时间范围，或创建一个新项目</p>
        </div>
      )}

      {/* 右侧抽屉：新建 / 项目详情（打开即编辑） */}
      {drawerOpen && (
        <div
          onClick={(e) => {
            if (e.target === e.currentTarget) closeDrawer();
          }}
          className="fixed inset-0 z-50 flex items-stretch justify-end bg-slate-900/35 backdrop-blur-[1px]"
        >
          <div className="bg-white shadow-2xl border-l border-slate-200 w-full lg:w-1/2 h-full flex flex-col overflow-hidden">
            <div className="h-14 px-5 border-b border-slate-200/80 flex items-center justify-between shrink-0 bg-slate-50/50">
              <div className="flex items-center gap-2.5 min-w-0">
                {editingProj ? (
                  <span className="font-mono text-xs font-bold px-2 py-1 rounded-md bg-slate-200/80 text-slate-800 shrink-0">
                    #{editingProj.id}
                  </span>
                ) : (
                  <span className="w-2.5 h-2.5 rounded-full bg-indigo-600 shrink-0" />
                )}
                <h2 className="text-base font-semibold text-slate-900 truncate">
                  {editingProj ? editingProj.name : '新建项目'}
                </h2>
              </div>
              <button
                type="button"
                onClick={closeDrawer}
                title="关闭抽屉 (ESC)"
                className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-200/60 rounded-lg transition-colors shrink-0"
              >
                <svg className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>

            <form onSubmit={save} className="flex-1 min-h-0 flex flex-col">
              <div className="flex-1 min-h-0 overflow-y-auto">
                <div className="p-6 space-y-5 bg-slate-50/25">
                  {err && <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-medium">{err}</div>}

                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                      上级项目 <span className="text-slate-400 font-normal">(可选，支持多级子项目组织树)</span>
                    </label>
                    <ProjectTreeSelect
                      mode="single"
                      projects={parentSelectableProjects}
                      value={parentId}
                      onChange={setParentId}
                      excludeIds={editingProj ? getDescendantProjectIds(projects, editingProj.id) : undefined}
                      emptyOptionLabel="无（作为顶级项目）"
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                        项目名称 <span className="text-rose-500">*</span>
                      </label>
                      <input
                        value={name}
                        onChange={(e) => {
                          setName(e.target.value);
                          if (err) setErr('');
                        }}
                        required
                        placeholder="如：充电桩管理平台"
                        className={`w-full px-3 py-2 text-sm bg-white border rounded-lg focus:outline-none transition-colors ${
                          isNameDuplicate
                            ? 'border-rose-400 focus:border-rose-500 ring-2 ring-rose-100'
                            : 'border-slate-200 focus:border-indigo-500'
                        }`}
                      />
                      {isNameDuplicate ? (
                        <p className="text-[11px] text-rose-600 font-medium mt-1">
                          全局已存在同名项目{duplicateConflictId ? `（#${duplicateConflictId}）` : ''}，请修改名称
                        </p>
                      ) : checkingName ? (
                        <p className="text-[11px] text-slate-400 mt-1">正在校验项目名称是否重复...</p>
                      ) : null}
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                        版本号 <span className="text-slate-400 font-normal">(可选)</span>
                      </label>
                      <VersionSelect
                        value={versionTag}
                        onChange={setVersionTag}
                        allowManage
                        scopeKey={editingProj ? String(editingProj.id) : undefined}
                        onAddVersion={(v) => {
                          if (!editingProj) {
                            setDraftVersions((prev) => [v, ...prev.filter((x) => x !== v)]);
                          }
                        }}
                        options={
                          editingProj
                            ? getProjectVersions(editingProj.id, projects, allIssues)
                            : [...draftVersions, ...getProjectVersions(null, projects, allIssues)]
                        }
                        latestVersion={getProjectVersions(editingProj ? editingProj.id : null, projects, allIssues)[0]}
                        placeholder="如：v2.4.0"
                      />
                      <p className="text-[11px] text-slate-400 mt-1">新建工单选择该项目时会自动带出该版本号</p>
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1.5">项目描述</label>
                    <textarea
                      rows={3}
                      value={desc}
                      onChange={(e) => setDesc(e.target.value)}
                      placeholder="一句话说明项目定位与边界..."
                      className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-indigo-500 resize-y"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-2">标识颜色</label>
                    <div className="flex items-center gap-2.5">
                      {PROJECT_COLORS.map((c) => (
                        <button
                          key={c}
                          type="button"
                          onClick={() => setColor(c)}
                          className={`w-6 h-6 rounded-full ${c} transition-all ${
                            color === c ? 'ring-2 ring-offset-2 ring-indigo-600 scale-110' : 'opacity-80 hover:opacity-100'
                          }`}
                        />
                      ))}
                    </div>
                  </div>

                  <div>
                    <div className="flex items-center justify-between mb-2">
                      <div className="flex items-center gap-2">
                        <label className="block text-xs font-semibold text-slate-700">关联项目成员</label>
                        <div className="inline-flex p-0.5 rounded-lg bg-slate-200/70 text-[11px] font-semibold">
                          <button
                            type="button"
                            onClick={() => setMemberPickerTab('tree')}
                            className={`px-2 py-0.5 rounded-md transition-all ${
                              memberPickerTab === 'tree' ? 'bg-white text-indigo-700 shadow-2xs' : 'text-slate-600 hover:text-slate-900'
                            }`}
                          >
                            组织树
                          </button>
                          <button
                            type="button"
                            onClick={() => setMemberPickerTab('flat')}
                            className={`px-2 py-0.5 rounded-md transition-all ${
                              memberPickerTab === 'flat' ? 'bg-white text-indigo-700 shadow-2xs' : 'text-slate-600 hover:text-slate-900'
                            }`}
                          >
                            平铺人员
                          </button>
                        </div>
                      </div>
                      <div className="flex items-center gap-2.5 text-[11px] font-medium">
                        {memberPickerTab === 'flat' && (
                          <>
                            <button
                              type="button"
                              onClick={() => setMemberIds(Array.from(new Set([...memberIds, ...remoteMembers.map((e) => e.id)])))}
                              className="text-indigo-600 hover:text-indigo-800"
                            >
                              全选当前
                            </button>
                            <span className="text-slate-200">|</span>
                          </>
                        )}
                        <button
                          type="button"
                          onClick={clearAllProjectMembers}
                          className="text-slate-400 hover:text-slate-600"
                        >
                          清空
                        </button>
                      </div>
                    </div>
                    {memberPickerTab === 'tree' ? (
                      <OrgPeopleTreePanel
                        employees={employees}
                        selectedIds={memberIds}
                        onSelectEmployees={(ids) => setMemberIds((prev) => Array.from(new Set([...prev.map(String), ...ids.map(String)])))}
                        onDeselectEmployees={(ids) => removeProjectMembers(ids)}
                        maxHeightClass="max-h-52"
                      />
                    ) : (
                      <>
                    <input
                      type="text"
                      value={memberSearch}
                      onChange={(e) => setMemberSearch(e.target.value)}
                      placeholder="优先检索已关联成员，支持按姓名 / 登录名 / 工号 / 部门搜全员..."
                      className="w-full mb-2 px-3 py-1.5 text-xs bg-white border border-slate-200 rounded-xl focus:outline-none focus:border-indigo-400"
                    />
                    <div
                      onScroll={(e) => {
                        const el = e.currentTarget;
                        if (remoteMembersHasMore && !remoteMembersLoading && el.scrollTop + el.clientHeight >= el.scrollHeight - 24) {
                          loadMoreMembers();
                        }
                      }}
                      className="flex flex-col gap-1.5 max-h-52 overflow-y-auto pr-1"
                    >
                      {remoteMembers.map((emp) => {
                        const empIdStr = String(emp.id);
                        const sel = memberIds.some((x) => String(x) === empIdStr);
                        return (
                          <label
                            key={emp.id}
                            className={`flex items-center gap-2 px-2.5 py-2 rounded-xl border cursor-pointer transition-all ${
                              sel ? 'border-indigo-500 bg-indigo-50/40' : 'border-slate-200 bg-white hover:bg-slate-50'
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={sel}
                              onChange={() => (sel ? removeProjectMembers([empIdStr]) : setMemberIds([...memberIds, empIdStr]))}
                              className="w-4 h-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 cursor-pointer shrink-0"
                            />
                            <span
                              className={`w-6 h-6 rounded-full ${emp.avatarBg} text-white text-[10px] font-bold flex items-center justify-center shrink-0`}
                            >
                              {emp.name[0]}
                            </span>
                            <div className="min-w-0 flex-1">
                              <div className="text-xs font-semibold text-slate-800 truncate flex items-center gap-1.5">
                                <span className="truncate">{emp.name}</span>
                                {sel && (
                                  <span className="text-[9px] px-1.5 py-0.2 rounded bg-indigo-100 text-indigo-700 font-medium shrink-0">已关联</span>
                                )}
                              </div>
                              <div className="text-[10px] text-slate-400 truncate">
                                {emp.department} · {emp.role}
                              </div>
                            </div>
                          </label>
                        );
                      })}
                      {remoteMembersLoading && (
                        <div className="text-center py-2 text-[11px] text-slate-400">正在加载员工...</div>
                      )}
                      {!remoteMembersLoading && remoteMembers.length === 0 && (
                        <div className="text-center py-3 text-[11px] text-slate-400">未检索到匹配的在职员工</div>
                      )}
                      {!remoteMembersLoading && remoteMembersHasMore && (
                        <button
                          type="button"
                          onClick={loadMoreMembers}
                          className="w-full py-1.5 text-[11px] font-medium text-indigo-600 hover:bg-indigo-50 rounded-lg transition-colors"
                        >
                          加载更多（已展示 {remoteMembers.length} / {remoteMemberTotal}）
                        </button>
                      )}
                    </div>
                      </>
                    )}
                    {memberIds.length > 0 && (
                      <div className="mt-2.5 p-2.5 rounded-xl bg-white border border-slate-200/80">
                        <div className="flex flex-wrap items-center gap-1.5">
                          {memberIds.map((uid) => {
                            const emp = employees.find((e) => String(e.id) === String(uid));
                            const empName = emp?.name || uid;
                            const avatarBg = emp?.avatarBg || 'bg-indigo-600';
                            return (
                              <span
                                key={uid}
                                className="inline-flex items-center gap-1.5 pl-1.5 pr-2 py-1 rounded-full text-xs border bg-indigo-50/70 border-indigo-200 text-indigo-700 font-medium transition-colors"
                              >
                                <span
                                  className={`w-5 h-5 rounded-full ${avatarBg} text-white text-[10px] font-bold flex items-center justify-center shrink-0`}
                                >
                                  {empName[0]}
                                </span>
                                <span>{empName}</span>
                                <button
                                  type="button"
                                  onClick={() => removeProjectMembers([uid])}
                                  title="移除该成员"
                                  className="text-slate-400 hover:text-rose-500 text-sm leading-none"
                                >
                                  ×
                                </button>
                              </span>
                            );
                          })}
                        </div>
                      </div>
                    )}
                    <p className="text-[11px] text-slate-400 mt-2">
                      已选 {memberIds.length} 人 · 匹配共 {remoteMemberTotal} 人
                    </p>
                  </div>

                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <label className="block text-xs font-semibold text-slate-700">
                        项目标签 <span className="text-slate-400 font-normal">(领域 / 工种标注)</span>
                      </label>
                      {onSwitchToTags && (
                        <button
                          type="button"
                          onClick={() => {
                            closeDrawer();
                            onSwitchToTags();
                          }}
                          className="text-[11px] font-medium text-indigo-600 hover:text-indigo-800"
                        >
                          管理标签 →
                        </button>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-1.5 p-2.5 rounded-xl border border-slate-200 bg-white max-h-32 overflow-y-auto">
                      {tags.map((t) => {
                        const tidStr = String(t.id);
                        const sel = tagIds.some((x) => String(x) === tidStr);
                        return (
                          <button
                            key={t.id}
                            type="button"
                            onClick={() => setTagIds(sel ? tagIds.filter((x) => String(x) !== tidStr) : [...tagIds, tidStr])}
                            className={`px-2.5 py-0.5 rounded-full text-xs border transition-colors ${
                              sel
                                ? `${TAG_STYLES[t.color % TAG_STYLES.length]} ring-1 ring-current font-semibold`
                                : 'bg-white border-slate-200 text-slate-600 hover:border-indigo-300'
                            }`}
                          >
                            {t.name}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {editingProj && (
                    <div className="pt-3 border-t border-slate-200/80 space-y-1.5 text-xs">
                      <div className="flex items-center justify-between">
                        <span className="text-slate-400">项目 ID</span>
                        <span className="font-mono font-semibold text-slate-700">#{editingProj.id}</span>
                      </div>
                      <div className="flex items-center justify-between">
                        <span className="text-slate-400">项目层级路径</span>
                        <span className="font-medium text-slate-700">{getProjectPathLabel(projects, editingProj.id)}</span>
                      </div>
                      <div className="flex items-center justify-between">
                        <span className="text-slate-400">工单数</span>
                        <span className="font-medium text-slate-700">{editingProj.issueCount}</span>
                      </div>
                      <div className="flex items-center justify-between">
                        <span className="text-slate-400">创建时间</span>
                        <span className="text-slate-600 font-mono text-[11px]">{editingProj.createdAt?.slice(0, 10) || '-'}</span>
                      </div>
                    </div>
                  )}
                </div>

              </div>

              <div className="px-6 py-3.5 border-t border-slate-200/80 bg-white flex items-center justify-end gap-2.5 shrink-0">
                <button
                  type="button"
                  onClick={closeDrawer}
                  className="px-4 py-2 text-sm font-medium text-slate-600 hover:bg-slate-100 rounded-lg transition-colors"
                >
                  关闭
                </button>
                <button
                  type="submit"
                  disabled={saving || isNameDuplicate || checkingName}
                  className="px-5 py-2 text-sm font-semibold text-white bg-indigo-600 hover:bg-indigo-700 rounded-lg shadow-sm transition-colors disabled:opacity-50"
                >
                  {saving ? '保存中...' : editingProj ? '保存修改' : '创建项目'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={!!deleteTarget}
        title="删除项目？"
        description={
          deleteTarget && (() => {
            const childCnt = projects.filter((x) => x.parentId === deleteTarget.id).length;
            const issueCnt = Math.max(
              deleteTarget.issueCount,
              allIssues.filter((i) => i.projectId === deleteTarget.id).length,
            );
            return (
              <>
                <div className="flex items-center gap-2.5 p-2.5 rounded-xl bg-slate-50/90 border border-slate-200/80">
                  <div className={`w-8 h-8 rounded-lg ${deleteTarget.color} text-white flex items-center justify-center shrink-0 shadow-2xs`}>
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M3 7a2 2 0 012-2h4l2 2h6a2 2 0 012 2v6a2 2 0 01-2 2H5a2 2 0 01-2-2V7z" />
                    </svg>
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-semibold text-slate-900 truncate">{deleteTarget.name}</div>
                    <div className="flex items-center gap-1.5 mt-0.5 text-[11px] text-slate-500 font-mono">
                      <span>#{deleteTarget.id}{deleteTarget.versionTag ? ` · ${deleteTarget.versionTag}` : ''}</span>
                      <span className="text-slate-300">·</span>
                      <span className="font-sans">成员 {deleteTarget.memberIds.length}</span>
                      <span className="text-slate-300">·</span>
                      <span className="font-sans">工单 {issueCnt}</span>
                      {childCnt > 0 && (
                        <>
                          <span className="text-slate-300">·</span>
                          <span className="font-sans text-amber-600 font-medium">子项目 {childCnt}</span>
                        </>
                      )}
                    </div>
                  </div>
                </div>
                <p className="mt-3">
                  确认删除项目「<span className="font-semibold text-slate-900">{deleteTarget.name}</span>」？删除后将移除该项目的配置，且不可恢复。
                </p>
              </>
            );
          })()
        }
        hint="仅当项目下无未关闭工单且无子项目时可删除；若仅存在已关闭工单，删除项目时将同步清理。"
        confirmText="确认删除"
        loading={deleting}
        error={deleteErr}
        onConfirm={confirmDeleteProject}
        onClose={() => {
          if (deleting) return;
          setDeleteTarget(null);
        }}
      />
    </div>
  );
};
