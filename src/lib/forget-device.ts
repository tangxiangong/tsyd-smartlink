import type { ConnectionKind } from "./types";

type TrustedDeviceSession = {
  profile: {
    transport: ConnectionKind;
    address: string;
    trustedDeviceId: string | null;
  };
};

export type ForgetTrustedDeviceDeps = {
  disconnectWifiDevice: (endpoint: string) => Promise<void>;
  forgetBleDevice: (trustedDeviceId: string) => Promise<void>;
};

export async function forgetTrustedDeviceConnections(
  trustedDeviceId: string,
  sessions: readonly TrustedDeviceSession[],
  deps: ForgetTrustedDeviceDeps,
): Promise<void> {
  const errors: string[] = [];

  for (const session of sessions) {
    if (
      session.profile.transport !== "wifi" ||
      session.profile.trustedDeviceId !== trustedDeviceId
    ) {
      continue;
    }
    try {
      await deps.disconnectWifiDevice(session.profile.address);
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
    }
  }

  try {
    await deps.forgetBleDevice(trustedDeviceId);
  } catch (error) {
    errors.push(error instanceof Error ? error.message : String(error));
  }

  if (errors.length > 0) {
    throw new Error(errors.join("；"));
  }
}
