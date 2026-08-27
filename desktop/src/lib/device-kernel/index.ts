import { cprDeviceModule } from "$lib/device-modules/cpr";
import { infusionPumpDeviceModule } from "$lib/device-modules/infusion-pump";
import { DeviceRegistry } from "./registry";

export const deviceRegistry = new DeviceRegistry([cprDeviceModule, infusionPumpDeviceModule]);
export * from "./types";
export * from "./session";
