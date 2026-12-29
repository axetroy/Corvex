// @ts-nocheck
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("scheduled task filter", () => {
  it("defaults to active tasks and offers status filters", () => {
    const page = readFileSync("src/app/ui/pages/ScheduledTasksPage.tsx", "utf8");
    expect(page).toContain('useState<StatusFilter>("active")');
    expect(page).toContain('value: "active", label: copy.scheduledTaskActive');
    expect(page).toContain('value: "paused", label: copy.scheduledTaskPaused');
    expect(page).toContain('value: "done", label: copy.scheduledTaskDone');
    expect(page).toContain('value: "all", label: copy.scheduledTaskFilterAll');
    expect(page).toContain("filteredTasks.map((task)");
    expect(page).toContain('className="scheduled-task-toolbar"');
    expect(page).toContain("scheduled-task-recent");
    expect(page).toContain("formatRelativeTime(recentTask.lastRunAt, copy)");
  });

  it("uses theme variables for the filter styles", () => {
    const css = readFileSync("src/app/ui/pages/ScheduledTasksPage.css", "utf8");
    const block = css.slice(css.indexOf(".scheduled-task-filter {"), css.indexOf(".scheduled-task-guide-steps"));
    expect(block).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });
});
