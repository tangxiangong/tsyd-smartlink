import { Button } from "../app-button/app-button";
import { IconLabel } from "../icon-label/icon-label";
import "./log-refresh-button.css";

type Props = {
  loading: boolean;
  disabled?: boolean;
  onClick: () => void;
};

/** Shared Liquid Glass refresh control for both log storage and log records. */
export function LogRefreshButton({ loading, disabled = false, onClick }: Props) {
  return (
    <Button
      className="log-refresh-button"
      size="mini"
      aria-label={loading ? "正在刷新" : "刷新"}
      disabled={disabled || loading}
      onClick={onClick}
    >
      <IconLabel
        icon="refresh"
        label={loading ? "刷新中" : "刷新"}
        tone="primary"
        className="log-refresh-visual"
        iconClassName={loading ? "log-refresh-icon is-spinning" : "log-refresh-icon"}
        labelClassName="log-refresh-label"
      />
    </Button>
  );
}
