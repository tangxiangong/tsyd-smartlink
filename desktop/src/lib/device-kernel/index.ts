import { injectionPumpDeviceModule } from "$lib/device-modules/injection-pump";
import { cprDeviceModule } from "$lib/device-modules/cpr";
import { infusionPumpDeviceModule } from "$lib/device-modules/infusion-pump";
import { DeviceRegistry } from "./registry";

export const deviceRegistry = new DeviceRegistry([cprDeviceModule, infusionPumpDeviceModule, injectionPumpDeviceModule]);
export * from "./types";
export * from "./session";
