import React, {useEffect, useState} from 'react';
import {api, ApiError} from '../api/client';
import {ConfirmDialog} from '../components/ConfirmDialog';
import {Pagination} from '../components/Pagination';
import {Tag} from '../types';
import {TAG_STYLES} from '../utils/constants';

interface Props {
  tags: Tag[];
  tagGroups: string[];
  onRefresh: (msg?: string) => void;
}

const TAG_SWATCH_DOTS = [
  'bg-indigo-100 border-indigo-200',
  'bg-emerald-100 border-emerald-200',
  'bg-rose-100 border-rose-200',
  'bg-amber-100 border-amber-200',
  'bg-sky-100 border-sky-200',
  'bg-violet-100 border-violet-200',
  'bg-teal-100 border-teal-200',
  'bg-orange-100 border-orange-200',
];

export const TagsPage: React.FC<Props> = ({ tags, tagGroups, onRefresh }) => {
  const [localTags, setLocalTags] = useState<Tag[]>(tags);
  const [localGroups, setLocalGroups] = useState<string[]>(tagGroups);
  const [groupFilter, setGroupFilter] = useState('ALL');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  const [modalOpen, setModalOpen] = useState(false);
  const [editingTag, setEditingTag] = useState<Tag | null>(null);
  const [name, setName] = useState('');
  const [group, setGroup] = useState(tagGroups[0] || '研发技能');
  const [groupMenuOpen, setGroupMenuOpen] = useState(false);
  const [color, setColor] = useState(0);

  // 删除标签确认弹窗状态
  const [deleteTarget, setDeleteTarget] = useState<Tag | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteErr, setDeleteErr] = useState('');
  const [newGroupName, setNewGroupName] = useState('');
  const [groupModal, setGroupModal] = useState(false);
  const [err, setErr] = useState('');

  const fetchTags = async () => {
    try {
      const [tRes, gRes] = await Promise.all([
        api.get<{ items: Tag[] }>('/api/tags', { fresh: true }),
        api.get<{ items: string[] }>('/api/tag-groups', { fresh: true }),
      ]);
      setLocalTags(tRes.items || []);
      setLocalGroups(gRes.items || []);
    } catch {
      // 保留已有展示数据
    }
  };

  // 点击进入「标签管理」时实时请求后端 /api/tags 与 /api/tag-groups
  useEffect(() => {
    fetchTags();
  }, []);

  useEffect(() => {
    setLocalTags(tags);
  }, [tags]);

  useEffect(() => {
    setLocalGroups(tagGroups);
  }, [tagGroups]);

  useEffect(() => {
    setPage(1);
  }, [groupFilter]);

  const list = groupFilter === 'ALL' ? localTags : localTags.filter((t) => t.group === groupFilter);
  const pagedList = list.slice((page - 1) * pageSize, page * pageSize);

  const openCreate = () => {
    setEditingTag(null);
    setName('');
    setGroup(groupFilter !== 'ALL' ? groupFilter : localGroups[0] || '研发技能');
    setGroupMenuOpen(false);
    setColor(0);
    setErr('');
    setModalOpen(true);
  };

  const openEdit = (t: Tag) => {
    setEditingTag(t);
    setName(t.name);
    setGroup(t.group);
    setGroupMenuOpen(false);
    setColor(t.color);
    setErr('');
    setModalOpen(true);
  };

  const submitTag = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr('');
    try {
      if (editingTag) {
        await api.patch(`/api/tags/${editingTag.id}`, { name: name.trim(), group, color });
        await fetchTags();
        onRefresh('已更新标签');
      } else {
        await api.post('/api/tags', { name: name.trim(), group, color });
        await fetchTags();
        onRefresh('已创建标签');
      }
      setModalOpen(false);
      setName('');
    } catch (e2) {
      setErr(e2 instanceof ApiError ? e2.message : '保存失败');
    }
  };

  const reorder = async (globalIdx: number, dir: -1 | 1) => {
    const swapIdx = globalIdx + dir;
    if (swapIdx < 0 || swapIdx >= list.length) return;
    const a = list[globalIdx];
    const b = list[swapIdx];
    await Promise.all([api.patch(`/api/tags/${a.id}`, { sort: b.sort }), api.patch(`/api/tags/${b.id}`, { sort: a.sort })]);
    await fetchTags();
    onRefresh();
  };

  const createGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newGroupName.trim()) return;
    await api.post('/api/tag-groups', { name: newGroupName.trim() });
    setGroupModal(false);
    setGroup(newGroupName.trim());
    setGroupMenuOpen(false);
    setNewGroupName('');
    await fetchTags();
    onRefresh('已新增标签分组');
  };

  const removeTag = (t: Tag) => {
    setDeleteErr('');
    setDeleteTarget(t);
  };

  const confirmRemoveTag = async () => {
    if (!deleteTarget) return;
    const t = deleteTarget;
    setDeleting(true);
    setDeleteErr('');
    try {
      await api.del(`/api/tags/${t.id}`);
      await fetchTags();
      setDeleteTarget(null);
      onRefresh(`已删除标签 ${t.name}`);
    } catch (err) {
      setDeleteErr(err instanceof ApiError ? err.message : `删除标签 ${t.name} 失败`);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="space-y-2.5">
      {/* 工具栏 */}
      <div className="soft-card p-2.5 rounded-2xl space-y-2">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="text-xs text-slate-500 font-medium leading-relaxed">
            支持按<span className="font-semibold text-slate-700">分组</span>管理全局标签，可应用到
            <span className="font-semibold text-slate-700">人员</span>与<span className="font-semibold text-slate-700">项目</span>；删除不影响历史工单记录
          </div>
          <div className="ml-auto text-xs text-slate-500 font-medium">
            共 <span className="text-slate-900 font-semibold">{list.length}</span> 个标签
          </div>
          <button
            onClick={openCreate}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800 text-white text-sm font-medium rounded-xl shadow-sm transition-colors shrink-0"
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="2.2" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" />
            </svg>
            新建标签
          </button>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-slate-100">
          <button
            onClick={() => setGroupFilter('ALL')}
            className={`px-3 py-1 rounded-full text-xs font-semibold transition-all border ${
              groupFilter === 'ALL'
                ? 'bg-indigo-600 border-indigo-600 text-white shadow-xs'
                : 'border-slate-200 bg-white text-slate-600 hover:border-indigo-300 hover:text-indigo-700'
            }`}
          >
            全部分组 ({localTags.length})
          </button>
          {localGroups.map((g) => {
            const cnt = localTags.filter((t) => t.group === g).length;
            return (
              <button
                key={g}
                onClick={() => setGroupFilter(g)}
                className={`px-3 py-1 rounded-full text-xs font-semibold transition-all border ${
                  groupFilter === g
                    ? 'bg-indigo-600 border-indigo-600 text-white shadow-xs'
                    : 'border-slate-200 bg-white text-slate-600 hover:border-indigo-300 hover:text-indigo-700'
                }`}
              >
                {g} ({cnt})
              </button>
            );
          })}
        </div>
      </div>

      {/* 标签数据表格 */}
      <div className="soft-card rounded-2xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse min-w-[780px]">
            <thead>
              <tr className="bg-slate-50/80 border-b border-slate-200/80 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                <th className="py-3 pl-5 pr-3">标签</th>
                <th className="py-3 px-3 w-36">所属分组</th>
                <th className="py-3 px-3 w-24 text-center">人员引用</th>
                <th className="py-3 px-3 w-24 text-center">项目引用</th>
                <th className="py-3 px-3 w-24 text-center">排序</th>
                <th className="py-3 pl-3 pr-5 w-36 text-right">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {pagedList.map((t, idx) => {
                const globalIdx = (page - 1) * pageSize + idx;
                return (
                  <tr key={t.id} className="hover:bg-indigo-50/30 transition-colors">
                    <td className="py-3 pl-5 pr-3">
                      <span className={`px-2.5 py-0.5 rounded-full border text-xs font-medium ${TAG_STYLES[t.color % TAG_STYLES.length]}`}>
                        {t.name}
                      </span>
                    </td>
                    <td className="py-3 px-3">
                      <span className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-600 text-xs font-medium">{t.group}</span>
                    </td>
                    <td className="py-3 px-3 text-center text-xs font-mono text-slate-700">{t.userCount}</td>
                    <td className="py-3 px-3 text-center text-xs font-mono text-slate-700">{t.projectCount}</td>
                    <td className="py-3 px-3 text-center">
                      <div className="inline-flex gap-1">
                        <button
                          disabled={globalIdx === 0}
                          onClick={() => reorder(globalIdx, -1)}
                          title="上移"
                          className="w-6 h-6 inline-flex items-center justify-center rounded-md border border-slate-200 bg-white text-slate-500 hover:border-indigo-300 hover:text-indigo-600 disabled:opacity-30"
                        >
                          ↑
                        </button>
                        <button
                          disabled={globalIdx === list.length - 1}
                          onClick={() => reorder(globalIdx, 1)}
                          title="下移"
                          className="w-6 h-6 inline-flex items-center justify-center rounded-md border border-slate-200 bg-white text-slate-500 hover:border-indigo-300 hover:text-indigo-600 disabled:opacity-30"
                        >
                          ↓
                        </button>
                      </div>
                    </td>
                    <td className="py-3 pl-3 pr-5 text-right space-x-2 text-xs">
                      <button onClick={() => openEdit(t)} className="text-indigo-600 hover:underline font-medium">
                        编辑
                      </button>
                      <button onClick={() => removeTag(t)} className="text-rose-500 hover:underline font-medium">
                        删除
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {list.length === 0 ? (
          <div className="py-16 px-4 text-center">
            <p className="text-sm font-medium text-slate-700">还没有任何标签</p>
            <p className="text-xs text-slate-400 mt-1">创建全局标签后，可在人员与项目编辑中勾选使用</p>
          </div>
        ) : (
          <Pagination total={list.length} page={page} pageSize={pageSize} onPageChange={setPage} onPageSizeChange={setPageSize} />
        )}
      </div>

      {/* 新建 / 编辑标签弹窗 */}
      {modalOpen && (
        <div
          onClick={(e) => {
            if (e.target === e.currentTarget) setModalOpen(false);
          }}
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-xs"
        >
          <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-sm overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="w-2.5 h-2.5 rounded-full bg-indigo-600" />
                <h2 className="text-base font-semibold text-slate-900">
                  {editingTag ? `编辑标签 · ${editingTag.name}` : '新建标签'}
                </h2>
              </div>
              <button onClick={() => setModalOpen(false)} className="p-1 text-slate-400 hover:text-slate-600 rounded-lg hover:bg-slate-100">
                <svg className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>
            <form onSubmit={submitTag} className="p-6 space-y-4">
              {err && <div className="p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 text-xs">{err}</div>}
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  标签名称 <span className="text-rose-500">*</span>
                </label>
                <input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  required
                  maxLength={12}
                  placeholder="如：OTA、前端、安全"
                  className="w-full px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:bg-white focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100"
                />
              </div>

              {/* 所属分组自定义下拉 + 底部新增分组 */}
              <div className="relative">
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  所属分组 <span className="text-rose-500">*</span>
                </label>
                <button
                  type="button"
                  onClick={() => setGroupMenuOpen(!groupMenuOpen)}
                  className="w-full px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-lg hover:border-indigo-400 focus:outline-none focus:bg-white focus:border-indigo-500 flex items-center justify-between text-left transition-colors"
                >
                  <span className="text-slate-800 font-medium truncate">{group}</span>
                  <svg className="w-4 h-4 text-slate-400 shrink-0" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
                  </svg>
                </button>
                {groupMenuOpen && (
                  <div className="absolute left-0 right-0 mt-1.5 z-30 bg-white rounded-xl shadow-xl border border-slate-200 overflow-hidden">
                    <div className="max-h-40 overflow-y-auto py-1">
                      {localGroups.map((g) => (
                        <button
                          key={g}
                          type="button"
                          onClick={() => {
                            setGroup(g);
                            setGroupMenuOpen(false);
                          }}
                          className={`w-full px-3 py-2 text-left text-xs transition-colors flex items-center justify-between ${
                            group === g ? 'bg-indigo-50 text-indigo-700 font-semibold' : 'text-slate-700 hover:bg-slate-50'
                          }`}
                        >
                          <span>{g}</span>
                          {group === g && <span>✓</span>}
                        </button>
                      ))}
                    </div>
                    <div className="border-t border-slate-100 p-1.5 bg-slate-50/70">
                      <button
                        type="button"
                        onClick={() => {
                          setGroupMenuOpen(false);
                          setGroupModal(true);
                        }}
                        className="w-full flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold text-indigo-600 hover:bg-indigo-50 transition-colors"
                      >
                        <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth="2.4" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" />
                        </svg>
                        新增分组
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* 颜色：柔和圆形色块选择器 */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-2">颜色</label>
                <div className="flex items-center gap-2.5 flex-wrap">
                  {TAG_SWATCH_DOTS.map((cls, i) => (
                    <button
                      key={i}
                      type="button"
                      onClick={() => setColor(i)}
                      className={`w-7 h-7 rounded-full border transition-all ${cls} ${
                        color === i ? 'ring-2 ring-offset-2 ring-slate-400 scale-110' : 'hover:scale-105'
                      }`}
                    />
                  ))}
                </div>
              </div>

              <div className="pt-3 border-t border-slate-100 flex items-center justify-end gap-2.5">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="px-4 py-2 text-sm font-medium text-slate-600 hover:bg-slate-100 rounded-lg transition-colors"
                >
                  取消
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 text-sm font-semibold text-white bg-indigo-600 hover:bg-indigo-700 rounded-lg shadow-sm transition-colors"
                >
                  {editingTag ? '保存修改' : '创建标签'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 新增标签分组弹窗 */}
      {groupModal && (
        <div
          onClick={(e) => {
            if (e.target === e.currentTarget) setGroupModal(false);
          }}
          className="fixed inset-0 z-[52] flex items-center justify-center p-4 bg-slate-900/45 backdrop-blur-xs"
        >
          <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-xs overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="w-2 h-2 rounded-full bg-indigo-600" />
                <h3 className="text-sm font-semibold text-slate-900">新增标签分组</h3>
              </div>
              <button onClick={() => setGroupModal(false)} className="p-1 text-slate-400 hover:text-slate-600 rounded-lg hover:bg-slate-100">
                <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>
            <form onSubmit={createGroup} className="p-5 space-y-3.5">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  分组名称 <span className="text-rose-500">*</span>
                </label>
                <input
                  value={newGroupName}
                  onChange={(e) => setNewGroupName(e.target.value)}
                  maxLength={16}
                  placeholder="如：业务线、车端模块"
                  required
                  className="w-full px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:bg-white focus:border-indigo-500"
                />
              </div>
              <div className="pt-2 border-t border-slate-100 flex items-center justify-end gap-2">
                <button type="button" onClick={() => setGroupModal(false)} className="px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-100 rounded-lg">
                  取消
                </button>
                <button type="submit" className="px-3.5 py-1.5 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 rounded-lg shadow-sm">
                  确认新增
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={!!deleteTarget}
        title="删除标签？"
        description={
          deleteTarget && (
            <>
              <div className="flex items-center gap-2 flex-wrap">
                <span className={`px-2.5 py-0.5 rounded-full border text-xs font-medium ${TAG_STYLES[deleteTarget.color % TAG_STYLES.length]}`}>
                  {deleteTarget.name}
                </span>
                <span className="text-[10px] px-2 py-0.5 rounded-full border bg-slate-50 text-slate-600 border-slate-200">
                  {deleteTarget.group}
                </span>
              </div>
              <p className="mt-2">
                当前有 <span className="font-semibold text-slate-900">{deleteTarget.userCount}</span> 名人员、
                <span className="font-semibold text-slate-900">{deleteTarget.projectCount}</span> 个项目引用该标签，删除后将自动解除引用。
              </p>
            </>
          )
        }
        hint="历史工单记录不受影响；如需保留人员/项目上的标签，请先改绑到其他标签。"
        confirmText="删除"
        loading={deleting}
        error={deleteErr}
        onConfirm={confirmRemoveTag}
        onClose={() => {
          if (deleting) return;
          setDeleteTarget(null);
        }}
      />
    </div>
  );
};
