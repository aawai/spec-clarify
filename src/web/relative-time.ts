function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/**
 * Formats an ISO timestamp as a compact human-readable relative label in Simplified Chinese.
 * Falls back to the raw input if invalid or to `fallbackAbsolute` for future timestamps.
 */
export function formatRelativeTime(
  iso: string,
  now: Date = new Date(),
  fallbackAbsolute?: string,
): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const diffMs = now.getTime() - date.getTime();
  if (diffMs < 0) {
    return (
      fallbackAbsolute ??
      `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`
    );
  }
  if (diffMs < 60_000) return "刚刚";
  if (diffMs < 3_600_000) return `${Math.floor(diffMs / 60_000)} 分钟前`;

  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (sameDay) return `${Math.floor(diffMs / 3_600_000)} 小时前`;

  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const isYesterday =
    date.getFullYear() === yesterday.getFullYear() &&
    date.getMonth() === yesterday.getMonth() &&
    date.getDate() === yesterday.getDate();
  if (isYesterday) {
    return `昨天 ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  }

  if (date.getFullYear() === now.getFullYear()) {
    return `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
  }
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}
