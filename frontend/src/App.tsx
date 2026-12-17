import React, {useEffect, useRef, useState} from 'react';
import {
    api,
    clearApiCache,
    getAuthToken,
    getOperatorId,
    setAuthToken,
    setOperatorId,
    setUnauthorizedHandler
} from './api/client';
import {BatchAssignModal} from './components/BatchAssignModal';
import {ChangePasswordModal} from './components/ChangePasswordModal';
import {FloatingTooltip} from './components/FloatingTooltip';
import {IssueDetailDrawer} from './components/IssueDetailDrawer';
import {IssueFormModal} from './components/IssueFormModal';
import {LoginPage} from './components/LoginPage';
import {AiAssistantPage} from './pages/AiAssistantPage';
import {AiSettingsModal} from './pages/AiSettingsPage';
import {AuditLogPage} from './pages/AuditLogPage';
import {GanttPage} from './pages/GanttPage';
import {IssueListPage} from './pages/IssueListPage';
import {MembersPage} from './pages/MembersPage';
import {PermissionsPage} from './pages/PermissionsPage';
import {buildProjectTree, ProjectTreeNode} from './components/ProjectTreeSelect';
import {ProjectsPage} from './pages/ProjectsPage';
import {StatsPage} from './pages/StatsPage';
import {TagsPage} from './pages/TagsPage';
import {WorkflowConfigPage} from './pages/WorkflowConfigPage';
import {AuditLog, DrillCriteria, Employee, Issue, Project, Tag, ViewKey, WorkflowNode, WorkflowTemplate} from './types';
import {isAdminRole, TAG_STYLES} from './utils/constants';

function parseIssueKeyFromUrl(): string | null {
  const m = window.location.pathname.match(/^\/issues\/([^/]+)\/?$/);
  if (m) return decodeURIComponent(m[1]);
  const q = new URLSearchParams(window.location.search).get('issue');
  return q ? q.trim() : null;
}

function parseProjectIdFromUrl(): string | null {
  const m = window.location.pathname.match(/^\/projects\/([^/]+)\/?$/);
  if (m) return decodeURIComponent(m[1]);
  const q = new URLSearchParams(window.location.search).get('project');
  return q ? q.trim() : null;
}

