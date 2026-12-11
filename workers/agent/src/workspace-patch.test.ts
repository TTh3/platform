import { describe, expect, it, vi } from "vitest";
import { workspaceRevision } from "./workspace";
import { PATCH_MAX_BODY_BYTES, parseWorkspacePatch, patchableSourcePath, patchWorkspace } from "./workspace-patch";

const files = { "web/src/App.tsx": "before", "package.json": "{}" };
const request = (value: unknown) => new Request("https://agent/workspace/files", { method: "POST", body: JSON.stringify(value) });
async function fixture() {
  const session = {
    files: { ...files },
    previewDiagnostics: { revision: "0".repeat(64), errors: ["old"] },
    messages: [{ role: "user", content: "keep history" }],
    appId: "dict",
  };
  let pending: unknown;
  let lock = Promise.resolve();
  const save = vi.fn(async () => {});
  const state = {
    storage: { get: vi.fn(async () => pending) },
    blockConcurrencyWhile<T>(operation: () => Promise<T>): Promise<T> {
      const next = lock.then(operation);
      lock = next.then(
        () => {},
        () => {},
      );
      return next;
    },
  };
  const context = { state: state as unknown as DurableObjectState, load: async () => session, save };
  return {
    session,
    context,
    save,
    setPending(value: unknown) {
      pending = value;
    },
    revision: await workspaceRevision(files),
  };
}

describe("revision-guarded workspace source patches", () => {
  it.each([
    ".github/workflows/deploy.yml",
    "web/.env",
    "../App.tsx",
    "/web/App.tsx",
    "web//App.tsx",
    "web\\App.tsx",
    "node_modules/a.js",
    "web/secret.json",
    "credentials.json",
    "service-account.json",
    "keys/private.key",
    "scripts/deploy.ts",
    "wrangler.toml",
    "web/file.exe",
    "__proto__",
  ])("refuses unsafe path %s", (path) => {
    expect(patchableSourcePath(path)).toBe(false);
    expect(parseWorkspacePatch({ expectedRevision: "0".repeat(64), files: { [path]: "x" } })).toBeNull();
  });

  it("changes only reviewed source, invalidates obsolete diagnostics and preserves project/history", async () => {
    const f = await fixture();
    const result = await patchWorkspace(
      request({ expectedRevision: f.revision, files: { "web/src/App.tsx": "reviewed", "web/src/new.ts": "new", "package.json": null } }),
      f.context,
    );
    expect(result).toEqual({
      status: 200,
      body: { changedPaths: ["package.json", "web/src/App.tsx", "web/src/new.ts"], revision: expect.stringMatching(/^[a-f0-9]{64}$/) },
    });
    expect(JSON.stringify(result)).not.toContain("reviewed");
    expect(f.session.files).toEqual({ "web/src/App.tsx": "reviewed", "web/src/new.ts": "new" });
    expect(f.session.previewDiagnostics).toBeUndefined();
    expect(f.session.appId).toBe("dict");
    expect(f.session.messages).toEqual([{ role: "user", content: "keep history" }]);
    expect(f.save).toHaveBeenCalledOnce();
  });

  it("does not save unchanged text or deletion of a missing source file", async () => {
    const f = await fixture();
    expect(
      await patchWorkspace(
        request({ expectedRevision: f.revision, files: { "web/src/App.tsx": "before", "web/src/missing.ts": null } }),
        f.context,
      ),
    ).toEqual({ status: 200, body: { changedPaths: [], revision: f.revision } });
    expect(f.save).not.toHaveBeenCalled();
  });

  it("refuses stale revisions and every persisted pending turn without expiring it", async () => {
    const f = await fixture();
    expect(
      (await patchWorkspace(request({ expectedRevision: "0".repeat(64), files: { "web/src/App.tsx": "new" } }), f.context)).status,
    ).toBe(409);
    f.setPending({ heartbeat: 0 });
    expect((await patchWorkspace(request({ expectedRevision: f.revision, files: { "web/src/App.tsx": "new" } }), f.context)).status).toBe(
      409,
    );
    expect(f.save).not.toHaveBeenCalled();
    expect(f.session.files).toEqual(files);
  });

  it("serializes competing patches through hashing and saving so one revision wins", async () => {
    const f = await fixture();
    const results = await Promise.all(
      ["one", "two"].map((text) =>
        patchWorkspace(request({ expectedRevision: f.revision, files: { "web/src/App.tsx": text } }), f.context),
      ),
    );
    expect(results.map((result) => result.status).sort()).toEqual([200, 409]);
    expect(f.save).toHaveBeenCalledOnce();
  });

  it("restores in-memory source and diagnostics if storage refuses the save", async () => {
    const f = await fixture();
    f.save.mockRejectedValueOnce(new Error("storage"));
    expect((await patchWorkspace(request({ expectedRevision: f.revision, files: { "web/src/App.tsx": "new" } }), f.context)).status).toBe(
      500,
    );
    expect(f.session.files).toEqual(files);
    expect(f.session.previewDiagnostics?.errors).toEqual(["old"]);
  });

  it("bounds streamed body bytes without trusting Content-Length", async () => {
    const f = await fixture();
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(PATCH_MAX_BODY_BYTES + 1));
        controller.close();
      },
    });
    expect(
      (
        await patchWorkspace(
          new Request("https://agent/workspace/files", { method: "POST", body, duplex: "half" } as RequestInit),
          f.context,
        )
      ).status,
    ).toBe(413);
    expect(f.save).not.toHaveBeenCalled();
  });
});
