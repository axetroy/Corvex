// @ts-nocheck
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

function source(path: string): string {
  return readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
}

describe("conversation render performance", () => {
  const page = source("src/app/ui/pages/ConversationsPage.tsx");

  it("memoizes the per-message markdown renderer so history is not re-parsed", () => {
    expect(page).toContain("const AssistantMarkdown = memo(");
    expect(page).toContain("<AssistantMarkdown text={text} codeComponentsProps={codeComponentsProps} />");
    // 每条消息正文走 memo 组件，避免流式刷新 / 轮询时整段历史 Markdown 重解析。
    expect(page).toContain("const MessageContent = memo(");
  });

  it("splits streaming and history bubbles so a 60ms flush only re-renders the active turn", () => {
    // 历史气泡与流式气泡各自构造；流式 60ms 刷新只重建正在输出的那一条。
    // 每条正文走 memo 组件 MessageContent，文本不变时跳过重渲染。
    expect(page).toContain("function buildMessageBubble(");
    expect(page).toContain("const MessageContent = memo(");
    expect(page).toContain("const historyItemGroups: BubbleItemType[][] = useMemo(");
    expect(page).toContain("const historyBubbleItems: BubbleItemType[] = useMemo(");
    expect(page).toContain("const streamingBubbleItems: BubbleItemType[] = useMemo(");
    expect(page).toContain("const bubbleItems: BubbleItemType[] = useMemo(");
    expect(page).toContain("const baseTranscript = useMemo(");
    expect(page).toContain("const turnNavItems = useMemo(");
    // 气泡描述项直接交给 Bubble.List，不能再包一层组件元素（否则 content 为空）。
    expect(page).toContain("items={bubbleItems}");
  });

  it("keeps the history memo stable without caching live SSE timelines", () => {
    // 历史段只用落库快照，依赖里不含 timelineByTurn/execsByTurn/scheduleCardsByTurn，
    // 否则每 60ms flush 换新引用会让整段历史重算；实时时间线由 streamingBubbleItems 提供。
    expect(page).not.toContain("timelineByTurnRef");
    expect(page).toContain("const execsByTurnRef = useRef(execsByTurn)");
    expect(page).toContain("const scheduleCardsByTurnRef = useRef(scheduleCardsByTurn)");
    expect(page).toContain("const timeline = filterTimeline(persisted, message);");
    // 实时气泡按 turnId 匹配，不依赖详情快照中可能滞后的 running 状态，
    // 否则展开的思考块会停在旧时间线、不随 token 刷新。
    expect(page).toContain('&& message.turnId === turnId);');
    expect(page).not.toContain('&& message.status === "running"\n      && message.turnId === turnId');
    // 历史 useMemo 的依赖数组不得包含实时 map。
    const historyDeps = /const historyItemGroups[\s\S]*?\}\), \[([^\]]*)\]\)/.exec(page)?.[1] ?? "";
    expect(historyDeps).toContain("visibleMessages");
    expect(historyDeps).not.toContain("timelineByTurn");
    expect(historyDeps).not.toContain("execsByTurn");
    expect(historyDeps).not.toContain("scheduleCardsByTurn");
  });

  it("replaces the streaming turn in place instead of estimating an item offset", () => {
    // 源代码里不得再出现「按用户 2 项 / 助手 1 项估算偏移再切片」：那条路径会同时保留
    // 该轮次的历史副本与实时副本，两处 key 都是 message.id。
    expect(page).not.toContain("historyBubbleItems.slice(offset)");
    expect(page).not.toContain("用户消息按 2（检查点 + 气泡）");
    expect(page).toContain("const items = historyItemGroups.flatMap((group, index) => {");
    expect(page).toContain('if (message?.role !== "assistant" || message.turnId !== turnId) return group;');
    expect(page).toContain("placed ? items : [...items, ...streamingBubbleItems]");
  });

  it("releases a stuck pending reply after the timeout and offers a retry", () => {
    // 发出去的轮次迟迟不出现在详情里时，不能永久卡住发送：超时后清掉 pending 并提示重发。
    expect(page).toContain("const pendingReplyTurns = useRef(new Map<string, PendingReply>());");
    expect(page).toContain("const expired = expiredPendingReplies(pendingReplyTurns.current, Date.now());");
    expect(page).toContain("setStalledReply({ conversationId, turnId: item.turnId, message: item.message });");
    // 轮次迟到出现时收起告警，不再误报「可能没有开始」。
    expect(page).toContain("value.messages.some((message) => message.turnId === stalled.turnId)");
    expect(page).toContain("void sendReply(stalled.message);");
    expect(page).toContain("copy.conversationReplyStalledRetry");
    // 提示文案必须中英文都有。
    expect(source("src/app/ui/lib/i18n.en.ts")).toContain("conversationReplyStalledRetry:");
    expect(source("src/app/ui/lib/i18n.zh.ts")).toContain("conversationReplyStalledRetry:");
  });

  it("gates followup and detail polling on active turns and tab visibility", () => {
    // 空闲会话与后台标签页不再每 2.5s / 3s 拉取。
    expect(page).toContain("useVisibilityGatedInterval");
    expect(page).toContain("hasActiveTurn || pendingReplyConversations.has(selectedConversationId)");
  });

  it("memoizes the file tree and enables virtual scrolling", () => {
    const explorer = source("src/app/ui/components/ConversationFileExplorer.tsx");
    // 树节点 JSX 只在数据/展开态/右键目标变化时重建。
    expect(explorer).toContain("const renderedTree: TreeDataNode[] = useMemo(");
    // <Tree height> 开启虚拟滚动，避免大目录一次性渲染全部节点。
    expect(explorer).toContain("height={treeHeight || undefined}");
  });

  it("isolates the admin active-conversations clock into a leaf component", () => {
    const admin = source("src/app/ui/pages/AdminActiveConversationsPage.tsx");
    // 1s 时钟在 RelativeTime 叶子内，整页不再每秒重渲。
    expect(admin).toContain("function RelativeTime(");
    expect(admin).toContain("const columns: TableColumnsType<ActiveConversation> = useMemo(");
    // 1s setInterval 只出现在 RelativeTime 内（页面级时钟已移除）。
    const clockCount = (admin.match(/setInterval\(\(\) => setNow\(Date\.now\(\)\), 1_000\)/g) ?? []).length;
    expect(clockCount).toBe(1);
  });

  it("pre-groups subagents by turn instead of filtering per message", () => {
    expect(page).toContain("const subagentsByTurn = useMemo(");
    expect(page).toContain("subagentsByTurn.get(message.turnId)");
    expect(page).not.toContain("allSubagents.filter((item) => item.turnId === message.turnId)");
  });

  it("mounts only a window of long transcripts and expands on demand", () => {
    // 长会话只挂载最近若干条消息，更早的按需展开。
    expect(page).toContain("const visibleMessages = useMemo(");
    expect(page).toContain("setVisibleMessageCount((current) => current + transcriptWindowSize)");
    // 点击窗口外的旧轮次：先展开窗口，渲染后再滚动。
    expect(page).toContain("const pendingTurnScrollRef = useRef<string | null>(null);");
    const css = source("src/app/ui/pages/ConversationsPage.css");
    expect(css).toContain(".conversation-earlier-messages button");
  });

  it("writes streaming state only when the corresponding part changed", () => {
    // 三类状态各自记脏位：工具执行间隙没有新 token 时，不再每 60ms 复制整张
    // exec Map 与 timeline 数组，也不会重复触发依赖它们的滚动副作用。
    expect(page).toContain("let textDirty = false;");
    expect(page).toContain("let timelineDirty = false;");
    expect(page).toContain("let execDirty = false;");
    expect(page).toContain("if (dirty.exec) execDirty = true;");
    expect(page).toContain("schedule({ exec: true });");
  });

  it("keeps following the bottom when content grows instead of treating it as a scroll up", () => {
    // 内容变高会让「距底距离」变大，但它不是用户上翻；只看 scrollTop 是否向上移动。
    expect(page).toContain("if (!shrank && pane.scrollTop < lastScrollTopRef.current - 2) pinnedToBottom.current = false;");
    expect(page).toContain("else if (distance < 72) pinnedToBottom.current = true;");
    expect(page).not.toContain("pinnedToBottom.current = distance < 72;");
  });

  it("does not treat shrinking content or a fresh pane as a scroll up", () => {
    // 内容变矮时浏览器会把 scrollTop 往前 clamp；新 pane 从顶部开始；两者都不是用户上翻。
    expect(page).toContain("const shrank = pane.scrollHeight < lastScrollHeightRef.current - 2;");
    expect(page).toContain("lastScrollTopRef.current = node?.scrollTop ?? 0;");
    expect(page).toContain("lastScrollHeightRef.current = node?.scrollHeight ?? 0;");
    expect(page).toContain("lastScrollTopRef.current = 0;");
    // 程序化贴底必须同步基准，否则被节流的测量会把这次向后滚动误判成上翻。
    expect(page).toContain("const pinTranscriptToBottom = useCallback((pane: HTMLDivElement) => {");
    expect(page).toContain("lastScrollHeightRef.current = pane.scrollHeight;");
  });

  it("re-pins the transcript when late content grows it", () => {
    // 一次性的 scrollTop 赋值会停在离底部几十像素处：图片、代码高亮、字体在首帧后才定高。
    expect(page).toContain("const pinToBottom = () => {");
    // rc-tabs 会在 effect 之后才挂载 pane，观察必须绑定在 ref 回调交出的节点上。
    expect(page).toContain("const [transcriptPaneNode, setTranscriptPaneNode] = useState<HTMLDivElement | null>(null);");
    expect(page).toContain("setTranscriptPaneNode(node);");
    expect(page).toContain("const pane = transcriptPaneNode;");
    expect(page).toContain("observer = new ResizeObserver(pinToBottom);");
    expect(page).toContain("observer.observe(pane);");
    expect(page).toContain("for (const child of Array.from(pane.children)) observer.observe(child);");
    // 用户已经上翻时不得抢回滚动位置。
    expect(page).toContain("if (!pinnedToBottom.current) return;");
    // 系统提示、气泡列表增删后重新绑定观察目标。
    expect(page).toContain("const childList = new MutationObserver(observeContent);");
    // 后台标签页不派发 ResizeObserver，首屏贴底还要靠几拍定时补齐。
    expect(page).toContain("const settle = [0, 120, 400].map((delay) => window.setTimeout(pinToBottom, delay));");
    expect(page).toContain("[showCreate, transcriptPaneNode, baseTranscript.length, pinTranscriptToBottom]");
  });

  it("throttles the transcript scroll handler with requestAnimationFrame", () => {
    expect(page).toContain("scrollRafRef");
    expect(page).toContain("window.requestAnimationFrame(measureTranscriptScroll)");
    expect(page).toContain("window.cancelAnimationFrame(scrollRafRef.current)");
  });

  it("caches turn anchor nodes so scrolling does not querySelector per turn per frame", () => {
    // 滚动测量从缓存节点读取，不再每帧对每个轮次 querySelector。
    expect(page).toContain("ensureTurnNodeCache");
    expect(page).toContain("turnNodeCacheRef");
    // 测量循环里用缓存 Map.get，而不是 querySelector。
    expect(page).toContain("nodes.get(item.id)");
  });

  it("lifts tool-kind icon name sets to module scope so rendering does not allocate per frame", () => {
    // 长会话多轮渲染：ToolKindIcon 每次渲染都会 new Set；工具多时 60ms 流式 flush
    // 会反复构造集合。抽到模块层一次构造，复用引用。
    const timeline = source("src/app/ui/components/ConversationTimeline.tsx");
    expect(timeline).toContain("const toolIconSearch = new Set(");
    expect(timeline).toContain("const toolIconRead = new Set(");
    expect(timeline).not.toContain("const searchTools = new Set(");
    expect(timeline).not.toContain("const readTools = new Set(");
  });

  it("uses content-stable keys for scheduled task cards so streaming flushes do not remount them", () => {
    // 计划任务卡片在每次 60ms 流式 flush 时都会重建 cards 数组；用 JSON.stringify
    // 作为 key（而非索引），相同卡片不会因列表抖动而卸载重挂。
    expect(page).toContain("const cardKeys: string[] = []");
    expect(page).toContain("key={cardKeys?.[index] ?? `${message.id}-card-${index}`}");
    // 卡片自身也 memo 化：内容不变时跳过重渲染，避免流式 flush 让整张卡片子树重建。
    const cardView = source("src/app/ui/components/ScheduledTaskCardView.tsx");
    expect(cardView).toContain("export const ScheduledTaskCardView = memo(");
  });
});