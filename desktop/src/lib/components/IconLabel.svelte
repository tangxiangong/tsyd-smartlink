<script lang="ts">
  type Props = {
    icon: string;
    label: string;
    size?: number;
  };

  let { icon, label, size = 16 }: Props = $props();
</script>

<span class="inline-flex items-center gap-2 whitespace-nowrap">
  <img
    src={`/icons/${icon}.svg`}
    alt=""
    aria-hidden="true"
    class="shrink-0"
    style={`width: ${size}px; height: ${size}px;`}
  />
  <span>{label}</span>
</span>
