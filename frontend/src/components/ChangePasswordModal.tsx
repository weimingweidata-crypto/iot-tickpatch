import React, {useState} from 'react';
import {api, ApiError} from '../api/client';

interface Props {
  onClose: () => void;
  onSuccess: (msg: string) => void;
}

export const ChangePasswordModal: React.FC<Props> = ({ onClose, onSuccess }) => {
  const [oldPassword, setOldPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [resetConfirmOpen, setResetConfirmOpen] = useState(false);
  const [err, setErr] = useState('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr('');
    if (!oldPassword || !newPassword) {
      setErr('请填写原密码和新密码');
      return;
    }
    if (newPassword.length < 6) {
      setErr('新密码长度至少为 6 位');
      return;
    }
    if (newPassword !== confirmPassword) {
      setErr('两次输入的新密码不一致');
      return;
    }
    setLoading(true);
    try {
      await api.post('/api/auth/change-password', {
        oldPassword,
        newPassword,
      });
      onClose();
      onSuccess('密码修改成功，请使用新密码重新登录');
    } catch (error) {
      setErr(error instanceof ApiError ? error.message : '修改密码失败');
    } finally {
      setLoading(false);
    }
  };

  const handleResetPassword = async () => {
    setErr('');
    setLoading(true);
    try {
      await api.post('/api/auth/reset-password');
      onClose();
      onSuccess('密码已重置为 123456，请重新登录');
    } catch (error) {
      setErr(error instanceof ApiError ? error.message : '重置密码失败');
      setResetConfirmOpen(false);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-xs"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-sm overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between bg-gradient-to-r from-indigo-50/80 via-white to-violet-50/60">
          <div className="flex items-center gap-2">
            <span className="w-2.5 h-2.5 rounded-full bg-indigo-600" />
            <h2 className="text-base font-semibold text-slate-900">修改密码</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 text-slate-400 hover:text-slate-600 rounded-lg hover:bg-slate-100"
          >
            <svg className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          {err && (
            <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-medium">
              {err}
            </div>
          )}

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1.5">原密码</label>
            <input
              type="password"
              autoFocus
              value={oldPassword}
              onChange={(e) => setOldPassword(e.target.value)}
              placeholder="请输入当前密码（初始为 123456）"
              className="w-full px-3 py-2 text-sm bg-slate-50/70 border border-slate-200 rounded-xl focus:outline-none focus:bg-white focus:border-indigo-500"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1.5">新密码</label>
            <input
              type="password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder="至少 6 位字符"
              className="w-full px-3 py-2 text-sm bg-slate-50/70 border border-slate-200 rounded-xl focus:outline-none focus:bg-white focus:border-indigo-500"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1.5">确认新密码</label>
            <input
              type="password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder="请再次输入新密码"
              className="w-full px-3 py-2 text-sm bg-slate-50/70 border border-slate-200 rounded-xl focus:outline-none focus:bg-white focus:border-indigo-500"
            />
          </div>

          {resetConfirmOpen && (
            <div className="p-3 rounded-xl bg-amber-50 border border-amber-200/80 space-y-2">
              <p className="text-xs font-medium text-amber-900">确认将当前账号密码重置为 <span className="font-mono font-bold">123456</span> 吗？重置后将退出到登录页。</p>
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => setResetConfirmOpen(false)}
                  className="px-3 py-1 text-xs font-medium text-slate-600 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={loading}
                  onClick={handleResetPassword}
                  className="px-3 py-1 text-xs font-semibold text-white bg-amber-600 hover:bg-amber-700 disabled:opacity-60 rounded-lg"
                >
                  {loading ? '重置中...' : '确认重置'}
                </button>
              </div>
            </div>
          )}

          <div className="pt-2 flex items-center justify-end gap-2">
            <button
              type="button"
              disabled={loading}
              onClick={() => {
                setErr('');
                setResetConfirmOpen((v) => !v);
              }}
              title="忘记原密码时可直接将密码重置为 123456"
              className="px-3.5 py-1.5 text-xs font-semibold text-amber-700 bg-amber-50 border border-amber-200 hover:bg-amber-100 disabled:opacity-60 rounded-lg transition-colors"
            >
              重置密码
            </button>
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-1.5 text-xs font-semibold text-slate-600 bg-white border border-slate-200 hover:bg-slate-100 rounded-lg transition-colors"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={loading}
              className="px-4 py-1.5 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 rounded-lg transition-colors"
            >
              {loading ? '保存中...' : '确认修改'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
