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
  const existing = segments.find((segment) => segment.kind === "context" && segment.key === key);
  if (existing) {
    existing.count = (existing.count ?? 1) + 1;
    existing.text = text;
    return;
  }
  segments.push(make(key, text));
}
