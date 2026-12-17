/**
 * 按「菜单 ID + 用户 ID」隔离的筛选条件本地缓存（localStorage）。
 * 示例 Key：tp_filters_v1_list_1、tp_filters_v1_gantt_1
 */
export function getMenuFilterStorageKey(menuId: string, userId: string): string {
  return `tp_filters_v1_${menuId}_${userId || 'anon'}`;
}

export function loadMenuFilters<T extends Record<string, unknown>>(
  menuId: string,
  userId: string,
): Partial<T> | null {
  try {
    const raw = window.localStorage.getItem(getMenuFilterStorageKey(menuId, userId));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    return parsed as Partial<T>;
  } catch {
    return null;
  }
}

export function saveMenuFilters<T extends Record<string, unknown>>(
  menuId: string,
  userId: string,
  filters: T,
): void {
  try {
    window.localStorage.setItem(getMenuFilterStorageKey(menuId, userId), JSON.stringify(filters));
  } catch {
    // 忽略隐私模式或配额不足异常
  }
}

export function clearMenuFilters(menuId: string, userId: string): void {
  try {
    window.localStorage.removeItem(getMenuFilterStorageKey(menuId, userId));
  } catch {
    // 忽略异常
  }
}
