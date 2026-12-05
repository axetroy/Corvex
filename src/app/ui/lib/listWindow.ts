/** 侧栏列表默认挂载的行数上限；更多已加载的会话按需展开。 */
export const conversationRowLimit = 120;

/**
 * 计算已加载列表的挂载窗口。
 *
 * 「加载更多」会把几十上百条会话累积在内存里；行数超过 limit 时只挂载前 limit 行，
 * 其余等用户点按钮再展开，避免几百行（每行含右键菜单）同时参与布局与绘制。
 * limit 小于等于 0 表示不挂载任何行。
 */
export function loadedRowWindow(total: number, limit: number): { mounted: number; hidden: number } {
  if (total <= 0) return { mounted: 0, hidden: 0 };
  if (limit <= 0) return { mounted: 0, hidden: total };
  const mounted = Math.min(total, limit);
  return { mounted, hidden: total - mounted };
}
