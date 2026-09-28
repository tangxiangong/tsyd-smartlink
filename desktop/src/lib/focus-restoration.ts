// Restore focus to a usable control, never to the entire content container.
export function restoreControlFocus(preferred: HTMLElement | null): void {
  const dialog = Array.from(document.querySelectorAll<HTMLDialogElement>("dialog[open]")).at(-1);
  const scope = dialog ?? document.getElementById("main-content");
  const usable = (element: HTMLElement): boolean =>
    element.isConnected && element.tabIndex >= 0 && !element.matches(":disabled")
    && !element.closest('[hidden], .hidden, [inert]')
    && (!dialog || dialog.contains(element))
    && element.getClientRects().length > 0
    && getComputedStyle(element).visibility === "visible";
  const candidates = [preferred, document.activeElement,
    ...Array.from(scope?.querySelectorAll<HTMLElement>('button, a[href], input, select, textarea, summary, [tabindex]') ?? [])];
  for (const candidate of candidates) {
    if (!(candidate instanceof HTMLElement) || !usable(candidate)) continue;
    candidate.focus({ preventScroll: true });
    if (document.activeElement === candidate) return;
  }
}
