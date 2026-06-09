<script lang="ts">
  type Props = {
    icon: string;
    label: string;
    size?: number;
  };

  let { icon, label, size = 16 }: Props = $props();
</script>

<span class="inline-flex items-center gap-2 whitespace-nowrap">
  <span
    aria-hidden="true"
    class="icon-mask shrink-0"
    style={`--icon-url: url('/icons/${icon}.svg'); --icon-size: ${size}px;`}
  ></span>
  <span>{label}</span>
</span>

<style>
  .icon-mask {
    display: inline-block;
    width: var(--icon-size);
    height: var(--icon-size);
    background: currentColor;
    mask-image: var(--icon-url);
    mask-position: center;
    mask-repeat: no-repeat;
    mask-size: contain;
    -webkit-mask-image: var(--icon-url);
    -webkit-mask-position: center;
    -webkit-mask-repeat: no-repeat;
    -webkit-mask-size: contain;
  }
</style>
