// biome-ignore lint/suspicious/noControlCharactersInRegex: remove ANSI terminal escape sequences from log evidence.
const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g;

/** Model-facing evidence only. Public events/history use their own strict projection. */
export function boundedToolOutput(raw: string, limit = 6000): string {
  const text = raw
    .replace(ANSI, "")
    .replace(/\bBearer\s+[^\s"'<>]+/gi, "Bearer [REDACTED]")
    .replace(/\b(?:gh[pousr]_[a-z0-9_]+|github_pat_[a-z0-9_]+|sk-[a-z0-9_-]{12,})/gi, "[REDACTED]")
    .replace(/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, "[REDACTED]")
    .replace(/\b(?:api[_-]?key|access[_-]?token|password|secret|aws_secret_access_key)\s*[=:]\s*["']?[^\s"'<>]+/gi, "[Credential redacted]")
    .replace(/https?:\/\/[^\s"'<>?]+\?[^\s"'<>]+/gi, "[URL query redacted]");
  if (text.length <= limit) return text;
  const lines = text.split("\n");
  const selected = new Set<number>();
  for (const [index, line] of lines.entries()) {
    if (!/\berror\b|\bfailed\b|\bFAIL\b|Missing ["']|Could not resolve|Cannot find module|\bERR_[A-Z_]+/i.test(line)) continue;
    for (let at = Math.max(0, index - 1); at <= Math.min(lines.length - 1, index + 1); at++) selected.add(at);
    if (selected.size >= 30) break;
  }
  const heading = text.slice(0, Math.min(350, limit / 4));
  const details = [...selected]
    .sort((a, b) => a - b)
    .map((index) => lines[index]!.slice(0, 1200))
    .join("\n");
  const marker = "\n[Output shortened; selected failure details follow.]\n";
  const tail = "\n[End of retained output]\n";
  const available = limit - heading.length - marker.length - tail.length;
  return heading + marker + (details || text.slice(-available)).slice(0, available) + tail;
}
