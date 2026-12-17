import React, {useEffect, useMemo, useRef, useState} from 'react';
import {api, ApiError, getOperatorId} from '../api/client';
import {Employee, Issue, Project, Tag, WorkflowNode, WorkflowTemplate} from '../types';
import {getSafeNodeLabel, getStatusMeta, PRIORITY_META, TYPE_META} from '../utils/constants';
import {buildParentIssueOptions} from '../utils/issueTree';
import {CustomSelect, SelectOption} from './CustomSelect';
import {DatePicker} from './DatePicker';
import {ProjectTreeSelect} from './ProjectTreeSelect';
import {UnifiedPeoplePicker} from './UnifiedPeoplePicker';
import {getProjectVersions, rememberProjectVersion, VersionSelect} from './VersionSelect';
import MarkdownEditor from './MarkdownEditor';

interface Props {
  projects: Project[];
  employees: Employee[];
  tags: Tag[];
  workflowTemplates?: WorkflowTemplate[];
  statusEnums?: WorkflowNode[];
  allIssues: Issue[];
  parentIssue?: Issue | null;
  editingIssue?: Issue | null;
  editingDetailLoaded?: boolean;
  defaultProjectId: string;
  onClose: () => void;
  onSuccess: (msg: string) => void;
}

const TEMPLATES: Record<string, string> = {
  BUG:
    '【问题背景 / 影响范围】\n简要说明触发场景及受影响的用户/模块：\n\n【复现环境】\n- 设备/终端：\n- 系统/固件版本：\n- 复现概率：必现 / 偶现（约 ___%）\n\n【复现步骤】\n1. \n2. \n3. \n\n【预期结果】\n\n【实际结果】\n\n【排查线索 / 日志与截图】\n- TraceId / 日志时间点：',
  REQUIREMENT:
    '【功能域】\n\n【功能点】\n\n【功能说明】\n\n【功能细分】\n1. \n2. ',
  TASK: '【任务目标】\n\n【执行拆解】\n1. \n2. \n\n【交付物 / 验收标准】\n',
  SUGGESTION: '【现状痛点】\n\n【优化建议】\n1. \n2. \n\n【预期收益】\n',
};

function normalizeAssigneeList(list: { id: string; isPrimary: boolean }[]): string {
  return list.map((a) => `${String(a.id)}:${a.isPrimary ? '1' : '0'}`).join(',');
}

