const DEFAULT_MAX_EVENTS_PER_ATTEMPT = 64;

type PendingAttempt<T> = {
  generation: number;
  events: T[];
};

export class ConnectionAttemptEvents<T> {
  private nextGeneration = 1;
  private readonly attempts = new Map<string, PendingAttempt<T>>();

  constructor(
    private readonly maxEventsPerAttempt = DEFAULT_MAX_EVENTS_PER_ATTEMPT,
  ) {}

  begin(sessionId: string) {
    const generation = this.nextGeneration;
    this.nextGeneration += 1;
    this.attempts.set(sessionId, { generation, events: [] });
    return generation;
  }

  capture(sessionId: string, event: T) {
    const attempt = this.attempts.get(sessionId);
    if (attempt === undefined) return false;

    attempt.events.push(event);
    if (attempt.events.length > this.maxEventsPerAttempt) {
      attempt.events.splice(0, attempt.events.length - this.maxEventsPerAttempt);
    }
    return true;
  }

  commit(sessionId: string, generation: number) {
    const attempt = this.attempts.get(sessionId);
    if (attempt?.generation !== generation) return [];

    this.attempts.delete(sessionId);
    return attempt.events;
  }

  cancel(sessionId: string, generation: number) {
    const attempt = this.attempts.get(sessionId);
    if (attempt?.generation === generation) {
      this.attempts.delete(sessionId);
    }
  }

  remove(sessionId: string) {
    this.attempts.delete(sessionId);
  }
}

export function restoreKnownSessionAfterFailedAttempt(
  knownSessionIds: Set<string>,
  sessionId: string,
  wasKnown: boolean,
) {
  if (wasKnown) {
    knownSessionIds.add(sessionId);
  } else {
    knownSessionIds.delete(sessionId);
  }
}
