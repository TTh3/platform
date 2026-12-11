import { describe, expect, it } from "vitest";
import { publicHistory } from "./activity";
import { checksFromReport, explainChecks, readCheckDiagnostic } from "./check-diagnostics";
import { getConfig } from "./config";
import { classifyDiagnostic, sessionDiagnostics } from "./diagnostics";
import type { Message } from "./providers/types";
import { executeTool } from "./tools";

const revision = "a".repeat(64);
const fixture = (messages: Message[] = []) => ({
  messages,
  errors: [],
  deployLog: [],
  deployStatus: null,
  appId: "test-app",
  files: { "web/src/App.tsx": "private source body" },
});
const report =
  "Compliance: 1 pass, 2 fail\n\nPASS: MIT License\nFAIL: Brand fonts — Missing: Manrope Fraunces\nFAIL: No ads — private/source.tsx (Bearer secret-token; sk-private-12345678901234567890)\nFAIL: not a known check — private source body";
const messages: Message[] = [
  {
    role: "assistant",
    content: "private model text",
    turnId: "turn-one",
    toolCalls: [{ id: "check-one", name: "run_compliance_check", input: { secret: "do-not-emit" } }],
  },
  { role: "tool_result", content: "", turnId: "turn-one", toolResults: [{ id: "check-one", content: report }] },
];

