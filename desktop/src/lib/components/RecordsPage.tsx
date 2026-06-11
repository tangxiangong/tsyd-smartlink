import { eyebrow, pageShell } from "$lib/ui";
import type { MachineLog } from "$lib/types";
import LogsPage from "./LogsPage";

type Props = {
  logs: MachineLog[];
};

export default function RecordsPage({ logs }: Props) {
  return (
    <section className={pageShell} aria-labelledby="records-title">
      <div>
        <p className={eyebrow}>日志</p>
      </div>

      <LogsPage logs={logs} showHeading={false} />
    </section>
  );
}
