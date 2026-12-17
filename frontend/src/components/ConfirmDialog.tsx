import React, {useEffect} from 'react';

interface Props {
  open: boolean;
  title: string;
  /** 操作对象或一句话说明，展示在标题下方 */
  description?: React.ReactNode;
  /** 灰底约束提示，例如"仅当没有工单时可删除" */
  hint?: React.ReactNode;
  confirmText?: string;
  cancelText?: string;
  /** 危险操作：确认按钮变红，图标用警告色 */
  danger?: boolean;
  loading?: boolean;
  /** 失败原因显示在弹窗内，用户不必去页面顶部找 */
  error?: string;
  onConfirm: () => void;
  onClose: () => void;
}

/**
 * 通用确认弹窗，替代浏览器原生 window.confirm。
 * 危险操作默认聚焦「取消」，避免回车误触；Esc / 点击遮罩关闭。
 */
export const ConfirmDialog: React.FC<Props> = ({
  open,
  title,
  description,
  hint,
  confirmText = '删除',
  cancelText = '取消',
  danger = true,
  loading = false,
  error,
  onConfirm,
  onClose,
}) => {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (!loading) onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, loading, onClose]);

  if (!open) return null;

  const tone = danger
    ? {
        dot: 'bg-rose-500',
        header: 'bg-gradient-to-r from-rose-50/80 via-white to-orange-50/60',
        iconWrap: 'bg-rose-100 text-rose-600',
        button: 'bg-rose-600 hover:bg-rose-700',
      }
    : {
        dot: 'bg-indigo-600',
        header: 'bg-gradient-to-r from-indigo-50/80 via-white to-violet-50/60',
        iconWrap: 'bg-indigo-100 text-indigo-600',
        button: 'bg-indigo-600 hover:bg-indigo-700',
      };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-xs"
      onClick={(e) => {
        if (e.target === e.currentTarget && !loading) onClose();
      }}
    >
      <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-sm overflow-hidden">
        <div className={`px-6 py-4 border-b border-slate-100 flex items-center gap-3 ${tone.header}`}>
          <span className={`w-9 h-9 shrink-0 rounded-xl flex items-center justify-center ${tone.iconWrap}`}>
            <svg className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M12 9v4m0 4h.01M10.29 3.86l-8.02 13.9A1.99 1.99 0 004 21h16a1.99 1.99 0 001.73-3.24l-8.02-13.9a2 2 0 00-3.42 0z"
              />
            </svg>
          </span>
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-slate-900">{title}</h2>
            <div className="flex items-center gap-1.5 mt-0.5">
              <span className={`w-1.5 h-1.5 rounded-full ${tone.dot}`} />
              <span className="text-[11px] text-slate-500">此操作需要确认</span>
            </div>
          </div>
        </div>

        <div className="p-6 space-y-4">
          {description && <div className="text-sm text-slate-700 leading-relaxed">{description}</div>}

          {hint && (
            <div className="flex gap-2 p-3 rounded-xl bg-slate-50 border border-slate-200/80 text-xs text-slate-600 leading-relaxed">
              <svg className="w-4 h-4 shrink-0 mt-0.5 text-slate-400" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
              </svg>
              <div>{hint}</div>
            </div>
          )}

          {error && (
            <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-medium leading-relaxed">
              {error}
            </div>
          )}

          <div className="pt-2 flex items-center justify-end gap-2">
            <button
              type="button"
              autoFocus
              disabled={loading}
              onClick={onClose}
              className="px-3.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-100 rounded-lg transition-colors disabled:opacity-50"
            >
              {cancelText}
            </button>
            <button
              type="button"
              disabled={loading}
              onClick={onConfirm}
              className={`px-4 py-1.5 text-xs font-semibold text-white rounded-lg shadow-sm transition-colors disabled:opacity-60 ${tone.button}`}
            >
              {loading ? '处理中...' : confirmText}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
