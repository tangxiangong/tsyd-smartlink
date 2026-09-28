import { useEffect, useRef, type ReactNode, type RefObject } from "react";

type Props = {
  label: string;
  onDismiss: () => void;
  dismissDisabled?: boolean;
  returnFocus?: RefObject<HTMLElement | null>;
  className?: string;
  children: ReactNode;
};

// showModal supplies focus containment, inert background content and focus
// restoration. A CSS-only open state does not provide these desktop behaviors.
export default function DesktopDialog({ label, onDismiss, dismissDisabled = false, returnFocus, className = "", children }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLElement | null>(typeof document !== "undefined" && document.activeElement instanceof HTMLElement
    ? document.activeElement : null);
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => {
      dialog?.close();
      // Wait for removal of the dialog and any device row that opened it.
      queueMicrotask(() => {
        if (dialog?.open) return;
        const target = returnFocus?.current ?? trigger.current;
        if (target?.isConnected && target !== document.body && !target.closest('[hidden], .hidden') && !target.matches(':disabled')) {
          target.focus();
        } else {
          const parentDialog = Array.from(document.querySelectorAll<HTMLDialogElement>('dialog[open]')).at(-1);
          (parentDialog?.querySelector<HTMLElement>('button:not(:disabled), input:not(:disabled), [tabindex="0"]')
            ?? document.getElementById("main-content"))?.focus();
        }
      });
    };
  }, [returnFocus]);

  return (
    <dialog ref={ref} className={`modal ${className}`} aria-label={label} onKeyDown={(event) => {
      if (event.key !== "Tab" || (event.target as HTMLElement).closest("dialog") !== event.currentTarget) return;
      const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(
        'button, a[href], input, select, textarea, summary, [tabindex]',
      )).filter((element) => element.tabIndex >= 0 && !element.matches(':disabled')
        && !element.closest('[hidden], [inert]') && element.getClientRects().length > 0
        && getComputedStyle(element).visibility !== "hidden");
      const first = controls[0];
      const last = controls.at(-1);
      if (!first || (event.shiftKey ? document.activeElement === first : document.activeElement === last)
        || document.activeElement === event.currentTarget) {
        event.preventDefault();
        (event.shiftKey ? last : first)?.focus();
      }
    }} onCancel={(event) => {
      // React events bubble through portals, including the nested pairing dialog.
      if (event.target !== event.currentTarget) return;
      event.preventDefault();
      event.stopPropagation();
      if (!dismissDisabled) onDismiss();
    }}>
      {children}
    </dialog>
  );
}
