// @ts-nocheck
import { describe, expect, it, vi } from "vitest";
import { TurnPersistence } from "../../src/app/conversation-persistence.js";

describe("turn persistence gate", () => {
  it("saves once even when asked again", async () => {
    const save = vi.fn(async () => true);
    const gate = new TurnPersistence(save);
    await expect(gate.ensure()).resolves.toBe(true);
    await expect(gate.ensure()).resolves.toBe(true);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("retries after a failed save instead of marking the turn saved", async () => {
    const save = vi.fn()
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);
    const gate = new TurnPersistence(save);
    await expect(gate.ensure()).resolves.toBe(false);
    await expect(gate.ensure()).resolves.toBe(true);
    expect(save).toHaveBeenCalledTimes(2);
  });

  it("shares one save between concurrent callers", async () => {
    let release: (value: boolean) => void = () => undefined;
    const save = vi.fn(() => new Promise<boolean>((resolve) => { release = resolve; }));
    const gate = new TurnPersistence(save);
    const first = gate.ensure();
    const second = gate.ensure();
    release(true);
    await expect(Promise.all([first, second])).resolves.toEqual([true, true]);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("reports a throwing save as a failed save instead of rethrowing", async () => {
    const save = vi.fn()
      .mockRejectedValueOnce(new Error("git timeout"))
      .mockResolvedValueOnce(true);
    const gate = new TurnPersistence(save);
    await expect(gate.ensure()).resolves.toBe(false);
    await expect(gate.ensure()).resolves.toBe(true);
    expect(save).toHaveBeenCalledTimes(2);
  });
});
