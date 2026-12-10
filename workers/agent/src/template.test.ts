import { describe, expect, it } from "vitest";
import { APP_DEPLOY_WORKFLOW } from "../../../packages/cli/src/lib/starter-dependencies";
import { appDeployWorkflow } from "../../../packages/cli/src/lib/starter-foundation";
import { runComplianceCheck } from "./compliance";
import { getConfig } from "./config";
import {
  APP_ARCHETYPES,
  applyCapabilitiesToTemplate,
  getArchetypeFiles,
  getSystemPrompt,
  getTemplateFiles,
  substituteAppName,
} from "./template";

const appsConfig = getConfig("apps");

describe("getTemplateFiles", () => {
  const appsFiles = getTemplateFiles(appsConfig);

  it("uses one declared target for the apps build, verification and upload", () => {
    const files = substituteAppName(appsFiles, "weather-app", "Weather App");
    expect(JSON.parse(files["fas.json"])).toEqual({
      appId: "weather-app",
      applicationRoot: "web",
      outputPath: "web/dist",
      buildCommand: "pnpm build",
    });
    // deploy.yml calls the platform workflow (#559), which reads fas.json for the target.
    expect(files[".github/workflows/deploy.yml"]).toContain(`uses: ${APP_DEPLOY_WORKFLOW}\n`);
    const workflow = appDeployWorkflow();
    expect(workflow).toContain('build-target --app-id "${GITHUB_REPOSITORY##*/}" --github-output');
    expect(workflow).toContain("build-target --artifact");
    expect(workflow).toContain('"$DEPLOY_API/v1/deploys"');
    expect(JSON.parse(files["package.json"]).scripts.typecheck).toBe("pnpm --filter @weather-app/web exec tsc -b");
    expect(workflow).toContain("run: pnpm run --if-present typecheck");
    expect(workflow.indexOf("Typecheck (when configured)")).toBeLessThan(workflow.indexOf("- name: Build"));
  });

  it("apps template has no local shell component: it uses the SDK Shell (#90)", () => {
    expect(appsFiles).not.toHaveProperty("web/src/components/Shell.tsx");
    expect(appsFiles).not.toHaveProperty("web/src/components/GameShell.tsx");
  });

  it("apps template uses --paper CSS variable", () => {
    expect(appsFiles["web/src/index.css"]).toContain("--paper");
  });

  it("apps template's dark theme follows the SDK's data-theme (system default + Shell toggle)", () => {
    expect(appsFiles["web/src/index.css"]).toMatch(/:root\[data-theme="dark"\]\s*\{[^}]*color-scheme: dark/);
  });

  it("apps theme color is blue", () => {
    expect(appsFiles["web/index.html"]).toContain("#2563eb");
    expect(appsFiles["web/public/manifest.json"]).toContain("#2563eb");
  });

  it("apps title references FreeAppStore", () => {
    expect(appsFiles["web/index.html"]).toContain("FreeAppStore");
  });

  it("apps starter names FreeAppStore in About; Profile links the listing (#722)", () => {
    expect(appsFiles["web/src/App.tsx"]).toContain("is a free app on FreeAppStore.");
  });

  it("apps LICENSE says FreeAppStore", () => {
    expect(appsFiles.LICENSE).toContain("FreeAppStore");
  });

  it("keeps the apps-specific ignore, tsconfig and package scripts", () => {
    expect(appsFiles[".gitignore"]).toContain("/web/public/favicon.ico");
    expect(JSON.parse(appsFiles["web/tsconfig.node.json"]!).include).toContain("pwa-assets.config.ts");
    const appPackage = JSON.parse(appsFiles["package.json"]!) as {
      scripts: Record<string, string>;
      pnpm: { onlyBuiltDependencies: string[] };
    };
    expect(appPackage.pnpm.onlyBuiltDependencies).toContain("sharp");
    expect(appPackage.scripts.test).toBe("pnpm --filter @APPNAME/web test");
  });

  it("the template has a reasonable number of files", () => {
    expect(Object.keys(appsFiles).length).toBeGreaterThanOrEqual(15);
  });

  it("apps template includes dashboard archetype files", () => {
    const files = getTemplateFiles(appsConfig, "dashboard");
    expect(files).toHaveProperty("web/src/components/Dashboard.tsx");
  });

  it("apps template includes tracker archetype files", () => {
    const files = getTemplateFiles(appsConfig, "tracker");
    expect(files).toHaveProperty("web/src/components/Tracker.tsx");
  });

  it("apps template includes calculator archetype files", () => {
    const files = getTemplateFiles(appsConfig, "calculator");
    expect(files).toHaveProperty("web/src/components/Calculator.tsx");
  });

  it("apps template works unchanged without an archetype", () => {
    const files = getTemplateFiles(appsConfig);
    expect(files).toEqual(appsFiles);
    expect(files).not.toHaveProperty("web/src/components/Dashboard.tsx");
    expect(files).not.toHaveProperty("web/src/components/Tracker.tsx");
    expect(files).not.toHaveProperty("web/src/components/Calculator.tsx");
  });

  it("generates the connected preset from the shared resolver and #350 app-owned draft wiring", () => {
    for (const archetype of APP_ARCHETYPES) {
      const files = getTemplateFiles(appsConfig, archetype, "connected");
      const app = files["web/src/App.tsx"];
      const draft = files["web/src/components/ConnectedDraft.tsx"];
      expect(files["web/package.json"]).toContain('"@freeappstore/sdk": "^0.22.0"');
      expect(files["fas-capabilities/cloud-data.md"]).toContain("Room-restricted");
      expect(draft).toContain("useConnectedKvDraft");
      expect(draft).toContain("draft.retry");
      expect(draft).toContain("app: FreeAppStore");
      expect(draft).not.toContain("initApp(");
      expect(draft).toContain("pwa.addBusyGuard(() => busy.current)");
      expect(app).not.toContain("requireAuth");
      expect(app).toContain("<ConnectedDraft app={fas} />");
      expect(app).toContain("Editable app-owned starter screen");
      expect(app.match(/initApp\(/g)).toHaveLength(1);
    }
  });

  it("keeps standalone builder generation on the same canonical PWA resolver", () => {
    const files = getTemplateFiles(appsConfig, "generic", "standalone");
    expect(files["web/src/fas-capabilities/pwa.ts"]).toContain("@freeappstore/sdk/pwa");
    expect(files["web/src/pwa.ts"]).toContain("export { pwa } from './fas-capabilities/pwa'");
    expect(files["web/src/pwa.ts"]).not.toContain("startPwa");
    expect(files["web/src/main.tsx"]).toContain("import './fas-capabilities/pwa'");
    expect(files["fas-capabilities/pwa.md"]).toContain("addBusyGuard");
    expect(files["web/src/App.tsx"]).not.toContain("requireAuth");
  });

  it("supports shared dry-run, prerequisite rejection, apply, and conflict behavior for later builder adds", async () => {
    const scaffold = getTemplateFiles(appsConfig);
    const preview = await applyCapabilitiesToTemplate(scaffold, ["connectivity"], true);
    expect(preview.changes.join("\n")).toContain("CREATE fas-capabilities/connectivity.ts");
    expect(preview.files).not.toHaveProperty("fas-capabilities/connectivity.ts");
    const applied = await applyCapabilitiesToTemplate(scaffold, ["connectivity"]);
    expect(applied.files["fas-capabilities/connectivity.ts"]).toContain("watchConnectivity");
    expect((await applyCapabilitiesToTemplate(applied.files, ["connectivity"])).changes).toContain("No changes.");
    const edited = { ...applied.files, "fas-capabilities/connectivity.ts": "custom" };
    await expect(applyCapabilitiesToTemplate(edited, ["connectivity"])).rejects.toThrow("conflict");

    const installed = JSON.parse(applied.files[".fas-capabilities.json"]!);
    installed.capabilities.connectivity.version = "0.9.0";
    const older = { ...applied.files, ".fas-capabilities.json": JSON.stringify(installed) };
    await expect(applyCapabilitiesToTemplate(older, ["connectivity"])).rejects.toThrow("review a dry-run");
    const updated = await applyCapabilitiesToTemplate(older, ["connectivity"], false, true);
    expect(JSON.parse(updated.files[".fas-capabilities.json"]!).capabilities.connectivity.version).toBe("1.0.0");

    const oldSdk = {
      ...scaffold,
      "package.json": JSON.stringify({ dependencies: { "@freeappstore/sdk": "0.16.14" } }),
    };
    const rejected = await applyCapabilitiesToTemplate(oldSdk, ["persistence"], true);
    expect(rejected.prerequisites.join("\n")).toContain("requires @freeappstore/sdk >=0.16.18");
    expect(rejected.files).not.toHaveProperty("fas-capabilities/persistence.ts");
    await expect(applyCapabilitiesToTemplate(oldSdk, ["persistence"])).rejects.toThrow("no files changed");

    const webOnlySdk = {
      ...scaffold,
      "package.json": JSON.stringify({ dependencies: {} }),
      "web/package.json": JSON.stringify({ dependencies: { "@freeappstore/sdk": "^0.16.26" } }),
    };
    const rootPrerequisite = await applyCapabilitiesToTemplate(webOnlySdk, ["persistence"], true);
    expect(rootPrerequisite.prerequisites.join("\n")).toContain("package.json");
    expect(rootPrerequisite.files).not.toHaveProperty("fas-capabilities/persistence.ts");

    const rootSdkOldWeb = {
      ...scaffold,
      "package.json": JSON.stringify({ dependencies: { "@freeappstore/sdk": "^0.16.26" } }),
      "web/package.json": JSON.stringify({ dependencies: { "@freeappstore/sdk": "0.14.30" } }),
    };
    await expect(applyCapabilitiesToTemplate(rootSdkOldWeb, ["persistence"])).resolves.toBeTruthy();

    const rootOnlyPwa = {
      ...scaffold,
      "package.json": JSON.stringify({
        dependencies: { "@freeappstore/sdk": "^0.16.39" },
        devDependencies: { "vite-plugin-pwa": "^1.3.0" },
      }),
    };
    delete rootOnlyPwa["web/package.json"];
    const rootOnlyPreview = await applyCapabilitiesToTemplate(rootOnlyPwa, ["pwa"], true);
    expect(rootOnlyPreview.prerequisites).toEqual([]);
  });
});

describe("getArchetypeFiles", () => {
  it("dashboard returns Dashboard component files", () => {
    const files = getArchetypeFiles("dashboard");
    expect(Object.keys(files).length).toBeGreaterThan(0);
    expect(Object.keys(files).some((path) => path.includes("Dashboard"))).toBe(true);
  });

  it("tracker returns Tracker component files", () => {
    const files = getArchetypeFiles("tracker");
    expect(Object.keys(files).length).toBeGreaterThan(0);
    expect(Object.keys(files).some((path) => path.includes("Tracker"))).toBe(true);
  });

  it("calculator returns Calculator component files", () => {
    const files = getArchetypeFiles("calculator");
    expect(Object.keys(files).length).toBeGreaterThan(0);
    expect(Object.keys(files).some((path) => path.includes("Calculator"))).toBe(true);
  });

  it("generic returns no extra files", () => {
    expect(getArchetypeFiles("generic")).toEqual({});
  });
});

describe("getSystemPrompt", () => {
  it("apps prompt mentions FreeAppStore", () => {
    const prompt = getSystemPrompt();
    expect(prompt).toContain("FreeAppStore");
    expect(prompt).not.toContain("FreeGameStore");
  });

  it("apps prompt teaches the SDK Shell as the standard path (#90)", () => {
    const prompt = getSystemPrompt();
    for (const term of ["<Shell>", '"@freeappstore/sdk/ui"', "NAV", "PageHeader", "useToast", "useDocumentTitle", "no paid tier"]) {
      expect(prompt).toContain(term);
    }
    expect(prompt).not.toContain("Shell.tsx");
    expect(prompt).not.toMatch(/sidebar \(17rem\)|Shell sidebar|prefers-color-scheme/);
  });

  it("apps prompt gives Shell's exact props, so the AI doesn't invent fas=/currentPath= (#965)", () => {
    const prompt = getSystemPrompt();
    expect(prompt).toContain("<Shell app={fas}");
    expect(prompt).toMatch(/never `fas`/);
    expect(prompt).toMatch(/no `currentPath` or `path` prop/);
  });

  it("the prompt forbids payments and ads, like fas check", () => {
    const prompt = getSystemPrompt();
    expect(prompt).toContain("NO payments and NO ads");
    expect(prompt).toMatch(/Stripe[\s\S]*AdSense/);
    expect(prompt).toContain("Do NOT add analytics, tracking, payments, ads, or any third-party scripts.");
  });

  it("apps prompt references list_deployed_apps", () => {
    expect(getSystemPrompt()).toContain("list_deployed_apps");
  });

  it("apps prompt has app-specific rules", () => {
    const prompt = getSystemPrompt();
    expect(prompt).toContain("localStorage");
    expect(prompt).toContain("Dark mode");
  });
});

describe("apps scaffold: the SDK Shell with real navigation from first render (#90)", () => {
  const files = getTemplateFiles(appsConfig);
  const app = files["web/src/App.tsx"]!;

  it("App.tsx wraps the app in Shell from @freeappstore/sdk/ui, not a local component", () => {
    expect(app).toMatch(/import \{[^}]*\bShell\b[^}]*\} from "@freeappstore\/sdk\/ui"/);
    expect(app).toMatch(/const fas = initApp\(\{ appId: "APPID" \}\)/);
    // Standalone apps are account-less: a settings icon and a Settings page (#896).
    expect(app).toMatch(/<Shell app=\{fas\} appName=\{"APPNAME_JS"\} nav=\{NAV\} onNavigate=\{navigate\} about=\{ABOUT\}>/);
    expect(app).not.toMatch(/from "\.\/components\/Shell"/);
  });

  it("declares real nav items, each with a screen App renders", () => {
    // Sample screens with icon + word nav buttons (#885).
    const hrefs = [...app.matchAll(/\{ label: "[^"]+", href: "([^"]+)", title: "[^"]+", icon: <Icon /g)].map((m) => m[1]);
    expect(hrefs).toEqual(["/", "/list", "/stats"]);
    expect(app).toContain('const SCREENS: Record<string, () => ReactNode> = { "/": Home, "/list": List, "/stats": Stats };');
    // About is never a screen or nav item; it goes to the bottom of Profile (#722).
    expect(app).not.toContain("/about");
    expect(app).toContain('const ABOUT = "APPNAME_JS is a free app on FreeAppStore.";');
    // Client-side routing follows back/forward.
    expect(app).toContain('addEventListener("popstate"');
    expect(app).toContain("history.pushState");
  });

  it("each starter screen opens with PageHeader (its single h1)", () => {
    expect(app.match(/<PageHeader /g)).toHaveLength(3);
    expect(app).not.toMatch(/<h1\b/);
  });

  it("depends on the current shared SDK package line, including lifecycle helpers", () => {
    const range = JSON.parse(files["web/package.json"]!).dependencies["@freeappstore/sdk"] as string;
    const [major, minor, patch] = range.replace(/^\^/, "").split(".").map(Number);
    expect(major).toBe(0);
    expect(minor).toBe(22);
    expect(patch).toBeGreaterThanOrEqual(0);
  });

  it("wires the shared PWA runtime, safe config, install icons and zoom", () => {
    expect(files["web/vite.config.ts"]).toContain("VitePWA(pwaOptions())");
    expect(files["web/src/main.tsx"]).toContain("import './fas-capabilities/pwa'");
    expect(files["web/src/pwa.ts"]).toContain("export { pwa } from './fas-capabilities/pwa'");
    expect(files["web/src/pwa.ts"]).not.toContain("startPwa");
    expect(
      Object.values(files)
        .join("\n")
        .match(/startPwa\(/g),
    ).toHaveLength(1);
    expect(files["web/src/index.css"]).toContain('@source "../node_modules/@freeappstore/sdk/dist";');
    expect(files["web/src/index.css"]).toContain('@source "../../node_modules/@freeappstore/sdk/dist";');
    expect(files["web/src/index.css"]).toContain("@theme inline");
    expect(files["web/src/index.css"]).toContain("--color-popover: var(--popover");
    expect(JSON.parse(files["web/public/manifest.json"]!).icons).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "image/png", purpose: "any", sizes: "192x192" }),
        expect.objectContaining({ type: "image/png", purpose: "maskable", sizes: "512x512" }),
      ]),
    );
    expect(files["web/public/icon.svg"]).toContain("viewBox");
    expect(files["web/index.html"]).not.toMatch(/user-scalable|maximum-scale/);
  });

  it("applies Fraunces to headings", () => {
    expect(files["web/src/index.css"]).toMatch(/--font-display: "Fraunces"/);
    expect(files["web/src/index.css"]).toMatch(/h1,\s*h2,\s*h3\s*\{\s*font-family: var\(--font-display\)/);
  });

  it("a freshly scaffolded app passes the agent's compliance check, for every archetype", async () => {
    for (const archetype of APP_ARCHETYPES) {
      const scaffold = substituteAppName(getTemplateFiles(appsConfig, archetype), "my-app", "My App");
      const output = await runComplianceCheck(new Map(Object.entries(scaffold)), appsConfig);
      expect(output, archetype).not.toContain("FAIL");
    }
  });
});

describe("connected preset (#368)", () => {
  it.each(APP_ARCHETYPES)("shares one app instance and gates only private data: %s", (archetype) => {
    const files = getTemplateFiles(appsConfig, archetype, "connected");
    const source = Object.values(files).join("\n");
    expect(source.match(/initApp\(/g)).toHaveLength(1);
    expect(files["web/src/App.tsx"]).toContain("<ConnectedDraft app={fas} />");
    expect(files["web/src/App.tsx"]).not.toContain("requireAuth");
    expect(files["web/src/components/ConnectedDraft.tsx"]).toContain("if (!draft.user)");
    expect(JSON.parse(files["web/package.json"]).dependencies["@freeappstore/sdk"]).toBe("^0.22.0");
    // Connected apps opt in to accounts (#896).
    expect(files["web/src/App.tsx"]).toContain("about={ABOUT} signIn>");
  });

  it("does not change the standalone template", () => {
    expect(getTemplateFiles(appsConfig, "generic", "standalone")).toEqual(getTemplateFiles(appsConfig, "generic"));
  });
});
