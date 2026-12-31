/** Keep diagnostic context without paths, URLs or authorization values. */
export function sanitizeLogText(text: string): string {
  return text.slice(0, 8192)
    .replace(/(?:authorization|cookie|set-cookie)\s*["\x27]?\s*[:=][^\r\n]*/gi, "[redacted]")
    .replace(/(?:token|secret|password|api[_-]?key)["\x27]?\s*[:=]\s*(?:"(?:\\.|[^"\\])*"|'[^']*'|[^\r\n,;]+)/gi, "[redacted]")
    .replace(/\b(?:https?|wss?|file):\/\/[^\s"']+/gi, '[url]')
    .replace(/\bBearer\s+[^\s"']+/gi, 'Bearer [redacted]')
    .replace(/\b(?:x-arc-local-token|api[_-]?key|token|password|secret)\s*[:=]\s*[^\s"']+/gi, '[redacted]')
    .replace(/(?:[a-z]:[\\/]|\\\\|\/(?:Users|home|var|tmp|mnt|Volumes)\/)[^\r\n"']*/gi, '[path]');
}

/** Never print entire error objects (request headers, response bodies, stack traces). */
export function safeErrorSummary(error: unknown): string {
  if (error instanceof Error) return sanitizeLogText(error.message);
  return typeof error === 'string' ? sanitizeLogText(error) : '[error]';
}
