import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { en } from "../../src/app/ui/lib/i18n";
import { TraceField } from "../../src/app/ui/components/common.tsx";
import { ConversationTimeline } from "../../src/app/ui/components/ConversationTimeline.tsx";
import {
  anchoredScrollLeft,
  buildTimelineLayout,
  calculateAverageFirstTokenMs,
  calculateGenerationTokensPerSecond,
  clampZoom,
  reconstructLlmInput,
  timelineTickCount,
  timelineTickRatios,
  timelineTicksForWidth,
  traceTurnId,
  wheelZoomFactor,
} from "../../src/app/ui/lib/trace";

describe("operations UI trace reconstruction", () => {
  it("renders intermediate replies visibly and groups tools in occurrence order", () => {
    const markup = renderToStaticMarkup(createElement(ConversationTimeline, {
      copy: en,
      active: true,
      segments: [
        { kind: "thinking", key: "thinking-0", text: "先看目录，再读文件。" },
        { kind: "tool", key: "tool-1", id: "call-1", call: {
          name: "read_file", status: "succeeded", input: JSON.stringify({ path: "src/app/ui/App.tsx" }), durationMs: 42,
        } },
        { kind: "text", key: "text-1", text: "参数入口是统一的。" },
        { kind: "tool", key: "tool-2", id: "call-2", call: {
          name: "git_grep", status: "failed", input: JSON.stringify({ query: "createHash", path: "src" }), durationMs: 7,
        } },
        { kind: "tool", key: "tool-3", id: "call-3", call: {
          name: "web_fetch", status: "running", input: null, durationMs: null,
        } },
      ],
    }));

    // 中间回复直接可见，并按发生顺序夹在两段过程之间。
    expect(markup.indexOf("先看目录，再读文件。")).toBeLessThan(markup.indexOf("参数入口是统一的。"));
    const processIndexes = [...markup.matchAll(/class="conversation-process-group"/g)].map((match) => match.index);
    expect(processIndexes).toHaveLength(2);
    expect(markup.indexOf("参数入口是统一的。")).toBeGreaterThan(processIndexes[0]);
    expect(markup.indexOf("参数入口是统一的。")).toBeLessThan(processIndexes[1]);
    expect(markup).toContain('class="conversation-assistant-text"');
    // 过程默认折叠；用户主动展开后才看到思考与工具调用。
    expect(markup).toContain("aria-expanded=\"false\"");
    expect(markup).not.toContain("conversation-process-group is-open");
    expect(markup).toContain("conversation-collapse-body");
    expect(markup).toContain("Reasoning ×1");
    expect(markup.match(/class="conversation-process-group"/g)).toHaveLength(2);
    expect(markup).toContain("1 reads");
    expect(markup).toContain("2 reads");
    expect(markup).toContain("1 failed");
    expect(markup).not.toContain("<details");
  });

  it("collapses the process group when the turn has settled", () => {
    const markup = renderToStaticMarkup(createElement(ConversationTimeline, {
      copy: en,
      active: false,
      segments: [
        { kind: "thinking", key: "thinking-0", text: "先看目录。" },
        { kind: "tool", key: "tool-1", id: "call-1", call: {
          name: "read_dir", status: "succeeded", input: JSON.stringify({ path: "." }), durationMs: 2,
        } },
      ],
    }));
    expect(markup).toContain('class="conversation-process-group"');
    expect(markup).toContain('aria-expanded="false"');
    expect(markup).not.toContain("conversation-process-group is-open");
    expect(markup).not.toContain("<details");
  });

  it("renders the final answer as a distinct block so only it carries the streaming cursor", () => {
    const markup = renderToStaticMarkup(createElement(ConversationTimeline, {
      copy: en,
      active: false,
      segments: [{ kind: "text", key: "mid", text: "intermediate reply" }],
      finalText: "final answer",
    }));
    expect(markup.match(/class="conversation-assistant-text"/g)).toHaveLength(1);
    expect(markup).toContain('class="conversation-assistant-text is-final"');
    expect(markup).toContain("intermediate reply");
    expect(markup).toContain("final answer");
  });

  it("renders nothing when a turn has no thought, tool call or answer", () => {
    const markup = renderToStaticMarkup(createElement(ConversationTimeline, { copy: en, active: false, segments: [] }));
    expect(markup).toBe("");
  });

  it("opens trace payload fields when selected by the inspector", () => {
    const markup = renderToStaticMarkup(createElement(TraceField, {
      label: "Input",
      value: "request payload",
      emptyLabel: "None",
      defaultOpen: true,
    }));

    expect(markup).toContain('<details class="trace-payload" open="">');
  });

  it("calculates generation TPS weighted by generation duration", () => {
    expect(calculateGenerationTokensPerSecond([
      { status: "succeeded", outputTokens: 30, firstTokenMs: 400, generationDurationMs: 1000 },
      { status: "succeeded", outputTokens: 20, firstTokenMs: 800, generationDurationMs: 3000 },
    ])).toBe(12.5);
  });

  it("ignores failures and traces without valid token counts or generation durations", () => {
    expect(calculateGenerationTokensPerSecond([
      { status: "succeeded", outputTokens: 10, firstTokenMs: 10, generationDurationMs: 0 },
      { status: "succeeded", outputTokens: null, firstTokenMs: 10, generationDurationMs: 1000 },
      { status: "failed", outputTokens: 100, firstTokenMs: 10, generationDurationMs: 100 },
    ])).toBeNull();
  });

  it("calculates average time to first token from successful samples only", () => {
    expect(calculateAverageFirstTokenMs([
      { status: "succeeded", outputTokens: 30, firstTokenMs: 200, generationDurationMs: 500 },
      { status: "succeeded", outputTokens: 20, firstTokenMs: 600, generationDurationMs: 500 },
      { status: "failed", outputTokens: 10, firstTokenMs: 5000, generationDurationMs: 100 },
    ])).toBe(400);
  });

  it("reconstructs the selected model turn from incremental entries and resets", () => {
    const userMessage = { id: "user-1", type: "message", message: { role: "user", content: "Review this" } };
    const toolMessage = { id: "tool-1", type: "message", message: { role: "toolResult", content: "File contents" } };
    const compactedContext = { id: "compact-1", type: "compaction", summary: "Earlier context" };
    const traces = [
      {
        id: 1,
        kind: "llm",
        input: JSON.stringify({
          contextMode: "delta",
          contextReset: true,
          systemPrompt: "System prompt",
          messages: [userMessage],
        }),
      },
      { id: 2, kind: "tool", input: "{}" },
      {
        id: 3,
        kind: "llm",
        input: JSON.stringify({ contextMode: "delta", contextReset: false, messages: [toolMessage] }),
      },
      {
        id: 4,
        kind: "llm",
        input: JSON.stringify({
          contextMode: "delta",
          contextReset: true,
          systemPrompt: "System prompt",
          messages: [compactedContext],
        }),
      },
    ];

    expect(JSON.parse(reconstructLlmInput(traces, traces[2]))).toEqual({
      systemPrompt: "System prompt",
      messages: [userMessage, toolMessage],
    });
    expect(JSON.parse(reconstructLlmInput(traces, traces[3]))).toEqual({
      systemPrompt: "System prompt",
      messages: [compactedContext],
    });
  });

  it("returns legacy full-context inputs unchanged", () => {
    const input = JSON.stringify({ systemPrompt: "Legacy prompt", messages: [] });
    const entry = { id: 1, input, rawContent: null };

    expect(reconstructLlmInput([entry], entry)).toBe(input);
  });

  it("clamps the timeline zoom to the supported range", () => {
    expect(clampZoom(0.1)).toBe(0.5);
    expect(clampZoom(1)).toBe(1);
    expect(clampZoom(1000)).toBe(32);
    expect(clampZoom(Number.NaN)).toBe(1);
  });

  it("maps wheel deltas to zoom factors and leaves Shift+scroll for panning", () => {
    expect(wheelZoomFactor(0, false, false)).toBe(1);
    expect(wheelZoomFactor(Number.NaN, false, false)).toBe(1);
    expect(wheelZoomFactor(-100, false, false)).toBeGreaterThan(1);
    expect(wheelZoomFactor(100, false, false)).toBeLessThan(1);
    // 未按 Ctrl 的 Shift 滚轮用于平移，不缩放；Ctrl 捏合（触控板）仍缩放。
    expect(wheelZoomFactor(-100, true, false)).toBe(1);
    expect(wheelZoomFactor(-100, true, true)).toBeGreaterThan(1);
  });

  it("keeps the time under the cursor anchored while zooming", () => {
    // 视口 400px、滚动 0、光标在正中：放大两倍后锚点仍在正中。
    expect(anchoredScrollLeft(0, 400, 200, 2)).toBe(200);
    // 光标在最左侧时滚动位置保持不变。
    expect(anchoredScrollLeft(0, 400, 0, 2)).toBe(0);
    // 缩小不会产生负的滚动位置。
    expect(anchoredScrollLeft(50, 400, 100, 0.5)).toBe(0);
    // 视口无效时保持原值。
    expect(anchoredScrollLeft(120, 0, 10, 2)).toBe(120);
  });

  it("grows the timeline tick count with zoom within bounds", () => {
    expect(timelineTickCount(0.5)).toBe(5);
    expect(timelineTickCount(1)).toBe(9);
    expect(timelineTickCount(4)).toBe(33);
    expect(timelineTickCount(32)).toBe(33);
    expect(timelineTickCount(Number.NaN)).toBe(9);
  });

  it("reduces ticks for narrow turn bands so labels do not overlap", () => {
    expect(timelineTicksForWidth(320, 9)).toBe(6);
    expect(timelineTicksForWidth(760, 9)).toBe(9);
    expect(timelineTicksForWidth(120, 33)).toBe(2);
    expect(timelineTicksForWidth(320, 2)).toBe(2);
    expect(timelineTicksForWidth(Number.NaN, 9)).toBe(2);
  });

  it("omits the zero tick at the start of each turn band", () => {
    // 每轮都从 0 开始，起点刻度没有信息量，且贴着左边缘会被裁掉。
    expect(timelineTickRatios(2)).toEqual([1]);
    expect(timelineTickRatios(5)).toEqual([0.25, 0.5, 0.75, 1]);
    expect(timelineTickRatios(1)).toEqual([]);
  });

  it("segments a merged conversation trace by turn and compresses idle gaps", () => {
    const entry = (id, turnId, startedAt, finishedAt) => ({
      id,
      turnId,
      startedAt,
      finishedAt,
    });
    const layout = buildTimelineLayout([
      entry(1, "turn-a", "2026-01-01T00:00:00.000Z", "2026-01-01T00:00:10.000Z"),
      entry(2, "turn-a", "2026-01-01T00:00:05.000Z", "2026-01-01T00:00:06.000Z"),
      // 两轮之间隔了一小时：只保留被压缩后的有限空档，不会撑爆时间轴。
      entry(3, "turn-b", "2026-01-01T01:00:00.000Z", "2026-01-01T01:00:01.000Z"),
    ], (value) => value.turnId, { minWidth: 100, maxWidth: 400, perEntry: 100, segmentGap: 24 });

    expect(layout.segments.map((segment) => segment.key)).toEqual(["turn-a", "turn-b"]);
    // 每段独立测量时间跨度：第一段 10s，第二段 1s。
    expect(layout.segments[0].duration).toBe(10_000);
    expect(layout.segments[1].duration).toBe(1_000);
    // 段内位置按该段自己的时间比例换算。
    expect(layout.segments[0].positions[1].startRatio).toBeCloseTo(0.5);
    // 第二段起点 = 第一段宽度 + 固定像素间隔；一小时的间隔不会撑出巨量空白。
    expect(layout.segments[1].offset).toBe(200 + 24);
    expect(layout.width).toBe(200 + 24 + 100);
  });

  it("keeps a single ungrouped timeline as one segment", () => {
    const layout = buildTimelineLayout([
      { id: 1, startedAt: "2026-01-01T00:00:00.000Z", finishedAt: "2026-01-01T00:00:01.000Z" },
      { id: 2, startedAt: "2026-01-01T00:00:02.000Z", finishedAt: "2026-01-01T00:00:03.000Z" },
    ], traceTurnId, { minWidth: 320, maxWidth: 1400, perEntry: 22 });

    expect(layout.segments).toHaveLength(1);
    expect(layout.segments[0].key).toBe("");
    expect(layout.segments[0].offset).toBe(0);
    expect(layout.segments[0].duration).toBe(3_000);
    expect(layout.width).toBe(320);
  });

  it("animates collapse with a rotating chevron", () => {
    const source = readFileSync("src/app/ui/components/ConversationTimeline.tsx", "utf8");
    const css = readFileSync("src/app/ui/pages/ConversationsPage.css", "utf8");
    expect(source).toContain('className="conversation-tool-chevron" aria-hidden="true">▸');
    expect(css).toContain("grid-template-rows: 0fr");
    expect(css).toContain("grid-template-rows: 1fr");
    expect(css).toContain("transform: rotate(90deg)");
    // 展开动画结束后解除 grid 轨道与裁剪，流式内容增长时高度才不会被缓存旧值裁掉。
    expect(source).toContain("useCollapseSettled");
    expect(css).toContain(".conversation-collapse-body.is-settled");
  });

  it("gives tool calls and thinking rows a leading kind icon", () => {
    const source = readFileSync("src/app/ui/components/ConversationTimeline.tsx", "utf8");
    expect(source).toContain("ToolKindIcon");
    expect(source).toContain("<SearchIcon");
    expect(source).toContain("<BookIcon");
    expect(source).toContain("<WrenchIcon");
    expect(source).toContain('conversation-tool-kind-icon is-thinking');
  });

  it("keeps interjections visible even when the process group is collapsed", () => {
    const source = readFileSync("src/app/ui/components/ConversationTimeline.tsx", "utf8");
    expect(source).toContain('segment.kind === "interjection"');
    expect(source).toContain("conversation-interjection");
    expect(source).toContain("copy.conversationInterjection");
  });

  it("mutates the selection rect directly during drag instead of setState per pointermove", () => {
    const source = readFileSync("src/app/ui/components/TraceDiagram.tsx", "utf8");
    // 拖拽期间直接改 DOM style，不再 setDrag 触发整图重渲。
    expect(source).toContain("dragStartRef");
    expect(source).toContain("selectionRectRef");
    expect(source).not.toContain("setDrag(");
    // pointermove 只改 style，不 setState。
    expect(source).toContain("rect.style.width");
  });

});
