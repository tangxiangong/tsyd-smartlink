import { useI18n } from "$lib/i18n-react";
import { buttonBase } from "$lib/ui";
import AppIcon from "./AppIcon";

type Props = {
  loading: boolean;
  disabled?: boolean;
  onClick: () => void;
};

/** Shared Liquid Glass refresh control for both log storage and log records. */
export default function LogRefreshButton({ loading, disabled = false, onClick }: Props) {
  const { t } = useI18n();

  return (
    <button
      className={`${buttonBase} btn-ghost shrink-0`}
      type="button"
      aria-busy={loading}
      disabled={disabled || loading}
      onClick={onClick}
    >
      {loading
        ? <span className="loading loading-spinner loading-sm" />
        : <AppIcon name="refresh" className="size-4" />}
      <span>{loading ? t("logs.refreshingAction") : t("logs.storageRefresh")}</span>
    </button>
  );
}
