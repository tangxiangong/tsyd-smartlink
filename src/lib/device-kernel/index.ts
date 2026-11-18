import { cprModule } from "../device-modules/cpr-state";
import { infusionPumpModule } from "../device-modules/infusion-pump-state";
import { injectionPumpModule } from "../device-modules/injection-pump-state";
import { DeviceRegistry } from "./registry";

export const deviceRegistry = new DeviceRegistry([cprModule, infusionPumpModule, injectionPumpModule]);
export * from "./types";
export * from "./session";
