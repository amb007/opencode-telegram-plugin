import { describe, it, expect } from "vitest";
import { selectModelFromSession } from "../../src/utils/modelSelector.js";

describe("selectModelFromSession", () => {
  const USER_MODEL = { providerID: "p1", modelID: "m1", displayName: "p1/m1" };
  const ASSISTANT_MODEL = { providerID: "p2", modelID: "m2", displayName: "p2/m2" };

  it("should return user model if present", () => {
    const messages = [
      { info: { role: "assistant", providerID: "p2", modelID: "m2" } },
      { info: { role: "user", model: { providerID: "p1", modelID: "m1" } } },
    ];
    const result = selectModelFromSession(messages);
    expect(result).toEqual(USER_MODEL);
  });

  it("should return assistant model if no user model", () => {
    const messages = [
      { info: { role: "assistant", providerID: "p2", modelID: "m2" } },
      { info: { role: "user" } }, // user without model
    ];
    const result = selectModelFromSession(messages);
    expect(result).toEqual(ASSISTANT_MODEL);
  });

  it("should return null if no model info in any message", () => {
    const messages = [
      { info: { role: "user" } },
      { info: { role: "assistant" } },
    ];
    const result = selectModelFromSession(messages);
    expect(result).toBeNull();
  });

  it("should pick first user model if multiple", () => {
    const userModel2 = { providerID: "p3", modelID: "m3", displayName: "p3/m3" };
    const messages = [
      { info: { role: "user", model: { providerID: "p1", modelID: "m1" } } },
      { info: { role: "user", model: { providerID: "p3", modelID: "m3" } } },
      { info: { role: "assistant", providerID: "p2", modelID: "m2" } },
    ];
    const result = selectModelFromSession(messages);
    expect(result).toEqual(USER_MODEL); // first user
  });

  it("should pick first assistant model if multiple and no user", () => {
    const assistantModel2 = { providerID: "p4", modelID: "m4", displayName: "p4/m4" };
    const messages = [
      { info: { role: "assistant", providerID: "p2", modelID: "m2" } },
      { info: { role: "assistant", providerID: "p4", modelID: "m4" } },
    ];
    const result = selectModelFromSession(messages);
    expect(result).toEqual(ASSISTANT_MODEL); // first assistant
  });
});
