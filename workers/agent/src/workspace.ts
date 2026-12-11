/** Source-only browser previews. Credentials and build infrastructure never enter the iframe. */
export function previewFiles(files: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(files)
      .filter(([path]) => {
        const parts = path.split("/");
        return (
          !parts.some((part) => !part || part === "." || part === ".." || part.startsWith(".") || part === "node_modules") &&
          !/\.(?:pem|key|p12|pfx)$/i.test(path) &&
          !path.includes("\\")
        );
      })
      .sort(([a], [b]) => a.localeCompare(b)),
  );
}

export async function workspaceRevision(files: Record<string, string>): Promise<string> {
  const entries = Object.entries(files).sort(([a], [b]) => a.localeCompare(b));
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(entries)));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export interface PreviewDiagnostics {
  revision: string;
  errors: string[];
}

/** Bounded diagnostic messages only: no console arguments, network payloads or automatic AI calls. */
export function parsePreviewDiagnostics(value: unknown): PreviewDiagnostics | null {
  if (!value || typeof value !== "object") return null;
  const { revision, errors } = value as Record<string, unknown>;
  if (typeof revision !== "string" || !/^[a-f0-9]{64}$/.test(revision)) return null;
  if (!Array.isArray(errors) || errors.length > 5 || errors.some((error) => typeof error !== "string" || error.length > 2000)) return null;
  return {
    revision,
    errors: [
      ...new Set(
        errors
          .map((error: string) =>
            error
              .replace(/Bearer\s+[^\s"'<>]+/gi, "Bearer [redacted]")
              .replace(/sk-[\w-]{12,}/g, "[redacted]")
              .trim(),
          )
          .filter(Boolean),
      ),
    ],
  };
}
