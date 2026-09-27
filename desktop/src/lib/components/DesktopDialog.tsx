import { useEffect, useRef, type ReactNode, type RefObject } from "react";

type Props = {
  label: string;
  onDismiss: () => void;
  dismissDisabled?: boolean;
  returnFocus: RefObject<HTMLButtonElement | null>;
  children: ReactNode;
};

// showModal supplies focus containment, inert background content and focus
// restoration. A CSS-only open state does not provide these desktop behaviors.
export default function DesktopDialog({ label, onDismiss, dismissDisabled = false, returnFocus, children }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => {
      dialog?.close();
      returnFocus.current?.focus();
    };
  }, [returnFocus]);

  return (
    <dialog ref={ref} className="modal" aria-label={label} onCancel={(event) => {
      event.preventDefault();
      if (!dismissDisabled) onDismiss();
    }}>
      {children}
    </dialog>
  );
}
