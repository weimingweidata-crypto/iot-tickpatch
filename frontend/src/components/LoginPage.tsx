import React, {useState} from 'react';
import {api, ApiError, setAuthToken, setOperatorId} from '../api/client';
import {Employee} from '../types';

interface Props {
  onLoginSuccess: (user: Employee) => void;
}

const SAVED_CRED_KEY = 'tickpatch_saved_login_v1';

function loadSavedCredentials(): { username: string; password: string; remember: boolean } {
  try {
    const raw = window.localStorage.getItem(SAVED_CRED_KEY);
    if (!raw) return { username: '', password: '', remember: true };
    const decoded = JSON.parse(decodeURIComponent(escape(window.atob(raw))));
    return {
      username: typeof decoded?.u === 'string' ? decoded.u : '',
      password: typeof decoded?.p === 'string' ? decoded.p : '',
      remember: decoded?.r !== false,
    };
  } catch {
    return { username: '', password: '', remember: true };
  }
}

function saveBrowserCredentials(username: string, password: string, remember: boolean, displayName?: string) {
  try {
    if (remember) {
      const encoded = window.btoa(unescape(encodeURIComponent(JSON.stringify({ u: username, p: password, r: true }))));
      window.localStorage.setItem(SAVED_CRED_KEY, encoded);
      // 在 HTTPS / localhost 环境下同步调用浏览器原生密码管理器（Credential Management API）
      const win = window as unknown as { PasswordCredential?: new (data: { id: string; password: string; name?: string }) => Credential };
      if (navigator.credentials?.store && win.PasswordCredential) {
        const cred = new win.PasswordCredential({ id: username, password, name: displayName || username });
        navigator.credentials.store(cred).catch(() => {});
      }
    } else {
      window.localStorage.removeItem(SAVED_CRED_KEY);
    }
  } catch {
    // 忽略隐私模式或浏览器存储限制
  }
}

