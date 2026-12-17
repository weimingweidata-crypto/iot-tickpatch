import React, {useState} from 'react';
import {Employee, WorkflowNode} from '../types';
import {
    getSafeNodeLabel,
    pickRandomWorkflowColor,
    WORKFLOW_CATEGORY_META,
    WORKFLOW_COLOR_PALETTE,
    WORKFLOW_PRESETS,
} from '../utils/constants';

interface Props {
  workflow: WorkflowNode[];
  employees?: Employee[];
  projectMemberIds?: string[];
  codePrefix?: string;
  usedStatusCodes?: string[];
  readOnly?: boolean;
  onChange?: (next: WorkflowNode[]) => void;
  onEnsureProjectMember?: (empId: string) => void;
}

const COLOR_KEYS = Object.keys(WORKFLOW_COLOR_PALETTE);
const CATEGORY_OPTIONS: { value: 'TODO' | 'IN_PROGRESS' | 'DONE'; label: string }[] = [
  { value: 'TODO', label: '待办' },
  { value: 'IN_PROGRESS', label: '进行中' },
  { value: 'DONE', label: '已完成' },
];

export const WorkflowEditor: React.FC<Props> = ({
  workflow,
  codePrefix,
  usedStatusCodes = [],
  readOnly = false,
  onChange,
}) => {
  const [editIdx, setEditIdx] = useState<number | null>(null);
  const [editLabel, setEditLabel] = useState('');
  const [editColor, setEditColor] = useState('indigo');
  const [editCategory, setEditCategory] = useState<'TODO' | 'IN_PROGRESS' | 'DONE'>('IN_PROGRESS');

  const [addOpen, setAddOpen] = useState(false);
  const [newLabel, setNewLabel] = useState('');
  const [newColor, setNewColor] = useState<string>(() => pickRandomWorkflowColor());
  const [newCategory, setNewCategory] = useState<'TODO' | 'IN_PROGRESS' | 'DONE'>('IN_PROGRESS');

  const update = (next: WorkflowNode[]) =>
    onChange?.(next.map((n) => ({ ...n, userIds: [], primaryId: null })));

  const toggleEnabled = (idx: number) => {
    if (readOnly) return;
    const enabledCount = workflow.filter((n) => n.enabled).length;
    if (workflow[idx].enabled && enabledCount <= 1) return;
    update(workflow.map((n, i) => (i === idx ? { ...n, enabled: !n.enabled } : n)));
  };

  const moveNode = (idx: number, dir: -1 | 1) => {
    if (readOnly) return;
    const target = idx + dir;
    if (target < 0 || target >= workflow.length) return;
    const copy = [...workflow];
    [copy[idx], copy[target]] = [copy[target], copy[idx]];
    update(copy);
  };

  const removeNode = (idx: number) => {
    if (readOnly) return;
    const next = workflow.filter((_, i) => i !== idx);
    if (!next.some((n) => n.enabled) && next.length > 0) {
      next[0] = { ...next[0], enabled: true };
    }
    update(next);
    if (editIdx === idx) setEditIdx(null);
  };

  const startEdit = (idx: number) => {
    const target = workflow[idx];
    setEditIdx(idx);
    setEditLabel(getSafeNodeLabel(target));
    setEditColor(target.color || 'indigo');
    setEditCategory(target.category || 'IN_PROGRESS');
  };

  const commitEdit = (idx: number) => {
    const clean = editLabel.trim();
    if (clean) {
      update(
        workflow.map((n, i) =>
          i === idx
            ? { ...n, label: clean.slice(0, 16), color: editColor, category: editCategory }
            : n,
        ),
      );
    }
    setEditIdx(null);
  };

  const addCustomNode = (presetLabel?: string, presetCategory?: 'TODO' | 'IN_PROGRESS' | 'DONE') => {
    const lbl = (presetLabel ?? newLabel).trim();
    if (!lbl) return;
    const prefix = codePrefix ? `${codePrefix.replace(/[^A-Za-z0-9_]/g, '').toUpperCase()}_` : '';
    const occupied = new Set([...usedStatusCodes, ...workflow.map((n) => n.status)]);
    let key = `${prefix}CUSTOM_${Date.now().toString(36).toUpperCase()}_${Math.floor(Math.random() * 100)}`;
    while (occupied.has(key)) {
      key = `${prefix}CUSTOM_${Date.now().toString(36).toUpperCase()}_${Math.floor(Math.random() * 10000)}`;
    }
    update([
      ...workflow,
      {
        status: key,
        label: lbl.slice(0, 16),
        color: presetLabel ? pickRandomWorkflowColor() : newColor,
        category: presetCategory ?? newCategory,
        isBuiltIn: false,
        enabled: true,
        userIds: [],
        primaryId: null,
      },
    ]);
    setNewLabel('');
    setNewColor(pickRandomWorkflowColor());
    setAddOpen(false);
  };

  return (
    <div className="space-y-2">
      {workflow.length === 0 && (
        <div className="py-6 text-center text-xs text-slate-400 rounded-xl border border-dashed border-slate-200 bg-white">
          当前暂无状态枚举，点击下方「+ 新增状态枚举值」添加，或直接点击右上角「保存状态配置」保存为空。
        </div>
      )}
      {workflow.map((node, idx) => {
        const pal = WORKFLOW_COLOR_PALETTE[node.color] || WORKFLOW_COLOR_PALETTE.indigo;
        const catMeta = WORKFLOW_CATEGORY_META[node.category] || WORKFLOW_CATEGORY_META.IN_PROGRESS;
        const safeLabel = getSafeNodeLabel(node);
        const canDelete = !readOnly;
        const isEditing = editIdx === idx && !readOnly;

        return (
          <div
            key={node.status}
            className={`p-3 rounded-xl border transition-colors ${
              node.enabled ? 'border-slate-200 bg-white' : 'border-slate-200/60 bg-slate-50 opacity-60'
            }`}
          >
            {isEditing ? (
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    value={editLabel}
                    onChange={(e) => setEditLabel(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        commitEdit(idx);
                      } else if (e.key === 'Escape') {
                        setEditIdx(null);
                      }
                    }}
                    autoFocus
                    maxLength={16}
                    placeholder="状态名称"
                    className="w-36 px-2.5 py-1 text-xs bg-white border border-indigo-400 rounded-lg focus:outline-none"
                  />
                  <div className="inline-flex rounded-lg bg-slate-100 p-0.5 text-[11px]">
                    {CATEGORY_OPTIONS.map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => setEditCategory(opt.value)}
                        className={`px-2 py-0.5 rounded-md font-medium transition-colors ${
                          editCategory === opt.value
                            ? 'bg-white text-indigo-700 shadow-2xs'
                            : 'text-slate-500 hover:text-slate-800'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                  <div className="ml-auto flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setEditIdx(null)}
                      className="px-2 py-1 rounded-md text-xs text-slate-500 hover:bg-slate-100"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      onClick={() => commitEdit(idx)}
                      className="px-2.5 py-1 rounded-md bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-medium"
                    >
                      保存
                    </button>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] text-slate-400 mr-1">颜色：</span>
                  {COLOR_KEYS.map((ck) => {
                    const p = WORKFLOW_COLOR_PALETTE[ck];
                    return (
                      <button
                        key={ck}
                        type="button"
                        onClick={() => setEditColor(ck)}
                        title={ck}
                        className={`w-5 h-5 rounded-full flex items-center justify-center border transition-all ${p.bg} ${
                          editColor === ck ? 'ring-2 ring-offset-1 ring-indigo-500 border-indigo-400 scale-110' : 'border-slate-200'
                        }`}
                      >
                        <span className={`w-2 h-2 rounded-full ${p.dot}`} />
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : (
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0 flex-wrap">
                  <span className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-medium ${pal.bg} ${pal.text}`}>
                    <span className={`w-1.5 h-1.5 rounded-full ${pal.dot}`} />
                    {safeLabel}
                  </span>
                  <span className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${catMeta.cls}`}>{catMeta.label}</span>
                  <span className="text-[10px] font-mono text-slate-400">{node.status}</span>
                </div>

                {!readOnly && (
                  <div className="flex items-center gap-1 text-xs shrink-0">
                    {idx > 0 && (
                      <button
                        type="button"
                        onClick={() => moveNode(idx, -1)}
                        title="上移"
                        className="px-1.5 py-0.5 rounded text-slate-400 hover:text-slate-700 hover:bg-slate-100"
                      >
                        ↑
                      </button>
                    )}
                    {idx < workflow.length - 1 && (
                      <button
                        type="button"
                        onClick={() => moveNode(idx, 1)}
                        title="下移"
                        className="px-1.5 py-0.5 rounded text-slate-400 hover:text-slate-700 hover:bg-slate-100"
                      >
                        ↓
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => startEdit(idx)}
                      title="编辑状态枚举"
                      className="px-2 py-0.5 rounded-md text-[11px] font-medium text-indigo-600 hover:bg-indigo-50 transition-colors"
                    >
                      编辑
                    </button>
                    <button
                      type="button"
                      onClick={() => toggleEnabled(idx)}
                      className={`px-2 py-0.5 rounded-md text-[11px] font-medium transition-colors ${
                        node.enabled ? 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100' : 'bg-slate-200 text-slate-600 hover:bg-slate-300'
                      }`}
                    >
                      {node.enabled ? '已启用' : '已停用'}
                    </button>
                    {canDelete && (
                      <button
                        type="button"
                        onClick={() => removeNode(idx)}
                        title="删除状态枚举"
                        className="p-1 rounded-md text-rose-500 hover:text-rose-700 hover:bg-rose-50 transition-colors"
                      >
                        <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                          <path
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"
                          />
                        </svg>
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        );
      })}

      {!readOnly && (
        <div>
          {!addOpen ? (
            <button
              type="button"
              onClick={() => setAddOpen(true)}
              className="w-full py-2 border border-dashed border-slate-300 rounded-xl text-xs font-medium text-slate-500 hover:border-indigo-400 hover:text-indigo-600 hover:bg-indigo-50/30 transition-colors"
            >
              + 新增状态枚举值
            </button>
          ) : (
            <div className="p-3 bg-indigo-50/40 border border-indigo-200 rounded-xl space-y-2.5">
              <div className="text-[11px] font-semibold text-slate-600">常用状态快捷添加</div>
              <div className="flex flex-wrap gap-1.5">
                {WORKFLOW_PRESETS.map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() => addCustomNode(preset.label, preset.category)}
                    className="px-2.5 py-1 rounded-full bg-white border border-indigo-200 text-indigo-700 text-[11px] font-medium hover:bg-indigo-600 hover:text-white transition-colors"
                  >
                    + {preset.label}
                  </button>
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <input
                  value={newLabel}
                  onChange={(e) => setNewLabel(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      addCustomNode();
                    }
                  }}
                  maxLength={16}
                  placeholder="输入自定义状态名称..."
                  className="flex-1 min-w-[160px] px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-indigo-500"
                />
                <div className="inline-flex rounded-lg bg-white border border-slate-200 p-0.5 text-[11px]">
                  {CATEGORY_OPTIONS.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => setNewCategory(opt.value)}
                      className={`px-2 py-0.5 rounded-md font-medium transition-colors ${
                        newCategory === opt.value
                          ? 'bg-indigo-600 text-white'
                          : 'text-slate-500 hover:text-slate-800'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => setAddOpen(false)}
                  className="px-2.5 py-1.5 text-xs text-slate-500 hover:bg-slate-100 rounded-lg"
                >
                  取消
                </button>
                <button
                  type="button"
                  onClick={() => addCustomNode()}
                  className="px-3 py-1.5 text-xs font-semibold bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg"
                >
                  添加
                </button>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] text-slate-500 mr-1">标签颜色：</span>
                {COLOR_KEYS.map((ck) => {
                  const p = WORKFLOW_COLOR_PALETTE[ck];
                  return (
                    <button
                      key={ck}
                      type="button"
                      onClick={() => setNewColor(ck)}
                      title={ck}
                      className={`w-5 h-5 rounded-full flex items-center justify-center border transition-all ${p.bg} ${
                        newColor === ck ? 'ring-2 ring-offset-1 ring-indigo-500 border-indigo-400 scale-110' : 'border-slate-200'
                      }`}
                    >
                      <span className={`w-2 h-2 rounded-full ${p.dot}`} />
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
