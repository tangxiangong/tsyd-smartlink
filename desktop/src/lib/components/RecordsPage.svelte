<script lang="ts">
    import { eyebrow, pageShell, pageTitle } from "$lib/ui";
    import type { MachineLog } from "$lib/types";
    import LogsPage from "./LogsPage.svelte";

    type Props = {
        logs: MachineLog[];
    };

    let { logs }: Props = $props();
</script>

<section class={pageShell} aria-labelledby="records-title">
    <div>
        <p class={eyebrow}>日志</p>
    </div>

    <LogsPage {logs} showHeading={false} />
</section>
