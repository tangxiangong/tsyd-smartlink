import { invoke } from "@tauri-apps/api/core";

async function greet(name: string): Promise<string> {
    return await invoke("greet", { name });
}