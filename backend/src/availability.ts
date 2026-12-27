// Only daily read/write quotas have a predictable reset. Storage, overload
// and per-query limits must not promise recovery at midnight.
export function dailyReset(error: unknown, now = Date.now()): number | undefined {
  const seen = new Set<Error>();
  for (let cause = error; cause instanceof Error && !seen.has(cause); cause = cause.cause) {
    seen.add(cause);
    const message = cause.message;
    if (/\b(daily|per day|today|for the day)\b/i.test(message) &&
        /\b(limit|limits|quota|allowance|maximum)\b/i.test(message) &&
        /\b(reads?|writes?|written|rows?|queries|D1)\b/i.test(message) &&
        !/storage/i.test(message)) {
      const tomorrow = new Date(now);
      return tomorrow.setUTCHours(24, 0, 0, 0);
    }
  }
}
