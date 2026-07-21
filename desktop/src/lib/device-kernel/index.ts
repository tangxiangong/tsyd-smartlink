import { cprDeviceModule } from "$lib/device-modules/cpr";
import { DeviceRegistry } from "./registry";

export const deviceRegistry = new DeviceRegistry([cprDeviceModule]);
export * from "./types";
export * from "./session";
