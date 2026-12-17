import React, {useEffect, useMemo, useState} from 'react';
import {api} from '../api/client';
import {ConfirmDialog} from '../components/ConfirmDialog';
import {Employee} from '../types';

interface Props {
  employees: Employee[];
  currentUserId: string;
  onRefresh: (msg?: string) => void;
}

function isBuiltinAdminEmp(emp: Employee): boolean {
  if (emp.isBuiltinAdmin) return true;
  const u = (emp.username || emp.loginName || '').trim().toLowerCase();
  return u === 'admin';
}

function isSuperAdminEmp(emp: Employee): boolean {
  return Boolean(emp.isSuperAdmin) || isBuiltinAdminEmp(emp);
}

export const PermissionsPage: React.FC<Props> = ({ employees, currentUserId, onRefresh }) => {
  const [search, setSearch] = useState('');
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [candidateSearch, setCandidateSearch] = useState('');
  const [candidateDept, setCandidateDept] = useState('ALL');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [modalError, setModalError] = useState('');

  const [revokeTarget, setRevokeTarget] = useState<Employee | null>(null);
  const [revoking, setRevoking] = useState(false);
  const [revokeError, setRevokeError] = useState('');

  const superAdmins = useMemo(() => {
    const list = employees.filter(isSuperAdminEmp);
    list.sort((a, b) => {
      const aBuiltin = isBuiltinAdminEmp(a) ? 0 : 1;
      const bBuiltin = isBuiltinAdminEmp(b) ? 0 : 1;
      if (aBuiltin !== bBuiltin) return aBuiltin - bBuiltin;
      return String(a.name).localeCompare(String(b.name), 'zh-CN');
    });
    return list;
  }, [employees]);

  const filteredSuperAdmins = useMemo(() => {
    const kw = search.trim().toLowerCase();
    if (!kw) return superAdmins;
    return superAdmins.filter(
      (e) =>
        e.name.toLowerCase().includes(kw) ||
        (e.username || e.loginName || '').toLowerCase().includes(kw) ||
        (e.employeeNo || '').toLowerCase().includes(kw) ||
        (e.department || '').toLowerCase().includes(kw) ||
        (e.role || '').toLowerCase().includes(kw),
    );
  }, [superAdmins, search]);

  const candidates = useMemo(() => {
    return employees.filter((e) => e.status === 'active' && !isSuperAdminEmp(e));
  }, [employees]);

  const candidateDepts = useMemo(() => {
    const set = new Set<string>();
    candidates.forEach((e) => {
      if (e.department) set.add(e.department);
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'zh-CN'));
  }, [candidates]);

  const filteredCandidates = useMemo(() => {
    const kw = candidateSearch.trim().toLowerCase();
    return candidates.filter((e) => {
      if (candidateDept !== 'ALL' && e.department !== candidateDept) return false;
      if (!kw) return true;
      return (
        e.name.toLowerCase().includes(kw) ||
        (e.username || e.loginName || '').toLowerCase().includes(kw) ||
        (e.employeeNo || '').toLowerCase().includes(kw) ||
        (e.department || '').toLowerCase().includes(kw) ||
        (e.role || '').toLowerCase().includes(kw)
      );
    });
  }, [candidates, candidateSearch, candidateDept]);

  useEffect(() => {
    if (!addModalOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) {
        e.preventDefault();
        e.stopPropagation();
        setAddModalOpen(false);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [addModalOpen, submitting]);

  const openAddModal = () => {
    setCandidateSearch('');
    setCandidateDept('ALL');
    setSelectedIds([]);
    setModalError('');
    setAddModalOpen(true);
  };

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const handleBatchGrant = async () => {
    if (selectedIds.length === 0) {
      setModalError('请至少选择一名普通员工');
      return;
    }
    setSubmitting(true);
    setModalError('');
    try {
      const res = await api.post<{ count: number; granted: { name: string }[] }>('/api/permissions/super-admins/batch', {
        employeeIds: selectedIds,
      });
      setAddModalOpen(false);
      const grantedCount = res.count ?? selectedIds.length;
      onRefresh(`已为 ${grantedCount} 名员工授予 admin 超级管理员权限`);
    } catch (err: any) {
      setModalError(err?.message || '授权失败，请重试');
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmRevoke = async () => {
    if (!revokeTarget) return;
    setRevoking(true);
    setRevokeError('');
    try {
      await api.put(`/api/permissions/super-admins/${revokeTarget.id}`, { isSuperAdmin: false });
      const targetName = revokeTarget.name;
      setRevokeTarget(null);
      onRefresh(`已取消 ${targetName} 的 admin 超级管理员权限`);
    } catch (err: any) {
      setRevokeError(err?.message || '取消权限失败，请重试');
    } finally {
      setRevoking(false);
    }
  };

  const grantedCount = superAdmins.filter((e) => !isBuiltinAdminEmp(e)).length;

  return (
    <div className="space-y-4">
      {/* 顶部说明与统计 */}
      <div className="soft-card rounded-2xl p-4 sm:p-5 bg-gradient-to-r from-indigo-50/70 via-white to-violet-50/60 border border-indigo-100/80">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <span className="w-8 h-8 rounded-xl bg-indigo-600 text-white flex items-center justify-center shadow-xs">
                <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="2.2" viewBox="0 0 24 24">
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M9 12.75L11.25 15 15 9.75m-3-7.036A11.959 11.959 0 013.598 6 11.99 11.99 0 003 9.749c0 5.592 3.824 10.29 9 11.623 5.176-1.332 9-6.03 9-11.622 0-1.31-.21-2.571-.598-3.751h-.152c-3.196 0-6.1-1.248-8.25-3.285z"
                  />
                </svg>
              </span>
              <div>
                <h2 className="text-base font-bold text-slate-900">超级管理员（admin）权限管理</h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  配置后的普通员工将拥有与内置 <span className="font-mono font-semibold text-indigo-700">admin</span> 账号完全一致的系统权限，配置后立即生效。
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 pt-2 text-[11px] text-slate-600">
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white border border-slate-200/80">
                <span className="w-1.5 h-1.5 rounded-full bg-indigo-500" />
                全部项目与工单可见及操作
              </span>
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white border border-slate-200/80">
                <span className="w-1.5 h-1.5 rounded-full bg-violet-500" />
                人员 / 标签 / 状态 / 权限配置管理
              </span>
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white border border-slate-200/80">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                AI 全局模型配置与全平台审计日志
              </span>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <div className="px-3.5 py-2 rounded-xl bg-white border border-slate-200/80 text-center min-w-[84px]">
              <div className="text-[11px] text-slate-400">超级管理员</div>
              <div className="text-lg font-bold text-indigo-700 leading-tight mt-0.5">{superAdmins.length}</div>
            </div>
            <div className="px-3.5 py-2 rounded-xl bg-white border border-slate-200/80 text-center min-w-[84px]">
              <div className="text-[11px] text-slate-400">已授权员工</div>
              <div className="text-lg font-bold text-slate-800 leading-tight mt-0.5">{grantedCount}</div>
            </div>
            <button
              type="button"
              onClick={openAddModal}
              className="inline-flex items-center gap-1.5 px-4 py-2.5 bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 active:scale-[0.98] text-white text-sm font-semibold rounded-xl shadow-sm shadow-indigo-200 transition-all"
            >
              <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="2.4" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" />
              </svg>
              添加管理员
            </button>
          </div>
        </div>
      </div>

      {/* 列表卡片 */}
      <div className="soft-card rounded-2xl overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 bg-slate-50/60">
          <div className="text-xs font-semibold text-slate-700">
            当前超级管理员列表（{filteredSuperAdmins.length}）
          </div>
          <div className="relative w-full sm:w-72">
            <svg
              className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              viewBox="0 0 24 24"
            >
              <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
            </svg>
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索姓名、账号、工号或部门..."
              className="w-full pl-9 pr-3 py-1.5 text-xs bg-white border border-slate-200 rounded-xl focus:outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100 transition-all"
            />
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-100 bg-slate-50/40 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                <th className="py-2.5 px-4">成员</th>
                <th className="py-2.5 px-4">登录账号 / 工号</th>
                <th className="py-2.5 px-4">部门与角色</th>
                <th className="py-2.5 px-4">权限来源</th>
                <th className="py-2.5 px-4">在职状态</th>
                <th className="py-2.5 px-4 text-right">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {filteredSuperAdmins.map((emp) => {
                const builtin = isBuiltinAdminEmp(emp);
                const isSelf = String(emp.id) === String(currentUserId);
                return (
                  <tr key={emp.id} className="hover:bg-slate-50/70 transition-colors">
                    <td className="py-3 px-4">
                      <div className="flex items-center gap-2.5">
                        <div
                          className={`w-8 h-8 rounded-full ${emp.avatarBg || 'bg-indigo-600'} text-white flex items-center justify-center text-xs font-semibold shrink-0`}
                        >
                          {emp.name?.[0] || '?'}
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="font-semibold text-slate-900 truncate">{emp.name}</span>
                            {isSelf && (
                              <span className="px-1.5 py-0.5 rounded-md text-[10px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200/70">
                                当前账号
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="py-3 px-4">
                      <div className="font-mono text-xs text-slate-700">{emp.username || emp.loginName}</div>
                      {emp.employeeNo && <div className="text-[11px] text-slate-400 font-mono">{emp.employeeNo}</div>}
                    </td>
                    <td className="py-3 px-4">
                      <div className="text-xs font-medium text-slate-700">{emp.department || '-'}</div>
                      <div className="text-[11px] text-slate-400">{emp.role || emp.title || '-'}</div>
                    </td>
                    <td className="py-3 px-4">
                      {builtin ? (
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-amber-50 text-amber-700 border border-amber-200/80">
                          系统内置 admin
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200/80">
                          已授权（等同 admin）
                        </span>
                      )}
                    </td>
                    <td className="py-3 px-4">
                      <span
                        className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                          emp.status === 'active' ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-500'
                        }`}
                      >
                        {emp.status === 'active' ? '在职' : '离职'}
                      </span>
                    </td>
                    <td className="py-3 px-4 text-right">
                      {builtin ? (
                        <span className="text-xs text-slate-400">系统内置不可移除</span>
                      ) : isSelf ? (
                        <span className="text-xs text-slate-400">不可移除自身</span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            setRevokeError('');
                            setRevokeTarget(emp);
                          }}
                          className="px-3 py-1 text-xs font-semibold text-rose-600 bg-rose-50 hover:bg-rose-100 border border-rose-200/80 rounded-lg transition-colors"
                        >
                          取消 admin 权限
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
              {filteredSuperAdmins.length === 0 && (
                <tr>
                  <td colSpan={6} className="py-10 text-center text-xs text-slate-400">
                    未找到匹配的超级管理员
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* 添加管理员弹窗 */}
      {addModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-xs"
          onClick={(e) => {
            if (e.target === e.currentTarget && !submitting) setAddModalOpen(false);
          }}
        >
          <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-xl overflow-hidden flex flex-col max-h-[85vh]">
            <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between bg-gradient-to-r from-indigo-50/80 via-white to-violet-50/60 shrink-0">
              <div>
                <h3 className="text-base font-semibold text-slate-900">选择员工授予 admin 权限</h3>
                <p className="text-xs text-slate-500 mt-0.5">授权后，所选员工将拥有与内置 admin 完全相同的系统管理与数据访问权限。</p>
              </div>
              <button
                type="button"
                disabled={submitting}
                onClick={() => setAddModalOpen(false)}
                className="p-1 text-slate-400 hover:text-slate-600 rounded-lg hover:bg-slate-100"
              >
                <svg className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>

            <div className="p-4 border-b border-slate-100 bg-slate-50/50 flex flex-col sm:flex-row items-stretch sm:items-center gap-2 shrink-0">
              <div className="relative flex-1">
                <svg
                  className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  viewBox="0 0 24 24"
                >
                  <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
                </svg>
                <input
                  value={candidateSearch}
                  onChange={(e) => setCandidateSearch(e.target.value)}
                  placeholder="搜索在职员工姓名、账号、工号或角色..."
                  className="w-full pl-9 pr-3 py-1.5 text-xs bg-white border border-slate-200 rounded-xl focus:outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100"
                />
              </div>
              <select
                value={candidateDept}
                onChange={(e) => setCandidateDept(e.target.value)}
                className="px-3 py-1.5 text-xs bg-white border border-slate-200 rounded-xl focus:outline-none focus:border-indigo-400 text-slate-700"
              >
                <option value="ALL">全部部门</option>
                {candidateDepts.map((dept) => (
                  <option key={dept} value={dept}>
                    {dept}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex-1 overflow-y-auto p-3 space-y-1.5 min-h-[240px]">
              {filteredCandidates.map((emp) => {
                const checked = selectedIds.includes(String(emp.id));
                return (
                  <label
                    key={emp.id}
                    className={`flex items-center justify-between gap-3 px-3 py-2.5 rounded-xl border cursor-pointer transition-all ${
                      checked
                        ? 'border-indigo-300 bg-indigo-50/60 shadow-2xs'
                        : 'border-slate-200/70 bg-white hover:border-slate-300 hover:bg-slate-50/70'
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleSelect(String(emp.id))}
                        className="w-4 h-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 shrink-0"
                      />
                      <div
                        className={`w-8 h-8 rounded-full ${emp.avatarBg || 'bg-indigo-600'} text-white flex items-center justify-center text-xs font-semibold shrink-0`}
                      >
                        {emp.name?.[0] || '?'}
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-semibold text-slate-900 truncate">{emp.name}</span>
                          <span className="text-xs font-mono text-slate-400">{emp.username || emp.loginName}</span>
                        </div>
                        <div className="text-[11px] text-slate-500 truncate">
                          {emp.department || '未分配部门'} · {emp.role || emp.title || '普通成员'}
                          {emp.employeeNo ? ` · ${emp.employeeNo}` : ''}
                        </div>
                      </div>
                    </div>
                    {checked && (
                      <span className="text-[11px] font-semibold text-indigo-600 shrink-0">已选择</span>
                    )}
                  </label>
                );
              })}
              {filteredCandidates.length === 0 && (
                <div className="py-12 text-center text-xs text-slate-400">
                  {candidates.length === 0 ? '所有在职员工均已拥有 admin 权限' : '未找到匹配的在职普通员工'}
                </div>
              )}
            </div>

            {modalError && (
              <div className="mx-6 mb-2 p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-medium">
                {modalError}
              </div>
            )}

            <div className="px-6 py-3.5 border-t border-slate-100 bg-slate-50/70 flex items-center justify-between shrink-0">
              <div className="text-xs text-slate-500">
                已选择 <span className="font-bold text-indigo-700">{selectedIds.length}</span> 名员工
                {selectedIds.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setSelectedIds([])}
                    className="ml-2 text-slate-400 hover:text-slate-600 underline underline-offset-2"
                  >
                    清空
                  </button>
                )}
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => setAddModalOpen(false)}
                  className="px-3.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-100 rounded-lg transition-colors"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={submitting || selectedIds.length === 0}
                  onClick={handleBatchGrant}
                  className="px-4 py-1.5 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 rounded-lg shadow-sm transition-colors disabled:opacity-50"
                >
                  {submitting ? '授权中...' : `确认授予 admin 权限（${selectedIds.length}）`}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 取消超级管理员权限确认弹窗 */}
      <ConfirmDialog
        open={Boolean(revokeTarget)}
        title="取消超级管理员权限"
        description={
          revokeTarget && (
            <>
              确定取消 <span className="font-semibold text-slate-900">{revokeTarget.name}</span>（
              <span className="font-mono text-xs">{revokeTarget.username || revokeTarget.loginName}</span>
              ）的 <span className="font-semibold text-rose-600">admin 超级管理员权限</span> 吗？
            </>
          )
        }
        hint="取消后将立即生效，该成员将恢复为普通成员权限，不再能访问配置管理菜单或跨项目全量数据。"
        confirmText="确认取消权限"
        danger
        loading={revoking}
        error={revokeError}
        onConfirm={handleConfirmRevoke}
        onClose={() => {
          if (!revoking) setRevokeTarget(null);
        }}
      />
    </div>
  );
};
