/** Capture non-bubbling scroll events, including nested tables and dialogs. */
export function installAutoHideScrollbars(root: Document = document) {
  const timers = new Map<Element, ReturnType<typeof setTimeout>>();
  const onScroll = (event: Event) => {
    const target = event.target === root ? root.documentElement : event.target;
    if (!(target instanceof Element)) return;
    clearTimeout(timers.get(target));
    target.classList.add("scrollbar-active");
    timers.set(target, setTimeout(() => {
      target.classList.remove("scrollbar-active");
      timers.delete(target);
    }, 700));
  };
  root.addEventListener("scroll", onScroll, { capture: true, passive: true });
  return () => {
    root.removeEventListener("scroll", onScroll, true);
    for (const [target, timer] of timers) {
      clearTimeout(timer);
      target.classList.remove("scrollbar-active");
    }
    timers.clear();
  };
}
