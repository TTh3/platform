import { registry, resolveCapabilities } from "../../../packages/cli/src/lib/capability-definitions";
import { checksFromReport } from "./check-diagnostics";
import { runComplianceCheck } from "./compliance";
import type { StoreConfig } from "./config";
import type { ToolCall, ToolDef, ToolResult } from "./providers/types";
import { applyCapabilitiesToTemplate } from "./template";

/** File tools — identical across all stores */
const FILE_TOOLS: ToolDef[] = [
  {
    name: "install_capabilities",
    description:
      "Preview or apply bundled first-party capabilities to this app using the canonical planner. Preview first, review prerequisites/conflicts, then apply only the requested capabilities. Preserves edited files and infrastructure locks. Does not install arbitrary packages.",
    parameters: {
      type: "object",
      properties: {
        capabilities: {
          type: "array",
          items: { type: "string", enum: Object.keys(registry) },
          minItems: 1,
          maxItems: 32,
        },
        dryRun: { type: "boolean", description: "Required: true to preview, false to apply." },
        update: { type: "boolean", description: "Explicitly update tracked, unedited generated files." },
      },
      required: ["capabilities", "dryRun"],
    },
  },
  {
    name: "write_file",
    description: "Create or overwrite a file in the project. Path is relative to project root (e.g. 'web/src/App.tsx').",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "File path relative to project root" },
        content: { type: "string", description: "Full file content" },
      },
      required: ["path", "content"],
    },
  },
  {
    name: "read_file",
    description: "Read the contents of a file in the project.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "File path relative to project root" },
      },
      required: ["path"],
    },
  },
  {
    name: "list_files",
    description: "List all files in the project.",
    parameters: { type: "object", properties: {} },
  },
  {
    name: "delete_file",
    description: "Delete a file from the project.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "File path relative to project root" },
      },
      required: ["path"],
    },
  },
  {
    name: "search_files",
    description:
      "Search across all project files for a text pattern (case-insensitive). Returns matching lines with file paths. Use for finding usages, debugging, or understanding the codebase.",
    parameters: {
      type: "object",
      properties: {
        pattern: { type: "string", description: "Text to search for (case-insensitive substring match)" },
      },
      required: ["pattern"],
    },
  },
  {
    name: "register_api",
    description:
      "Declare a third-party API this app calls through the platform proxy (fas.proxy.fetch). Records it in fas.json so the developer can add the key once in the platform — the end user NEVER enters a key. Call this for each external API the app uses. Does NOT need the key value (the developer adds that in the app's API Keys page after publishing).",
    parameters: {
      type: "object",
      properties: {
        host: { type: "string", description: "Upstream API host, no scheme. e.g. 'api.openweathermap.org'" },
        secretName: { type: "string", description: "Name for the developer's key. UPPER_SNAKE_CASE. e.g. 'OPENWEATHER_KEY'" },
        injectKind: {
          type: "string",
          description: "How the key is sent: 'query' (URL param), 'header', or 'bearer' (Authorization: Bearer)",
        },
        injectName: {
          type: "string",
          description:
            "Query-param or header name to inject the key into. Required for 'query'/'header'; omit for 'bearer'. e.g. 'appid' or 'X-API-Key'",
        },
        description: { type: "string", description: "Short note on what the API is for." },
      },
      required: ["host", "secretName", "injectKind"],
    },
  },
];

