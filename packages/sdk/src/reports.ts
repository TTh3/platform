import { authedFetch, type SessionAuth } from './authed-fetch.js';

/** Longest note the platform accepts. */
export const REPORT_NOTE_MAX = 500;

/** Why an item is reported. */
export type ReportReason = 'wrong' | 'poor_quality' | 'offensive' | 'other';

export interface ReportInput {
  /** The app's own stable id for the item, e.g. an asset key like `the-enchiridion/4`. */
  contentId: string;
  /** What kind of item it is (`recording`, `post`, ...); shown to the app owner. */
  contentType?: string;
  reason: ReportReason;
  /** Optional free text, at most {@link REPORT_NOTE_MAX} characters. */
  note?: string;
}

export interface ReportResult {
  /** True when this user already has an open report on the item; nothing new was filed. */
  duplicate: boolean;
}

/**
 * Report content an app shows (#894). Needs a signed-in user: reporting is
 * never anonymous. The app's owner reviews reports in the Creator Console
 * (app -> Reports) and sees the reporter's GitHub login, never an email.
 * Platform limits: one open report per user and item, 20 new reports per user
 * and app per hour.
 */
export class Reports {
  constructor(
    private readonly appId: string,
    private readonly apiBase: string,
    private readonly auth: SessionAuth,
  ) {}

  async submit(report: ReportInput): Promise<ReportResult> {
    const res = await authedFetch(
      this.auth,
      `${this.apiBase}/v1/apps/${encodeURIComponent(this.appId)}/reports`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(report),
      },
    );
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(`reports.submit failed: ${data.error ?? res.statusText}`);
    }
    return res.json() as Promise<ReportResult>;
  }
}
