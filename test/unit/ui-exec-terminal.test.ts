import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createExecDisplay, applyExecDelta, replayExecsFromProcess, commandFromToolInput, formatExecDuration } from "../../src/app/ui/components/execDisplay.js";

describe("operations UI exec terminal", () => {
  it("lets the whole header toggle and the command title copy the command", () => {
    const source = readFileSync(
      new URL("../../src/app/ui/components/ConversationExecTerminal.tsx", import.meta.url),
      "utf8",
    );
    expect(source).toContain('className="conversation-exec-header"');
    expect(source).toContain('role="button"');
    expect(source).toContain("aria-expanded={!collapsed}");
    expect(source).toContain("import { copyText } from \"../lib/clipboard.js\"");
    expect(source).toContain("await copyText(entry.command)");
    expect(source).toContain("copy.execCopyCommand");
    // 命令文本只负责展示并冒泡展开；复制由独立小图标完成，图标阻断冒泡避免折叠。
    expect(source).toContain('<span className="conversation-exec-command"');
    expect(source).toContain('className={`conversation-exec-copy');
    expect(source).toContain("event.stopPropagation(); void copyCommand();");
    expect(source).not.toContain("Popover");
    expect(source).not.toContain("execViewCommand");
  });

  it("formats elapsed time for a running command", () => {
    expect(formatExecDuration(0)).toBe("0ms");
    expect(formatExecDuration(850)).toBe("850ms");
    expect(formatExecDuration(1_200)).toBe("1200ms");
    expect(formatExecDuration(59_400)).toBe("59400ms");
    expect(formatExecDuration(65_000)).toBe("65000ms");
    expect(formatExecDuration(3_660_000)).toBe("3660000ms");
    expect(formatExecDuration(Number.NaN)).toBe("0ms");
  });

  it("creates a running display and appends stdout/stderr chunks by exec id", () => {
    let entry = createExecDisplay("call-1", "npm test", 1_000);
    expect(entry).toMatchObject({ execId: "call-1", command: "npm test", done: false });
    entry = applyExecDelta(entry, { stream: "stdout", chunk: "hello " }, 1_100);
    entry = applyExecDelta(entry, { stream: "stdout", chunk: "world" }, 1_200);
    entry = applyExecDelta(entry, { stream: "stderr", chunk: "warn" }, 1_300);
    expect(entry.stdout).toBe("hello world");
    expect(entry.stderr).toBe("warn");
    expect(entry.done).toBe(false);
  });

  it("restores terminals from persisted process output", () => {
    const displays = replayExecsFromProcess([{
      kind: "tool",
      id: "call-1",
      name: "run_command",
      input: JSON.stringify({ command: "npm test" }),
      status: "succeeded",
      durationMs: 10,
      execOutput: { stdout: "ok\n", stderr: "", exitCode: 0 },
    }]);
    const entry = displays.get("call-1");
    expect(entry).toMatchObject({ command: "npm test", stdout: "ok\n", done: true, exitCode: 0 });
    expect(commandFromToolInput(null)).toBe("");
  });

  it("records the terminal state including a user-stop reason", () => {
    let entry = createExecDisplay("call-2", "node server.js", 1_000);
    entry = applyExecDelta(entry, {
      stream: "stdout",
      chunk: "",
      done: true,
      exitCode: null,
      aborted: true,
      reason: "user manually stopped this command",
      truncated: false,
    }, 2_000);
    expect(entry).toMatchObject({
      done: true,
      aborted: true,
      reason: "user manually stopped this command",
      finishedAt: 2_000,
    });
    expect(entry.stdout).toBe("");
  });
});
