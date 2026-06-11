import type { CSSProperties } from "react";

type Props = {
  icon: string;
  label: string;
  size?: number;
  boxSize?: number;
};

export default function IconLabel({ icon, label, size = 16, boxSize }: Props) {
  const resolvedBoxSize = boxSize ?? Math.max(size, 18);
  return (
    <span className="inline-flex items-center gap-[0.45rem] whitespace-nowrap leading-tight">
      <span
        aria-hidden="true"
        className="inline-block shrink-0 bg-current [height:var(--icon-box-size)] [mask-image:var(--icon-url)] [mask-position:center] [mask-repeat:no-repeat] [mask-size:var(--icon-size)_var(--icon-size)] [width:var(--icon-box-size)] [-webkit-mask-image:var(--icon-url)] [-webkit-mask-position:center] [-webkit-mask-repeat:no-repeat] [-webkit-mask-size:var(--icon-size)_var(--icon-size)]"
        style={
          {
            "--icon-url": `url('/icons/${icon}.svg')`,
            "--icon-size": `${size}px`,
            "--icon-box-size": `${resolvedBoxSize}px`,
          } as CSSProperties
        }
      />
      <span>{label}</span>
    </span>
  );
}
