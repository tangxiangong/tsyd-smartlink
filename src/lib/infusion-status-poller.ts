import type { DeviceProfile } from "./device-kernel/types";
import { INFUSION_PROFILE_ID } from "./infusion-protocol";

const STATUS_INTERVAL_MS = 5_000;

type PollSession = {
  profile: DeviceProfile;
  nextPollAt: number;
  inFlight: boolean;
};

// Infusion stream pages do not contain battery or charging state.
export class InfusionStatusPoller {
  private readonly sessions = new Map<string, PollSession>();

  constructor(
    private readonly readStatus: (profile: DeviceProfile) => Promise<unknown>,
    private readonly onError: (error: unknown, profile: DeviceProfile) => void,
  ) {}

  register(profile: DeviceProfile, now: number) {
    if (profile.transport === "serial") return;
    if (profile.profileId !== INFUSION_PROFILE_ID && profile.profileId !== 3) return;
    this.sessions.set(profile.sessionId, {
      profile,
      nextPollAt: now + STATUS_INTERVAL_MS,
      inFlight: false,
    });
  }

  remove(sessionId: string) {
    this.sessions.delete(sessionId);
  }

  poll(now: number) {
    for (const session of this.sessions.values()) {
      if (session.inFlight || now < session.nextPollAt) continue;
      session.inFlight = true;
      session.nextPollAt = now + STATUS_INTERVAL_MS;
      void this.request(session);
    }
  }

  private async request(session: PollSession) {
    try {
      // The backend delivers the response through the existing device-frame listener.
      await this.readStatus(session.profile);
    } catch (error) {
      if (this.sessions.get(session.profile.sessionId) === session) {
        this.onError(error, session.profile);
      }
    } finally {
      session.inFlight = false;
    }
  }
}
