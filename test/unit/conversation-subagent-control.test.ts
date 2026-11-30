import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { CorvexConfig } from "../../src/config/config.js";
import { AppStore } from "../../src/store.js";
import { ConversationRunner } from "../../src/app/conversation-runner.js";
import { createCorvexHooks } from "../../src/app/hooks.js";
import type { SteerChannel } from "../../src/agent/pi.js";

/** 只验证子代理干预的轮次隔离语义：直接注入最小内存状态，不启动真实模型。 */
interface ControlTestView {
  subagentControls: Map<string, {
    turnId: string;
    steer: SteerChannel;
    stopped: boolean;
    stop: () => void;
    note: (text: string) => void;
  }>;
  running: Map<string, { controller: AbortController }>;
}

describe("ConversationRunner subagent steer and cancel isolation", () => {
  let directory = "";
  let store: AppStore | undefined;

  afterEach(async () => {
    store?.close();
    store = undefined;
    if (directory) await rm(directory, { recursive: true, force: true });
    directory = "";
  });

  it("only steers and stops the matching run of the matching turn", async () => {
    directory = await mkdtemp(join(tmpdir(), "corvex-subagent-control-"));
    store = await AppStore.open(join(directory, "state.db"));
    const config = {
      storage: { root: directory },
      gitlab: { baseUrl: "https://gitlab.example.com" },
      agent: {},
    } as unknown as CorvexConfig;
    const runner = new ConversationRunner(config, store, createCorvexHooks());
    const view = runner as unknown as ControlTestView;

    const sent: string[] = [];
    const noted: string[] = [];
    const stopped: string[] = [];
    const makeSteer = (buffered = false): SteerChannel => ({
      bind: () => undefined,
      send: async (text) => { sent.push(text); return buffered ? "buffered" : "handled"; },
      close: () => [],
      delivered: () => [],
      onStatus: () => undefined,
      markDelivered: () => undefined,
    });
    view.running.set("turn-1", { controller: new AbortController() });
    view.running.set("turn-2", { controller: new AbortController() });
    view.subagentControls.set("run-a", {
      turnId: "turn-1", steer: makeSteer(), stopped: false, stop: () => stopped.push("a"), note: (text) => noted.push(text),
    });
    view.subagentControls.set("run-b", {
      turnId: "turn-2", steer: makeSteer(), stopped: false, stop: () => stopped.push("b"), note: () => undefined,
    });
    view.subagentControls.set("run-c", {
      turnId: "turn-2", steer: makeSteer(true), stopped: false, stop: () => undefined,
      note: (text, buffered) => noted.push(`${buffered ? "buffered:" : ""}${text}`),
    });

    expect(await runner.steerSubagent("turn-2", "run-c", "before ready")).toBe("buffered");
    expect(noted).toEqual(["buffered:before ready"]);
    noted.length = 0;
    sent.length = 0;
    expect(await runner.steerSubagent("turn-1", "run-a", "also check tests")).toBe("steered");
    expect(sent).toEqual(["also check tests"]);
    expect(noted).toEqual(["also check tests"]);

    // 跨轮次投递与停止都被拒绝，父轮控制器不受影响。
    expect(await runner.steerSubagent("turn-2", "run-a", "wrong turn")).toBe("unavailable");
    expect(runner.cancelSubagent("turn-2", "run-a")).toBe(false);
    expect(stopped).toEqual([]);
    expect(view.running.get("turn-1")?.controller.signal.aborted).toBe(false);

    expect(runner.cancelSubagent("turn-1", "run-a")).toBe(true);
    expect(runner.cancelSubagent("turn-1", "run-a")).toBe(false);
    expect(stopped).toEqual(["a"]);
    expect(view.running.get("turn-1")?.controller.signal.aborted).toBe(false);

    // 已结束的轮次即使通道还在也不能干预。
    view.running.delete("turn-1");
    expect(await runner.steerSubagent("turn-1", "run-a", "late")).toBe("unavailable");
    expect(runner.cancelSubagent("turn-1", "run-a")).toBe(false);
  });
});
