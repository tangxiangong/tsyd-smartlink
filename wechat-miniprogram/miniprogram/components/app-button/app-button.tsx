import { Button as NativeButton, type ButtonProps } from "@tarojs/components";
import type { PropsWithChildren } from "react";

type Props = PropsWithChildren<ButtonProps> & { "aria-disabled"?: boolean | "true" | "false" };

/** Skyline uses explicit state classes and native hover-class instead of CSS attribute/active selectors. */
export function Button({ className = "", disabled, hoverClass, ...props }: Props) {
  const ariaDisabled = props["aria-disabled"] === true || props["aria-disabled"] === "true";
  return (
    <NativeButton
      {...props}
      disabled={disabled}
      className={`${className}${disabled ? " is-disabled" : ""}${ariaDisabled ? " is-aria-disabled" : ""}`}
      hoverClass={disabled || ariaDisabled ? "none" : hoverClass ?? "button-hover is-pressed"}
    />
  );
}
