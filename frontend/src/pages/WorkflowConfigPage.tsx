import React, {useEffect, useState} from 'react';
import {api, ApiError} from '../api/client';
import {ConfirmDialog} from '../components/ConfirmDialog';
import {WorkflowEditor} from '../components/WorkflowEditor';
import {Employee, WorkflowNode, WorkflowTemplate} from '../types';

interface Props {
  employees: Employee[];
  onRefresh: (msg?: string) => void;
}

const TYPE_BADGE_MAP: Record<string, { badge: string; dot: string }> = {
  BUG: { badge: 'bg-rose-50 text-rose-700 border-rose-200', dot: 'bg-rose-500' },
  REQUIREMENT: { badge: 'bg-indigo-50 text-indigo-700 border-indigo-200', dot: 'bg-indigo-500' },
  TASK: { badge: 'bg-sky-50 text-sky-700 border-sky-200', dot: 'bg-sky-500' },
  SUGGESTION: { badge: 'bg-emerald-50 text-emerald-700 border-emerald-200', dot: 'bg-emerald-500' },
};

const CUSTOM_BADGE_STYLE = { badge: 'bg-violet-50 text-violet-700 border-violet-200', dot: 'bg-violet-500' };

export const WorkflowConfigPage: React.FC<Props> = ({ employees, onRefresh }) => {
  const [templates, setTemplates] = useState<WorkflowTemplate[]>([]);
  const [activeType, setActiveType] = useState<string>('BUG');
  const [draftNodes, setDraftNodes] = useState<WorkflowNode[]>([]);
  const [draftDesc, setDraftDesc] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  // 新增 / 编辑工单类型弹窗状态
  const [typeModalOpen, setTypeModalOpen] = useState(false);
  const [editingTypeItem, setEditingTypeItem] = useState<WorkflowTemplate | null>(null);
  const [modalName, setModalName] = useState('');
  const [modalCode, setModalCode] = useState('');
  const [modalDesc, setModalDesc] = useState('');
  const [modalErr, setModalErr] = useState('');
  const [modalSaving, setModalSaving] = useState(false);

  // 删除工单类型确认弹窗状态
  const [deleteTarget, setDeleteTarget] = useState<WorkflowTemplate | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteErr, setDeleteErr] = useState('');

  const fetchTemplates = async (preferType?: string) => {
    setLoading(true);
    setError('');
    try {
      const res = await api.get<{ items: WorkflowTemplate[] }>('/api/workflow-templates', { fresh: true });
      const items = res.items || [];
      setTemplates(items);
      const targetKey = preferType ?? activeType;
      const cur = items.find((t) => t.issueType === targetKey) || items[0];
      if (cur) {
        setActiveType(cur.issueType);
        setDraftNodes(cur.nodes || []);
        setDraftDesc(cur.description || '');
      } else {
        setActiveType('');
        setDraftNodes([]);
        setDraftDesc('');
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '加载状态枚举配置失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchTemplates();
  }, []);

  const selectType = (tpl: WorkflowTemplate) => {
    setActiveType(tpl.issueType);
    setDraftNodes(tpl.nodes || []);
    setDraftDesc(tpl.description || '');
    setError('');
  };

  const activeTemplate = templates.find((t) => t.issueType === activeType);

  const handleSave = async () => {
    if (!activeTemplate) return;
    setSaving(true);
    setError('');
    try {
      const cleanNodes = draftNodes.map((n) => ({ ...n, userIds: [], primaryId: null }));
      const updated = await api.put<WorkflowTemplate>(`/api/workflow-templates/${encodeURIComponent(activeTemplate.issueType)}`, {
        nodes: cleanNodes,
        description: draftDesc,
      });
      setTemplates((prev) => prev.map((t) => (t.issueType === updated.issueType ? updated : t)));
      setDraftNodes(updated.nodes || []);
      onRefresh(`已保存「${updated.name}」状态枚举`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '保存状态枚举失败');
    } finally {
      setSaving(false);
    }
  };

  const openCreateTypeModal = () => {
    setEditingTypeItem(null);
    setModalName('');
    setModalCode('');
    setModalDesc('');
    setModalErr('');
    setTypeModalOpen(true);
  };

  const openEditTypeModal = (tpl: WorkflowTemplate, e: React.MouseEvent) => {
    e.stopPropagation();
    setEditingTypeItem(tpl);
    setModalName(tpl.name);
    setModalCode(tpl.issueType);
    setModalDesc(tpl.description || '');
    setModalErr('');
    setTypeModalOpen(true);
  };

  const submitTypeModal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!modalName.trim()) {
      setModalErr('请填写工单类型名称');
      return;
    }
    setModalSaving(true);
    setModalErr('');
    try {
      if (editingTypeItem) {
        const updated = await api.put<WorkflowTemplate>(
          `/api/workflow-templates/${encodeURIComponent(editingTypeItem.issueType)}`,
          {
            name: modalName.trim(),
            description: modalDesc.trim(),
          },
        );
        setTemplates((prev) => prev.map((t) => (t.issueType === updated.issueType ? updated : t)));
        if (activeType === updated.issueType) {
          setDraftDesc(updated.description || '');
        }
        setTypeModalOpen(false);
        onRefresh(`已更新工单类型「${updated.name}」`);
      } else {
        const created = await api.post<WorkflowTemplate>('/api/workflow-templates', {
          name: modalName.trim(),
          issueType: modalCode.trim().toUpperCase() || undefined,
          description: modalDesc.trim(),
        });
        setTypeModalOpen(false);
        await fetchTemplates(created.issueType);
        onRefresh(`已新增工单类型「${created.name}」`);
      }
    } catch (err) {
      setModalErr(err instanceof ApiError ? err.message : '保存工单类型失败');
    } finally {
      setModalSaving(false);
    }
  };

  const handleDeleteType = (tpl: WorkflowTemplate, e: React.MouseEvent) => {
    e.stopPropagation();
    setDeleteErr('');
    setDeleteTarget(tpl);
  };

  const confirmDeleteType = async () => {
    if (!deleteTarget) return;
    const tpl = deleteTarget;
    setDeleting(true);
    setDeleteErr('');
    try {
      await api.del(`/api/workflow-templates/${encodeURIComponent(tpl.issueType)}`);
      const nextFallback = templates.find((t) => t.issueType !== tpl.issueType)?.issueType;
      await fetchTemplates(activeType === tpl.issueType ? nextFallback : activeType);
      setDeleteTarget(null);
      onRefresh(`已删除工单类型「${tpl.name}」`);
    } catch (err) {
      // 失败原因留在弹窗内（如"仍有 N 条关联工单"），便于用户判断下一步
      setDeleteErr(err instanceof ApiError ? err.message : '删除工单类型失败');
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="space-y-2.5">
      <div className="soft-card p-3 rounded-2xl flex flex-wrap items-center justify-between gap-2.5">
        <div>
          <h2 className="text-sm font-bold text-slate-900">工单状态枚举管理</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            支持新增、编辑、删除工单类型及其可选状态枚举值（名称、颜色、分类、启用状态与排序）。
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={saving || loading || !activeTemplate}
            onClick={handleSave}
            className="px-4 py-1.5 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 rounded-xl shadow-sm transition-colors disabled:opacity-50"
          >
            {saving ? '保存中...' : '保存状态配置'}
          </button>
        </div>
      </div>

      {error && (
        <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-medium">{error}</div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-2.5 items-start">
        {/* 左侧工单类型列表（支持增加 / 编辑 / 删除） */}
        <div className="lg:col-span-4 xl:col-span-3 soft-card rounded-2xl p-3 space-y-2">
          <div className="px-1.5 py-1 flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              工单类型 ({templates.length})
            </span>
            <button
              type="button"
              onClick={openCreateTypeModal}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-[11px] font-semibold border border-indigo-200/70 transition-colors"
            >
              <span>+ 新增类型</span>
            </button>
          </div>
          {loading ? (
            <div className="p-4 text-xs text-slate-400 text-center">加载工单类型中...</div>
          ) : (
            <div className="space-y-1.5">
              {templates.map((tpl) => {
                const style = TYPE_BADGE_MAP[tpl.issueType] || CUSTOM_BADGE_STYLE;
                const isActive = tpl.issueType === activeType;
                const enabledCount = (tpl.nodes || []).filter((n) => n.enabled).length;
                return (
                  <div
                    key={tpl.issueType}
                    onClick={() => selectType(tpl)}
                    className={`group w-full text-left p-3 rounded-xl border cursor-pointer transition-all ${
                      isActive
                        ? 'border-indigo-500 bg-indigo-50/60 shadow-2xs'
                        : 'border-slate-200/70 bg-white hover:border-indigo-200 hover:bg-slate-50/70'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex items-center gap-2 font-semibold text-sm text-slate-900 min-w-0">
                        <span className={`w-2 h-2 rounded-full shrink-0 ${style.dot}`} />
                        <span className="truncate">{tpl.name}</span>
                      </span>
                      <span className={`text-[10px] px-2 py-0.5 rounded-full border font-semibold shrink-0 ${style.badge}`}>
                        {enabledCount} 状态
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-500 mt-1.5 line-clamp-2 leading-relaxed">
                      {tpl.description || '暂无说明'}
                    </p>
                    <div className="mt-2 pt-1.5 border-t border-slate-100 flex items-center justify-between gap-2">
                      <span className="text-[10px] font-mono text-slate-400">{tpl.issueType}</span>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={(e) => openEditTypeModal(tpl, e)}
                          className="px-2 py-0.5 rounded-md text-[11px] font-medium text-indigo-600 hover:bg-indigo-100/70 transition-colors"
                        >
                          编辑
                        </button>
                        <button
                          type="button"
                          onClick={(e) => handleDeleteType(tpl, e)}
                          disabled={templates.length <= 1}
                          className="px-2 py-0.5 rounded-md text-[11px] font-medium text-rose-500 hover:bg-rose-50 disabled:opacity-40 transition-colors"
                        >
                          删除
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* 右侧状态枚举值管理区 */}
        <div className="lg:col-span-8 xl:col-span-9 soft-card rounded-2xl p-5 space-y-4">
          {activeTemplate ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100">
                <div className="flex items-center gap-2.5">
                  <h3 className="text-base font-bold text-slate-900">{activeTemplate.name} · 状态枚举值</h3>
                  <span className="text-[11px] font-mono px-2 py-0.5 rounded-md bg-slate-100 text-slate-500">
                    {activeTemplate.issueType}
                  </span>
                </div>
                <span className="text-xs text-slate-400">新增、编辑、排序或删除状态枚举</span>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1.5">类型说明</label>
                <input
                  value={draftDesc}
                  onChange={(e) => setDraftDesc(e.target.value)}
                  placeholder="说明该工单类型的适用场景..."
                  className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:bg-white focus:border-indigo-500"
                />
              </div>

              <div className="rounded-xl border border-slate-200 bg-slate-50/40 p-4">
                <WorkflowEditor
                  workflow={draftNodes}
                  employees={employees}
                  codePrefix={activeTemplate.issueType}
                  usedStatusCodes={templates
                    .filter((t) => t.issueType !== activeTemplate.issueType)
                    .flatMap((t) => (t.nodes || []).map((n) => n.status))}
                  onChange={setDraftNodes}
                />
              </div>

              <div className="p-3 rounded-xl bg-blue-50/60 border border-blue-100 text-xs text-blue-900/80 leading-relaxed">
                支持自由新增、编辑（名称、颜色、分类）、排序和删除状态枚举值；各工单类型的状态码全局唯一（新增状态自动附带当前类型前缀），修改完成后请点击右上角「保存状态配置」。
              </div>
            </>
          ) : (
            <div className="py-12 text-center text-xs text-slate-400">请选择左侧工单类型管理状态枚举</div>
          )}
        </div>
      </div>

      {/* 新增 / 编辑工单类型弹窗 */}
      {typeModalOpen && (
        <div
          onClick={(e) => {
            if (e.target === e.currentTarget) setTypeModalOpen(false);
          }}
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-[1px]"
        >
          <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-md overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between bg-slate-50/60">
              <div className="flex items-center gap-2">
                <span className="w-2.5 h-2.5 rounded-full bg-indigo-600" />
                <h3 className="text-sm font-bold text-slate-900">
                  {editingTypeItem ? `编辑工单类型 · ${editingTypeItem.issueType}` : '新增工单类型'}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setTypeModalOpen(false)}
                className="p-1 text-slate-400 hover:text-slate-600 rounded-lg hover:bg-slate-100"
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>

            <form onSubmit={submitTypeModal} className="p-5 space-y-4">
              {modalErr && (
                <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-medium">{modalErr}</div>
              )}

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  类型名称 <span className="text-rose-500">*</span>
                </label>
                <input
                  value={modalName}
                  onChange={(e) => setModalName(e.target.value)}
                  required
                  maxLength={64}
                  placeholder="如：线上故障、安全漏洞、客户反馈"
                  className="w-full px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:bg-white focus:border-indigo-500"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  类型编码 <span className="text-slate-400 font-normal">{editingTypeItem ? '(创建后不可修改)' : '(可选，留空自动生成)'}</span>
                </label>
                <input
                  value={modalCode}
                  onChange={(e) => setModalCode(e.target.value.toUpperCase())}
                  disabled={!!editingTypeItem}
                  maxLength={20}
                  placeholder="如：INCIDENT、SECURITY"
                  className="w-full px-3 py-2 text-sm font-mono bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:bg-white focus:border-indigo-500 disabled:opacity-60"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">编排说明</label>
                <textarea
                  rows={3}
                  value={modalDesc}
                  onChange={(e) => setModalDesc(e.target.value)}
                  placeholder="简要说明该工单类型的适用场景与流转规范..."
                  className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:bg-white focus:border-indigo-500 resize-y"
                />
              </div>

              <div className="pt-2 border-t border-slate-100 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setTypeModalOpen(false)}
                  className="px-3.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-100 rounded-lg transition-colors"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={modalSaving}
                  className="px-4 py-1.5 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 rounded-lg shadow-sm transition-colors disabled:opacity-50"
                >
                  {modalSaving ? '保存中...' : editingTypeItem ? '保存修改' : '确认新增'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={!!deleteTarget}
        title="删除工单类型？"
        description={
          deleteTarget && (
            <>
              <div className="flex items-center gap-2 flex-wrap">
                <span className="font-semibold text-slate-900">{deleteTarget.name}</span>
                <span className="text-[10px] px-2 py-0.5 rounded-full border font-mono bg-slate-50 text-slate-600 border-slate-200">
                  {deleteTarget.issueType}
                </span>
                <span className="text-[10px] px-2 py-0.5 rounded-full border font-semibold bg-slate-50 text-slate-500 border-slate-200">
                  {(deleteTarget.nodes || []).length} 节点
                </span>
              </div>
              <p className="mt-2">将移除该类型及其全部状态节点，删除后不可恢复。</p>
            </>
          )
        }
        hint="仅当该类型下没有工单时才能删除；若仍有工单，请先修改其类型或清理后再试。"
        confirmText="删除"
        loading={deleting}
        error={deleteErr}
        onConfirm={confirmDeleteType}
        onClose={() => {
          if (deleting) return;
          setDeleteTarget(null);
        }}
      />
    </div>
  );
};
