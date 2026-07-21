import type { DeviceModule, DeviceProfile } from "./types";

export class DeviceRegistry {
  readonly #modules: readonly DeviceModule[];

  constructor(modules: readonly DeviceModule[]) {
    const ids = new Set<string>();
    for (const module of modules) {
      if (ids.has(module.id)) throw new Error(`Duplicate device module id: ${module.id}`);
      ids.add(module.id);
    }
    this.#modules = modules;
  }

  resolve(profile: DeviceProfile): DeviceModule | null {
    return this.#modules.find((module) => module.matches(profile)) ?? null;
  }

  byId(moduleId: string): DeviceModule | null {
    return this.#modules.find((module) => module.id === moduleId) ?? null;
  }
}
