<script lang="ts">
  type Props = {
    icon: string;
    label: string;
    size?: number;
    boxSize?: number;
  };

  let { icon, label, size = 16, boxSize = Math.max(size, 18) }: Props = $props();
</script>

<span class="inline-flex items-center gap-[0.45rem] whitespace-nowrap leading-tight">
  <span
    aria-hidden="true"
    class="inline-block shrink-0 bg-current [height:var(--icon-box-size)] [mask-image:var(--icon-url)] [mask-position:center] [mask-repeat:no-repeat] [mask-size:var(--icon-size)_var(--icon-size)] [width:var(--icon-box-size)] [-webkit-mask-image:var(--icon-url)] [-webkit-mask-position:center] [-webkit-mask-repeat:no-repeat] [-webkit-mask-size:var(--icon-size)_var(--icon-size)]"
    style={`--icon-url: url('/icons/${icon}.svg'); --icon-size: ${size}px; --icon-box-size: ${boxSize}px;`}
  ></span>
  <span>{label}</span>
</span>
