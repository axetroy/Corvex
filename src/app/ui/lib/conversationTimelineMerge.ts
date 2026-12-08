/** 过程块里可合并的展示段；只需 kind/key/text/count 这几个字段。 */
export interface MergeableSegment {
  kind: string;
  key: string;
  text?: string;
  count?: number;
}

/** 上下文提示按 id 合并：同一来源的多次更新只保留一条。 */
export function contextSegmentKey(id: string): string {
  return `context-${id}`;
}

export function mergeContextNotice<T extends MergeableSegment>(
  segments: T[],
  id: string,
  text: string,
  make: (key: string, text: string) => T,
): void {
  const key = contextSegmentKey(id);
  const index = segments.findIndex((segment) => segment.kind === "context" && segment.key === key);
  if (index >= 0) {
    // 替换成新对象：时间线条目经 memo 子组件渲染，原地改字段会跳过重渲染。
    const existing = segments[index]!;
    segments[index] = { ...existing, count: (existing.count ?? 1) + 1, text };
    return;
  }
  segments.push(make(key, text));
}

/**
 * 流式更新最后一条指定类型的段（思考或中间回复）。
 *
 * 必须替换元素而不是原地改字段：ThinkingRow / ThinkingContent / ToolRow 都是
 * memo，原地修改会让已展开的面板以相同对象引用跳过重渲染，看不到后续推送。
 */
export function updateLastSegment<T extends { kind: string; text?: string }>(
  segments: T[],
  kind: string,
  text: string,
  durationMs?: number,
): void {
  for (let index = segments.length - 1; index >= 0; index -= 1) {
    const segment = segments[index]!;
    if (segment.kind !== kind) continue;
    const next = { ...segment, text } as T & { durationMs?: number };
    if (durationMs !== undefined) next.durationMs = durationMs;
    segments[index] = next;
    return;
  }
}

/**
 * 替换同 id 的工具调用条目为不可变对象；返回是否找到。
 * 与 updateLastSegment 同理：ToolRow 是 memo，原地改 call 不会刷新展开的面板。
 */
export function replaceToolCall<T extends { kind: string; id?: string }>(
  segments: T[],
  id: string,
  call: unknown,
): boolean {
  const index = segments.findIndex((segment) => segment.kind === "tool" && segment.id === id);
  if (index < 0) return false;
  segments[index] = { ...segments[index]!, call } as T;
  return true;
}