/** Tool definitions parameterized by store config */
export function getToolDefinitions(config: StoreConfig): ToolDef[] {
  const { noun, Noun, nounPlural, storeName, categories } = config;
  const example = "meditation-timer";
  const exampleName = "Meditation Timer";

  return [
    ...FILE_TOOLS,

    // ── Deploy + infra tools (executed server-side by the session) ──
    {
      name: "deploy",
      description: `Full deploy: provision the GitHub repo with the platform scaffold, then push only agent-authored changes. GitHub Actions will deploy to R2. Use this for the FIRST deploy of a new ${noun}. Call only when the user explicitly asks to deploy.`,
      parameters: {
        type: "object",
        properties: {
          id: { type: "string", description: `${Noun} ID — lowercase letters, numbers, hyphens. e.g. '${example}'` },
          name: { type: "string", description: `Display name. e.g. '${exampleName}'` },
          category: { type: "string", description: `Category: ${categories}` },
          type: {
            type: "string",
            enum: ["standalone", "connected"],
            description: `"standalone" (default) for a self-contained ${noun}; "connected" only if it uses platform account services (sign-in, KV, rooms).`,
          },
          icon: { type: "string", description: "HTML entity for icon emoji. e.g. '&#128992;'" },
          iconBg: { type: "string", description: "Icon background color. e.g. '#f0f9ff'" },
          description: { type: "string", description: "One-sentence store description." },
        },
        required: ["id", "name", "category", "icon", "iconBg", "description"],
      },
    },
    {
      name: "push_update",
      description: `Push agent-authored changes to an existing deployed ${noun}'s GitHub repo while preserving platform scaffold files. Use this when the ${noun} is already deployed and the user wants to update it. Creates a new commit only when files changed.`,
      parameters: {
        type: "object",
        properties: {
          id: { type: "string", description: `${Noun} ID of the already-deployed ${noun}. e.g. '${example}'` },
          message: { type: "string", description: "Commit message describing the update." },
        },
        required: ["id", "message"],
      },
    },
    {
      name: "check_deploy_status",
      description: `Check the deployment status of a ${noun} via GitHub Actions. Returns the latest deployment status and URL.`,
      parameters: {
        type: "object",
        properties: {
          id: { type: "string", description: `${Noun} ID. e.g. '${example}'` },
        },
        required: ["id"],
      },
    },
    {
      name: `list_deployed_${nounPlural}`,
      description: `List all ${nounPlural} currently deployed on ${storeName}. Returns ${noun} names, IDs, URLs, and categories from the store registry.`,
      parameters: { type: "object", properties: {} },
    },
    {
      name: "fetch_url",
      description: `Fetch a URL and return the response body. Useful for checking if a deployed ${noun} is live, reading remote files, or verifying URLs.`,
      parameters: {
        type: "object",
        properties: {
          url: { type: "string", description: "URL to fetch" },
          method: { type: "string", description: "HTTP method (default GET)" },
        },
        required: ["url"],
      },
    },
    {
      name: "run_compliance_check",
      description: `Run ${storeName} compliance checks against the current project files. Validates: MIT license, no tracking SDKs, no payments (checkout SDKs, payment APIs or links), no ads (ad network scripts, SDKs or packages), brand fonts, CSS variables, HTML meta tags, PWA manifest, ${config.domain} link, pnpm workspace. Returns pass/fail for each check with details. Run this BEFORE deploying to catch issues early.`,
      parameters: { type: "object", properties: {} },
    },
    {
      name: "get_build_logs",
      description: `Get the latest GitHub Actions build/deploy logs for a ${noun}. Use when a deploy fails or the ${noun} isn't working to see build errors, missing dependencies, or compilation failures.`,
      parameters: {
        type: "object",
        properties: {
          id: { type: "string", description: `${Noun} ID. e.g. '${example}'` },
        },
        required: ["id"],
      },
    },
    {
      name: "get_ci_results",
      description: `Get GitHub Actions CI check results (compliance checks) for a ${noun}'s repo. Shows which checks passed/failed and error details. Use to diagnose compliance failures after pushing code.`,
      parameters: {
        type: "object",
        properties: {
          id: { type: "string", description: `${Noun} ID (same as GitHub repo name)` },
        },
        required: ["id"],
      },
    },
    {
      name: "get_audit_results",
      description: `Get quality audit results for a ${noun} from the ${storeName} auditor. Shows compliance score, viewport coverage, and any issues found. Use to understand what needs fixing for quality approval.`,
      parameters: {
        type: "object",
        properties: {
          id: { type: "string", description: `${Noun} ID. e.g. '${example}'` },
        },
        required: ["id"],
      },
    },
  ];
}

/** Infra tools that need env/network access — handled by the session DO */
export const INFRA_TOOLS = new Set([
  "deploy",
  "push_update",
  "check_deploy_status",
  "list_deployed_apps",
  "fetch_url",
  "get_build_logs",
  "get_ci_results",
  "get_audit_results",
]);

// Infra files the LLM must never overwrite. These are set by the template
// and contain fields (packageManager, engines, monorepo config) that the
// LLM consistently drops when rewriting them, breaking CI.
/** Why a model-supplied path may not be written or deleted, or null if it may.
 *  Segment-based: "./package.json" and "web//package.json" name locked files
 *  just as well as the plain spelling does (#598). */
