import React, {useEffect, useMemo, useRef, useState} from 'react';
import {api, ApiError, getOperatorId} from '../api/client';
import {Employee, Issue, IssueDetail, Project, Tag, WorkflowNode, WorkflowTemplate} from '../types';
import {
    formatLocalDateTime,
    getSafeNodeLabel,
    getStatusMeta,
    isCloseStatusTarget,
    PRIORITY_META,
    TYPE_META
} from '../utils/constants';
import {buildParentIssueOptions} from '../utils/issueTree';
import {CustomSelect, SelectOption} from './CustomSelect';
import {DatePicker} from './DatePicker';
import {ProjectTreeSelect} from './ProjectTreeSelect';
import {UnifiedPeoplePicker} from './UnifiedPeoplePicker';
import {getProjectVersions, rememberProjectVersion, VersionSelect} from './VersionSelect';
import MarkdownEditor from './MarkdownEditor';

interface Props {
  issueKey: string;
  previewIssue?: Issue | null;
  projects: Project[];
  employees: Employee[];
  tags: Tag[];
  allIssues: Issue[];
  workflowTemplates?: WorkflowTemplate[];
  statusEnums?: WorkflowNode[];
  onClose: () => void;
  onOpenKey: (key: string) => void;
  onSaved?: (msg: string) => void;
}

interface EditableImage {
  name: string;
  url?: string;
  canonicalUrl?: string;
  thumbUrl?: string;
  dataUrl: string;
  contentType?: string;
  size?: number;
  storage?: string;
  key?: string;
}

const TEMPLATES: Record<string, string> = {
  BUG:
    '【问题背景 / 影响范围】\n简要说明触发场景及受影响的用户/模块：\n\n【复现环境】\n- 设备/终端：\n- 系统/固件版本：\n- 复现概率：必现 / 偶现（约 ___%）\n\n【复现步骤】\n1. \n2. \n3. \n\n【预期结果】\n\n【实际结果】\n\n【排查线索 / 日志与截图】\n- TraceId / 日志时间点：',
  REQUIREMENT:
    '【功能域】\n\n【功能点】\n\n【功能说明】\n\n【功能细分】\n1. \n2. ',
  TASK: '【任务目标】\n\n【执行拆解】\n1. \n2. \n\n【交付物 / 验收标准】\n',
  SUGGESTION: '【现状痛点】\n\n【优化建议】\n1. \n2. \n\n【预期收益】\n',
};

function normalizeAssigneeIds(list: { id: string }[]): string {
  return list.map((a) => String(a.id)).join(',');
}

