import {Issue} from '../types';
import {SelectOption} from '../components/CustomSelect';

const MAX_ISSUE_DEPTH = 3;

/**
 * 构建「关联父工单」下拉树形选项：
 * - 按父子层级缩进展示（一级根工单 -> 二级子工单）
 * - 自动过滤最低一层（三级叶子工单，已达最大层级上限 3 级，不能再作为父工单）
 * - 编辑已有工单时，自动排除自身及其所有子孙工单，并结合自身子树高度避免挂靠后超出 3 级上限
 */
export function buildParentIssueOptions(
  allIssues: Issue[],
  currentIssueId?: number | null,
  filterOptions?: { creatorId?: string | null; keepParentId?: string | null },
): SelectOption[] {
  const byId = new Map<number, Issue>();
  const childrenMap = new Map<number, number[]>();

  for (const item of allIssues) {
    byId.set(item.id, item);
    if (item.parentIssueId != null) {
      const list = childrenMap.get(item.parentIssueId) || [];
      list.push(item.id);
      childrenMap.set(item.parentIssueId, list);
    }
  }

  const getDepth = (id: number): number => {
    let depth = 1;
    let cur = byId.get(id);
    const visited = new Set<number>([id]);
    while (cur?.parentIssueId != null && !visited.has(cur.parentIssueId)) {
      visited.add(cur.parentIssueId);
      depth += 1;
      cur = byId.get(cur.parentIssueId);
    }
    return depth;
  };

  const getSubtreeHeight = (id: number, visited = new Set<number>()): number => {
    if (visited.has(id)) return 1;
    visited.add(id);
    const kids = childrenMap.get(id) || [];
    if (kids.length === 0) return 1;
    let maxChildHeight = 0;
    for (const cid of kids) {
      const h = getSubtreeHeight(cid, visited);
      if (h > maxChildHeight) maxChildHeight = h;
    }
    return 1 + maxChildHeight;
  };

  const excluded = new Set<number>();
  let maxAllowedParentDepth = MAX_ISSUE_DEPTH - 1; // 默认最多选到第 2 层，最低的第 3 层不展示
  if (currentIssueId != null) {
    const queue = [currentIssueId];
    while (queue.length > 0) {
      const curId = queue.shift()!;
      if (excluded.has(curId)) continue;
      excluded.add(curId);
      for (const cid of childrenMap.get(curId) || []) {
        if (!excluded.has(cid)) queue.push(cid);
      }
    }
    const selfHeight = getSubtreeHeight(currentIssueId);
    maxAllowedParentDepth = Math.max(0, MAX_ISSUE_DEPTH - selfHeight);
  }

  const creatorId = filterOptions?.creatorId ? String(filterOptions.creatorId) : null;
  const keepParentId = filterOptions?.keepParentId ? String(filterOptions.keepParentId) : null;

  const eligible = allIssues.filter((i) => {
    if (i.isDone || excluded.has(i.id) || getDepth(i.id) > maxAllowedParentDepth) return false;
    if (creatorId) {
      const isCreator = String(i.reporterId ?? i.reporter?.id ?? '') === creatorId;
      const isKeptParent = Boolean(keepParentId && String(i.id) === keepParentId);
      if (!isCreator && !isKeptParent) return false;
    }
    return true;
  });

  const eligibleById = new Map<number, Issue>();
  for (const item of eligible) {
    eligibleById.set(item.id, item);
  }

  const eligibleChildrenMap = new Map<number, Issue[]>();
  const topNodes: Issue[] = [];

  for (const item of eligible) {
    if (item.parentIssueId != null && eligibleById.has(item.parentIssueId)) {
      const list = eligibleChildrenMap.get(item.parentIssueId) || [];
      list.push(item);
      eligibleChildrenMap.set(item.parentIssueId, list);
    } else {
      topNodes.push(item);
    }
  }

  const options: SelectOption[] = [{ value: '', label: '不关联（独立工单）' }];
  const emitted = new Set<number>();

  const pushNode = (iss: Issue, indentLevel: number, parentIss?: Issue) => {
    if (emitted.has(iss.id)) return;
    emitted.add(iss.id);

    const kids = eligibleChildrenMap.get(iss.id) || [];
    const maxTitleLen = indentLevel > 0 ? 22 : 26;
    const shortTitle = iss.title.length > maxTitleLen ? `${iss.title.slice(0, maxTitleLen)}…` : iss.title;
    const isOrphanChild = indentLevel === 0 && iss.parentIssueId != null;

    options.push({
      value: String(iss.id),
      label: `#${iss.id} · ${shortTitle}`,
      selectedLabel: parentIss
        ? `#${parentIss.id} / #${iss.id} · ${shortTitle}`
        : `#${iss.id} · ${shortTitle}`,
      subLabel: isOrphanChild ? `↖#${iss.parentIssueId} · #${iss.projectId}` : `#${iss.projectId}`,
      indentLevel,
      treePrefix: indentLevel > 0 ? '└' : undefined,
      dotClass: indentLevel === 0 && kids.length > 0 ? 'bg-indigo-500' : undefined,
      rightTag: kids.length > 0 ? `${kids.length} 子单` : undefined,
    });

    for (const child of kids) {
      pushNode(child, indentLevel + 1, iss);
    }
  };

  for (const node of topNodes) {
    pushNode(node, 0);
  }

  // 兜底：防止异常数据导致漏出
  for (const item of eligible) {
    if (!emitted.has(item.id)) {
      pushNode(item, 0);
    }
  }

  return options;
}