export function App() {
  const [authChecking, setAuthChecking] = useState(true);
  const [authUser, setAuthUser] = useState<Employee | null>(null);
  const [view, setView] = useState<ViewKey>(() => (parseProjectIdFromUrl() ? 'projects' : 'list'));
  const [projectId, setProjectId] = useState('ALL');
  const [currentUserId, setCurrentUserId] = useState(getOperatorId());
  const [projects, setProjects] = useState<Project[]>([]);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [staleDirectory, setStaleDirectory] = useState(false);
  const [tags, setTags] = useState<Tag[]>([]);
  const [tagGroups, setTagGroups] = useState<string[]>([]);
  const [workflowTemplates, setWorkflowTemplates] = useState<WorkflowTemplate[]>([]);
  const [statusEnums, setStatusEnums] = useState<WorkflowNode[]>([]);
  const [allIssues, setAllIssues] = useState<Issue[]>([]);
  const [auditCount, setAuditCount] = useState(0);
  const [searchQuery, setSearchQuery] = useState('');
  const [refreshKey, setRefreshKey] = useState(0);

  const [detailKey, setDetailKey] = useState<string | null>(() => parseIssueKeyFromUrl());
  const [detailProjectId, setDetailProjectId] = useState<string | null>(() => parseProjectIdFromUrl());
  const [returnToDetailKey, setReturnToDetailKey] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [createProjectId, setCreateProjectId] = useState<string | null>(null);
  const [createParent, setCreateParent] = useState<Issue | null>(null);
  const [editingIssue, setEditingIssue] = useState<Issue | null>(null);
  const [batchKeys, setBatchKeys] = useState<string[] | null>(null);
  const [changePwdOpen, setChangePwdOpen] = useState(false);
  const [userProfileOpen, setUserProfileOpen] = useState(false);
  const [aiSettingsOpen, setAiSettingsOpen] = useState(false);
  const [aiSettingsTab, setAiSettingsTab] = useState<'models' | 'memory' | 'system'>('models');
  const [aiStatusRefreshKey, setAiStatusRefreshKey] = useState(0);
  const [myProfileIssues, setMyProfileIssues] = useState<Issue[] | null>(null);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [collapsedProjects, setCollapsedProjects] = useState<Record<string, boolean>>({});
  const [toast, setToast] = useState<{ id: number; msg: string } | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const [drillCriteria, setDrillCriteria] = useState<DrillCriteria | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const showToast = (msg?: string) => {
    if (!msg) return;
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    setToast({ id: Date.now(), msg });
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, 2600);
  };

  const loadMetadata = async () => {
    try {
      // 如果当前处于列表页且没有搜索，由 IssueListPage 负责加载数据并通过 onItemsLoaded 同步给 App
      // 这里只加载非工单的元数据，减少初始化时的重复请求
      const [pRes, eRes, tRes, gRes, aRes, wfRes, stRes] = await Promise.all([
        api.get<{ items: Project[] }>('/api/projects').catch((e) => { console.error('load /api/projects failed:', e); return { items: [] as Project[] }; }),
        api.get<{ items: Employee[]; stale: boolean }>('/api/employees').catch((e) => { console.error('load /api/employees failed:', e); return { items: [] as Employee[], stale: false }; }),
        api.get<{ items: Tag[] }>('/api/tags').catch((e) => { console.error('load /api/tags failed:', e); return { items: [] as Tag[] }; }),
        api.get<{ items: string[] }>('/api/tag-groups').catch((e) => { console.error('load /api/tag-groups failed:', e); return { items: [] as string[] }; }),
        api.get<{ items: AuditLog[]; total: number }>('/api/audit-logs?limit=100').catch((e) => { console.error('load /api/audit-logs failed:', e); return { items: [] as AuditLog[], total: 0 }; }),
        api.get<{ items: WorkflowTemplate[] }>('/api/workflow-templates').catch(() => ({ items: [] as WorkflowTemplate[] })),
        api.get<{ items: WorkflowNode[] }>('/api/status-enums').catch(() => ({ items: [] as WorkflowNode[] })),
      ]);
      setProjects(pRes.items);
      setEmployees(eRes.items);
      setStaleDirectory(eRes.stale);
      setTags(tRes.items);
      setTagGroups(gRes.items);
      setAuditCount(aRes.total ?? aRes.items.length);
      setWorkflowTemplates(wfRes.items || []);
      setStatusEnums(stRes.items || []);

      // 只有在非列表页或需要强制全局数据时才在这里拉取 issues
      if (view !== 'list') {
        const iRes = await api.get<{ items: Issue[]; total: number }>('/api/issues?limit=100');
        setAllIssues(iRes.items);
      }
    } catch (err) {
      console.error('loadMetadata failed:', err);
    }
  };

  // 启动时支持从企微卡片 URL ?token=xxx 自动免登，校验 Redis 登录 Token，并注册全局 401 自动退回登录页回调
  useEffect(() => {
    setUnauthorizedHandler(() => {
      setAuthToken(null);
      setAuthUser(null);
      setUserProfileOpen(false);
      setChangePwdOpen(false);
    });
    const urlParams = new URLSearchParams(window.location.search);
    const urlToken = (urlParams.get('token') || '').trim();
    if (urlToken) {
      setAuthToken(urlToken);
      urlParams.delete('token');
      const restQuery = urlParams.toString();
      const cleanUrl = `${window.location.pathname}${restQuery ? `?${restQuery}` : ''}${window.location.hash}`;
      window.history.replaceState(window.history.state, '', cleanUrl);
    }
    const token = urlToken || getAuthToken();
    if (!token) {
      setAuthChecking(false);
      return;
    }
    api
      .get<{ user: Employee }>('/api/auth/me', { fresh: true })
      .then((res) => {
        setOperatorId(res.user.id);
        setCurrentUserId(res.user.id);
        setAuthUser(res.user);
      })
      .catch(() => {
        setAuthToken(null);
        setAuthUser(null);
      })
      .finally(() => {
        setAuthChecking(false);
      });
    return () => setUnauthorizedHandler(null);
  }, []);

  useEffect(() => {
    if (!authUser) return;
    loadMetadata();
  }, [refreshKey, authUser]);

  // 打开个人信息弹窗时实时拉取本人全部待闭环工单（不受列表页筛选与日期范围影响）
  useEffect(() => {
    if (!userProfileOpen || !authUser) return;
    let active = true;
    api
      .get<{ items: Issue[]; total: number }>('/api/issues?scope=assigned_to_me&status=UNCLOSED&limit=100', { fresh: true })
      .then((res) => {
        if (active) setMyProfileIssues(res.items || []);
      })
      .catch(() => {
        if (active) setMyProfileIssues(null);
      });
    return () => {
      active = false;
    };
  }, [userProfileOpen, authUser, refreshKey]);

  // 打开工单详情或项目详情时同步浏览器地址栏为 /issues/{key} 或 /projects/{id}，关闭时还原为 /，支持浏览器前进/后退
  useEffect(() => {
    const targetPath = detailKey
      ? `/issues/${encodeURIComponent(detailKey)}`
      : detailProjectId
        ? `/projects/${encodeURIComponent(detailProjectId)}`
        : '/';
    if (window.location.pathname !== targetPath || ((detailKey || detailProjectId) && window.location.search)) {
      window.history.pushState({ issueKey: detailKey, projectId: detailProjectId }, '', targetPath);
    }
  }, [detailKey, detailProjectId]);

  useEffect(() => {
    const onPopState = () => {
      const nextIssue = parseIssueKeyFromUrl();
      const nextProj = parseProjectIdFromUrl();
      setDetailKey(nextIssue);
      setDetailProjectId(nextProj);
      if (nextProj) setView('projects');
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    const isEditableTarget = (target: EventTarget | null): boolean => {
      if (!(target instanceof HTMLElement)) return false;
      const tag = target.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
      if (target.isContentEditable) return true;
      return Boolean(target.closest('[contenteditable="true"], [contenteditable=""], [role="textbox"]'));
    };

    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape') {
        if (createOpen) {
          closeCreateOrEdit();
          return;
        }
        if (detailKey) {
          setDetailKey(null);
          return;
        }
        if (batchKeys) {
          setBatchKeys(null);
          return;
        }
        if (changePwdOpen) setChangePwdOpen(false);
        if (userProfileOpen) setUserProfileOpen(false);
        return;
      }
      if (!authUser) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (isEditableTarget(e.target)) return;
      // 当前已有抽屉或弹窗打开时，禁止触发背景层的全局单键快捷键
      const hasOpenOverlay =
        createOpen ||
        Boolean(detailKey) ||
        Boolean(batchKeys) ||
        userProfileOpen ||
        changePwdOpen ||
        aiSettingsOpen ||
        Boolean(detailProjectId);
      if (hasOpenOverlay) return;

      if (e.key === '/' && view === 'list') {
        e.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [
    authUser,
    view,
    createOpen,
    detailKey,
    batchKeys,
    userProfileOpen,
    changePwdOpen,
    aiSettingsOpen,
    detailProjectId,
    returnToDetailKey,
  ]);

  const refreshAll = (msg?: string) => {
    setRefreshKey((k) => k + 1);
    if (msg) showToast(msg);
  };

  const handleLogout = async () => {
    try {
      await api.post('/api/auth/logout');
    } catch {
      // 忽略网络或已过期异常，确保本地登出成功
    }
    setAuthToken(null);
    clearApiCache();
    setAuthUser(null);
    setProjects([]);
    setWorkflowTemplates([]);
    setStatusEnums([]);
    setAllIssues([]);
    setUserProfileOpen(false);
    setChangePwdOpen(false);
    setDetailKey(null);
    setDetailProjectId(null);
    setDrillCriteria(null);
    setProjectId('ALL');
    setView('list');
  };

  const closeCreateOrEdit = () => {
    const backKey = returnToDetailKey;
    setCreateOpen(false);
    setCreateProjectId(null);
    setEditingIssue(null);
    setCreateParent(null);
    setReturnToDetailKey(null);
    if (backKey) {
      setDetailKey(backKey);
    }
  };

  const currentUser = employees.find((e) => String(e.id) === String(currentUserId)) || authUser || undefined;
  const isSuperAdmin =
    currentUser?.username?.toLowerCase() === 'admin' ||
    currentUser?.loginName?.toLowerCase() === 'admin' ||
    Boolean(currentUser?.isSuperAdmin) ||
    Boolean(authUser?.isSuperAdmin);
  const currentUserAdmin = isSuperAdmin || isAdminRole(currentUser?.role);

  const scopedIssues = projectId === 'ALL' ? allIssues : allIssues.filter((i) => String(i.projectId) === String(projectId));
  const todayStr = new Date().toISOString().slice(0, 10);
  const overdueCount = scopedIssues.filter((i) => i.dueDate && i.dueDate < todayStr && !i.isDone).length;
  const ganttCount = scopedIssues.length;
  const allOpenCount = allIssues.filter((i) => i.status !== 'CLOSED').length;
  const activeMembersCount = employees.filter((e) => e.status === 'active').length;
  const superAdminCount = employees.filter(
    (e) => Boolean(e.isSuperAdmin) || e.username?.toLowerCase() === 'admin' || e.loginName?.toLowerCase() === 'admin',
  ).length;

  const isStandaloneOrConfig = ['projects', 'members', 'tags', 'workflows', 'permissions', 'audit', 'guide', 'ai'].includes(view);
  const activeProj = projects.find((p) => String(p.id) === String(projectId));

  const headerTitle = isStandaloneOrConfig
    ? ({ projects: '项目管理', members: '人员管理', tags: '标签管理', workflows: '状态管理', permissions: '权限管理', audit: '操作记录', guide: '新手操作指导', ai: 'AI 助手' } as Record<string, string>)[view]
    : activeProj
      ? activeProj.name
      : '全部项目';
  const headerSubtitle = isStandaloneOrConfig
    ? ({ projects: '独立一级菜单', members: '配置管理', tags: '配置管理', workflows: '配置管理 · 状态枚举值管理', permissions: '配置管理 · 超级管理员授权', audit: '工作台视图 · 全平台审计', guide: '工作台视图 · 快速上手手册', ai: '工作台视图 · 智能协同与问答' } as Record<string, string>)[view]
    : ({ list: '工单列表', gantt: '甘特图排期', stats: '统计看板' } as Record<string, string>)[view] || '工作台';

  const projectTree = buildProjectTree(projects);
  const renderSidebarProjectTree = (nodes: ProjectTreeNode[]): React.ReactNode =>
    nodes.map((node) => {
      const p = node.project;
      const hasKids = node.children.length > 0;
      const isExpanded = !collapsedProjects[p.id];
      const openCount = allIssues.filter((i) => String(i.projectId) === String(p.id) && i.status !== 'CLOSED').length;
      const isActive = String(projectId) === String(p.id);
      return (
        <div key={p.id}>
          <div
            style={{ paddingLeft: `${8 + node.depth * 14}px` }}
            className={`w-full flex items-center justify-between pr-2.5 py-1.5 rounded-xl text-sm font-medium transition-all ${isActive ? 'bg-slate-100/90 text-slate-900 font-semibold' : 'text-slate-600 hover:bg-slate-50'}`}
          >
            <div className="flex items-center gap-1.5 min-w-0 flex-1">
              {hasKids ? (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setCollapsedProjects((prev) => ({ ...prev, [p.id]: !prev[p.id] }));
                  }}
                  className="w-4 h-4 rounded hover:bg-slate-200/70 text-slate-400 flex items-center justify-center shrink-0"
                >
                  <svg className={`w-3 h-3 transition-transform ${isExpanded ? 'rotate-90' : ''}`} fill="none" stroke="currentColor" strokeWidth="2.2" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
                  </svg>
                </button>
              ) : (
                <span className="w-3.5 shrink-0" />
              )}
              <button
                type="button"
                onClick={() => switchProject(String(p.id))}
                className="flex items-center gap-2 min-w-0 flex-1 text-left"
              >
                <span className={`w-2 h-2 rounded-full ${p.color} shrink-0`} />
                <span className="truncate">{p.name}</span>
              </button>
            </div>
            <span
              className={`text-[11px] font-mono px-1.5 py-0.5 rounded-md shrink-0 ${isActive ? 'bg-white text-slate-700 shadow-2xs' : 'text-slate-400'}`}
            >
              #{p.id} · {openCount}
            </span>
          </div>
          {hasKids && isExpanded && <div className="mt-0.5 space-y-0.5">{renderSidebarProjectTree(node.children)}</div>}
        </div>
      );
    });

  const navBtnCls = (active: boolean) =>
    `w-full flex items-center justify-between px-2.5 py-2 rounded-xl text-sm font-medium transition-all ${
      active ? 'bg-indigo-50/90 text-indigo-700 font-semibold shadow-2xs' : 'text-slate-600 hover:bg-slate-100/80 hover:text-slate-900'
    }`;

  const switchView = (next: ViewKey) => {
    if (next === 'list') setDrillCriteria(null);
    setView(next);
    setMobileSidebarOpen(false);
  };

  const switchProject = (pid: string) => {
    setProjectId(pid);
    setMobileSidebarOpen(false);
  };

  const myPendingIssues = myProfileIssues
    ? myProfileIssues
    : allIssues.filter((i) => i.assignees.some((a) => String(a.id) === String(currentUserId)) && !i.isDone);
  const myOpenIssuesCount = myPendingIssues.length;
  const myTodoCount = myPendingIssues.filter((i) => i.status === 'OPEN').length;
  const myInProgressCount = myOpenIssuesCount - myTodoCount;
  const myProjects = projects.filter(
    (p) =>
      String(p.interfaceUserId) === String(currentUserId) ||
      p.memberIds.map(String).includes(String(currentUserId)) ||
      (p.workflow || []).some((n) => (n.userIds || []).map(String).includes(String(currentUserId))),
  );
  const myTagObjects = (currentUser?.tagIds || [])
    .map((tid) => tags.find((t) => String(t.id) === String(tid)))
    .filter((t): t is Tag => !!t);

  if (authChecking) {
    return (
      <div className="h-screen w-full flex items-center justify-center bg-slate-50">
        <div className="flex items-center gap-2.5 text-sm text-slate-500 font-medium">
          <span className="w-4 h-4 rounded-full border-2 border-indigo-500 border-t-transparent animate-spin" />
          <span>正在校验登录状态...</span>
        </div>
      </div>
    );
  }

  if (!authUser) {
    return (
      <LoginPage
        onLoginSuccess={(user) => {
          setOperatorId(user.id);
          setCurrentUserId(user.id);
          setAuthUser(user);
          setProjectId('ALL');
          setView('list');
          setRefreshKey((k) => k + 1);
          showToast(`欢迎回来，${user.name}`);
        }}
      />
    );
  }

  return (
    <div className="flex h-screen w-full overflow-hidden">
      {/* 移动端侧边栏遮罩 */}
      {mobileSidebarOpen && (
        <div
          onClick={() => setMobileSidebarOpen(false)}
          className="fixed inset-0 bg-slate-900/40 backdrop-blur-xs z-30 lg:hidden transition-opacity"
        />
      )}

      {/* 左侧导航栏 */}
      <aside
        className={`fixed lg:static inset-y-0 left-0 z-40 w-64 bg-white/95 backdrop-blur-md border-r border-slate-200/80 flex flex-col justify-between transform transition-transform duration-200 ease-out shrink-0 ${
          mobileSidebarOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'
        }`}
      >
        <div className="flex flex-col flex-1 overflow-y-auto">
          {/* 品牌 Logo */}
          <div className="h-14 px-4 flex items-center justify-between border-b border-slate-100 shrink-0">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-indigo-500 via-violet-500 to-fuchsia-500 flex items-center justify-center text-white shadow-sm shadow-indigo-200">
                <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="2.2" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M12 19l9 2-9-18-9 18 9-2zm0 0v-8" />
                </svg>
              </div>
              <div>
                <div className="font-bold text-sm text-slate-900 tracking-tight leading-tight flex items-center gap-1.5">
                  极简管理系统
                </div>
                <div className="text-[11px] text-slate-400 font-medium">轻松极简 · 工单协同</div>
              </div>
            </div>
            <button
              onClick={() => setMobileSidebarOpen(false)}
              className="lg:hidden p-1.5 text-slate-400 hover:text-slate-600 rounded-md"
            >
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          </div>

          {/* 工作台视图 */}
          <div className="px-3 pt-4 pb-2">
            <div className="px-2 mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">工作台视图</div>
            <nav className="space-y-1">
              <button onClick={() => switchView('projects')} className={navBtnCls(view === 'projects')}>
                <span className="flex items-center gap-2.5">
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M3 7a2 2 0 012-2h4l2 2h6a2 2 0 012 2v6a2 2 0 01-2 2H5a2 2 0 01-2-2V7z" />
                  </svg>
                  项目管理
                </span>
                <span className="text-xs px-1.5 py-0.5 rounded-full bg-slate-100 text-slate-600 font-medium">{projects.length}</span>
              </button>
              <button onClick={() => switchView('list')} className={navBtnCls(view === 'list')}>
                <span className="flex items-center gap-2.5">
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M4 6h16M4 10h16M4 14h16M4 18h16" />
                  </svg>
                  工单列表
                </span>
                <span className="text-xs px-1.5 py-0.5 rounded-full bg-slate-100 text-slate-600 font-medium">{scopedIssues.length}</span>
              </button>
              <button onClick={() => switchView('gantt')} className={navBtnCls(view === 'gantt')}>
                <span className="flex items-center gap-2.5">
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
                  </svg>
                  甘特图
                </span>
                {overdueCount > 0 ? (
                  <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-rose-100 text-rose-700 font-semibold">{overdueCount} 逾期</span>
                ) : (
                  <span className="text-xs px-1.5 py-0.5 rounded-full bg-slate-100 text-slate-600 font-medium">{ganttCount}</span>
                )}
              </button>
              <button onClick={() => switchView('stats')} className={navBtnCls(view === 'stats')}>
                <span className="flex items-center gap-2.5">
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z" />
                  </svg>
                  统计看板
                </span>
              </button>
              <button onClick={() => switchView('audit')} className={navBtnCls(view === 'audit')}>
                <span className="flex items-center gap-2.5">
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
                  </svg>
                  操作记录
                </span>
                <span className="text-xs px-1.5 py-0.5 rounded-full bg-slate-100 text-slate-600 font-medium">{auditCount}</span>
              </button>
              <button onClick={() => switchView('ai')} className={navBtnCls(view === 'ai')}>
                <span className="flex items-center gap-2.5">
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M9.813 15.904L9 18.75l-.813-2.846a4.5 4.5 0 00-3.09-3.09L2.25 12l2.846-.813a4.5 4.5 0 003.09-3.09L9 5.25l.813 2.846a4.5 4.5 0 003.09 3.09L15.75 12l-2.846.813a4.5 4.5 0 00-3.09 3.09z" />
                  </svg>
                  AI 助手
                </span>
                <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-gradient-to-r from-indigo-500 to-violet-500 text-white font-semibold">AI</span>
              </button>
              <button onClick={() => switchView('guide')} className={navBtnCls(view === 'guide')}>
                <span className="flex items-center gap-2.5">
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M12 6.253v13m0-13C10.832 5.477 9.246 5 7.5 5S4.168 5.477 3 6.253v13C4.168 18.477 5.754 18 7.5 18s3.332.477 4.5 1.253m0-13C13.168 5.477 14.754 5 16.5 5c1.747 0 3.332.477 4.5 1.253v13C19.832 18.477 18.247 18 16.5 18c-1.746 0-3.332.477-4.5 1.253" />
                  </svg>
                  新手操作指导
                </span>
                <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 font-semibold">指南</span>
              </button>
            </nav>
          </div>


          {/* 配置管理入口：仅 admin 超级管理员账号显示 */}
          {isSuperAdmin && (
            <div className="px-3 pt-3 pb-2">
              <div className="px-2 mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">配置管理</div>
              <nav className="space-y-1">
                <button onClick={() => switchView('members')} className={navBtnCls(view === 'members')}>
                  <span className="flex items-center gap-2.5">
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0z" />
                    </svg>
                    人员管理
                  </span>
                  <span className="text-xs px-1.5 py-0.5 rounded-full bg-slate-100 text-slate-600 font-medium">{activeMembersCount}</span>
                </button>
                <button onClick={() => switchView('tags')} className={navBtnCls(view === 'tags')}>
                  <span className="flex items-center gap-2.5">
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M7 7h.01M7 3h5c.512 0 1.024.195 1.414.586l7 7a2 2 0 010 2.828l-7 7a2 2 0 01-2.828 0l-7-7A1.994 1.994 0 013 12V7a4 4 0 014-4z" />
                    </svg>
                    标签管理
                  </span>
                  <span className="text-xs px-1.5 py-0.5 rounded-full bg-slate-100 text-slate-600 font-medium">{tags.length}</span>
                </button>
                <button onClick={() => switchView('workflows')} className={navBtnCls(view === 'workflows')}>
                  <span className="flex items-center gap-2.5">
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M4 6h6v4H4V6zm10 8h6v4h-6v-4zM7 10v4a2 2 0 002 2h5" />
                    </svg>
                    状态管理
                  </span>
                  <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-indigo-50 text-indigo-600 font-semibold">
                    {workflowTemplates.length || 4} 类型
                  </span>
                </button>
                <button onClick={() => switchView('permissions')} className={navBtnCls(view === 'permissions')}>
                  <span className="flex items-center gap-2.5">
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M9 12.75L11.25 15 15 9.75m-3-7.036A11.959 11.959 0 013.598 6 11.99 11.99 0 003 9.749c0 5.592 3.824 10.29 9 11.623 5.176-1.332 9-6.03 9-11.622 0-1.31-.21-2.571-.598-3.751h-.152c-3.196 0-6.1-1.248-8.25-3.285z" />
                    </svg>
                    权限管理
                  </span>
                  <span className="text-xs px-1.5 py-0.5 rounded-full bg-amber-50 text-amber-700 font-semibold">
                    {superAdminCount || 1}
                  </span>
                </button>
              </nav>
            </div>
          )}

          {/* 所属项目（组织树展示） */}
          <div className="px-3 pt-4 pb-2 flex-1">
            <div className="px-2 mb-1.5 flex items-center justify-between">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">所属项目</span>
            </div>
            <nav className="space-y-0.5">
              <button
                onClick={() => switchProject('ALL')}
                className={`w-full flex items-center justify-between px-2.5 py-2 rounded-xl text-sm font-medium transition-all ${
                  projectId === 'ALL' ? 'bg-slate-100/90 text-slate-900 font-semibold' : 'text-slate-600 hover:bg-slate-50'
                }`}
              >
                <span className="flex items-center gap-2.5">
                  <span className="w-2 h-2 rounded-full bg-slate-400" />
                  全部项目
                </span>
                <span className="text-xs text-slate-400">{allOpenCount}</span>
              </button>
              {renderSidebarProjectTree(projectTree)}
            </nav>
          </div>
        </div>

        {/* 底部当前操作人卡片 */}
        <div className="p-3 border-t border-slate-100 bg-slate-50/70 shrink-0">
          <div
            onClick={() => setUserProfileOpen(true)}
            title="点击查看我的基本信息、修改密码或退出登录"
            className="w-full cursor-pointer text-left flex items-center gap-2.5 px-2.5 py-2 rounded-xl bg-white/90 border border-slate-200/70 hover:border-indigo-300 hover:shadow-xs transition-all group"
          >
            <div
              className={`w-8 h-8 rounded-full ${currentUser?.avatarBg || 'bg-indigo-600'} text-white flex items-center justify-center text-xs font-semibold shrink-0 ring-2 ring-indigo-100`}
            >
              {currentUser?.name?.[0] || '我'}
            </div>
            <div className="min-w-0 flex-1">
              <div className="text-xs font-semibold text-slate-800 truncate group-hover:text-indigo-700 transition-colors">
                {currentUser?.name || currentUserId}
              </div>
              <div className="text-[11px] text-slate-500 truncate">
                {currentUser?.department ? `${currentUser.department} · ` : ''}
                {currentUser?.role}
                {currentUserAdmin ? ' · 管理员' : ''}
              </div>
            </div>
            <span className="text-[11px] text-slate-400 group-hover:text-indigo-600 shrink-0">详情 ▸</span>
          </div>
        </div>
      </aside>

      {/* 右侧主工作区 */}
      <div className="flex-1 flex flex-col min-w-0 h-full overflow-hidden">
        {/* 顶部栏 */}
        <header className="h-14 bg-white/85 backdrop-blur-md border-b border-slate-200/80 px-4 lg:px-6 flex items-center justify-between gap-3 shrink-0 z-20 relative">
          <div className="flex items-center gap-3 min-w-0 shrink-0">
            <button
              onClick={() => setMobileSidebarOpen(true)}
              className="lg:hidden p-1.5 -ml-1.5 text-slate-500 hover:text-slate-800 hover:bg-slate-100 rounded-lg"
            >
              <svg className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" d="M4 6h16M4 12h16M4 18h16" />
              </svg>
            </button>
            <div className="flex items-center gap-2 min-w-0">
              {!isStandaloneOrConfig && (
                <span className="hidden sm:inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold bg-indigo-50 text-indigo-700 border border-indigo-100">
                  {activeProj ? `#${activeProj.id}` : 'ALL'}
                </span>
              )}
              <h1 className="text-base font-bold text-slate-900 truncate">{headerTitle}</h1>
              <span className="text-slate-300 hidden sm:inline">/</span>
              <span className="text-sm text-slate-500 hidden sm:inline truncate">{headerSubtitle}</span>
            </div>
          </div>

          {view === 'ai' && (
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => {
                  setAiSettingsTab('memory');
                  setAiSettingsOpen(true);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white hover:bg-indigo-50/80 border border-slate-200 hover:border-indigo-300 text-slate-700 hover:text-indigo-700 text-xs font-semibold shadow-2xs transition-all"
              >
                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M9.663 17h4.673M12 3v1m6.364 1.636l-.707.707M21 12h-1M4 12H3m3.343-5.657l-.707-.707m2.828 9.9a5 5 0 117.072 0l-.548.547A3.374 3.374 0 0014 18.469V19a2 2 0 11-4 0v-.531c0-.895-.356-1.754-.988-2.386l-.548-.547z" />
                </svg>
                <span>长期记忆</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setAiSettingsTab('models');
                  setAiSettingsOpen(true);
                }}
                className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-white hover:bg-indigo-50/80 border border-slate-200 hover:border-indigo-300 text-slate-700 hover:text-indigo-700 text-xs font-semibold shadow-2xs transition-all"
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" />
                  <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                </svg>
                <span>AI 配置</span>
                <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-violet-50 text-violet-600 font-semibold">模型</span>
              </button>
            </div>
          )}

          {!isStandaloneOrConfig && (
            <div className="flex items-center gap-2.5 sm:gap-3 shrink-0">
              {view === 'list' && (
                <div className="relative w-44 sm:w-64 md:w-72">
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
                    ref={searchInputRef}
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="搜索编号、标题或描述..."
                    className="w-full pl-9 pr-9 py-1.5 text-sm bg-slate-100/80 border border-transparent rounded-xl focus:outline-none focus:bg-white focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100 transition-all placeholder:text-slate-400"
                  />
                  <span className="kbd-hint hidden sm:inline-block absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none">/</span>
                </div>
              )}

              <button
                onClick={() => {
                  setReturnToDetailKey(null);
                  setEditingIssue(null);
                  setCreateParent(null);
                  setCreateOpen(true);
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 active:scale-[0.98] text-white text-sm font-semibold rounded-xl shadow-sm shadow-indigo-200 transition-all shrink-0"
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="2.4" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" />
                </svg>
                <span className="hidden sm:inline">新增工单</span>
                <span className="sm:hidden">新增</span>
              </button>
            </div>
          )}
        </header>

        {/* 主内容滚动区 */}
        <main className="flex-1 overflow-y-auto relative">
          <div className="w-full p-2.5 lg:p-3 pb-16">
            {view === 'list' && (
              <IssueListPage
                projectId={projectId}
                projects={projects}
                employees={employees}
                tags={tags}
                workflowTemplates={workflowTemplates}
                statusEnums={statusEnums}
                refreshKey={refreshKey}
                searchQuery={searchQuery}
                drillCriteria={drillCriteria}
                onResetSearch={() => setSearchQuery('')}
                onResetProject={() => setProjectId('ALL')}
                onOpenDetail={(k) => setDetailKey(k)}
                onOpenCreate={(parent) => {
                  setReturnToDetailKey(null);
                  setEditingIssue(null);
                  setCreateParent(parent || null);
                  setCreateOpen(true);
                }}
                onOpenBatch={(keys) => setBatchKeys(keys)}
                onItemsLoaded={(items) => {
                  if (projectId === 'ALL' && !searchQuery) setAllIssues(items);
                }}
                onChanged={refreshAll}
                onToast={showToast}
              />
            )}
            {view === 'gantt' && (
              <GanttPage
                projectId={projectId}
                projects={projects}
                employees={employees}
                tags={tags}
                workflowTemplates={workflowTemplates}
                statusEnums={statusEnums}
                onOpenDetail={(k) => setDetailKey(k)}
              />
            )}
            {view === 'stats' && (
              <StatsPage
                projectId={projectId}
                projects={projects}
                employees={employees}
                tags={tags}
                workflowTemplates={workflowTemplates}
                statusEnums={statusEnums}
                onResetProject={() => setProjectId('ALL')}
                onDrillDown={(criteria, msg) => {
                  if (criteria.projectId) setProjectId(criteria.projectId);
                  setDrillCriteria({ ...criteria, seq: Date.now() });
                  setView('list');
                  if (msg) showToast(msg);
                }}
              />
            )}
            {view === 'audit' && (
              <AuditLogPage
                employees={employees}
                projects={projects}
                selectedProjectId={projectId}
                isSuperAdmin={isSuperAdmin}
                onOpenIssueKey={(k) => setDetailKey(k)}
              />
            )}
            {view === 'ai' && (
              <AiAssistantPage
                isSuperAdmin={isSuperAdmin}
                projectId={projectId}
                statusRefreshKey={aiStatusRefreshKey}
                onGoSettings={() => {
                  setAiSettingsTab('models');
                  setAiSettingsOpen(true);
                }}
                onToast={showToast}
              />
            )}
            {view === 'guide' && (
              <div className="soft-card rounded-2xl overflow-hidden flex flex-col" style={{ height: 'calc(100vh - 116px)' }}>
                <div className="px-4 py-2.5 border-b border-slate-200/80 bg-slate-50/70 flex items-center justify-between shrink-0">
                  <div className="flex items-center gap-2 text-xs text-slate-600">
                    <span className="w-2 h-2 rounded-full bg-emerald-500" />
                    <span className="font-semibold text-slate-800">极简管理系统 新手操作指导（HTML 模板）</span>
                  </div>
                  <a
                    href="/onboarding-guide.html"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white border border-slate-200 hover:border-indigo-300 hover:text-indigo-600 text-xs font-medium text-slate-600 transition-colors"
                  >
                    新窗口打开
                    <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14" />
                    </svg>
                  </a>
                </div>
                <iframe
                  src="/onboarding-guide.html"
                  title="极简管理系统 新手操作指导"
                  className="w-full flex-1 border-0 bg-slate-50"
                />
              </div>
            )}
            {view === 'projects' && (
              <ProjectsPage
                projects={projects}
                employees={employees}
                tags={tags}
                allIssues={allIssues}
                selectedProjectId={projectId}
                onClearProjectFilter={() => setProjectId('ALL')}
                detailProjectId={detailProjectId}
                onChangeDetailProjectId={setDetailProjectId}
                onRefresh={refreshAll}
                onSwitchToTags={isSuperAdmin ? () => setView('tags') : undefined}
                onViewProjectIssues={(pid) => {
                  setDetailProjectId(null);
                  setProjectId(pid);
                  setView('list');
                }}
                onCreateIssue={(pid) => {
                  setReturnToDetailKey(null);
                  setEditingIssue(null);
                  setCreateParent(null);
                  setCreateProjectId(String(pid));
                  setCreateOpen(true);
                }}
              />
            )}
            {isSuperAdmin && view === 'members' && <MembersPage canEdit={currentUserAdmin} employees={employees} tags={tags} stale={staleDirectory} onRefresh={refreshAll} />}
            {isSuperAdmin && view === 'tags' && <TagsPage tags={tags} tagGroups={tagGroups} onRefresh={refreshAll} />}
            {isSuperAdmin && view === 'workflows' && (
              <WorkflowConfigPage
                employees={employees}
                onRefresh={refreshAll}
              />
            )}
            {isSuperAdmin && view === 'permissions' && (
              <PermissionsPage
                employees={employees}
                currentUserId={currentUserId}
                onRefresh={refreshAll}
              />
            )}
          </div>
        </main>
      </div>

      {/* 工单详情（直接支持编辑与评论） */}
      {detailKey && (
        <IssueDetailDrawer
          issueKey={detailKey}
          previewIssue={allIssues.find((i) => String(i.id) === String(detailKey) || i.key === detailKey) || null}
          projects={projects}
          employees={employees}
          tags={tags}
          allIssues={allIssues}
          workflowTemplates={workflowTemplates}
          statusEnums={statusEnums}
          onClose={() => setDetailKey(null)}
          onOpenKey={(k) => setDetailKey(k)}
          onSaved={(msg) => {
            refreshAll(msg);
          }}
        />
      )}

      {/* 新增 / 编辑工单右侧抽屉 */}
      {createOpen && (
        <IssueFormModal
          projects={projects}
          employees={employees}
          tags={tags}
          workflowTemplates={workflowTemplates}
          statusEnums={statusEnums}
          allIssues={allIssues}
          parentIssue={createParent}
          editingIssue={editingIssue}
          editingDetailLoaded={!!returnToDetailKey}
          defaultProjectId={createProjectId || projectId}
          onClose={closeCreateOrEdit}
          onSuccess={(msg) => {
            refreshAll(msg);
            setCreateOpen(false);
            setCreateProjectId(null);
            setEditingIssue(null);
            setCreateParent(null);
            setReturnToDetailKey(null);
            setDetailKey(null);
          }}
        />
      )}

      {/* 批量分发弹窗 */}
      {batchKeys && (
        <BatchAssignModal
          issueKeys={batchKeys}
          projects={projects}
          employees={employees}
          tags={tags}
          onClose={() => setBatchKeys(null)}
          onSuccess={(msg) => {
            setBatchKeys(null);
            refreshAll(msg);
          }}
        />
      )}

      {/* 个人信息与权限弹窗 */}
      {userProfileOpen && currentUser && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-xs"
          onClick={(e) => {
            if (e.target === e.currentTarget) setUserProfileOpen(false);
          }}
        >
          <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-md overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between bg-gradient-to-r from-indigo-50/80 via-white to-violet-50/60">
              <div className="flex items-center gap-2">
                <span className="w-2.5 h-2.5 rounded-full bg-indigo-600" />
                <h2 className="text-base font-semibold text-slate-900">个人信息与权限</h2>
              </div>
              <button onClick={() => setUserProfileOpen(false)} className="p-1 text-slate-400 hover:text-slate-600 rounded-lg hover:bg-slate-100">
                <svg className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>
            <div className="p-6 space-y-4 max-h-[75vh] overflow-y-auto">
              <div className="flex items-center gap-3.5 pb-4 border-b border-slate-100">
                <div className={`w-12 h-12 rounded-2xl ${currentUser.avatarBg} text-white text-lg font-bold flex items-center justify-center shadow-sm shrink-0`}>
                  {currentUser.name[0]}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="text-base font-bold text-slate-900">{currentUser.name}</span>
                    <span className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${isSuperAdmin ? 'bg-amber-100 text-amber-800' : currentUserAdmin ? 'bg-amber-100 text-amber-700' : 'bg-indigo-50 text-indigo-700'}`}>
                      {isSuperAdmin ? '超级管理员' : currentUserAdmin ? '管理员' : '普通成员'}
                    </span>
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-50 text-emerald-700">在职</span>
                  </div>
                  <div className="text-xs text-slate-500 mt-0.5">
                    {currentUser.role} · 账号 <span className="font-mono text-slate-700">{currentUser.loginName}</span> · 工号{' '}
                    <span className="font-mono text-slate-700">{currentUser.employeeNo}</span>
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2.5 text-xs">
                <div className="p-3 rounded-xl bg-slate-50 border border-slate-100">
                  <div className="text-[11px] text-slate-400">所属组织 / 部门</div>
                  <div className="font-semibold text-slate-800 mt-0.5">研发中心 · {currentUser.department || '研发部'}</div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setUserProfileOpen(false);
                    setProjectId('ALL');
                    setDrillCriteria({ scope: 'assigned_to_me', status: 'UNCLOSED', startDate: '', endDate: '', seq: Date.now() });
                    setView('list');
                  }}
                  title="点击查看我的全部待闭环工单"
                  className="p-3 rounded-xl bg-slate-50 border border-slate-100 hover:border-indigo-300 hover:bg-indigo-50/40 text-left transition-all"
                >
                  <div className="text-[11px] text-slate-400 flex items-center justify-between">
                    <span>名下待闭环工单</span>
                    <span className="text-[10px] text-indigo-500">查看 →</span>
                  </div>
                  <div className="font-semibold text-indigo-700 mt-0.5">{myOpenIssuesCount} 条待闭环</div>
                  {myOpenIssuesCount > 0 && (
                    <div className="text-[10px] text-slate-500 mt-0.5">
                      待处理 {myTodoCount} · 处理中 {myInProgressCount}
                    </div>
                  )}
                </button>
              </div>

              {myTagObjects.length > 0 && (
                <div>
                  <div className="text-xs font-semibold text-slate-500 mb-1.5">技能标签</div>
                  <div className="flex flex-wrap gap-1.5">
                    {myTagObjects.map((t) => (
                      <span
                        key={t.id}
                        className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium border ${TAG_STYLES[t.color % TAG_STYLES.length]}`}
                      >
                        {t.name}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              <div>
                <div className="text-xs font-semibold text-slate-500 mb-1.5">当前权限</div>
                <div className="space-y-1.5">
                  {(currentUserAdmin
                    ? [
                        { name: '系统管理员权限', desc: '可管理项目、流程编排与全局标签', ok: true },
                        { name: '工单指派与批量分发', desc: '可指派任意工单经办人与主责', ok: true },
                        { name: '状态流转与原子拆解', desc: '可执行任意合法流转及创建原子子单', ok: true },
                      ]
                    : [
                        { name: '工单处理与状态流转', desc: '可流转本人经办或报告的工单状态', ok: true },
                        { name: '创建原子子单', desc: '可为本人经办或报告的工单拆解子单', ok: true },
                        { name: '待认领池认领', desc: '可认领所属项目的无主待处理工单', ok: true },
                        { name: '跨项目配置管理', desc: '仅技术负责人 / 项目经理可调整', ok: false },
                      ]
                  ).map((pm) => (
                    <div
                      key={pm.name}
                      className={`flex items-start gap-2 px-3 py-2 rounded-xl border ${
                        pm.ok ? 'border-emerald-100 bg-emerald-50/40' : 'border-slate-100 bg-slate-50/60'
                      }`}
                    >
                      <span className={`mt-0.5 text-xs ${pm.ok ? 'text-emerald-600' : 'text-slate-400'}`}>{pm.ok ? '✓' : '−'}</span>
                      <div className="min-w-0">
                        <div className={`text-xs font-semibold ${pm.ok ? 'text-slate-800' : 'text-slate-400'}`}>{pm.name}</div>
                        <div className="text-[11px] text-slate-400">{pm.desc}</div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div>
                <div className="text-xs font-semibold text-slate-500 mb-1.5">所属项目（{myProjects.length}）</div>
                <div className="space-y-1.5 max-h-36 overflow-y-auto pr-1">
                  {myProjects.length > 0 ? (
                    myProjects.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => {
                          setUserProfileOpen(false);
                          setProjectId(String(p.id));
                          setView('list');
                        }}
                        className="w-full flex items-center justify-between px-3 py-2 rounded-xl border border-slate-200/80 bg-white hover:border-indigo-300 hover:bg-indigo-50/30 transition-all text-left"
                      >
                        <span className="flex items-center gap-2 min-w-0">
                          <span className={`w-2.5 h-2.5 rounded-full ${p.color} shrink-0`} />
                          <span className="text-xs font-semibold text-slate-800 truncate">{p.name}</span>
                          <span className="text-[10px] font-mono text-slate-400">#{p.id}</span>
                        </span>
                        {String(p.interfaceUserId) === String(currentUser.id) ? (
                          <span className="px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 text-[10px] font-semibold shrink-0">项目负责人</span>
                        ) : (
                          <span className="text-[10px] text-slate-400 shrink-0">成员 →</span>
                        )}
                      </button>
                    ))
                  ) : (
                    <p className="text-xs text-slate-400 italic">暂未加入任何项目</p>
                  )}
                </div>
              </div>
            </div>
            <div className="px-6 py-3.5 border-t border-slate-100 bg-slate-50/60 flex items-center justify-between">
              <button
                type="button"
                onClick={() => {
                  setUserProfileOpen(false);
                  setChangePwdOpen(true);
                }}
                className="text-xs font-semibold text-indigo-600 hover:text-indigo-800 hover:underline underline-offset-2"
              >
                修改密码
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleLogout}
                  className="px-4 py-1.5 text-xs font-semibold text-rose-600 bg-rose-50 border border-rose-200 hover:bg-rose-100 rounded-lg transition-colors"
                >
                  退出登录
                </button>
                <button
                  type="button"
                  onClick={() => setUserProfileOpen(false)}
                  className="px-4 py-1.5 text-xs font-semibold text-slate-600 bg-white border border-slate-200 hover:bg-slate-100 rounded-lg transition-colors"
                >
                  关闭
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 修改密码弹窗 */}
      {changePwdOpen && (
        <ChangePasswordModal
          onClose={() => setChangePwdOpen(false)}
          onSuccess={async (msg) => {
            await handleLogout();
            showToast(msg);
          }}
        />
      )}

      {/* AI 配置抽屉（所有成员可配个人模型与长期记忆；超级管理员额外可见全局配置） */}
      <AiSettingsModal
        open={aiSettingsOpen}
        isSuperAdmin={isSuperAdmin}
        initialTab={aiSettingsTab}
        onClose={() => setAiSettingsOpen(false)}
        onToast={showToast}
        onSaved={() => setAiStatusRefreshKey((k) => k + 1)}
      />

      {/* 全局自定义珠光悬浮提示气泡 */}
      <FloatingTooltip />

      {/* 全局 Success 轻提示：顶部中间划出，绿色背景 */}
      {toast && (
        <div
          key={toast.id}
          role="status"
          className="fixed top-5 left-1/2 z-[60] tp-toast-slide-in bg-emerald-600 text-white px-4 py-2.5 rounded-xl text-sm font-medium shadow-lg shadow-emerald-600/25 border border-emerald-500/80 flex items-center gap-2 max-w-[90vw]"
        >
          <svg className="w-4 h-4 shrink-0 text-white" fill="none" stroke="currentColor" strokeWidth="2.4" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" d="M9 12.75L11.25 15 15 9.75M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
          </svg>
          <span className="truncate">{toast.msg}</span>
        </div>
      )}
    </div>
  );
}

export default App;
