import React, {useState} from 'react';
import {api} from '../api/client';
import {Employee, Project, Tag} from '../types';
import {UnifiedPeoplePicker} from './UnifiedPeoplePicker';

interface Props {
  issueKeys: string[];
  projects: Project[];
  employees: Employee[];
  tags: Tag[];
  onClose: () => void;
  onSuccess: (msg: string) => void;
}

export const BatchAssignModal: React.FC<Props> = ({ issueKeys, projects, employees, tags, onClose, onSuccess }) => {
  const [mode, setMode] = useState<'REPLACE' | 'APPEND'>('REPLACE');
  const [autoStart, setAutoStart] = useState(true);
  const [assignees, setAssignees] = useState<{ id: string; isPrimary: boolean }[]>([]);
  const [submitting, setSubmitting] = useState(false);

  const submit = async () => {
    if (assignees.length === 0) return;
    setSubmitting(true);
    try {
      await api.post('/api/batch/assign', { issueKeys, mode, assignees, autoStart });
      onSuccess(`已完成 ${issueKeys.length} 条工单批量分发`);
      onClose();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-lg p-6 space-y-4">
        <div className="flex justify-between items-center">
          <h2 className="text-base font-bold">批量分发处理人（已选 {issueKeys.length} 条）</h2>
          <button type="button" onClick={onClose} className="text-slate-400 text-xl">
            ×
          </button>
        </div>
        <div className="grid grid-cols-2 gap-2 text-xs">
          <button type="button" onClick={() => setMode('REPLACE')} className={`p-3 rounded-xl border text-left ${mode === 'REPLACE' ? 'border-indigo-500 bg-indigo-50' : 'border-slate-200'}`}>
            <div className="font-semibold">覆盖原处理人 (REPLACE)</div>
            <div className="text-[11px] text-slate-500">重新指定主责与协同人</div>
          </button>
          <button type="button" onClick={() => setMode('APPEND')} className={`p-3 rounded-xl border text-left ${mode === 'APPEND' ? 'border-indigo-500 bg-indigo-50' : 'border-slate-200'}`}>
            <div className="font-semibold">追加协同人 (APPEND)</div>
            <div className="text-[11px] text-slate-500">保留现有人员并拉入协同</div>
          </button>
        </div>
        {mode === 'REPLACE' && (
          <label className="flex items-center gap-2 text-xs text-slate-600">
            <input type="checkbox" checked={autoStart} onChange={(e) => setAutoStart(e.target.checked)} />
            分发后自动受理
          </label>
        )}
        <UnifiedPeoplePicker employees={employees} projects={projects} tags={tags} selected={assignees} onChange={setAssignees} />
        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={onClose} className="px-4 py-2 text-xs text-slate-600">
            取消
          </button>
          <button type="button" disabled={submitting || assignees.length === 0} onClick={submit} className="px-4 py-2 text-xs font-semibold bg-indigo-600 text-white rounded-xl disabled:opacity-50">
            确认批量分发
          </button>
        </div>
      </div>
    </div>
  );
};
