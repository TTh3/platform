import { Command } from 'commander';
import { refreshGuidance } from '../lib/guidance-refresh.js';
import { dim, green, red, yellow } from '../lib/style.js';
import { appDoctor } from '../one-shot/app-doctor.js';
import type { CheckResult } from '../one-shot/doctor.js';

const ICON: Record<CheckResult['status'], string> = {
  pass: '✓',
  warn: '!',
  fail: '✗',
};

const COLOR: Record<CheckResult['status'], (s: string) => string> = {
  pass: green,
  warn: yellow,
  fail: red,
};

export const doctorCommand = new Command('doctor')
  .description('Inspect app health; use --offline for account-free local development.')
  .option('--offline', 'Skip account configuration, authentication and API checks')
  .option('--json', 'Output a structured report')
  .option('--verify', 'Explicitly execute app-owned typecheck, test and selected build commands')
  .option('--artifact', 'Inspect declared built output and icon assets statically')
  .option(
    '--refresh-guidance',
    'Replace the starter guidance block in CLAUDE.md with the current text (keeps app-specific lines)',
  )
  .option('--dry-run', 'With --refresh-guidance: show the diff without writing')
  .action(
    async (options: {
      refreshGuidance?: boolean;
      dryRun?: boolean;
      offline?: boolean;
      json?: boolean;
      verify?: boolean;
      artifact?: boolean;
    }) => {
      if (options.refreshGuidance) {
        const r = await refreshGuidance(process.cwd(), options);
        const message = {
          'no-file': 'No CLAUDE.md here; nothing changed.',
          'no-block': 'No starter guidance block found in CLAUDE.md; nothing changed.',
          current: 'CLAUDE.md guidance is already current.',
          updated: options.dryRun
            ? 'Dry run: CLAUDE.md would change as follows.'
            : 'Updated the starter guidance block in CLAUDE.md.',
        }[r.status];
        process.stdout.write(`${message}\n`);
        if (r.status === 'updated') process.stdout.write(`${r.diff}\n`);
        return;
      }
      const report = await appDoctor(options);
      if (options.json) {
        process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
        if (
          report.checks.some((r) => r.status === 'fail') ||
          report.stages.some((s) => s.status === 'failed')
        )
          process.exitCode = 1;
        return;
      }
      process.stdout.write(
        `CLI ${report.cliVersion ?? 'unknown'}; SDK ${report.sdk.resolved ?? 'not installed'} (declared ${report.sdk.declared ?? 'none'})\n`,
      );
      process.stdout.write(
        `Source ${report.revision ?? 'not committed'}${report.dirty ? ' (working changes)' : ''}; lock ${report.lock.present ? 'present, freshness not checked' : 'missing'}\n`,
      );
      process.stdout.write(
        `Package manager ${report.packageManager ?? 'not configured'}; capabilities ${
          Object.entries(report.capabilities)
            .map(([id, version]) => `${id}@${version ?? 'unknown'}`)
            .join(', ') || 'none declared'
        }\n`,
      );
      if (report.target)
        process.stdout.write(
          `App ${report.target.appId}: ${report.target.applicationRoot} -> ${report.target.outputPath}\n`,
        );
      const results = report.checks;
      let failed = 0;
      for (const r of results) {
        const icon = COLOR[r.status](ICON[r.status]);
        process.stdout.write(`${icon}  ${r.name.padEnd(20)} ${dim(r.detail)}\n`);
        if (r.status === 'fail') failed++;
      }
      for (const stage of report.stages) {
        process.stdout.write(`${stage.status.padEnd(14)} ${stage.name}: ${stage.detail}\n`);
        if (stage.status === 'failed') failed++;
      }
      if (failed > 0) process.exitCode = 1;
    },
  );