export const IssueDetailDrawer: React.FC<Props> = ({
  issueKey,
  previewIssue = null,
  projects,
  employees,
  tags,
  allIssues,
  workflowTemplates = [],
  statusEnums = [],
  onClose,
  onOpenKey,
  onSaved,
}) => {
  const [detail, setDetail] = useState<IssueDetail | null>(null);
  const [loadingMain, setLoadingMain] = useState(true);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  // 可编辑表单字段
  const [selectedProjectId, setSelectedProjectId] = useState<string>(previewIssue?.projectId ? String(previewIssue.projectId) : '');
  const [title, setTitle] = useState(previewIssue?.title || '');
  const [description, setDescription] = useState(previewIssue?.description || '');
  const [type, setType] = useState<Issue['type']>(previewIssue?.type || 'BUG');
  const [priority, setPriority] = useState<Issue['priority']>(previewIssue?.priority || 'P2');
  const [env, setEnv] = useState<Issue['env']>(previewIssue?.env || 'TEST');
  const [versionTag, setVersionTag] = useState(
    (previewIssue?.versionTag || '').trim() || getProjectVersions(previewIssue?.projectId, projects, allIssues)[0] || '',
  );
  const [startDate, setStartDate] = useState(previewIssue?.startDate || '');
  const [dueDate, setDueDate] = useState(previewIssue?.dueDate || '');
  const [parentKey, setParentKey] = useState(previewIssue?.parentIssueId ? String(previewIssue.parentIssueId) : '');
  const [initialParentKey, setInitialParentKey] = useState(previewIssue?.parentIssueId ? String(previewIssue.parentIssueId) : '');
  const [notifyEnabled, setNotifyEnabled] = useState(false);
  const [draftStatus, setDraftStatus] = useState<string>(previewIssue?.status || 'OPEN');
  const [initialStatus, setInitialStatus] = useState<string>(previewIssue?.status || 'OPEN');
  const [resolutionNote, setResolutionNote] = useState(previewIssue?.resolutionNote || '');
  const [selectedAssignees, setSelectedAssignees] = useState<{ id: string; isPrimary: boolean }[]>(
    (previewIssue?.assignees || []).map((a) => ({ id: String(a.id), isPrimary: Boolean(a.isPrimary) })),
  );
  const [initialAssignees, setInitialAssignees] = useState<{ id: string; isPrimary: boolean }[]>(
    (previewIssue?.assignees || []).map((a) => ({ id: String(a.id), isPrimary: Boolean(a.isPrimary) })),
  );
  const [rowVersion, setRowVersion] = useState<number>(previewIssue?.rowVersion ?? 1);

  // 图片附件（支持上传、删除与放大原图）
  const [images, setImages] = useState<EditableImage[]>([]);
  const [imagesLoaded, setImagesLoaded] = useState(false);
  const [imagesDirty, setImagesDirty] = useState(false);
  const [uploadingImages, setUploadingImages] = useState(false);
  const [lightboxIdx, setLightboxIdx] = useState<number | null>(null);
  const [fullCache, setFullCache] = useState<Record<number, string>>({});
  const [fullLoading, setFullLoading] = useState(false);

  // 变更历史内联评论框状态
  const [commentExpanded, setCommentExpanded] = useState(false);
  const [commentText, setCommentText] = useState('');
  const [commentSubmitting, setCommentSubmitting] = useState(false);
  const [commentError, setCommentError] = useState('');
  const commentTextareaRef = useRef<HTMLTextAreaElement>(null);

  const reqSeqRef = useRef(0);

  const syncFormFromIssue = (iss: Issue) => {
    setSelectedProjectId(iss.projectId ? String(iss.projectId) : '');
    setTitle(iss.title || '');
    setDescription(iss.description || '');
    setType(iss.type || 'BUG');
    setPriority(iss.priority || 'P2');
    setEnv(iss.env || 'TEST');
    const projLatest = getProjectVersions(iss.projectId, projects, allIssues)[0] || '';
    setVersionTag((iss.versionTag || '').trim() || projLatest);
    setStartDate(iss.startDate || (iss.createdAt || '').slice(0, 10) || '');
    setDueDate(iss.dueDate || '');
    const pk = iss.parentIssueId ? String(iss.parentIssueId) : '';
    setParentKey(pk);
    setInitialParentKey(pk);
    setNotifyEnabled(false);
    setDraftStatus(iss.status || 'OPEN');
    setInitialStatus(iss.status || 'OPEN');
    setResolutionNote(iss.resolutionNote || '');
    const mappedAssignees = (iss.assignees || []).map((a) => ({ id: String(a.id), isPrimary: Boolean(a.isPrimary) }));
    setSelectedAssignees(mappedAssignees);
    setInitialAssignees(mappedAssignees);
    setRowVersion(iss.rowVersion ?? 1);
  };

  const reloadDetail = async (reloadImages = false) => {
    const seq = ++reqSeqRef.current;
    try {
      const d = await api.get<IssueDetail>(`/api/issues/${issueKey}?includeImages=false`, { fresh: true });
      if (seq !== reqSeqRef.current) return;
      setDetail(d);
      setLoadingMain(false);
      syncFormFromIssue(d.issue);

      if (reloadImages) {
        setImagesDirty(false);
        const inlineRemote: EditableImage[] = (d.issue.images || [])
          .map((im, idx) => ({
            name: im.name || `图片 ${idx + 1}`,
            url: (im as { url?: string }).url || im.dataUrl || '',
            thumbUrl: im.thumbUrl || (im as { url?: string }).url || im.dataUrl || '',
            dataUrl: (im as { url?: string }).url || im.dataUrl || '',
          }))
          .filter((im) => im.thumbUrl && !im.thumbUrl.startsWith('data:'));

        if (inlineRemote.length > 0) {
          setImages(inlineRemote);
          setImagesLoaded(true);
        } else if ((d.issue.imageCount ?? 0) > 0) {
          setImagesLoaded(false);
          api
            .get<{ items: EditableImage[] }>(`/api/issues/${d.issue.id}/images?mode=full`)
            .then((res) => {
              if (seq !== reqSeqRef.current) return;
              setImages(res.items || []);
              setImagesLoaded(true);
            })
            .catch(() => {
              if (seq === reqSeqRef.current) setImagesLoaded(false);
            });
        } else {
          setImages([]);
          setImagesLoaded(true);
        }
      }
    } catch {
      if (seq === reqSeqRef.current) setLoadingMain(false);
    }
  };

  useEffect(() => {
    setDetail(null);
    setError('');
    setLightboxIdx(null);
    setFullCache({});
    setImages([]);
    setImagesLoaded(false);
    setImagesDirty(false);
    setCommentExpanded(false);
    setCommentText('');
    setCommentError('');
    setLoadingMain(true);
    if (previewIssue) {
      syncFormFromIssue(previewIssue);
    }
    void reloadDetail(true);
  }, [issueKey]);

  const openLightbox = (idx: number) => {
    setLightboxIdx(idx);
    if (fullCache[idx]) return;
    const item = images[idx];
    if (item?.url && !item.url.startsWith('data:')) {
      setFullCache((prev) => ({ ...prev, [idx]: item.url! }));
      return;
    }
    if (item?.dataUrl) {
      setFullCache((prev) => ({ ...prev, [idx]: item.dataUrl }));
      return;
    }
    setFullLoading(true);
    const currentId = detail?.issue.id != null ? String(detail.issue.id) : issueKey;
    api
      .get<{ index: number; name: string; url?: string; dataUrl: string }>(`/api/issues/${currentId}/images/${idx}`)
      .then((res) => {
        const full = res?.url || res?.dataUrl;
        if (full) setFullCache((prev) => ({ ...prev, [idx]: full }));
      })
      .finally(() => setFullLoading(false));
  };

  const onFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []).slice(0, 5 - images.length);
    e.target.value = '';
    if (!files.length) return;
    setUploadingImages(true);
    setError('');
    try {
      const uploaded = await Promise.all(
        files.map(async (file) => {
          const fd = new FormData();
          fd.append('file', file);
          const res = await api.upload<{
            name: string;
            url: string;
            canonicalUrl?: string;
            thumbUrl: string;
            contentType?: string;
            size?: number;
            storage?: string;
            key?: string;
          }>('/api/attachments/upload', fd);
          return {
            name: res.name || file.name,
            url: res.url,
            canonicalUrl: res.canonicalUrl,
            thumbUrl: res.thumbUrl || res.url,
            dataUrl: res.url,
            contentType: res.contentType,
            size: res.size,
            storage: res.storage,
            key: res.key,
          };
        }),
      );
      setImagesDirty(true);
      setImages((prev) => [...prev, ...uploaded].slice(0, 5));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '附件上传失败，请重试');
    } finally {
      setUploadingImages(false);
    }
  };

  const issue = detail?.issue || previewIssue;
  const parent = detail?.parent || null;
  const children = detail?.children || [];
  const events = detail?.events || [];
  const isDetailReady = Boolean(detail);

  const activeProjectId = selectedProjectId || (issue?.projectId ? String(issue.projectId) : '');
  const project = activeProjectId ? projects.find((p) => String(p.id) === String(activeProjectId)) : undefined;
  const primaryPid = activeProjectId || project?.id || 'PUB';
  const projectVersions = useMemo(
    () => getProjectVersions(activeProjectId, projects, allIssues),
    [activeProjectId, projects, allIssues],
  );
  const latestProjectVersion = projectVersions[0] || '';
  const empAvatar = (id: string) => employees.find((e) => String(e.id) === String(id))?.avatarBg || 'bg-slate-400';

  const typeWorkflowTemplate = useMemo(
    () => workflowTemplates.find((t) => t.issueType === type) || null,
    [workflowTemplates, type],
  );
  const statusNodes = useMemo(() => {
    const nodes = typeWorkflowTemplate?.nodes?.length ? typeWorkflowTemplate.nodes : project?.workflow || [];
    return nodes.filter((n) => n.enabled !== false);
  }, [typeWorkflowTemplate, project]);

  const stMeta = useMemo(
    () => getStatusMeta(draftStatus, projects, primaryPid, workflowTemplates, false, type, statusEnums),
    [draftStatus, projects, primaryPid, workflowTemplates, type, statusEnums],
  );

  const statusOptions = useMemo<SelectOption[]>(() => {
    const opts = statusNodes.map((n) => {
      const m = getStatusMeta(n.status, projects, primaryPid, workflowTemplates, false, type, statusEnums);
      return { value: n.status, label: getSafeNodeLabel(n), dotClass: m.dot };
    });
    if (draftStatus && !opts.some((o) => o.value === draftStatus)) {
      opts.unshift({ value: draftStatus, label: stMeta.label, dotClass: stMeta.dot });
    }
    return opts;
  }, [statusNodes, draftStatus, stMeta, projects, primaryPid, workflowTemplates, type, statusEnums]);

  const currentUserId = getOperatorId();
  const parentOptions = useMemo<SelectOption[]>(
    () => buildParentIssueOptions(allIssues, issue?.id, { creatorId: currentUserId, keepParentId: initialParentKey }),
    [allIssues, issue?.id, currentUserId, initialParentKey],
  );

  const typeOptions = useMemo<SelectOption[]>(() => {
    const list =
      workflowTemplates.length > 0
        ? workflowTemplates
        : [
            { issueType: 'BUG', name: '缺陷 (Bug)' },
            { issueType: 'REQUIREMENT', name: '需求' },
            { issueType: 'TASK', name: '任务' },
            { issueType: 'SUGGESTION', name: '优化建议' },
          ];
    return list.map((t) => {
      const meta = TYPE_META[t.issueType];
      return { value: t.issueType, label: t.name, dotClass: meta?.bar || 'bg-violet-500' };
    });
  }, [workflowTemplates]);

  const envOptions = useMemo<SelectOption[]>(
    () => [
      { value: 'PROD', label: '生产环境', dotClass: 'bg-rose-500' },
      { value: 'TEST', label: '测试环境', dotClass: 'bg-blue-500' },
      { value: 'DEV', label: '开发环境', dotClass: 'bg-emerald-500' },
    ],
    [],
  );

  const priorityOptions = useMemo<SelectOption[]>(
    () => [
      { value: 'P0', label: 'P0 · 紧急', badgeClass: PRIORITY_META.P0.cls, dotClass: PRIORITY_META.P0.bar },
      { value: 'P1', label: 'P1 · 高', badgeClass: PRIORITY_META.P1.cls, dotClass: PRIORITY_META.P1.bar },
      { value: 'P2', label: 'P2 · 中', badgeClass: PRIORITY_META.P2.cls, dotClass: PRIORITY_META.P2.bar },
      { value: 'P3', label: 'P3 · 低', badgeClass: PRIORITY_META.P3.cls, dotClass: PRIORITY_META.P3.bar },
    ],
    [],
  );

  const handleSave = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!issue || saving || loadingMain) return;
    if (!title.trim()) {
      setError('请填写工单标题');
      return;
    }
    const statusChanged = draftStatus !== initialStatus;
    if (
      statusChanged &&
      isCloseStatusTarget(draftStatus, projects, primaryPid, workflowTemplates, type) &&
      String(issue.reporter.id) !== String(getOperatorId())
    ) {
      setError(`仅工单提出人（${issue.reporter.name}）可执行关闭操作，请联系提出人验收关闭`);
      return;
    }
    const assigneesChanged =
      normalizeAssigneeIds(selectedAssignees) !== normalizeAssigneeIds(initialAssignees);

    setSaving(true);
    setError('');
    try {
      let latestVersion = rowVersion;
      // 若解除了父工单关联，先执行 DETACH 以便后续可修改所属项目
      if (parentKey !== initialParentKey && !parentKey) {
        const pRes = await api.post<Issue>(
          `/api/issues/${issue.id}/parent`,
          { action: 'DETACH', parentKey: null },
          { 'If-Match': String(latestVersion) },
        );
        latestVersion = pRes.rowVersion;
        setRowVersion(latestVersion);
      }

      const patchPayload: Record<string, unknown> = {
        projectId: activeProjectId || undefined,
        title: title.trim(),
        description,
        type,
        priority,
        env,
        versionTag,
        startDate: startDate || null,
        dueDate: dueDate || null,
        notifyEnabled,
        useProjectWorkflow: false,
        skipNotify: statusChanged || assigneesChanged,
      };
      if (imagesLoaded || imagesDirty) {
        patchPayload.images = images;
      }
      const updated = await api.patch<Issue>(`/api/issues/${issue.id}`, patchPayload, {
        'If-Match': String(latestVersion),
      });
      latestVersion = updated.rowVersion;
      setRowVersion(latestVersion);

      // 若新挂靠了父工单，在基础信息保存后执行 ATTACH
      if (parentKey !== initialParentKey && parentKey) {
        const pRes = await api.post<Issue>(
          `/api/issues/${issue.id}/parent`,
          { action: 'ATTACH', parentKey },
          { 'If-Match': String(latestVersion) },
        );
        latestVersion = pRes.rowVersion;
        setRowVersion(latestVersion);
      }

      if (statusChanged) {
        const tRes = await api.post<Issue>(
          `/api/issues/${issue.id}/transitions`,
          {
            target: draftStatus,
            note: draftStatus === 'RESOLVED' ? resolutionNote.trim() : '',
            allowCustomJump: true,
            customAssignees: selectedAssignees,
          },
          { 'If-Match': String(latestVersion) },
        );
        if (tRes?.rowVersion) setRowVersion(tRes.rowVersion);
      } else if (assigneesChanged) {
        const aRes = await api.put<Issue>(
          `/api/issues/${issue.id}/assignees`,
          { assignees: selectedAssignees },
          { 'If-Match': String(latestVersion) },
        );
        if (aRes?.rowVersion) setRowVersion(aRes.rowVersion);
      }

      if (versionTag.trim()) {
        rememberProjectVersion(activeProjectId, versionTag);
      }
      onSaved?.(`已保存工单 #${issue.id}`);
      onClose();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        const latestVer = Number((err.detail as Record<string, unknown> | undefined)?.latestRowVersion);
        if (Number.isFinite(latestVer) && latestVer > 0) {
          setRowVersion(latestVer);
          setError('检测到工单版本已更新，已自动同步最新版本号，请重新点击保存');
        } else {
          setError(err.message);
        }
      } else {
        setError(err instanceof ApiError ? err.message : '保存失败，请重试');
      }
    } finally {
      setSaving(false);
    }
  };

  const handleSubmitComment = async () => {
    if (!issue || commentSubmitting) return;
    const text = commentText.trim();
    if (!text) {
      setCommentError('请输入评论内容');
      return;
    }
    setCommentSubmitting(true);
    setCommentError('');
    try {
      const res = await api.post<{
        eventId: number;
        type: string;
        operator: { id: string; name: string };
        sourceChannel: string;
        clientName: string;
        summary?: string;
        detail?: string;
        rowVersion?: number;
        createdAt: string;
      }>(`/api/issues/${issue.id}/comments`, { content: text });

      setCommentText('');
      setCommentExpanded(false);
      if (res?.rowVersion) setRowVersion(res.rowVersion);
      await reloadDetail(false);
      onSaved?.('评论已发布');
    } catch (err) {
      setCommentError(err instanceof ApiError ? err.message : '发布评论失败，请重试');
    } finally {
      setCommentSubmitting(false);
    }
  };

  const closedKids = children.filter((c) => c.isDone).length;

  return (
    <div className="fixed inset-0 z-50">
      <div onClick={onClose} className="absolute inset-0 bg-slate-900/30 backdrop-blur-[1px] transition-opacity" />
      <div className="absolute inset-y-0 right-0 w-full lg:w-2/3 bg-white shadow-2xl border-l border-slate-200 flex flex-col">
        {/* 抽屉顶部 */}
        <div className="h-14 px-5 border-b border-slate-200/80 flex items-center justify-between shrink-0 bg-slate-50/50">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="font-mono text-xs font-bold px-2 py-1 rounded-md bg-slate-200/80 text-slate-800 shrink-0">
              #{issue?.id ?? issueKey}
            </span>
            <span className="text-xs font-medium text-slate-500 truncate">{project?.name || issue?.projectId || '加载中...'}</span>
            {loadingMain && <span className="text-[10px] text-indigo-500 animate-pulse">加载详情中...</span>}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              onClick={onClose}
              title="关闭抽屉 (ESC)"
              className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-200/60 rounded-lg transition-colors"
            >
              <svg className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          </div>
        </div>

        {/* 抽屉主体：左右 2:1 比例布局（打开即编辑） */}
        <form onSubmit={handleSave} className="flex-1 min-h-0 flex flex-col">
          <div className="flex-1 min-h-0 overflow-y-auto lg:overflow-hidden flex flex-col lg:flex-row">
            {/* 左侧主内容区 (2/3) */}
            <div className="w-full lg:w-2/3 flex-1 min-h-0 lg:overflow-hidden p-6 flex flex-col gap-4 border-b lg:border-b-0 lg:border-r border-slate-200/80">
              {error && (
                <div className="shrink-0 p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-medium">
                  {error}
                </div>
              )}

              {parent && (
                <div className="shrink-0 p-3 rounded-xl bg-indigo-50/70 border border-indigo-200/80 flex items-center gap-2.5">
                  <svg className="w-4 h-4 text-indigo-500 shrink-0" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M8 7h12m0 0l-4-4m4 4l-4 4m0 6H4m0 0l4 4m-4-4l4-4" />
                  </svg>
                  <div className="min-w-0 flex-1 text-xs text-slate-600">
                    <span className="text-slate-500">父工单</span>
                    <button
                      type="button"
                      onClick={() => onOpenKey(String(parent.id))}
                      className="font-mono font-semibold text-indigo-700 hover:text-indigo-900 ml-1"
                    >
                      #{parent.id}
                    </button>
                    <span className="text-slate-500 ml-1 truncate">{parent.title}</span>
                  </div>
                </div>
              )}

              {children.length > 0 && (
                <div className="shrink-0 p-4 rounded-xl bg-white border border-slate-200/80 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500 shrink-0">原子项</h3>
                      <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-600 shrink-0">
                        {closedKids}/{children.length} 已完成
                      </span>
                    </div>
                  </div>
                  <div className="max-h-32 overflow-y-auto space-y-1.5">
                    {children.map((c) => {
                      const cst = getStatusMeta(c.status, projects, c.projectId, workflowTemplates, false, c.type, statusEnums);
                      return (
                        <button
                          key={c.id}
                          type="button"
                          onClick={() => onOpenKey(String(c.id))}
                          className="w-full flex items-center justify-between gap-2 px-3 py-2 rounded-lg border border-slate-100 hover:border-indigo-200 hover:bg-indigo-50/40 text-left transition-colors"
                        >
                          <span className="flex items-center gap-2 min-w-0">
                            <span className="font-mono text-xs font-semibold text-indigo-600 shrink-0">#{c.id}</span>
                            <span className="text-xs text-slate-700 truncate">{c.title}</span>
                          </span>
                          <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium shrink-0 ${cst.bg} ${cst.text}`}>
                            <span className={`w-1.5 h-1.5 rounded-full ${cst.dot}`} />
                            {cst.label}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* 工单标题（直接编辑） */}
              <div className="shrink-0">
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  工单标题 <span className="text-rose-500">*</span>
                </label>
                <input
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  required
                  placeholder="请输入工单标题"
                  className="w-full px-3.5 py-2.5 text-base font-semibold bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:bg-white focus:border-indigo-500"
                />
              </div>

              {/* 问题描述（占剩余高度一半，超出内部滚动） */}
              <div className="flex-1 min-h-[260px] lg:min-h-0 flex flex-col">
                <label className="shrink-0 block text-xs font-semibold text-slate-700 mb-1.5">问题描述</label>
                <MarkdownEditor
                  value={description}
                  onChange={setDescription}
                  fillHeight
                  placeholder="支持 Markdown 语法，可直接粘贴或拖拽截图自动上传..."
                  onInsertTemplate={() =>
                    setDescription((prev) => (prev.trim() ? prev.trimEnd() + '\n\n' : '') + (TEMPLATES[type] || TEMPLATES.BUG))
                  }
                  onUploadError={setError}
                />
              </div>

              {/* 变更历史 + 底部添加评论（占剩余高度一半，铺满底部并内部滚动） */}
              <div className="flex-1 min-h-[260px] lg:min-h-0 flex flex-col">
                <h3 className="shrink-0 text-xs font-semibold uppercase tracking-wider text-slate-500 mb-2 flex items-center gap-2">
                  <span>变更历史 (issue_event)</span>
                  <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 text-[10px]">
                    {!isDetailReady && loadingMain ? '…' : events.length}
                  </span>
                </h3>

                <div className="flex-1 min-h-0 rounded-xl border border-slate-200/80 bg-slate-50/40 overflow-hidden flex flex-col">
                  <div className="flex-1 min-h-0 overflow-y-auto p-3.5 pr-3">
                    {!isDetailReady && loadingMain ? (
                      <div className="space-y-3.5 animate-pulse">
                        {[0, 1, 2].map((i) => (
                          <div key={i} className="flex items-center gap-3">
                            <div className="w-6 h-6 rounded-full bg-slate-200 shrink-0" />
                            <div className="flex-1 space-y-1.5">
                              <div className="h-3 bg-slate-200/80 rounded w-2/3" />
                              <div className="h-2.5 bg-slate-100 rounded w-1/3" />
                            </div>
                          </div>
                        ))}
                      </div>
                    ) : events.length > 0 ? (
                      <div className="space-y-4 relative before:absolute before:left-[11px] before:top-2 before:bottom-2 before:w-px before:bg-slate-200">
                        {events.map((ev) => (
                          <div key={ev.id} className="relative pl-8">
                            <span
                              className={`absolute left-0 top-0.5 w-6 h-6 rounded-full ${empAvatar(ev.operator.id)} text-white text-[10px] font-bold flex items-center justify-center ring-4 ring-white`}
                            >
                              {ev.operator.name?.[0] || '系'}
                            </span>
                            <div className="flex flex-wrap items-center gap-2 text-xs">
                              <span className="font-semibold text-slate-800">{ev.operator.name}</span>
                              <span className="text-slate-600">{ev.summary}</span>
                              {ev.sourceChannel !== 'WEB' && (
                                <span className="px-1.5 py-0.5 rounded bg-violet-50 text-violet-700 text-[10px] font-medium">
                                  {ev.sourceChannel}
                                </span>
                              )}
                              {ev.isAuto && (
                                <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-500 text-[10px]">系统自动</span>
                              )}
                              <span className="text-[11px] text-slate-400 font-mono ml-auto">
                                {formatLocalDateTime(ev.createdAt)}
                              </span>
                            </div>
                            {ev.detail && (
                              <div className="mt-1.5 p-2.5 rounded-lg bg-white border border-slate-200/70 text-xs text-slate-700 whitespace-pre-wrap leading-relaxed">
                                {ev.detail}
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div className="h-full flex items-center justify-center text-xs text-slate-400">暂无变更记录</div>
                    )}
                  </div>

                  {/* 底部添加评论输入区 */}
                  <div className="shrink-0 border-t border-slate-200/80 bg-white p-3">
                    {!commentExpanded ? (
                      <div
                        onClick={() => {
                          setCommentExpanded(true);
                          setTimeout(() => commentTextareaRef.current?.focus(), 0);
                        }}
                        className="flex items-center gap-2 px-3 py-2 rounded-lg border border-slate-200 bg-slate-50/70 hover:border-indigo-300 hover:bg-white cursor-text transition-colors"
                      >
                        <span className="text-xs text-slate-400 flex-1">添加评论...</span>
                        <svg className="w-4 h-4 text-slate-400" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" d="M12 19l9 2-9-18-9 18 9-2zm0 0v-8" />
                        </svg>
                      </div>
                    ) : (
                      <div className="space-y-2">
                        <textarea
                          ref={commentTextareaRef}
                          rows={3}
                          value={commentText}
                          onChange={(e) => {
                            setCommentText(e.target.value);
                            if (commentError) setCommentError('');
                          }}
                          onKeyDown={(e) => {
                            if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                              e.preventDefault();
                              void handleSubmitComment();
                            }
                          }}
                          placeholder="输入评论内容...（支持 Ctrl/Cmd + Enter 提交）"
                          className="w-full p-2.5 text-xs bg-white border border-indigo-400 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-100 resize-y"
                        />
                        {commentError && <p className="text-[11px] text-rose-600 font-medium">{commentError}</p>}
                        <div className="flex items-center justify-end gap-2">
                          <button
                            type="button"
                            disabled={commentSubmitting}
                            onClick={() => {
                              setCommentExpanded(false);
                              setCommentText('');
                              setCommentError('');
                            }}
                            className="px-3 py-1.5 text-xs font-medium text-slate-600 border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors"
                          >
                            取消
                          </button>
                          <button
                            type="button"
                            disabled={commentSubmitting || !commentText.trim()}
                            onClick={() => void handleSubmitComment()}
                            className="px-3.5 py-1.5 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg shadow-2xs transition-colors disabled:opacity-50"
                          >
                            {commentSubmitting ? '提交中...' : '提交'}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>

            {/* 右侧属性与状态指派区 (1/3) */}
            <div className="w-full lg:w-1/3 shrink-0 lg:overflow-y-auto p-5 bg-slate-50/40 space-y-4">
              {!issue ? (
                <div className="bg-white p-4 rounded-xl border border-slate-200/80 space-y-4 animate-pulse">
                  {[0, 1, 2, 3, 4].map((i) => (
                    <div key={i} className="space-y-1.5">
                      <div className="h-3 bg-slate-100 rounded w-16" />
                      <div className="h-8 bg-slate-200/70 rounded-lg w-full" />
                    </div>
                  ))}
                </div>
              ) : (
                <>
                  {/* 1. 基本属性卡片 */}
                  <div className="bg-white p-4 rounded-xl border border-slate-200/80 space-y-3.5">
                    <div>
                      <label className="block text-xs font-semibold text-slate-500 mb-1">
                        所属项目
                        {parentKey && <span className="text-indigo-500 font-normal ml-1">（已继承父单项目）</span>}
                      </label>
                      <ProjectTreeSelect
                        mode="single"
                        projects={projects}
                        value={activeProjectId || null}
                        onChange={(val) => {
                          if (val && !parentKey) {
                            const nextPid = String(val);
                            setSelectedProjectId(nextPid);
                            const nextLatest = getProjectVersions(nextPid, projects, allIssues)[0] || '';
                            setVersionTag(nextLatest);
                          }
                        }}
                        allowEmpty={false}
                        disabled={!!parentKey}
                        placeholder="选择所属项目"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-slate-500 mb-1">
                        父工单 <span className="text-slate-400 font-normal">(可选)</span>
                      </label>
                      <CustomSelect
                        value={parentKey}
                        options={parentOptions}
                        onChange={(nextPk) => {
                          setParentKey(nextPk);
                          if (nextPk) {
                            const pIss = allIssues.find((i) => String(i.id) === String(nextPk) || i.key === nextPk);
                            if (pIss) {
                              const nextPid = String(pIss.projectId);
                              setSelectedProjectId(nextPid);
                              if (nextPid !== activeProjectId) {
                                setVersionTag(getProjectVersions(nextPid, projects, allIssues)[0] || '');
                              }
                            }
                          }
                        }}
                        searchable
                        searchPlaceholder="搜索工单编号或标题..."
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-slate-500 mb-1">工单类型</label>
                      <CustomSelect value={type} options={typeOptions} onChange={setType} />
                    </div>

                    <div className="grid grid-cols-2 gap-2.5">
                      {type === 'BUG' && (
                        <div>
                          <label className="block text-xs font-semibold text-slate-500 mb-1">环境</label>
                          <CustomSelect value={env} options={envOptions} onChange={(val) => setEnv(val as Issue['env'])} />
                        </div>
                      )}
                      <div className={type === 'BUG' ? '' : 'col-span-2'}>
                        <label className="block text-xs font-semibold text-slate-500 mb-1">版本号</label>
                        <VersionSelect
                          size="sm"
                          value={versionTag}
                          onChange={setVersionTag}
                          options={projectVersions}
                          scopeKey={activeProjectId || undefined}
                          latestVersion={latestProjectVersion}
                          allowManage={false}
                          allowClear={false}
                          placeholder="选择版本号"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-slate-500 mb-1">优先级</label>
                      <CustomSelect value={priority} options={priorityOptions} onChange={(val) => setPriority(val as Issue['priority'])} />
                    </div>

                    <div className="grid grid-cols-2 gap-2.5">
                      <div>
                        <label className="block text-xs font-semibold text-slate-500 mb-1">开始时间</label>
                        <DatePicker value={startDate} onChange={setStartDate} placeholder="选择开始日期" />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-500 mb-1">
                          截止日期 <span className="text-slate-400 font-normal">(可选)</span>
                        </label>
                        <DatePicker value={dueDate} onChange={setDueDate} placeholder="选择截止日期" />
                      </div>
                    </div>

                    <div className="pt-2 border-t border-slate-100 space-y-1.5 text-xs">
                      <div className="flex items-center justify-between">
                        <span className="text-slate-400">报告人</span>
                        <span className="font-medium text-slate-700">{issue.reporter.name}</span>
                      </div>
                      <div className="flex items-center justify-between">
                        <span className="text-slate-400">创建时间</span>
                        <span className="text-slate-600 font-mono text-[11px]">{formatLocalDateTime(issue.createdAt)}</span>
                      </div>
                    </div>
                  </div>

                  {/* 2. 当前状态与选择指派人卡片 */}
                  <div className="bg-white p-4 rounded-xl border border-slate-200/80 space-y-3.5">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-slate-500">当前状态</span>
                      <span className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold ${stMeta.bg} ${stMeta.text}`}>
                        <span className={`w-1.5 h-1.5 rounded-full ${stMeta.dot}`} />
                        {stMeta.label}
                      </span>
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-slate-500 mb-1">切换状态</label>
                      <CustomSelect value={draftStatus} options={statusOptions} onChange={setDraftStatus} />
                    </div>

                    {draftStatus === 'RESOLVED' && (
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          解决说明 <span className="text-slate-400 font-normal">（选填）</span>
                        </label>
                        <textarea
                          rows={3}
                          value={resolutionNote}
                          onChange={(e) => setResolutionNote(e.target.value)}
                          placeholder="请说明根因、修复方案或关联版本，必填..."
                          className="w-full p-2.5 text-xs bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:bg-white focus:border-indigo-500"
                        />
                      </div>
                    )}

                    <div className="pt-2 border-t border-slate-100">
                      <UnifiedPeoplePicker
                        employees={employees}
                        projects={projects}
                        tags={tags}
                        scopeProjectId={primaryPid}
                        selected={selectedAssignees}
                        onChange={setSelectedAssignees}
                        label="选择指派人"
                      />
                    </div>
                  </div>

                  {/* 3. 消息通知开关 */}
                  <div className="bg-white p-4 rounded-xl border border-slate-200/80 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-slate-700">是否发送消息通知</div>
                      <p className="text-[11px] text-slate-400 mt-0.5">开启后，保存时将通知所选指派人</p>
                    </div>
                    <label className="relative inline-flex items-center cursor-pointer shrink-0">
                      <input
                        type="checkbox"
                        checked={notifyEnabled}
                        onChange={(e) => setNotifyEnabled(e.target.checked)}
                        className="sr-only peer"
                      />
                      <div className="w-9 h-5 bg-slate-200 rounded-full peer peer-checked:bg-indigo-600 peer-focus:ring-2 peer-focus:ring-indigo-200 after:content-[''] after:absolute after:top-0.5 after:left-[2px] after:bg-white after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:after:translate-x-4" />
                    </label>
                  </div>
                </>
              )}
            </div>
          </div>

          {/* 底部固定操作栏 */}
          <div className="px-6 py-3.5 border-t border-slate-200/80 bg-white flex items-center justify-end gap-2.5 shrink-0">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-sm font-medium text-slate-600 hover:bg-slate-100 rounded-lg transition-colors"
            >
              关闭
            </button>
            <button
              type="submit"
              disabled={saving || loadingMain || uploadingImages || !issue}
              className="px-5 py-2 text-sm font-semibold text-white bg-indigo-600 hover:bg-indigo-700 rounded-lg shadow-sm transition-colors disabled:opacity-50"
            >
              {uploadingImages ? '附件上传中...' : loadingMain ? '加载中...' : saving ? '保存中...' : '保存修改'}
            </button>
          </div>
        </form>
      </div>

      {/* 原图放大灯箱 */}
      {lightboxIdx !== null && images[lightboxIdx] && (
        <div
          onClick={() => setLightboxIdx(null)}
          className="fixed inset-0 z-[70] bg-slate-950/90 backdrop-blur-xs flex flex-col items-center justify-center p-4"
        >
          <div className="absolute top-4 right-5 flex items-center gap-3 text-white">
            <span className="text-xs font-mono opacity-80">
              {images[lightboxIdx].name} ({lightboxIdx + 1}/{images.length})
            </span>
            <button
              type="button"
              onClick={() => setLightboxIdx(null)}
              className="w-9 h-9 rounded-full bg-white/15 hover:bg-white/25 text-white text-lg flex items-center justify-center"
            >
              ×
            </button>
          </div>
          <div onClick={(e) => e.stopPropagation()} className="relative max-w-[92vw] max-h-[86vh] flex items-center justify-center">
            <img
              src={fullCache[lightboxIdx] || images[lightboxIdx].thumbUrl || images[lightboxIdx].dataUrl}
              alt={images[lightboxIdx].name}
              className="max-w-[92vw] max-h-[84vh] object-contain rounded-lg shadow-2xl"
            />
            {fullLoading && !fullCache[lightboxIdx] && (
              <div className="absolute bottom-3 left-1/2 -translate-x-1/2 px-3 py-1 rounded-full bg-black/70 text-white text-xs">
                正在加载高清原图...
              </div>
            )}
          </div>
          {images.length > 1 && (
            <div onClick={(e) => e.stopPropagation()} className="mt-4 flex items-center gap-3">
              <button
                type="button"
                onClick={() => openLightbox((lightboxIdx - 1 + images.length) % images.length)}
                className="px-3.5 py-1.5 rounded-lg bg-white/15 hover:bg-white/25 text-white text-xs font-medium"
              >
                ← 上一张
              </button>
              <button
                type="button"
                onClick={() => openLightbox((lightboxIdx + 1) % images.length)}
                className="px-3.5 py-1.5 rounded-lg bg-white/15 hover:bg-white/25 text-white text-xs font-medium"
              >
                下一张 →
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
