export interface PendingSessionClose {
  message: string;
  expiresAt: number;
}

export function beginSessionClose(
  message: string,
  now = Date.now(),
): PendingSessionClose {
  return { message, expiresAt: now + 2_000 };
}

export function resolveSessionDisconnectMessage(
  pending: PendingSessionClose | undefined,
  fallback: string,
  now = Date.now(),
): string {
  return pending && pending.expiresAt >= now ? pending.message : fallback;
}
