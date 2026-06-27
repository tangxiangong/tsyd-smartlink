import type { CSSProperties } from "react";
import { useI18n } from "$lib/i18n-react";
import type { I18nKey } from "$lib/i18n";
import type { PageKey } from "$lib/types";

type Props = {
  active: PageKey;
  onNavigate: (page: PageKey) => void;
};

const items: Array<{ key: PageKey; labelKey: I18nKey; icon: string }> = [
  { key: "connect", labelKey: "nav.connectShort", icon: "link" },
  { key: "realtime", labelKey: "nav.realtimeShort", icon: "activity" },
  { key: "records", labelKey: "nav.records", icon: "clipboard-list" },
  { key: "preferences", labelKey: "nav.preferences", icon: "settings" },
];

export default function BottomNav({ active, onNavigate }: Props) {
  const { t } = useI18n();

  return (
    // Mobile / tablet primary navigation. Hidden on desktop (sidebar takes over).
    <nav className="dock dock-md z-30 border-t border-base-300 bg-base-100 lg:hidden" aria-label={t("nav.main")}>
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
          <span className="dock-label font-semibold">{t(item.labelKey)}</span>
        </button>
      ))}
    </nav>
  );
}