function pathError(path: unknown): string | null {
  if (typeof path !== "string" || !path) return "path is required";
  const segments = path.split("/");
  if (path.includes("\\") || segments.some((s) => s === "" || s === "." || s === "..") || segments[0] === ".github") {
    return `path "${path}" is not allowed. Use a plain relative path: no "..", "./", "//", absolute paths, or .github/ files.`;
  }
  return null;
}

const LOCKED_FILES = new Set([
  "package.json",
  "web/package.json",
  "pnpm-workspace.yaml",
  "web/vite.config.ts",
  "web/tsconfig.json",
  "web/tsconfig.app.json",
  "web/tsconfig.node.json",
  "web/src/main.tsx",
  ".gitignore",
  "LICENSE",
]);

/** Async because run_compliance_check runs the shared checks, which read through an async FileSource. */
export async function executeTool(
  toolCall: ToolCall,
  files: Map<string, string>,
  config: StoreConfig,
  freshTemplate = false,
): Promise<ToolResult> {
  const { name, input, id } = toolCall;

  switch (name) {
    case "install_capabilities": {
      const ids = input.capabilities;
      if (
        !Array.isArray(ids) ||
        !ids.length ||
        ids.length > 32 ||
        ids.some((id) => typeof id !== "string") ||
        typeof input.dryRun !== "boolean" ||
        (input.update !== undefined && typeof input.update !== "boolean")
      ) {
        return {
          id,
          content:
            "Error: capabilities must be a non-empty array of at most 32 capability IDs; dryRun must be a boolean and update must be a boolean if supplied.",
          isError: true,
        };
      }
      // Operate on this turn's isolated map, just like write_file. The session
      // owns authorization, serialization and persistence; no nested HTTP call.
      try {
        const result = await applyCapabilitiesToTemplate(
          Object.fromEntries(files),
          ids,
          input.dryRun,
          input.update === true,
          freshTemplate,
        );
        if (!input.dryRun) for (const [path, content] of Object.entries(result.files)) files.set(path, content);
        const incomplete = result.prerequisites.length > 0;
        return {
          id,
          content: JSON.stringify({
            status: incomplete ? "incomplete" : input.dryRun ? "preview" : "applied",
            changes: result.changes,
            prerequisites: result.prerequisites,
            ...(!incomplete && !input.dryRun
              ? {
                  integrationGuides: resolveCapabilities(ids).flatMap((capability) =>
                    Object.keys(capability.files).filter((path) => path.endsWith(".md")),
                  ),
                  nextStep:
                    "Read these app-owned integration guides before wiring the capability into screens. Installation alone does not connect feature data or UI.",
                }
              : {}),
            ...(incomplete
              ? {
                  remediation:
                    "In a local checkout, set the reported package.json dependencies to compatible published ranges and run pnpm install. Run fas add <requested capability IDs> --dry-run, review the plan, then fas add <requested capability IDs>. Complete the reported configuration steps; commit and push, then reopen/import the app in the builder. No capability was installed here.",
                }
              : {}),
          }),
          isError: incomplete,
        };
      } catch (error) {
        return {
          id,
          content: `Error: ${error instanceof Error ? error.message : "Capability planning failed"}\nNo files changed. For package prerequisites, set the reported package.json dependencies to compatible published ranges in a local checkout and run pnpm install. Then run fas add <requested capability IDs> --dry-run, review, and fas add <requested capability IDs>. Complete reported configuration steps, commit and push, and reopen/import the app.`,
          isError: true,
        };
      }
    }
    case "write_file": {
      const path = input.path as string;
      const content = input.content;
      const invalid = pathError(path);
      if (invalid) return { id, content: `Error: ${invalid}`, isError: true };
      // A tool error the model can correct, not a TypeError that ends the turn.
      if (typeof content !== "string") return { id, content: "Error: content is required and must be a string", isError: true };
      if (LOCKED_FILES.has(path)) {
        return {
          id,
          content: `Error: "${path}" is a locked infrastructure file and cannot be modified. Build your app in web/src/ instead.`,
          isError: true,
        };
      }
      files.set(path, content);
      return { id, content: `Wrote ${path} (${content.length} bytes)` };
    }

    case "read_file": {
      const path = input.path as string;
      const content = files.get(path);
      if (content === undefined) {
        return { id, content: `Error: file not found: ${path}`, isError: true };
      }
      return { id, content };
    }

    case "list_files": {
      const paths = [...files.keys()].sort();
      return { id, content: paths.join("\n") };
    }

    case "delete_file": {
      const path = input.path as string;
      const invalid = pathError(path);
      if (invalid) return { id, content: `Error: ${invalid}`, isError: true };
      if (LOCKED_FILES.has(path)) {
        return { id, content: `Error: "${path}" is a locked infrastructure file and cannot be deleted.`, isError: true };
      }
      if (!files.has(path)) return { id, content: `Error: file not found: ${path}`, isError: true };
      files.delete(path);
      return { id, content: `Deleted ${path}` };
    }

    case "search_files": {
      const pattern = ((input.pattern as string) || "").toLowerCase();
      if (!pattern) return { id, content: "Error: pattern is required", isError: true };
      const matches: string[] = [];
      for (const [path, content] of files) {
        const lines = content.split("\n");
        for (let i = 0; i < lines.length; i++) {
          if (lines[i].toLowerCase().includes(pattern)) {
            matches.push(`${path}:${i + 1}: ${lines[i].trim()}`);
          }
        }
      }
      return { id, content: matches.length ? matches.slice(0, 50).join("\n") : `No matches for "${pattern}"` };
    }

    case "run_compliance_check": {
      const content = await runComplianceCheck(files, config);
      return { id, content, diagnostics: { kind: "compliance", recordedAt: Date.now(), checks: checksFromReport(content) } };
    }

    case "register_api": {
      const host = String(input.host || "")
        .trim()
        .toLowerCase()
        .replace(/^https?:\/\//, "")
        .replace(/\/.*$/, "");
      const secretName = String(input.secretName || "").trim();
      const injectKind = String(input.injectKind || "").trim();
      const injectName = input.injectName ? String(input.injectName).trim() : "";
      if (!host || !secretName || !injectKind) {
        return { id, content: "Error: host, secretName, and injectKind are required", isError: true };
      }
      // Must match the platform's secret-name rule (uppercase + underscores).
      if (!/^[A-Z][A-Z0-9_]{0,63}$/.test(secretName)) {
        return { id, content: `Error: secretName "${secretName}" must be UPPER_SNAKE_CASE (e.g. OPENWEATHER_KEY).`, isError: true };
      }
      if (!["query", "header", "bearer"].includes(injectKind)) {
        return { id, content: "Error: injectKind must be 'query', 'header', or 'bearer'", isError: true };
      }
      if (injectKind !== "bearer" && !injectName) {
        return { id, content: "Error: injectName is required for injectKind 'query' or 'header'", isError: true };
      }
      // Merge into the fas.json manifest (committed at deploy; read by the
      // create-web API Keys page to set up the allowlist + secret).
      let manifest: { apis: Record<string, unknown>[] } = { apis: [] };
      const existing = files.get("fas.json");
      if (existing) {
        try {
          const parsed = JSON.parse(existing);
          if (Array.isArray(parsed?.apis)) manifest = parsed;
        } catch {
          /* malformed — start fresh */
        }
      }
      // pattern is a URL PREFIX (no globs) — the proxy matches url.startsWith(pattern).
      const entry: Record<string, unknown> = { host, secretName, injectKind, pattern: `https://${host}/`, methods: ["GET"] };
      if (injectName) entry.injectName = injectName;
      if (input.description) entry.description = String(input.description);
      const i = manifest.apis.findIndex((a) => a.host === host);
      if (i >= 0) manifest.apis[i] = entry;
      else manifest.apis.push(entry);
      files.set("fas.json", `${JSON.stringify(manifest, null, 2)}\n`);
      return {
        id,
        content: `Registered "${host}" (secret: ${secretName}) and wrote fas.json. The app must call it via fas.proxy.fetch('${host}/...'). Tell the user: after you publish this app, open its "API Keys" page and add a key named ${secretName} — the key is configured in the platform, never entered in the app.`,
      };
    }

    default:
      // Infra tools are handled by the session, not here
      return { id, content: `Unknown tool: ${name}`, isError: true };
  }
}

/** Run compliance checks locally on the virtual filesystem */
