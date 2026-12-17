import React, {useMemo, useState} from 'react';
import {api, ApiError} from '../api/client';
import {Employee, Tag} from '../types';
import {JOB_TAG_GROUP, MAX_MEMBER_TAGS, TAG_STYLES} from '../utils/constants';

interface Props {
  employee: Employee;
  tags: Tag[];
  onClose: () => void;
  onSaved: (msg: string) => void;
}

/** 编辑成员本地档案：职位 / 标签（工种组置顶）/ MCP 接入开关。提交走 PATCH /api/members/{id}。 */
export const MemberEditModal: React.FC<Props> = ({employee, tags, onClose, onSaved}) => {
  const [role, setRole] = useState(employee.role || '');
  const [tagIds, setTagIds] = useState<string[]>(employee.tagIds || []);
  const [mcpEnabled, setMcpEnabled] = useState<boolean>(employee.mcpEnabled ?? true);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');

  const full = tagIds.length >= MAX_MEMBER_TAGS;

  // 全部标签平铺展示（与项目表单一致），工种组排在最前
  const flatTags = useMemo(
    () => [...tags].sort((a, b) => (a.group === JOB_TAG_GROUP ? -1 : 0) - (b.group === JOB_TAG_GROUP ? -1 : 0)),
    [tags],
  );
  const jobTagIds = useMemo(() => new Set(tags.filter((t) => t.group === JOB_TAG_GROUP).map((t) => t.id)), [tags]);

  const toggle = (id: string) => {
    setTagIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : full ? prev : [...prev, id]));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!role.trim()) {
      setErr('职位不能为空');
      return;
    }
    setSaving(true);
    setErr('');
    try {
      await api.patch(`/api/members/${employee.id}`, {role: role.trim(), tagIds, mcpEnabled});
      onSaved('成员配置已更新');
      onClose();
    } catch (error) {
      setErr(error instanceof ApiError ? error.message : '保存失败，请稍后重试');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-xs"
      onClick={(e) => {
        if (e.target === e.currentTarget && !saving) onClose();
      }}
    >
      <form
        onSubmit={handleSubmit}
        className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-lg overflow-hidden"
      >
        <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between bg-gradient-to-r from-indigo-50/80 via-white to-violet-50/60">
          <div className="flex items-center gap-2">
            <span className="w-2.5 h-2.5 rounded-full bg-indigo-600" />
            <h2 className="text-base font-semibold text-slate-900">编辑成员 · {employee.name}</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="w-7 h-7 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 flex items-center justify-center text-lg leading-none disabled:opacity-40"
            aria-label="关闭"
          >
            ×
          </button>
        </div>

        <div className="px-6 py-5 space-y-5">
          {/* 职位 */}
          <div>
            <label className="block text-xs font-semibold text-slate-500 mb-1.5">职位</label>
            <input
              value={role}
              onChange={(e) => setRole(e.target.value)}
              className="w-full h-9 px-3 text-sm bg-white border border-slate-200/90 rounded-xl focus:outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 transition-all"
              placeholder="如 后端开发"
            />
          </div>

          {/* 标签 */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <label className="block text-xs font-semibold text-slate-500">标签</label>
              <span className={`text-[11px] font-mono ${full ? 'text-amber-600 font-semibold' : 'text-slate-400'}`}>
                {tagIds.length}/{MAX_MEMBER_TAGS}
              </span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {flatTags.map((t) => {
                const selected = tagIds.includes(t.id);
                const disabled = !selected && full;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => toggle(t.id)}
                    disabled={disabled}
                    title={jobTagIds.has(t.id) ? '工种 · 建议只选一个' : t.group}
                    className={`px-2 py-0.5 rounded-md border text-[11px] font-semibold transition-all ${
                      selected
                        ? `${TAG_STYLES[t.color % TAG_STYLES.length]} ring-2 ring-indigo-200`
                        : 'bg-white text-slate-600 border-slate-200 hover:border-indigo-300 hover:text-indigo-700'
                    } ${disabled ? 'opacity-40 cursor-not-allowed' : ''}`}
                  >
                    {t.name}
                  </button>
                );
              })}
              {flatTags.length === 0 && <span className="text-xs text-slate-300">暂无标签</span>}
            </div>
            <p className="text-[10px] text-slate-400 mt-1.5">工种建议只选一个；其余为技能 / 领域标签</p>
          </div>

          {/* MCP 接入 */}
          <label className="flex items-center justify-between cursor-pointer select-none">
            <div>
              <div className="text-xs font-semibold text-slate-500">MCP 接入</div>
              <div className="text-[11px] text-slate-400">允许该成员通过 Claude Code / Codex 等 Agent 拉取处理工单</div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={mcpEnabled}
              onClick={() => setMcpEnabled((v) => !v)}
              className={`relative w-10 h-6 rounded-full transition-colors ${mcpEnabled ? 'bg-indigo-600' : 'bg-slate-200'}`}
            >
              <span
                className={`absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white shadow transition-transform ${mcpEnabled ? 'translate-x-4' : ''}`}
              />
            </button>
          </label>

          {err && <p className="text-xs text-rose-600 bg-rose-50 border border-rose-100 rounded-lg px-3 py-2">{err}</p>}
        </div>

        <div className="px-6 py-4 bg-slate-50/60 border-t border-slate-100 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="px-4 py-2 text-xs font-semibold text-slate-600 bg-white border border-slate-200 rounded-xl hover:bg-slate-50 disabled:opacity-50"
          >
            取消
          </button>
          <button
            type="submit"
            disabled={saving}
            className="px-4 py-2 text-xs font-semibold text-white bg-indigo-600 rounded-xl hover:bg-indigo-700 disabled:opacity-50 shadow-sm"
          >
            {saving ? '保存中...' : '保存'}
          </button>
        </div>
      </form>
    </div>
  );
};