describe("owner diagnostics projection (#982)", () => {
  it("recovers actionable known check failures without copying any raw result/source/credential text", () => {
    const result = sessionDiagnostics(fixture(messages), undefined, undefined, revision, 1000, 180000);
    expect(result.steps.items[0]).toMatchObject({ name: "run_compliance_check", phase: "failed", checkEvidence: "legacy_report" });
    expect(result.steps.items[0]?.checks).toContainEqual({
      code: "fonts",
      status: "fail",
      name: "Brand fonts",
      remediation: "Include Manrope and Fraunces in web/src/index.css.",
    });
    const output = JSON.stringify(result);
    for (const forbidden of [
      "private model text",
      "private/source",
      "Bearer",
      "secret-token",
      "sk-private",
      "private source body",
      "not a known check",
      "do-not-emit",
    ])
      expect(output).not.toContain(forbidden);
    expect(result.turn.startedAt).toBeNull();
    expect(result.evidence.stepTiming).toBe("unavailable");
  });

  it("retains future check results in bounded metadata and safe D1/display history", async () => {
    const result = await executeTool({ id: "check-new", name: "run_compliance_check", input: {} }, new Map(), getConfig("apps"));
    expect(result.diagnostics?.checks.some((check) => check.code === "license" && check.status === "fail")).toBe(true);
    const saved = publicHistory([
      { role: "assistant", content: "", toolCalls: [{ id: "check-new", name: "run_compliance_check", input: {} }] },
      { role: "tool_result", content: "", toolResults: [result] },
    ]);
    const retained = saved[1]?.toolResults?.[0];
    expect(retained?.diagnostics?.checks.length).toBeGreaterThan(5);
    expect(retained?.content).not.toContain("FAIL:");
    const diagnostics = sessionDiagnostics(fixture(saved as Message[]), undefined, undefined, revision, 1000, 180000);
    expect(diagnostics.steps.items[0]?.checkEvidence).toBe("retained");
    expect(diagnostics.steps.items[0]?.recordedAt).toBe(result.diagnostics?.recordedAt);
  });

  it("does not invent missing historical causes or timestamps from a generic failure label", () => {
    const saved = publicHistory(messages) as Message[];
    const result = sessionDiagnostics(fixture(saved), undefined, undefined, revision, 1000, 180000);
    expect(result.steps.items[0]?.phase).toBe("failed");
    expect(result.steps.items[0]?.checkEvidence).toBe("unavailable");
    expect(result.steps.items[0]?.checks).toEqual([]);
    expect(result.steps.items[0]?.startedAt).toBeUndefined();
  });

  it("reports stored pending state and available event timing, without guessing completion", () => {
    const pending = { phase: "main", loopIndex: 4, retries: 2, startedAt: 1000, heartbeat: 2000 };
    const result = sessionDiagnostics(
      fixture(messages),
      pending,
      {
        startedAt: 1000,
        events: [
          {
            seq: 1,
            type: "tool_call",
            timestamp: 1100,
            data: JSON.stringify({ id: "check-one", name: "run_compliance_check", turnId: "turn-one", phase: "running" }),
          },
          {
            seq: 2,
            type: "tool_result",
            timestamp: 1600,
            data: JSON.stringify({ id: "check-one", tool: "run_compliance_check", turnId: "turn-one", phase: "failed", isError: true }),
          },
        ],
      },
      revision,
      200000,
      180000,
    );
    expect(result.turn).toMatchObject({
      active: true,
      phase: "main",
      loopIndex: 4,
      retries: 2,
      startedAt: 1000,
      completedAt: null,
      heartbeatStale: true,
    });
    expect(result.steps.items[0]).toMatchObject({ startedAt: 1100, completedAt: 1600 });
    expect(result.evidence.stepTiming).toBe("available_for_retained_events");
  });

  it("classifies preview dependency errors with safe package/file context and provider errors without raw bodies", () => {
    const session = {
      ...fixture(),
      previewDiagnostics: {
        revision,
        errors: [
          "Dependency @freeappstore/sdk/persist is not exported by @freeappstore/sdk@0.14.36. Imported by web/src/App.tsx. Update the import or use a package version that exports ./persist.",
          "Cannot load dependency react (react@19.0.0, HTTP 404). Imported by web/src/App.tsx. URL: https://esm.sh/react?token=private-token",
          "private source body containing sk-private-12345678901234567890",
        ],
      },
      errors: [{ timestamp: "2026-12-11T00:00:00.000Z", source: "agent-stream", message: "API error 429: Bearer private-provider-token" }],
    };
    const result = sessionDiagnostics(session, undefined, undefined, revision, 1000, 180000);
    expect(result.preview.errors[0]).toMatchObject({
      code: "package_export",
      packageEntry: "@freeappstore/sdk/persist",
      packageVersion: "0.14.36",
      importer: "web/src/App.tsx",
    });
    expect(result.preview.errors[1]).toMatchObject({ code: "dependency_load", httpStatus: 404, packageEntry: "react" });
    expect(result.preview.errors[2]?.code).toBe("detail_unavailable");
    expect(result.errors[0]).toMatchObject({ code: "rate_limit", httpStatus: 429 });
    expect(JSON.stringify(result)).not.toMatch(/private-token|private-provider-token|private source body|sk-private/);
  });

  it.each(["response-limit", "blocked", "paused", "incomplete-stream", "provider-error"])(
    "preserves safe terminal provider code %s without its body",
    (code) => {
      const result = classifyDiagnostic(`Model response interrupted (anthropic/${code}) private provider body with Bearer secret-value`);
      expect(result).toMatchObject({ code: `provider_${code.replaceAll("-", "_")}`, provider: "anthropic" });
      expect(JSON.stringify(result)).not.toMatch(/private|Bearer|secret-value/);
    },
  );

  it("extracts package export and numeric compiler diagnostics from retained logs without source excerpts", () => {
    const history: Message[] = [
      { role: "assistant", content: "", toolCalls: [{ id: "logs-one", name: "get_build_logs", input: {} }] },
      {
        role: "tool_result",
        content: "",
        toolResults: [
          {
            id: "logs-one",
            content:
              'Build failed: Missing "./persist" specifier in "@freeappstore/sdk" package\nweb/src/App.tsx(42,10): error TS2554: Expected 2 arguments, but got 1.\nconst secret = "private source body";',
          },
        ],
      },
    ];
    const result = sessionDiagnostics(fixture(history), undefined, undefined, revision, 1000, 180000);
    expect(result.steps.items[0]?.issues).toContainEqual({
      code: "package_export",
      packageEntry: "@freeappstore/sdk/persist",
      explanation: "The selected package version does not export an imported entry.",
    });
    expect(result.steps.items[0]?.issues).toContainEqual({
      code: "typescript_argument_count",
      file: "web/src/App.tsx",
      line: 42,
      compilerCode: "TS2554",
      expectedArguments: 2,
      actualArguments: 1,
      explanation: "A function call has an incompatible argument count for the installed API.",
    });
    expect(JSON.stringify(result)).not.toMatch(/const secret|private source body/);
  });

  it("bounds all collections and check-detail retention below the MCP output budget", () => {
    const history = Array.from({ length: 100 }, (_, index) => [
      { role: "assistant", content: "", toolCalls: [{ id: `check-${index}`, name: "run_compliance_check", input: {} }] },
      { role: "tool_result", content: "", toolResults: [{ id: `check-${index}`, content: report }] },
    ]).flat() as Message[];
    const session = {
      ...fixture(history),
      errors: Array.from({ length: 100 }, () => ({ timestamp: "bad", source: "untrusted source text", message: "unknown raw error body" })),
    };
    const result = sessionDiagnostics(session, undefined, undefined, revision, 1000, 180000);
    expect(result.steps.items).toHaveLength(30);
    expect(result.steps.items.filter((step) => step.checks?.length)).toHaveLength(3);
    expect(result.errors).toHaveLength(10);
    expect(JSON.stringify(result).length).toBeLessThan(32 * 1024);
  });

  it("accepts only known structured check codes and exact legacy report headers", () => {
    expect(checksFromReport("FAIL: MIT License — leaked payload")).toEqual([]);
    expect(
      readCheckDiagnostic({
        kind: "compliance",
        recordedAt: 1000,
        checks: [
          { code: "license", status: "fail", secret: "raw" },
          { code: "leaked", status: "fail" },
        ],
      }),
    ).toEqual({ kind: "compliance", recordedAt: 1000, checks: [{ code: "license", status: "fail" }] });
  });
});

it("preserves SDK compatibility failures as safe named diagnostics (#984)", () => {
  const checks = checksFromReport(
    "Compliance: 14 pass, 1 fail\nFAIL: SDK import dependencies — source filename, Bearer private-token and arbitrary diagnostic text\n",
  );
  expect(checks).toEqual([{ code: "sdk_imports", status: "fail" }]);
  const read = readCheckDiagnostic({ kind: "compliance", recordedAt: 123, checks });
  expect(read?.checks).toEqual(checks);
  expect(explainChecks(checks)).toEqual([
    { code: "sdk_imports", status: "fail", name: "SDK import dependencies", remediation: expect.stringContaining("compatible SDK") },
  ]);
  expect(JSON.stringify(read)).not.toContain("private-token");
  expect(JSON.stringify(read)).not.toContain("source filename");
});
