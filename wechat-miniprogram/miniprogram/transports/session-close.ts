import type { SessionCloseReason } from "../protocol/cpr-protocol";

export interface PendingTransportClose {
  message: string;
  reason: SessionCloseReason;
  expiresAt: number;
}

export function beginTransportClose(
  message: string,
  reason: SessionCloseReason,
  now = Date.now(),
): PendingTransportClose {
  return { message, reason, expiresAt: now + 2_000 };
}

export function activeTransportClose(
  pending: PendingTransportClose | null,
  now = Date.now(),
): PendingTransportClose | null {
  return pending !== null && pending.expiresAt >= now ? pending : null;
}