export const LoginPage: React.FC<Props> = ({ onLoginSuccess }) => {
  const initial = loadSavedCredentials();
  const [username, setUsername] = useState(initial.username);
  const [password, setPassword] = useState(initial.password);
  const [rememberMe, setRememberMe] = useState(initial.remember);
  const [showPwd, setShowPwd] = useState(false);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');
  const [notice, setNotice] = useState('');

  // 登录页修改密码弹窗状态
  const [pwdModalOpen, setPwdModalOpen] = useState(false);
  const [pwdUser, setPwdUser] = useState('');
  const [oldPwd, setOldPwd] = useState('');
  const [newPwd, setNewPwd] = useState('');
  const [confirmPwd, setConfirmPwd] = useState('');
  const [pwdErr, setPwdErr] = useState('');
  const [pwdSaving, setPwdSaving] = useState(false);

  const openPwdModal = () => {
    setPwdUser(username.trim());
    setOldPwd('');
    setNewPwd('');
    setConfirmPwd('');
    setPwdErr('');
    setPwdModalOpen(true);
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetUser = pwdUser.trim();
    if (!targetUser) {
      setPwdErr('请输入用户名');
      return;
    }
    if (!oldPwd || !newPwd) {
      setPwdErr('请输入当前密码和新密码');
      return;
    }
    if (newPwd.trim().length < 6) {
      setPwdErr('新密码长度至少为 6 位');
      return;
    }
    if (newPwd !== confirmPwd) {
      setPwdErr('两次输入的新密码不一致');
      return;
    }
    setPwdErr('');
    setPwdSaving(true);
    try {
      await api.post<{ ok: boolean; username: string }>('/api/auth/change-password-public', {
        username: targetUser,
        oldPassword: oldPwd,
        newPassword: newPwd,
      });
      setUsername(targetUser);
      setPassword(newPwd);
      if (rememberMe) saveBrowserCredentials(targetUser, newPwd, true);
      setPwdModalOpen(false);
      setErr('');
      setNotice('密码修改成功，已为您填入新密码，直接点击登录即可。');
    } catch (error) {
      setPwdErr(error instanceof ApiError ? error.message : '修改密码失败，请重试');
    } finally {
      setPwdSaving(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const u = username.trim();
    if (!u || !password) {
      setErr('请输入登录账号和密码');
      return;
    }
    setErr('');
    setLoading(true);
    try {
      const res = await api.post<{ token: string; expiresIn: number; user: Employee }>('/api/auth/login', {
        username: u,
        password,
      });
      saveBrowserCredentials(u, password, rememberMe, res.user.name);
      setAuthToken(res.token);
      setOperatorId(res.user.id);
      onLoginSuccess(res.user);
    } catch (error) {
      setErr(error instanceof ApiError ? error.message : '登录失败，请检查账号或密码');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="relative min-h-screen w-full overflow-hidden bg-[#05091a] flex items-center justify-center">
      {/* 全屏企业级主题背景大图：前路有光，身后有我 */}
      <div
        className="absolute inset-0 bg-cover bg-center bg-no-repeat scale-[1.01]"
        style={{ backgroundImage: "url('/login-bg.svg')" }}
        aria-hidden="true"
      />
      {/* 柔和极光氛围光晕与星尘微动效 */}
      <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
        <div className="login-aurora-orb absolute -top-24 left-[18%] w-[460px] h-[460px] rounded-full bg-indigo-500/20 blur-[110px]" />
        <div className="login-aurora-orb absolute bottom-[-10%] left-[28%] w-[520px] h-[360px] rounded-full bg-amber-400/18 blur-[120px]" />
        <div className="absolute inset-0 bg-gradient-to-r from-slate-950/35 via-slate-950/15 to-slate-950/60" />
      </div>

      {/* 企业级左右分栏布局 */}
      <div className="relative z-10 w-full max-w-6xl mx-auto px-6 py-10 grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-center">
        {/* 左侧品牌意境与企业宣传区 */}
        <div className="lg:col-span-7 text-white flex flex-col justify-between space-y-8">
          <div className="inline-flex items-center gap-2.5 px-3.5 py-1.5 rounded-full bg-white/10 backdrop-blur-md border border-white/15 w-fit shadow-lg">
            <span className="w-2 h-2 rounded-full bg-amber-300 shadow-[0_0_10px_rgba(252,211,77,0.9)] animate-pulse" />
            <span className="text-xs font-semibold tracking-wider text-amber-100/95">
              CLOUD · ENTERPRISE
            </span>
          </div>

          <div className="space-y-5">
            <h1 className="text-4xl sm:text-5xl xl:text-[56px] font-black tracking-tight leading-[1.15] login-hero-gradient-text drop-shadow-[0_6px_28px_rgba(245,158,11,0.28)]">
              前路有光，身后有我
            </h1>

            <div className="cloud-banner w-fit">
              <span className="cloud-banner-border" aria-hidden="true" />
              <div className="cloud-banner-inner">
                <span className="cloud-banner-sweep" aria-hidden="true" />
                <svg className="w-4 h-4 cloud-star-icon text-amber-300 shrink-0" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M12 1.5l2.2 7.3L21.5 11l-7.3 2.2L12 20.5l-2.2-7.3L2.5 11l7.3-2.2L12 1.5z" />
                </svg>
                <span className="cloud-slogan-text text-sm font-extrabold whitespace-nowrap">
                  不是每一个产品都叫极简管理系统
                </span>
              </div>
            </div>

            <p className="text-sm xl:text-[15px] text-amber-100/95 lg:whitespace-nowrap leading-relaxed font-medium drop-shadow-[0_2px_12px_rgba(30,18,6,0.75)]">
              照亮每一次研发交付的前行之路，做你身后始终可靠、全链路可追溯的团队协同护盾。
            </p>
          </div>

          <div className="hidden sm:grid grid-cols-3 gap-3 max-w-xl pt-2">
            {[
              { title: '全链路闭环', desc: '父子拆解 · 流程编排' },
              { title: 'AI 原生协同', desc: 'Claude Code MCP 直连' },
              { title: '实时护航', desc: '企微极简2号精准触达' },
            ].map((item) => (
              <div
                key={item.title}
                className="px-3.5 py-3 rounded-2xl bg-slate-950/55 backdrop-blur-md border border-white/15 shadow-lg shadow-slate-950/30"
              >
                <div className="text-xs font-bold text-amber-200">{item.title}</div>
                <div className="text-[11px] text-slate-100/90 mt-0.5 leading-snug">{item.desc}</div>
              </div>
            ))}
          </div>
        </div>

        {/* 右侧企业级毛玻璃登录卡片 */}
        <div className="lg:col-span-5 flex justify-center lg:justify-end">
          <div className="w-full max-w-md bg-white/95 backdrop-blur-xl rounded-3xl shadow-[0_24px_70px_-16px_rgba(2,6,23,0.75)] border border-white/50 overflow-hidden">
            <div className="px-8 pt-8 pb-6 bg-gradient-to-r from-indigo-50/80 via-white/95 to-amber-50/50 border-b border-slate-100">
              <div className="flex items-center gap-3">
                <div className="w-11 h-11 rounded-2xl bg-gradient-to-br from-indigo-500 via-violet-500 to-fuchsia-500 flex items-center justify-center text-white shadow-md shadow-indigo-200">
                  <svg className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth="2.2" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M12 19l9 2-9-18-9 18 9-2zm0 0v-8" />
                  </svg>
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <h2 className="text-xl font-bold text-slate-900 tracking-tight">极简管理系统</h2>
                  </div>
                  <p className="text-xs text-slate-500 mt-0.5">极简 · 企业级研发工单协同平台</p>
                </div>
              </div>
            </div>

            <form method="post" autoComplete="on" onSubmit={handleSubmit} className="p-8 space-y-5">
              <div>
                <h3 className="text-base font-bold text-slate-900">员工登录</h3>
                <p className="text-xs text-slate-500 mt-1">请使用用户名（username）登录</p>
              </div>

              {notice && (
                <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700 text-xs font-medium flex items-center gap-2">
                  <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M9 12.75L11.25 15 15 9.75M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                  </svg>
                  <span>{notice}</span>
                </div>
              )}

              {err && (
                <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-medium flex items-center gap-2">
                  <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m9-.75a9 9 0 11-18 0 9 9 0 0118 0zm-9 3.75h.008v.008H12v-.008z" />
                  </svg>
                  <span>{err}</span>
                </div>
              )}

              <div className="space-y-4">
                <div>
                  <label htmlFor="login-username" className="block text-xs font-semibold text-slate-700 mb-1.5">用户名</label>
                  <input
                    id="login-username"
                    name="username"
                    type="text"
                    autoFocus
                    autoComplete="username"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder="请输入 username（如 weimingwei）"
                    className="w-full px-3.5 py-2.5 text-sm text-slate-900 bg-slate-50/80 border border-slate-200 rounded-xl focus:outline-none focus:bg-white focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 transition-all"
                  />
                </div>

                <div>
                  <label htmlFor="login-password" className="block text-xs font-semibold text-slate-700 mb-1.5">登录密码</label>
                  <div className="relative">
                    <input
                      id="login-password"
                      name="password"
                      type={showPwd ? 'text' : 'password'}
                      autoComplete="current-password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="请输入密码（默认初始密码 123456）"
                      className="w-full px-3.5 py-2.5 pr-10 text-sm text-slate-900 bg-slate-50/80 border border-slate-200 rounded-xl focus:outline-none focus:bg-white focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 transition-all"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPwd((v) => !v)}
                      title={showPwd ? '隐藏密码' : '显示密码'}
                      aria-label={showPwd ? '隐藏密码' : '显示密码'}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded-lg text-slate-400 hover:text-indigo-600 hover:bg-indigo-50/60 transition-colors"
                    >
                      {showPwd ? (
                        <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="1.9" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" d="M3.98 8.223A10.477 10.477 0 001.934 12C3.226 16.338 7.244 19.5 12 19.5c.993 0 1.953-.138 2.863-.395M6.228 6.228A10.45 10.45 0 0112 4.5c4.756 0 8.773 3.162 10.065 7.498a10.523 10.523 0 01-4.293 5.774M6.228 6.228L3 3m3.228 3.228l3.65 3.65m7.894 7.894L21 21m-3.228-3.228l-3.65-3.65m0 0a3 3 0 10-4.243-4.243m4.242 4.242L9.88 9.88" />
                        </svg>
                      ) : (
                        <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="1.9" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" d="M2.036 12.322a1.012 1.012 0 010-.639C3.423 7.51 7.36 4.5 12 4.5c4.638 0 8.573 3.007 9.963 7.178.07.207.07.431 0 .639C20.577 16.49 16.64 19.5 12 19.5c-4.638 0-8.573-3.007-9.963-7.178z" />
                          <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                        </svg>
                      )}
                    </button>
                  </div>
                </div>

                <div className="flex items-center justify-between pt-0.5">
                  <label className="inline-flex items-center gap-2 text-xs text-slate-600 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={rememberMe}
                      onChange={(e) => {
                        const next = e.target.checked;
                        setRememberMe(next);
                        if (!next) {
                          try { window.localStorage.removeItem(SAVED_CRED_KEY); } catch {}
                        }
                      }}
                      className="w-3.5 h-3.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 cursor-pointer"
                    />
                    <span>记住账号密码</span>
                  </label>
                  <button
                    type="button"
                    onClick={openPwdModal}
                    className="text-xs text-slate-600 hover:text-indigo-600 transition-colors cursor-pointer"
                  >
                    修改密码
                  </button>
                </div>
              </div>

              <button
                type="submit"
                disabled={loading}
                className="w-full py-2.5 px-4 rounded-xl bg-gradient-to-r from-indigo-600 via-violet-600 to-indigo-600 hover:from-indigo-500 hover:via-violet-500 hover:to-indigo-500 active:scale-[0.99] disabled:opacity-60 text-white text-sm font-semibold shadow-lg shadow-indigo-500/25 transition-all"
              >
                {loading ? '正在登录...' : '登 录'}
              </button>

              <div className="p-3 rounded-xl bg-slate-50/90 border border-slate-100 text-[11px] text-slate-500 leading-relaxed">
                首次登录默认初始密码为 <span className="font-mono font-semibold text-slate-700">123456</span>，可点击上方「修改密码」或登录后在左下角修改。
              </div>
            </form>
          </div>
        </div>
      </div>

      {/* 登录页修改密码弹窗 */}
      {pwdModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/55 backdrop-blur-xs"
          onClick={(e) => {
            if (e.target === e.currentTarget && !pwdSaving) setPwdModalOpen(false);
          }}
        >
          <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-sm overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between bg-gradient-to-r from-indigo-50/80 via-white to-violet-50/60">
              <div className="flex items-center gap-2">
                <span className="w-2.5 h-2.5 rounded-full bg-indigo-600" />
                <h3 className="text-base font-semibold text-slate-900">修改登录密码</h3>
              </div>
              <button
                type="button"
                disabled={pwdSaving}
                onClick={() => setPwdModalOpen(false)}
                className="p-1 text-slate-400 hover:text-slate-600 rounded-lg hover:bg-slate-100"
              >
                <svg className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>

            <form onSubmit={handleChangePassword} className="p-6 space-y-3.5">
              {pwdErr && (
                <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-medium">
                  {pwdErr}
                </div>
              )}
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">用户名</label>
                <input
                  type="text"
                  required
                  value={pwdUser}
                  onChange={(e) => setPwdUser(e.target.value)}
                  placeholder="请输入 username"
                  className="w-full px-3 py-2 text-sm text-slate-900 bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:bg-white focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">当前密码</label>
                <input
                  type="password"
                  required
                  value={oldPwd}
                  onChange={(e) => setOldPwd(e.target.value)}
                  placeholder="默认初始密码为 123456"
                  className="w-full px-3 py-2 text-sm text-slate-900 bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:bg-white focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">新密码（至少 6 位）</label>
                <input
                  type="password"
                  required
                  minLength={6}
                  value={newPwd}
                  onChange={(e) => setNewPwd(e.target.value)}
                  placeholder="请输入新密码"
                  className="w-full px-3 py-2 text-sm text-slate-900 bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:bg-white focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">确认新密码</label>
                <input
                  type="password"
                  required
                  minLength={6}
                  value={confirmPwd}
                  onChange={(e) => setConfirmPwd(e.target.value)}
                  placeholder="请再次输入新密码"
                  className="w-full px-3 py-2 text-sm text-slate-900 bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:bg-white focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100"
                />
              </div>
              <div className="pt-2 border-t border-slate-100 flex items-center justify-end gap-2">
                <button
                  type="button"
                  disabled={pwdSaving}
                  onClick={() => setPwdModalOpen(false)}
                  className="px-3.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-100 rounded-lg transition-colors"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={pwdSaving}
                  className="px-4 py-1.5 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 rounded-lg shadow-sm transition-colors disabled:opacity-60"
                >
                  {pwdSaving ? '保存中...' : '确认修改'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
