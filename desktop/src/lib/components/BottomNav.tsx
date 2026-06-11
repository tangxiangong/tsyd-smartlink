import type { CSSProperties } from "react";
import type { PageKey } from "$lib/types";

type Props = {
  active: PageKey;
  onNavigate: (page: PageKey) => void;
};

const items: Array<{ key: PageKey; label: string; icon: string }> = [
  { key: "connect", label: "连接", icon: "link" },
  { key: "realtime", label: "监护", icon: "activity" },
  { key: "records", label: "日志", icon: "clipboard-list" },
  { key: "preferences", label: "设置", icon: "settings" },
];

export default function BottomNav({ active, onNavigate }: Props) {
  return (
    // Mobile / tablet primary navigation. Hidden on desktop (sidebar takes over).
    <nav className="dock dock-md z-30 border-t border-base-300 bg-base-100 lg:hidden" aria-label="主导航">
      {items.map((item) => (
        <button
          key={item.key}
          className={active === item.key ? "dock-active" : ""}
          type="button"
          aria-current={active === item.key ? "page" : undefined}
          onClick={() => onNavigate(item.key)}
        >
          <span
            aria-hidden="true"
            className="inline-block size-6 bg-current [mask-image:var(--icon-url)] [mask-position:center] [mask-repeat:no-repeat] [mask-size:contain] [-webkit-mask-image:var(--icon-url)] [-webkit-mask-position:center] [-webkit-mask-repeat:no-repeat] [-webkit-mask-size:contain]"
            style={{ "--icon-url": `url('/icons/${item.icon}.svg')` } as CSSProperties}
          />
          <span className="dock-label font-semibold">{item.label}</span>
        </button>
      ))}
    </nav>
  );
}
