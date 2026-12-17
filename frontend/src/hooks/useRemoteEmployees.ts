import {useCallback, useEffect, useRef, useState} from 'react';
import {api} from '../api/client';
import {Employee} from '../types';

interface RemoteEmployeesParams {
  query: string;
  priorityIds: string[];
  tagId?: string | null;
  pageSize?: number;
  enabled?: boolean;
  /** 可选范围过滤：仅展示指定 ID 集合（如未勾选“搜全员”时只查项目成员） */
  restrictToIds?: string[] | null;
}

interface EmployeesPageResponse {
  items: Employee[];
  total: number;
  page: number;
  pageSize: number;
  hasMore: boolean;
  stale: boolean;
}

/**
 * 统一远程员工分页检索 Hook：
 * 1. 自动把已关联/已选成员（priorityIds）传给后端 /api/employees 优先置顶返回；
 * 2. 支持关键字防抖（200ms）实时请求后端检索；
 * 3. 支持滚动加载 / 点击“加载更多”分页拉取。
 */
export function useRemoteEmployees({
  query,
  priorityIds,
  tagId = null,
  pageSize = 10,
  enabled = true,
  restrictToIds = null,
}: RemoteEmployeesParams) {
  const [items, setItems] = useState<Employee[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);

  const reqSeqRef = useRef(0);
  const priorityKey = priorityIds.join(',');
  const restrictKey = restrictToIds ? restrictToIds.join(',') : '';

  const fetchPage = useCallback(
    async (targetPage: number, append: boolean, qVal: string) => {
      const seq = ++reqSeqRef.current;
      setLoading(true);
      try {
        const params = new URLSearchParams({
          include_inactive: 'false',
          page: String(targetPage),
          pageSize: String(pageSize),
        });
        if (qVal.trim()) params.set('q', qVal.trim());
        if (priorityKey) params.set('priorityIds', priorityKey);
        if (tagId && tagId !== 'ALL') params.set('tagId', tagId);

        const res = await api.get<EmployeesPageResponse>(`/api/employees?${params.toString()}`);
        if (seq !== reqSeqRef.current) return;

        let nextList = res.items || [];
        if (restrictToIds && restrictToIds.length > 0) {
          const allow = new Set(restrictToIds);
          nextList = nextList.filter((e) => allow.has(e.id));
        }

        setItems((prev) => {
          if (!append) return nextList;
          const seen = new Set(prev.map((x) => x.id));
          return [...prev, ...nextList.filter((x) => !seen.has(x.id))];
        });
        setTotal(restrictToIds && restrictToIds.length > 0 ? nextList.length : (res.total ?? nextList.length));
        setPage(targetPage);
        setHasMore(Boolean(res.hasMore));
      } finally {
        if (seq === reqSeqRef.current) setLoading(false);
      }
    },
    [pageSize, priorityKey, tagId, restrictKey],
  );

  useEffect(() => {
    if (!enabled) return;
    const timer = window.setTimeout(() => {
      fetchPage(1, false, query);
    }, query ? 180 : 0);
    return () => window.clearTimeout(timer);
  }, [enabled, query, fetchPage]);

  const loadMore = useCallback(() => {
    if (loading || !hasMore) return;
    fetchPage(page + 1, true, query);
  }, [loading, hasMore, page, query, fetchPage]);

  return { items, total, page, hasMore, loading, loadMore };
}
