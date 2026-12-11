import { IMPORT_MAX_FILES, IMPORT_MAX_TOTAL_BYTES } from "./repo-import";
import { type PreviewDiagnostics, previewFiles, workspaceRevision } from "./workspace";

export const PATCH_MAX_FILES = 50;
export const PATCH_MAX_FILE_BYTES = 256 * 1024;
export const PATCH_MAX_BODY_BYTES = 512 * 1024;
const encoder = new TextEncoder();

export interface WorkspacePatch {
  expectedRevision: string;
  files: Record<string, string | null>;
}

/** Only editable app source: no hidden files, credentials, generated output or deployment infrastructure. */
export function patchableSourcePath(path: string): boolean {
  if (path.length > 240 || !/^[a-zA-Z0-9_@/ .-]+$/.test(path)) return false;
  if (!Object.hasOwn(previewFiles({ [path]: "" }), path)) return false;
  if (
    path
      .split("/")
      .some((part) => /^(?:dist|build|vendor|coverage|scripts|workers|infrastructure|credentials|secrets|certs|keys)$/i.test(part))
  )
    return false;
  const name = path.split("/").at(-1)!;
  if (/^(?:credentials?|secrets?|service[-_]?account|api[-_]?keys?|tokens?|id_rsa|id_ed25519|private[-_]?key)(?:[._-]|$)/i.test(name))
    return false;
  if (/^(?:wrangler|deploy|Dockerfile|Makefile)(?:[._-]|$)/i.test(name)) return false;
  return /\.(?:tsx?|jsx?|mjs|cjs|json|html?|css|scss|md|txt|svg)$/i.test(name);
}

export function parseWorkspacePatch(value: unknown): WorkspacePatch | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const body = value as Record<string, unknown>;
  if (Object.keys(body).some((key) => key !== "expectedRevision" && key !== "files")) return null;
  if (typeof body.expectedRevision !== "string" || !/^[a-f0-9]{64}$/.test(body.expectedRevision)) return null;
  if (!body.files || typeof body.files !== "object" || Array.isArray(body.files)) return null;
  const entries = Object.entries(body.files);
  if (!entries.length || entries.length > PATCH_MAX_FILES) return null;
  if (
    entries.some(
      ([path, source]) =>
        !patchableSourcePath(path) ||
        (source !== null && (typeof source !== "string" || source.includes("\0") || encoder.encode(source).length > PATCH_MAX_FILE_BYTES)),
    )
  )
    return null;
  return { expectedRevision: body.expectedRevision, files: Object.fromEntries(entries) as Record<string, string | null> };
}

type MutableWorkspace = { files: Record<string, string>; previewDiagnostics?: PreviewDiagnostics };
type PatchResult = { status: number; body: { error: string } | { changedPaths: string[]; revision: string } };
type PatchContext = {
  state: Pick<DurableObjectState, "blockConcurrencyWhile"> & { storage: Pick<DurableObjectStorage, "get"> };
  load: () => Promise<MutableWorkspace>;
  save: () => Promise<void>;
};

function changedSource(
  files: Record<string, string>,
  patch: WorkspacePatch["files"],
): { next: Record<string, string>; changedPaths: string[] } {
  const next = { ...files };
  const changedPaths: string[] = [];
  for (const [path, content] of Object.entries(patch)) {
    if (content === null) {
      if (Object.hasOwn(next, path)) {
        delete next[path];
        changedPaths.push(path);
      }
    } else if (!Object.hasOwn(next, path) || next[path] !== content) {
      next[path] = content;
      changedPaths.push(path);
    }
  }
  return { next, changedPaths };
}

/** Auth is enforced by the session router before this source-only operation. */
export async function patchWorkspace(request: Request, context: PatchContext): Promise<PatchResult> {
  const fail = (status: number, error: string): PatchResult => ({ status, body: { error } });
  const reader = request.body?.getReader();
  if (!reader) return fail(400, "A revision and source patch are required.");
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > PATCH_MAX_BODY_BYTES) {
      await reader.cancel();
      return fail(413, "Source patch is too large.");
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return fail(400, "Invalid source patch JSON.");
  }
  const patch = parseWorkspacePatch(value);
  if (!patch) return fail(400, "Invalid source patch: provide a SHA-256 expectedRevision and 1–50 safe source paths with text or null.");

  // Unlike activePendingTurn(), this never expires/fails a turn as a side
  // effect. A persisted turn, including a stalled one, must finish first.
  return context.state.blockConcurrencyWhile(async () => {
    if (await context.state.storage.get("pendingTurn")) return fail(409, "Cannot patch source while a saved build turn is pending.");
    const session = await context.load();
    if (patch.expectedRevision !== (await workspaceRevision(previewFiles(session.files))))
      return fail(409, "The workspace revision changed. Read its current revision before patching.");
    const { next, changedPaths } = changedSource(session.files, patch.files);
    if (
      Object.keys(next).length > IMPORT_MAX_FILES ||
      Object.values(next).reduce((total, content) => total + encoder.encode(content).length, 0) > IMPORT_MAX_TOTAL_BYTES
    )
      return fail(413, "The patched workspace exceeds its source storage limit.");
    const revision = await workspaceRevision(previewFiles(next));
    if (changedPaths.length) {
      const previous = session.files;
      const diagnostics = session.previewDiagnostics;
      session.files = next;
      delete session.previewDiagnostics;
      try {
        await context.save();
      } catch {
        session.files = previous;
        if (diagnostics) session.previewDiagnostics = diagnostics;
        return fail(500, "Could not save the source patch. Read the workspace revision before retrying.");
      }
    }
    return { status: 200, body: { changedPaths: changedPaths.sort(), revision } };
  });
}
