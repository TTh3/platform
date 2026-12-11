import { describe, expect, it } from "vitest";
import { boundedToolOutput } from "./tool-output";

describe("bounded model-facing failure evidence (#980)", () => {
  it("keeps actionable compiler failure after long boilerplate, within a fixed bound", () => {
    const raw =
      "installing dependency\n".repeat(1000) +
      '\nerror during build:\nMissing "./persist" specifier in "@freeappstore/sdk" package\n' +
      "wrapper output\n".repeat(1000);
    const result = boundedToolOutput(raw);
    expect(result.length).toBeLessThanOrEqual(6000);
    expect(result).toContain('Missing "./persist" specifier');
  });
  it("removes credentials and URL queries before retaining output", () => {
    const result = boundedToolOutput(
      "Bearer private-token ghp_private_token sk-private-token123456 https://example.com/log?signature=private",
    );
    expect(result).not.toMatch(/private|signature/);
    expect(result).toContain("REDACTED");
  });
});
