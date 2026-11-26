import type { DeviceModule, DeviceProfile } from "./types";

export class DeviceRegistry<Module extends DeviceModule> {
  readonly #modules: readonly Module[];

  constructor(modules: readonly Module[]) {
    const ids = new Set<string>();
    for (const module of modules) {
      if (ids.has(module.id)) throw new Error(`Duplicate device module id: ${module.id}`);
      ids.add(module.id);
    }
    this.#modules = modules;
  }

  resolve(profile: DeviceProfile): Module | null {
    return this.#modules.find((module) => module.matches(profile)) ?? null;
  }

  byId(moduleId: string): Module | null {
    return this.#modules.find((module) => module.id === moduleId) ?? null;
  }
}
