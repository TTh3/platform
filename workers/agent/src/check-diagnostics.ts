/** A check's identity and remediation are platform-authored; tool text is never relayed. */
const CHECKS = {
  license: ["MIT License", "Add a LICENSE file containing the MIT license."],
  production_env: ["No .env.production", "Remove .env.production files from the project."],
  tracking: ["No tracking SDKs", "Remove forbidden tracking SDK references from source and dependencies."],
  payments: ["No payments (free tier)", "Remove payment APIs, checkout SDKs, payment links and payment manifest members."],
  ads: ["No ads", "Remove ad network scripts, SDKs and packages."],
  sdk_imports: [
    "SDK import dependencies",
    "Inspect the declared and installed SDK public exports. Select a compatible SDK and refresh its lockfile, or change unsupported imports; preserve newer existing SDK dependencies.",
  ],
  fonts: ["Brand fonts", "Include Manrope and Fraunces in web/src/index.css."],
  css_tokens: ["CSS variables", "Define --paper, --ink and --accent in web/src/index.css."],
  html_meta: ["HTML meta tags", "Set lang, viewport and title in web/index.html."],
  pwa_manifest: ["PWA manifest", "Include name, display and start_url in web/public/manifest.json."],
  pwa_meta: ["PWA meta tags", "Include an apple-mobile-web-app-capable or mobile-web-app-capable meta tag."],
  store_link: ["Store link", "Use the SDK Shell or include the store domain in web/src/."],
  dark_mode: ["Dark mode", "Add prefers-color-scheme, data-theme or color-scheme support in web/src/."],
  workspace: ["pnpm workspace", "Include pnpm-workspace.yaml and a pnpm reference in package.json."],
  placeholders: ["APPNAME placeholders", "Replace remaining APPNAME placeholders."],
} as const;

export type CheckCode = keyof typeof CHECKS;
export type CheckOutcome = { code: CheckCode; status: "pass" | "fail" };
export type CheckDiagnostic = { kind: "compliance"; recordedAt: number; checks: CheckOutcome[] };

const NAMES: Record<string, CheckCode> = {
  "MIT License": "license",
  "No .env.production": "production_env",
  "No tracking SDKs": "tracking",
  "No payments (free tier)": "payments",
  "No ads": "ads",
  "No ads (free tier)": "ads",
  "SDK import dependencies": "sdk_imports",
  "Brand fonts": "fonts",
  "Brand fonts (Manrope + Fraunces)": "fonts",
  "CSS variables": "css_tokens",
  "CSS variables (--paper, --ink, --accent)": "css_tokens",
  "HTML meta tags": "html_meta",
  "HTML meta tags (lang, viewport, title)": "html_meta",
  "PWA manifest": "pwa_manifest",
  "PWA meta tags": "pwa_meta",
  "FreeAppStore link": "store_link",
  "FreeAppStore link in source": "store_link",
  "FreeAppStore link (SDK Shell topbar)": "store_link",
  "FreeGameStore link": "store_link",
  "FreeGameStore link in source": "store_link",
  "FreeGameStore link (SDK Shell topbar)": "store_link",
  "Dark mode": "dark_mode",
  "Dark mode support": "dark_mode",
  "pnpm workspace": "workspace",
  "APPNAME placeholders": "placeholders",
  "No APPNAME placeholders": "placeholders",
};

/** Compatibility recovery only for the exact offline checker report format. No
 * arbitrary error detail, filenames, source excerpts or suggestions are copied. */
export function checksFromReport(content: string): CheckOutcome[] {
  if (!/^Compliance: \d+ pass, \d+ fail\n/.test(content)) return [];
  const found = new Map<CheckCode, CheckOutcome>();
  for (const line of content.slice(0, 30_000).split("\n")) {
    const match = /^(PASS|FAIL): ([^\r\n]+?)(?: — .*|)$/.exec(line);
    const code = match && NAMES[match[2]!];
    if (match && code) found.set(code, { code, status: match[1] === "PASS" ? "pass" : "fail" });
  }
  return [...found.values()];
}

/** Re-project stored metadata too: legacy or corrupted rows never expand output. */
export function readCheckDiagnostic(value: unknown): CheckDiagnostic | undefined {
  if (!value || typeof value !== "object") return;
  const row = value as Record<string, unknown>;
  if (row.kind !== "compliance" || !Array.isArray(row.checks) || typeof row.recordedAt !== "number" || !Number.isFinite(row.recordedAt))
    return;
  const checks = row.checks.slice(0, 20).flatMap((check) => {
    if (!check || typeof check !== "object") return [];
    const item = check as Record<string, unknown>;
    return typeof item.code === "string" && Object.hasOwn(CHECKS, item.code) && (item.status === "pass" || item.status === "fail")
      ? [{ code: item.code as CheckCode, status: item.status as "pass" | "fail" }]
      : [];
  });
  return checks.length ? { kind: "compliance", recordedAt: row.recordedAt, checks } : undefined;
}

export function explainChecks(checks: CheckOutcome[]) {
  return checks.map(({ code, status }) => ({
    code,
    status,
    name: CHECKS[code][0],
    ...(status === "fail" ? { remediation: CHECKS[code][1] } : {}),
  }));
}
