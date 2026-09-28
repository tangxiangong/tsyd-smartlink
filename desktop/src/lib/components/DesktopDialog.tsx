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
  const trigger = useRef(document.activeElement instanceof HTMLElement ? document.activeElement : null);
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => {
      dialog?.close();
      (returnFocus?.current ?? trigger.current)?.focus();
    };
  }, [returnFocus]);

  return (
    <dialog ref={ref} className={`modal ${className}`} aria-label={label} onCancel={(event) => {
      event.preventDefault();
      if (!dismissDisabled) onDismiss();
    }}>
      {children}
    </dialog>
  );
}
