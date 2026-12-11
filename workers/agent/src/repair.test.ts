import { describe, expect, it } from "vitest";
import { continuationPrompt, type RepairProgress, trackRepair } from "./repair";

describe("repair continuity (#980)", () => {
  it("diagnostic success never clears a failed deployment or consumes another repair attempt", () => {
    const state: RepairProgress = { message: "Build a Chinese dictionary" };
    trackRepair(state, { id: "d", name: "deploy", input: {} }, { id: "d", content: "failed", isError: true }, "error");
    for (const name of ["get_build_logs", "fetch_url", "fetch_url"])
      trackRepair(state, { id: name, name, input: {} }, { id: name, content: "200", isError: false });
    expect(state).toMatchObject({ repairPending: true, failedDeployments: 1 });
    const prompt = continuationPrompt(state, false, true, "error");
    expect(prompt).toContain("Build a Chinese dictionary");
    expect(prompt).toContain("successful diagnostic read is not a completed repair");
    trackRepair(state, { id: "p", name: "push_update", input: {} }, { id: "p", content: "pushed", isError: false }, "building");
    expect(state.repairPending).toBe(true);
    trackRepair(state, { id: "s", name: "check_deploy_status", input: {} }, { id: "s", content: "live", isError: false }, "live");
    expect(state.repairPending).toBe(false);
  });
});
