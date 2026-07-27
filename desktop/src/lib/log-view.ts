export const DEFAULT_VISIBLE_LOG_LIMIT = 50;

export function takeRecentLogs<T>(logs: T[], limit = DEFAULT_VISIBLE_LOG_LIMIT): T[] {
  return logs.slice(0, Math.max(0, limit));
}