export const IssueFormModal: React.FC<Props> = ({
  projects,
  employees,
  tags,
  workflowTemplates = [],
  statusEnums = [],
  allIssues,
  parentIssue,
  editingIssue,
  editingDetailLoaded,
  defaultProjectId,
  onClose,
  onSuccess,
}) => {
  const isEdit = !!editingIssue;
  const matchedDefaultProj =
    defaultProjectId !== 'ALL' ? projects.find((p) => String(p.id) === String(defaultProjectId)) : undefined;
  const initProjects = parentIssue
    ? [parentIssue.projectId]
    : editingIssue
      ? [editingIssue.projectId]
      : matchedDefaultProj
        ? [matchedDefaultProj.id]
        : defaultProjectId !== 'ALL'
          ? [defaultProjectId]
          : projects[0]
            ? [projects[0].id]
            : [];

  const [selectedProjects, setSelectedProjects] = useState<string[]>(initProjects);

  const initialParentKey = parentIssue
    ? String(parentIssue.id)
    : editingIssue?.parentIssueId
      ? String(editingIssue.parentIssueId)
      : '';
  const [parentKey, setParentKey] = useState(initialParentKey);

  const [type, setType] = useState<Issue['type']>(editingIssue?.type || 'BUG');
  const [title, setTitle] = useState(editingIssue?.title || '');
  const [description, setDescription] = useState(editingIssue?.description || '');
  const [priority, setPriority] = useState<Issue['priority']>(editingIssue?.priority || 'P2');
  const [env, setEnv] = useState<Issue['env']>(editingIssue?.env || 'TEST');
  const [versionTag, setVersionTag] = useState(
    (editingIssue?.versionTag || '').trim() || getProjectVersions(initProjects[0], projects, allIssues)[0] || '',
  );
  const versionManualRef = useRef(false);
  const prevPrimaryPidRef = useRef<string>(String(initProjects[0] || ''));
  const [startDate, setStartDate] = useState(editingIssue?.startDate || new Date().toISOString().split('T')[0]);
  const [dueDate, setDueDate] = useState(editingIssue?.dueDate || '');
  const [notifyEnabled, setNotifyEnabled] = useState(editingIssue ? editingIssue.notifyEnabled : true);
  const [images, setImages] = useState<{ name: string; url?: string; thumbUrl?: string; dataUrl: string; contentType?: string; size?: number; storage?: string }[]>(editingIssue?.images || []);
  const [imagesLoaded, setImagesLoaded] = useState<boolean>(!editingIssue);
  const [imagesDirty, setImagesDirty] = useState<boolean>(false);
  const [uploadingImages, setUploadingImages] = useState<boolean>(false);

  // 状态枚举 & 指派人（新增与编辑统一）
  const [draftStatus, setDraftStatus] = useState<string>(editingIssue?.status || 'OPEN');
  const [resolutionNote, setResolutionNote] = useState(editingIssue?.resolutionNote || '');
  const initialAssignees = useMemo(
    () => (editingIssue?.assignees || []).map((a) => ({ id: String(a.id), isPrimary: Boolean(a.isPrimary) })),
    [editingIssue?.id],
  );
  const [selectedAssignees, setSelectedAssignees] = useState<{ id: string; isPrimary: boolean }[]>(initialAssignees);

  const [rowVersion, setRowVersion] = useState<number>(editingIssue?.rowVersion ?? 1);
  const [loadingDetail, setLoadingDetail] = useState<boolean>(!!editingIssue && !editingDetailLoaded);
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // 编辑时优先复用详情抽屉已拉取的文本/版本号，避免重复请求；仅按需异步拉取图片
  useEffect(() => {
    if (!editingIssue) {
      setLoadingDetail(false);
      setImagesLoaded(true);
      return;
    }
    let active = true;
    setImagesDirty(false);

    const loadImagesIfNeeded = (count: number) => {
      if (count > 0) {
        setImagesLoaded(false);
        api
          .get<{ items: { name: string; thumbUrl?: string; dataUrl: string }[] }>(`/api/issues/${editingIssue.id}/images?mode=full`)
          .then((imgRes) => {
            if (!active) return;
            setImages(imgRes.items || []);
            setImagesLoaded(true);
          })
          .catch(() => {
            if (active) setImagesLoaded(false);
          });
      } else {
        setImages([]);
        setImagesLoaded(true);
      }
    };

    if (editingDetailLoaded) {
      setLoadingDetail(false);
      const preloaded = (editingIssue.images || []).filter((im) => im && (im.url || im.dataUrl));
      if (preloaded.length > 0 && preloaded.length >= (editingIssue.imageCount ?? 0)) {
        setImages(preloaded);
        setImagesLoaded(true);
      } else {
        loadImagesIfNeeded(editingIssue.imageCount ?? 0);
      }
      return () => {
        active = false;
      };
    }

    setLoadingDetail(true);
    setImagesLoaded(false);
    api
      .get<{ issue: Issue }>(`/api/issues/${editingIssue.id}?includeImages=false`)
      .then((res) => {
        if (!active || !res?.issue) return;
        const full = res.issue;
        setDescription(full.description || '');
        setResolutionNote(full.resolutionNote || '');
        setRowVersion(full.rowVersion);
        if (full.assignees) {
          setSelectedAssignees(full.assignees.map((a) => ({ id: String(a.id), isPrimary: Boolean(a.isPrimary) })));
        }
        if (!versionManualRef.current) {
          const projLatest = getProjectVersions(full.projectId, projects, allIssues)[0] || '';
          const nextVer = (full.versionTag || '').trim() || projLatest;
          if (nextVer) setVersionTag(nextVer);
        }
        setLoadingDetail(false);
        loadImagesIfNeeded(full.imageCount ?? 0);
      })
      .catch(() => {
        if (active) setLoadingDetail(false);
      });
    return () => {
      active = false;
    };
  }, [editingIssue?.key, editingDetailLoaded]);

  const primaryPid = selectedProjects[0] || projects[0]?.id || 'PUB';
  const primaryProject = projects.find((p) => String(p.id) === String(primaryPid));
  const projectVersions = useMemo(
    () => getProjectVersions(primaryPid, projects, allIssues),
    [primaryPid, projects, allIssues],
  );
  const latestProjectVersion = projectVersions[0] || '';

  // 切换所属项目时自动拉取并默认展示该项目最新版本号；编辑工单无版本号时亦自动补齐
  useEffect(() => {
    const curPidStr = String(primaryPid || '');
    const pidChanged = prevPrimaryPidRef.current !== curPidStr;
    if (pidChanged) {
      prevPrimaryPidRef.current = curPidStr;
      if (!isEdit) {
        versionManualRef.current = false;
        setVersionTag(latestProjectVersion);
        return;
      }
    }
    if (versionManualRef.current) return;
    if (!isEdit) {
      setVersionTag(latestProjectVersion);
    } else if (!versionTag && latestProjectVersion) {
      setVersionTag(latestProjectVersion);
    }
  }, [isEdit, primaryPid, latestProjectVersion]);

  const typeWorkflowTemplate = useMemo(
    () => workflowTemplates.find((t) => t.issueType === type) || null,
    [workflowTemplates, type],
  );
  const statusNodes = useMemo(() => {
    const nodes = typeWorkflowTemplate?.nodes?.length ? typeWorkflowTemplate.nodes : primaryProject?.workflow || [];
    return nodes.filter((n) => n.enabled !== false);
  }, [typeWorkflowTemplate, primaryProject]);

  // 新建工单时若默认状态不在当前状态枚举中，自动切到第一个启用状态
  useEffect(() => {
    if (isEdit || statusNodes.length === 0) return;
    if (!statusNodes.some((n) => n.status === draftStatus)) {
      setDraftStatus(statusNodes[0].status);
    }
  }, [isEdit, statusNodes, draftStatus]);

  const stMeta = useMemo(
    () => getStatusMeta(draftStatus, projects, primaryPid, workflowTemplates, false, type, statusEnums),
    [draftStatus, projects, primaryPid, workflowTemplates, type, statusEnums],
  );

  const statusOptions = useMemo<SelectOption[]>(() => {
    const opts = statusNodes.map((n) => {
      const m = getStatusMeta(n.status, projects, primaryPid, workflowTemplates, false, type, statusEnums);
      return {
        value: n.status,
        label: getSafeNodeLabel(n),
        dotClass: m.dot,
      };
    });
    if (draftStatus && !opts.some((o) => o.value === draftStatus)) {
      opts.unshift({ value: draftStatus, label: stMeta.label, dotClass: stMeta.dot });
    }
    return opts;
  }, [statusNodes, draftStatus, stMeta, projects, primaryPid, workflowTemplates, type, statusEnums]);

  const onParentChange = (nextParentKey: string) => {
    setParentKey(nextParentKey);
    if (nextParentKey) {
      const pIss = allIssues.find((i) => String(i.id) === String(nextParentKey) || i.key === nextParentKey);
      if (pIss) setSelectedProjects([pIss.projectId]);
    }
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

  const saveEdit = async () => {
    if (!editingIssue || submitting || loadingDetail) return;
    if (!title.trim()) {
      setError('请填写工单标题');
      return;
    }
    const statusChanged = draftStatus !== editingIssue.status;
    const assigneesChanged =
      normalizeAssigneeList(selectedAssignees) !== normalizeAssigneeList(initialAssignees);

    setSubmitting(true);
    setError('');
    try {
      // 1. 更新基础属性
      const patchPayload: Record<string, unknown> = {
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
      const updated = await api.patch<Issue>(`/api/issues/${editingIssue.id}`, patchPayload, {
        'If-Match': String(rowVersion),
      });
      let latestVersion = updated.rowVersion;
      setRowVersion(latestVersion);

      // 2. 若父工单变更，同步挂靠/移出
      if (parentKey !== initialParentKey) {
        const pRes = await api.post<Issue>(
          `/api/issues/${editingIssue.id}/parent`,
          {
            action: parentKey ? 'ATTACH' : 'DETACH',
            parentKey: parentKey || null,
          },
          { 'If-Match': String(latestVersion) },
        );
        latestVersion = pRes.rowVersion;
        setRowVersion(latestVersion);
      }

      // 3. 若状态变更，执行状态变更并同步指派人；若仅指派人变更，调用指派接口记录变更历史
      if (statusChanged) {
        const tRes = await api.post<Issue>(
          `/api/issues/${editingIssue.id}/transitions`,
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
          `/api/issues/${editingIssue.id}/assignees`,
          { assignees: selectedAssignees },
          { 'If-Match': String(latestVersion) },
        );
        if (aRes?.rowVersion) setRowVersion(aRes.rowVersion);
      }

      if (versionTag.trim()) {
        rememberProjectVersion(editingIssue.projectId, versionTag);
      }
      onSuccess(`已更新工单 #${editingIssue.id}`);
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
        setError(err instanceof ApiError ? err.message : '操作失败');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) {
      setError('请填写工单标题');
      return;
    }
    if (isEdit && editingIssue) {
      await saveEdit();
      return;
    }
    setSubmitting(true);
    setError('');
    try {
      const finalProjectIds = selectedProjects.length > 0 ? selectedProjects : [];
      const res = await api.post<{ key: string; createdItems: Issue[] }>('/api/issues', {
        projectIds: finalProjectIds,
        parentKey: parentKey || null,
        type,
        title: title.trim(),
        description,
        priority,
        env,
        versionTag,
        startDate: startDate || null,
        dueDate: dueDate || null,
        assignees: selectedAssignees,
        useWorkflowDefault: false,
        flowMode: 'KEEP',
        status: draftStatus,
        resolutionNote: draftStatus === 'RESOLVED' ? resolutionNote.trim() : '',
        notifyEnabled,
        useProjectWorkflow: false,
        images,
      });
      if (versionTag.trim()) {
        for (const item of res.createdItems) {
          rememberProjectVersion(item.projectId, versionTag);
        }
      }
      const ids = res.createdItems.map((i) => `#${i.id}`).join('、');
      onSuccess(`已创建工单 ${ids}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '操作失败');
    } finally {
      setSubmitting(false);
    }
  };

  const currentUserId = getOperatorId();
  const parentOptions = useMemo<SelectOption[]>(
    () => buildParentIssueOptions(allIssues, editingIssue?.id, { creatorId: currentUserId, keepParentId: initialParentKey }),
    [allIssues, editingIssue?.id, currentUserId, initialParentKey],
  );

  const typeOptions = useMemo<SelectOption[]>(() => {
    const list = workflowTemplates.length > 0
      ? workflowTemplates
      : [
          { issueType: 'BUG', name: '缺陷 (Bug)' },
          { issueType: 'REQUIREMENT', name: '需求' },
          { issueType: 'TASK', name: '任务' },
          { issueType: 'SUGGESTION', name: '优化建议' },
        ];
    return list.map((t) => {
      const meta = TYPE_META[t.issueType];
      return {
        value: t.issueType,
        label: t.name,
        dotClass: meta?.bar || 'bg-violet-500',
      };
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

  return (
    <div
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 flex items-stretch justify-end bg-slate-900/35 backdrop-blur-[1px]"
    >
      <div className="bg-white shadow-2xl border-l border-slate-200 w-full lg:w-2/3 h-full flex flex-col overflow-hidden">
        {/* 顶部栏 */}
        <div className="h-14 px-5 border-b border-slate-200/80 flex items-center justify-between shrink-0 bg-slate-50/50">
          <div className="flex items-center gap-2.5">
            <span className="w-2.5 h-2.5 rounded-full bg-indigo-600" />
            <h2 className="text-base font-semibold text-slate-900">
              {isEdit ? `编辑工单 #${editingIssue.id}` : parentIssue ? `新建原子子单（父单 #${parentIssue.id}）` : '新增工单'}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            title="关闭抽屉 (ESC)"
            className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-200/60 rounded-lg transition-colors"
          >
            <svg className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        {/* 主体表单：左右 2:1 布局 */}
        <form onSubmit={submit} className="flex-1 min-h-0 flex flex-col">
          <div className="flex-1 min-h-0 overflow-y-auto lg:overflow-hidden flex flex-col lg:flex-row">
            {/* 左侧主内容区 (2/3) */}
            <div className="w-full lg:w-2/3 flex-1 min-h-0 lg:overflow-hidden p-6 flex flex-col gap-5 border-b lg:border-b-0 lg:border-r border-slate-200/80">
              {error && <div className="shrink-0 p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-medium">{error}</div>}

              <div className="shrink-0">
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  工单标题 <span className="text-rose-500">*</span>
                </label>
                <input
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  required
                  placeholder="简明扼要描述问题现象，如：iOS 端蓝牙断连后无法自动重连"
                  className="w-full px-3.5 py-2.5 text-base font-semibold bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:bg-white focus:border-indigo-500"
                />
              </div>

              <div className="flex-1 min-h-[280px] lg:min-h-0 flex flex-col">
                <label className="shrink-0 block text-xs font-semibold text-slate-700 mb-1.5">问题描述</label>
                <MarkdownEditor
                  value={description}
                  onChange={setDescription}
                  fillHeight
                  placeholder="支持 Markdown 语法，可点击右上角「一键填充专业模板」，或直接粘贴 / 拖拽截图自动上传..."
                  onInsertTemplate={() =>
                    setDescription((prev) => (prev.trim() ? prev.trimEnd() + '\n\n' : '') + (TEMPLATES[type] || TEMPLATES.BUG))
                  }
                  onUploadError={setError}
                />
              </div>

            </div>

            {/* 右侧属性与指派区 (1/3)：属性卡片 → 状态与指派人卡片 → 通知开关 */}
            <div className="w-full lg:w-1/3 shrink-0 lg:overflow-y-auto p-5 bg-slate-50/40 space-y-4">
              {/* 1. 属性卡片 */}
              <div className="bg-white p-4 rounded-xl border border-slate-200/80 space-y-3.5">
                {/* 所属项目（下拉多选） */}
                <div
                  className={`relative rounded-xl transition-colors ${
                    !isEdit && selectedProjects.length === 0
                      ? 'p-2.5 -mx-1 bg-rose-50/60 border border-rose-300'
                      : ''
                  }`}
                >
                  <div className="flex items-center justify-between mb-1">
                    <label
                      className={`block text-xs font-semibold ${
                        !isEdit && selectedProjects.length === 0 ? 'text-rose-600' : 'text-slate-500'
                      }`}
                    >
                      所属项目 <span className={!isEdit && selectedProjects.length === 0 ? 'text-rose-400 font-normal' : 'text-slate-400 font-normal'}>(可选)</span>
                    </label>
                    {selectedProjects.length > 0 && (
                      <span className="text-[10px] font-medium text-indigo-600">
                        已选 {selectedProjects.length} 个{parentKey ? '（继承父单锁定）' : ''}
                      </span>
                    )}
                  </div>
                  <div className={!isEdit && selectedProjects.length === 0 ? '[&_button]:border-rose-300 [&_button]:bg-rose-50/30 [&_button_span.text-slate-400]:text-rose-500' : ''}>
                    <ProjectTreeSelect
                      mode="multiple"
                      projects={projects}
                      value={selectedProjects}
                      onChange={(next) => {
                        if (!parentKey && !isEdit) {
                          setSelectedProjects(next);
                        }
                      }}
                      disabled={!!parentKey || isEdit}
                      placeholder="未选项目，默认公共项目"
                    />
                  </div>
                  <p className={`text-[10px] mt-1 ${!isEdit && selectedProjects.length === 0 ? 'text-rose-500 font-medium' : 'text-slate-400'}`}>
                    {!isEdit && selectedProjects.length === 0
                      ? '未选项目，默认公共项目'
                      : '如不选择项目，将默认归入公共项目'}
                  </p>
                </div>

                {/* 父工单 */}
                <div>
                  <label className="block text-xs font-semibold text-slate-500 mb-1">
                    父工单 <span className="text-slate-400 font-normal">(可选)</span>
                  </label>
                  <CustomSelect
                    value={parentKey}
                    options={parentOptions}
                    onChange={onParentChange}
                    searchable
                    searchPlaceholder="搜索工单编号或标题..."
                  />
                  {parentKey && <p className="text-[10px] text-indigo-600 font-medium mt-1">已选父工单：项目锁定继承</p>}
                </div>

                {/* 工单类型 */}
                <div>
                  <label className="block text-xs font-semibold text-slate-500 mb-1">工单类型</label>
                  <CustomSelect value={type} options={typeOptions} onChange={setType} />
                </div>

                {/* 环境（仅 BUG 显示） + 版本号 */}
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
                      onChange={(val) => {
                        versionManualRef.current = true;
                        setVersionTag(val);
                      }}
                      options={projectVersions}
                      scopeKey={primaryPid ? String(primaryPid) : undefined}
                      latestVersion={latestProjectVersion}
                      allowManage={false}
                      allowClear={false}
                      placeholder="选择版本号"
                    />
                  </div>
                </div>

                {/* 优先级 */}
                <div>
                  <label className="block text-xs font-semibold text-slate-500 mb-1">优先级</label>
                  <CustomSelect value={priority} options={priorityOptions} onChange={(val) => setPriority(val as Issue['priority'])} />
                </div>

                {/* 开始时间 + 截止日期 */}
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
                  <CustomSelect
                    value={draftStatus}
                    options={statusOptions}
                    onChange={setDraftStatus}
                  />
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

              {/* 3. 底部：是否发送消息通知 */}
              <div className="bg-white p-4 rounded-xl border border-slate-200/80 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-slate-700">是否发送消息通知</div>
                  <p className="text-[11px] text-slate-400 mt-0.5">开启后，提交时将通知所选指派人</p>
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
            </div>
          </div>

          {/* 底部固定操作栏 */}
          <div className="px-6 py-3.5 border-t border-slate-200/80 bg-white flex items-center justify-end gap-2.5 shrink-0">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-sm font-medium text-slate-600 hover:bg-slate-100 rounded-lg transition-colors"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={submitting || loadingDetail || uploadingImages}
              className="px-5 py-2 text-sm font-semibold text-white bg-indigo-600 hover:bg-indigo-700 rounded-lg shadow-sm transition-colors disabled:opacity-50"
            >
              {uploadingImages ? '附件上传中...' : loadingDetail ? '加载详情中...' : submitting ? '提交中...' : isEdit ? '保存修改' : '创建并生成编号'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
