<script lang="ts">
  import { openUrl } from "@tauri-apps/plugin-opener";

  async function openWebsite() {
    await openUrl("https://www.tsydmed.com");
  }
</script>

<main class="container">
  <div>
    <button class="btn btn-lg" onclick={openWebsite}>
      <img src="./logo.png" alt="Logo" width="128" />
    </button>
    <span class="text-2xl">心肺复苏机</span>
  </div>
</main>
