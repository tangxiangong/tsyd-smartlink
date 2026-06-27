import { useI18n } from "$lib/i18n-react";
import { eyebrow, pageShell } from "$lib/ui";
import type { MachineLog } from "$lib/types";
import LogsPage from "./LogsPage";

type Props = {
  logs: MachineLog[];
};

export default function RecordsPage({ logs }: Props) {
  const { t } = useI18n();

  return (
    <section className={pageShell} aria-labelledby="records-title">
      <div>
        <p className={eyebrow}>{t("logs.title")}</p>
      </div>

      <LogsPage logs={logs} showHeading={false} />
    </section>
  );
}
