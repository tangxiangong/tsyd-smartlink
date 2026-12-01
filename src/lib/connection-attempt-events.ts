const DEFAULT_MAX_EVENTS_PER_ATTEMPT = 64;

type PendingAttempt<T> = {
  generation: number;
  events: T[];
  /** Physical connections that closed while this attempt was pending. */
  closed: Set<string>;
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
    this.attempts.set(sessionId, { generation, events: [], closed: new Set() });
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

  /**
   * Remember a transport closure until the handshake returns its connection identity.
   * @param sessionId Transport address of the pending attempt.
   * @param connectionId Native identity of the connection that closed.
   * @returns Nothing.
   */
  noteDisconnected(sessionId: string, connectionId: string) {
    this.attempts.get(sessionId)?.closed.add(connectionId);
  }

  /**
   * Consume buffered events only for a current, live connection.
   * @param sessionId Transport address being registered.
   * @param generation Generation returned by begin.
   * @param connectionId Native connection identity, also used as the serial session ID.
   * @returns Buffered events, or null when registration must be abandoned.
   */
  commit(sessionId: string, generation: number, connectionId: string) {
    const attempt = this.attempts.get(sessionId);
    if (attempt?.generation !== generation) return null;

    this.attempts.delete(sessionId);
    return attempt.closed.has(connectionId) ? null : attempt.events;
  }

  cancel(sessionId: string, generation: number) {
    const attempt = this.attempts.get(sessionId);
    if (attempt?.generation === generation) {
      this.attempts.delete(sessionId);
    }
  }
}
