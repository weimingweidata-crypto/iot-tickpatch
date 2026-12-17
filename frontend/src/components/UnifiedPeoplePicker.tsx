import React, {useMemo, useState} from 'react';
import {useRemoteEmployees} from '../hooks/useRemoteEmployees';
import {Employee, Project, Tag} from '../types';
import {OrgPeopleTreePanel} from './OrgPeopleTreePanel';

interface Props {
  employees: Employee[];
  projects: Project[];
  tags: Tag[];
  scopeProjectId?: string | null;
  selected: { id: string; isPrimary: boolean }[];
  onChange: (next: { id: string; isPrimary: boolean }[]) => void;
  label?: string;
}

export const UnifiedPeoplePicker: React.FC<Props> = ({
  employees,
  projects,
  tags,
  scopeProjectId,
  selected,
  onChange,
  label = '指派处理人 (可多选)',
}) => {
  const [activeTab, setActiveTab] = useState<'tree' | 'flat'>('tree');
  const [searchAll, setSearchAll] = useState(false);
  const [tagFilter, setTagFilter] = useState<string | null>(null);
  const [query, setQuery] = useState('');

  const project = projects.find((p) => String(p.id) === String(scopeProjectId));
  const empById = useMemo(() => new Map(employees.map((e) => [String(e.id), e])), [employees]);

  // 优先置顶：已选人员 + 当前项目已关联成员
  const priorityIds = useMemo(() => {
    const ordered: string[] = [];
    const seen = new Set<string>();
    for (const s of selected) {
      const sid = String(s.id);
      if (!seen.has(sid)) {
        seen.add(sid);
        ordered.push(sid);
      }
    }
    for (const mid of project?.memberIds || []) {
      const smid = String(mid);
      if (!seen.has(smid)) {
        seen.add(smid);
        ordered.push(smid);
      }
    }
    return ordered;
  }, [selected, project?.memberIds]);

  const restrictToIds = useMemo(() => {
    if (searchAll || !project || project.memberIds.length === 0) return null;
    return project.memberIds.map(String);
  }, [searchAll, project]);

  const { items: pool, total, loading, hasMore, loadMore } = useRemoteEmployees({
    query,
    priorityIds,
    tagId: tagFilter,
    pageSize: 10,
    restrictToIds,
    enabled: activeTab === 'flat',
  });

  const projectMemberSet = useMemo(() => new Set((project?.memberIds || []).map(String)), [project?.memberIds]);

  const addMany = (empIds: string[]) => {
    if (!empIds.length) return;
    const existing = new Set(selected.map((s) => String(s.id)));
    const next = [...selected];
    for (const rawId of empIds) {
      const id = String(rawId);
      if (!existing.has(id)) {
        existing.add(id);
        next.push({ id, isPrimary: next.length === 0 });
      }
    }
    onChange(next);
  };

  const removeMany = (empIds: string[]) => {
    const rm = new Set(empIds.map(String));
    const next = selected.filter((s) => !rm.has(String(s.id)));
    if (next.length > 0 && !next.some((s) => s.isPrimary)) {
      next[0] = { ...next[0], isPrimary: true };
    }
    onChange(next);
  };

  const toggle = (empId: string) => {
    const sid = String(empId);
    const exists = selected.find((s) => String(s.id) === sid);
    if (exists) {
      removeMany([sid]);
    } else {
      addMany([sid]);
    }
  };

  const handleScroll = (e: React.UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    if (hasMore && !loading && el.scrollTop + el.clientHeight >= el.scrollHeight - 24) {
      loadMore();
    }
  };

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between text-xs gap-2">
        <span className="font-medium text-slate-700">{label}</span>
        <div className="flex items-center gap-2">
          {selected.length > 0 && (
            <button
              type="button"
              onClick={() => onChange([])}
              className="text-[11px] text-slate-400 hover:text-rose-600 transition-colors"
            >
              清空已选
            </button>
          )}
          {activeTab === 'flat' && (
            <label className="inline-flex items-center gap-1 text-[11px] text-slate-500 cursor-pointer">
              <input type="checkbox" checked={searchAll} onChange={(e) => setSearchAll(e.target.checked)} className="rounded border-slate-300" />
              搜全员
            </label>
          )}
        </div>
      </div>

      {/* 已选指派人回显区 */}
      {selected.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5 p-2 rounded-lg bg-indigo-50/50 border border-indigo-200/70">
          {selected.map((s) => {
            const sid = String(s.id);
            const emp = empById.get(sid) || pool.find((e) => String(e.id) === sid);
            const name = emp?.name || `员工 #${sid}`;
            const avatarBg = emp?.avatarBg || 'bg-indigo-600';
            return (
              <span
                key={sid}
                className="inline-flex items-center gap-1 pl-1 pr-1.5 py-0.5 rounded-full bg-white border border-indigo-200 text-xs text-indigo-800 font-medium shadow-2xs"
              >
                <span className={`w-4 h-4 rounded-full ${avatarBg} text-white text-[9px] font-bold flex items-center justify-center shrink-0`}>
                  {name[0]}
                </span>
                <span>{name}</span>
                <button
                  type="button"
                  onClick={() => removeMany([sid])}
                  title={`移除 ${name}`}
                  className="text-slate-400 hover:text-rose-500 leading-none ml-0.5"
                >
                  ×
                </button>
              </span>
            );
          })}
        </div>
      ) : (
        <div className="text-[11px] text-slate-400 italic px-1">暂未选择指派人</div>
      )}

      {/* Tab 切换：组织树 / 平铺人员 */}
      <div className="flex items-center justify-between gap-2">
        <div className="inline-flex p-0.5 rounded-lg bg-slate-200/70 text-[11px] font-semibold">
          <button
            type="button"
            onClick={() => setActiveTab('tree')}
            className={`px-2.5 py-1 rounded-md transition-all ${
              activeTab === 'tree' ? 'bg-white text-indigo-700 shadow-2xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            组织树
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('flat')}
            className={`px-2.5 py-1 rounded-md transition-all ${
              activeTab === 'flat' ? 'bg-white text-indigo-700 shadow-2xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            平铺人员
          </button>
        </div>
        {selected.length > 0 && (
          <span className="text-[11px] text-indigo-600 font-medium">已选 {selected.length} 人</span>
        )}
      </div>

      {activeTab === 'tree' ? (
        <OrgPeopleTreePanel
          employees={employees}
          selectedIds={selected.map((s) => String(s.id))}
          onSelectEmployees={addMany}
          onDeselectEmployees={removeMany}
          maxHeightClass="max-h-48"
        />
      ) : (
        <>
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="实时检索员工：姓名 / 登录名 / 工号 / 部门..."
            className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-indigo-500"
          />

          <div className="flex flex-wrap gap-1">
            <button
              type="button"
              onClick={() => setTagFilter(null)}
              className={`px-2 py-0.5 rounded-full text-[10px] border ${!tagFilter ? 'bg-indigo-600 text-white border-indigo-600' : 'bg-slate-50 text-slate-600 border-slate-200'}`}
            >
              全部标签
            </button>
            {tags.slice(0, 8).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setTagFilter(tagFilter === t.id ? null : t.id)}
                className={`px-2 py-0.5 rounded-full text-[10px] border ${tagFilter === t.id ? 'bg-indigo-600 text-white border-indigo-600' : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'}`}
              >
                {t.name}
              </button>
            ))}
          </div>

          <div
            onScroll={handleScroll}
            className="grid grid-cols-2 gap-1.5 max-h-44 overflow-y-auto p-1 bg-slate-50/60 rounded-lg border border-slate-200/70"
          >
            {pool.map((emp) => {
              const sel = selected.find((s) => String(s.id) === String(emp.id));
              const isAssoc = projectMemberSet.has(String(emp.id));
              return (
                <div
                  key={emp.id}
                  onClick={() => toggle(String(emp.id))}
                  className={`flex items-center gap-2 px-2 py-1.5 rounded-md border text-xs cursor-pointer transition-colors ${
                    sel ? 'border-indigo-500 bg-indigo-50/70 text-indigo-800' : 'border-slate-200 bg-white hover:bg-slate-50'
                  }`}
                >
                  <span className={`w-5 h-5 rounded-full ${emp.avatarBg} text-white text-[10px] font-bold flex items-center justify-center shrink-0`}>
                    {emp.name[0]}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="font-medium truncate flex items-center gap-1">
                      <span className="truncate">{emp.name}</span>
                      {isAssoc && !sel && (
                        <span className="text-[9px] px-1 rounded bg-indigo-50 text-indigo-600 shrink-0">已关联</span>
                      )}
                    </div>
                    <div className="text-[10px] text-slate-400 truncate">{emp.role}</div>
                  </div>
                  {sel && (
                    <span className="text-[10px] text-indigo-600 font-semibold shrink-0">✓</span>
                  )}
                </div>
              );
            })}
            {loading && (
              <div className="col-span-2 text-center py-2 text-[11px] text-slate-400">正在加载员工...</div>
            )}
            {!loading && pool.length === 0 && (
              <div className="col-span-2 text-center py-3 text-[11px] text-slate-400">暂无匹配成员，可勾选「搜全员」</div>
            )}
            {!loading && hasMore && (
              <button
                type="button"
                onClick={loadMore}
                className="col-span-2 py-1.5 text-[11px] font-medium text-indigo-600 hover:bg-indigo-50 rounded-md transition-colors"
              >
                加载更多（已展示 {pool.length} / {total}）
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
};
