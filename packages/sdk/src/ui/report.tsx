import { useState } from 'react';
import { useAuth } from '../hooks.js';
import type { FreeAppStore } from '../index.js';
import { REPORT_NOTE_MAX, type ReportReason } from '../reports.js';
import { Modal } from './components.js';
import { SignInPrompt } from './profile.js';

const REASONS: { value: ReportReason; label: string }[] = [
  { value: 'wrong', label: 'Wrong or inaccurate' },
  { value: 'poor_quality', label: 'Poor quality' },
  { value: 'offensive', label: 'Offensive or inappropriate' },
  { value: 'other', label: 'Something else' },
];

const BUTTON =
  'min-h-11 px-4 rounded-sm border border-line bg-transparent text-ink font-[inherit] cursor-pointer';

export interface ReportButtonProps {
  app: FreeAppStore;
  /** The app's own stable id for the item being shown. */
  contentId: string;
  /** What kind of item it is (`recording`, `post`, ...). */
  contentType?: string;
  /** Button text. Default: "Report". */
  label?: string;
  /** Client-side navigation, as on Shell, for the sign-in link. */
  onNavigate?: (href: string) => void;
  className?: string;
}

/**
 * One-line "Report" control for content an app shows (#894). Opens a small
 * dialog to pick a reason and add a note; the app owner reviews reports in the
 * Creator Console. Signed-out users see the button, and the dialog asks them to
 * sign in first: reports are never anonymous.
 */
export function ReportButton({
  app,
  contentId,
  contentType,
  label = 'Report',
  onNavigate,
  className,
}: ReportButtonProps) {
  const { user } = useAuth(app);
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<ReportReason>('wrong');
  const [note, setNote] = useState('');
  const [state, setState] = useState<'idle' | 'sending' | 'sent'>('idle');
  const [error, setError] = useState('');

  const close = () => {
    setOpen(false);
    setState('idle');
    setNote('');
    setError('');
  };

  const submit = async () => {
    setState('sending');
    setError('');
    try {
      await app.reports.submit({
        contentId,
        ...(contentType ? { contentType } : {}),
        reason,
        ...(note.trim() ? { note: note.trim() } : {}),
      });
      setState('sent');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not send the report.');
      setState('idle');
    }
  };

  return (
    <>
      <button
        type="button"
        className={
          className ??
          'bg-transparent border-0 p-0 text-muted underline cursor-pointer font-[inherit]'
        }
        onClick={() => setOpen(true)}
      >
        {label}
      </button>
      <Modal open={open} onClose={close} title="Report this" maxWidth={420}>
        {!user ? (
          <SignInPrompt app={app} action="report this" {...(onNavigate ? { onNavigate } : {})} />
        ) : state === 'sent' ? (
          <div className="grid gap-4">
            <p role="status" className="m-0 text-ink">
              Thanks. The app's owner will review your report.
            </p>
            <button type="button" className={BUTTON} onClick={close}>
              Close
            </button>
          </div>
        ) : (
          <form
            className="grid gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
          >
            <fieldset className="grid gap-1 border-0 p-0 m-0">
              <legend className="mb-1 text-ink font-bold">What is wrong?</legend>
              {REASONS.map((r) => (
                <label key={r.value} className="flex items-center gap-2 min-h-11 text-ink">
                  <input
                    type="radio"
                    name="fas-report-reason"
                    value={r.value}
                    checked={reason === r.value}
                    onChange={() => setReason(r.value)}
                    className="accent-accent"
                  />
                  {r.label}
                </label>
              ))}
            </fieldset>
            <label className="grid gap-1 text-ink">
              Details (optional)
              <textarea
                value={note}
                maxLength={REPORT_NOTE_MAX}
                rows={3}
                onChange={(e) => setNote(e.target.value)}
                className="w-full p-2 rounded-sm border border-line bg-transparent text-ink font-[inherit]"
              />
            </label>
            {error && (
              <p role="alert" className="m-0 text-danger">
                {error}
              </p>
            )}
            <div className="flex gap-2 justify-end">
              <button type="button" className={BUTTON} onClick={close}>
                Cancel
              </button>
              <button
                type="submit"
                disabled={state === 'sending'}
                className="min-h-11 px-4 rounded-sm border-0 bg-accent text-white font-bold font-[inherit] cursor-pointer disabled:opacity-60"
              >
                {state === 'sending' ? 'Sending...' : 'Send report'}
              </button>
            </div>
          </form>
        )}
      </Modal>
    </>
  );
}
