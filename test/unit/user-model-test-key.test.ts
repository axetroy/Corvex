// @ts-nocheck
import { describe, expect, it } from "vitest";
import { secretSettingPlaceholder } from "../../src/app/http/respond.js";
import { selectProviderTestKey } from "../../src/app/http/ops/user-models.js";

describe("selectProviderTestKey", () => {
  const system = { apiKey: "sk-system", baseUrl: "https://api.system.example/v1", ownerUserId: "" };
  const personal = { apiKey: "sk-personal", baseUrl: "https://api.personal.example/v1", ownerUserId: "user-1" };

  it("never reuses a system provider key for a user-supplied base URL", () => {
    expect(selectProviderTestKey("", "https://attacker.example/v1", system)).toBe("");
    expect(selectProviderTestKey(secretSettingPlaceholder, "https://attacker.example/v1/", system)).toBe("");
    expect(selectProviderTestKey("", "https://api.system.example/v1", system)).toBe("sk-system");
    expect(selectProviderTestKey("", "https://api.system.example/v1/", system)).toBe("sk-system");
  });

  it("reuses a user's own key and always prefers an explicitly typed key", () => {
    expect(selectProviderTestKey("", "https://other.example/v1", personal)).toBe("sk-personal");
    expect(selectProviderTestKey("sk-typed", "https://attacker.example/v1", system)).toBe("sk-typed");
    expect(selectProviderTestKey(secretSettingPlaceholder, "https://api.personal.example/v1", personal)).toBe("sk-personal");
    expect(selectProviderTestKey("", "https://attacker.example/v1", undefined)).toBe("");
  });
});
