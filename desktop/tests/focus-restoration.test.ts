import { expect, test } from "bun:test";
import { restoreControlFocus } from "../src/lib/focus-restoration";

test("restoration handles missing triggers and keeps focus within the current dialog", () => {
  const saved = Object.getOwnPropertyDescriptors(globalThis);
  let active: unknown = null;
  class Control {
    isConnected = true;
    tabIndex = 0;
    disabled = false;
    hidden = false;
    visible = true;
    acceptsFocus = true;
    matches() { return this.disabled; }
    closest() { return this.hidden; }
    getClientRects() { return this.visible ? [{}] : []; }
    focus() { if (this.acceptsFocus) active = this; }
  }
  const preferred = new Control();
  const hidden = new Control(); hidden.hidden = true;
  const disabled = new Control(); disabled.disabled = true;
  const invisible = new Control(); invisible.visible = false;
  const rejected = new Control(); rejected.acceptsFocus = false;
  const fallback = new Control();
  const main = new Control(); main.tabIndex = -1;
  const controls = [hidden, disabled, invisible, rejected, fallback];
  let modal: { contains: (control: unknown) => boolean; querySelectorAll: () => Control[] } | null = null;
  Object.defineProperties(globalThis, {
    HTMLElement: { configurable: true, value: Control },
    getComputedStyle: { configurable: true, value: () => ({ visibility: "visible" }) },
    document: { configurable: true, value: {
      get activeElement() { return active; },
      querySelectorAll: () => modal ? [modal] : [],
      getElementById: () => ({ querySelectorAll: () => controls }),
    } },
  });
  const restore = (control: Control | null) => restoreControlFocus(control as unknown as HTMLElement | null);
  try {
    restore(preferred);
    expect(active).toBe(preferred);
    preferred.isConnected = false;
    restore(preferred);
    expect(active).toBe(fallback);
    active = main;
    restore(null);
    expect(active).toBe(fallback);
    const modalControl = new Control();
    modal = { contains: control => control === modalControl, querySelectorAll: () => [modalControl] };
    restore(fallback);
    expect(active).toBe(modalControl);
  } finally {
    for (const key of ["HTMLElement", "getComputedStyle", "document"]) {
      if (saved[key]) Object.defineProperty(globalThis, key, saved[key]);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
