<script lang="ts">
  export type IconName =
    | 'search'
    | 'swap'
    | 'close'
    | 'train'
    | 'schedule'
    | 'layers'
    | 'info'
    | 'dark_mode'
    | 'light_mode'
    | 'my_location'
    | 'play'
    | 'pause'
    | 'map'
    | 'directions'
    | 'transfer'
    | 'walk'
    | 'arrow_right'
    | 'timer'
    | 'lines'
    | 'install'
    | 'ios_share'
    | 'check'
    | 'add'
    | 'download';

  interface Props {
    name: IconName;
    size?: number;
  }

  let { name, size = 18 }: Props = $props();
</script>

<svg
  class="m3-icon"
  width={size}
  height={size}
  viewBox="0 0 24 24"
  fill="currentColor"
  aria-hidden="true"
>
  {#if name === 'search'}
    <path d="M15.5 14h-.79l-.28-.27a6.5 6.5 0 1 0-.7.7l.27.28v.79l4.25 4.25a1 1 0 0 0 1.42-1.42L15.5 14zm-6 0a4.5 4.5 0 1 1 0-9 4.5 4.5 0 0 1 0 9z" />
  {:else if name === 'swap'}
    <path d="M16 17.01V11a1 1 0 1 0-2 0v6.01h-1.79a.5.5 0 0 0-.35.85l2.79 2.78a.5.5 0 0 0 .7 0l2.79-2.78a.5.5 0 0 0-.35-.85H16zM8.65 3.35 5.86 6.14a.5.5 0 0 0 .35.85H8V13a1 1 0 1 0 2 0V6.99h1.79a.5.5 0 0 0 .35-.85L9.35 3.35a.5.5 0 0 0-.7 0z" />
  {:else if name === 'close'}
    <path d="M18.3 5.71a1 1 0 0 0-1.41 0L12 10.59 7.11 5.7A1 1 0 0 0 5.7 7.11L10.59 12 5.7 16.89a1 1 0 1 0 1.41 1.41L12 13.41l4.89 4.89a1 1 0 0 0 1.41-1.41L13.41 12l4.89-4.89a1 1 0 0 0 0-1.4z" />
  {:else if name === 'train'}
    <path d="M12 2c-4.42 0-8 .5-8 4v9.5A3.5 3.5 0 0 0 7.5 19l-1.15 1.15a.5.5 0 0 0 .36.85h10.58a.5.5 0 0 0 .36-.85L16.5 19a3.5 3.5 0 0 0 3.5-3.5V6c0-3.5-3.58-4-8-4zM7.5 17a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3zm3.5-6H6V6h5v5zm5.5 6a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3zm1.5-6h-5V6h5v5z" />
  {:else if name === 'schedule'}
    <path d="M11.99 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm0 18a8 8 0 1 1 0-16 8 8 0 0 1 0 16zm.5-13H11v5.41l4.29 2.58.75-1.23-3.54-2.1V7z" />
  {:else if name === 'timer'}
    <path d="M15 1H9v2h6V1zm-4 13h2V8h-2v6zm8.03-6.61 1.42-1.42a9.9 9.9 0 0 0-1.41-1.41l-1.42 1.42A8.96 8.96 0 0 0 12 4a9 9 0 1 0 9 9c0-2.12-.74-4.07-1.97-5.61zM12 20a7 7 0 1 1 0-14 7 7 0 0 1 0 14z" />
  {:else if name === 'layers'}
    <path d="m11.99 18.54-7.37-5.73L3 14.07l9 7 9-7-1.63-1.27-7.38 5.74zM12 16l7.36-5.73L21 9l-9-7-9 7 1.63 1.27L12 16z" />
  {:else if name === 'info'}
    <path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm1 15h-2v-6h2v6zm0-8h-2V7h2v2z" />
  {:else if name === 'dark_mode'}
    <path d="M12 3a9 9 0 1 0 9 9c0-.46-.04-.92-.1-1.36a5.39 5.39 0 0 1-4.4 2.26 5.4 5.4 0 0 1-3.14-9.8c-.44-.06-.9-.1-1.36-.1z" />
  {:else if name === 'light_mode'}
    <circle cx="12" cy="12" r="4.6" />
    <g stroke="currentColor" stroke-width="2" stroke-linecap="round">
      <line x1="12" y1="2" x2="12" y2="4.2" />
      <line x1="12" y1="19.8" x2="12" y2="22" />
      <line x1="2" y1="12" x2="4.2" y2="12" />
      <line x1="19.8" y1="12" x2="22" y2="12" />
      <line x1="4.93" y1="4.93" x2="6.48" y2="6.48" />
      <line x1="17.52" y1="17.52" x2="19.07" y2="19.07" />
      <line x1="19.07" y1="4.93" x2="17.52" y2="6.48" />
      <line x1="6.48" y1="17.52" x2="4.93" y2="19.07" />
    </g>
  {:else if name === 'my_location'}
    <path d="M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zm8.94 3A8.99 8.99 0 0 0 13 3.06V1h-2v2.06A8.99 8.99 0 0 0 3.06 11H1v2h2.06A8.99 8.99 0 0 0 11 20.94V23h2v-2.06A8.99 8.99 0 0 0 20.94 13H23v-2h-2.06zM12 19a7 7 0 1 1 0-14 7 7 0 0 1 0 14z" />
  {:else if name === 'play'}
    <path d="M8 5.14v14l11-7-11-7z" />
  {:else if name === 'pause'}
    <path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z" />
  {:else if name === 'map'}
    <path d="m20.5 3-.16.03L15 5.1 9 3 3.36 4.9c-.21.07-.36.25-.36.48V20.5a.5.5 0 0 0 .5.5l.16-.03L9 18.9l6 2.1 5.64-1.9c.21-.07.36-.25.36-.48V3.5a.5.5 0 0 0-.5-.5zM15 19l-6-2.11V5l6 2.11V19z" />
  {:else if name === 'directions'}
    <path d="m21.71 11.29-9-9a1 1 0 0 0-1.41 0l-9 9a1 1 0 0 0 0 1.41l9 9a1 1 0 0 0 1.41 0l9-9a1 1 0 0 0 0-1.42zM14 14.5V12h-4v3H8v-4a1 1 0 0 1 1-1h5V7.5l3.5 3.5-3.5 3.5z" />
  {:else if name === 'transfer'}
    <path d="M6.99 11 3 15l3.99 4v-3H14v-2H6.99v-3zM21 9l-3.99-4v3H10v2h7.01v3L21 9z" />
  {:else if name === 'walk'}
    <path d="M13.5 5.5a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM9.8 8.9 7 23h2.1l1.8-8 2.1 2v6h2v-7.5l-2.1-2 .6-3C14.8 12 16.8 13 19 13v-2c-1.9 0-3.5-1-4.3-2.4l-1-1.6a2.15 2.15 0 0 0-1.7-1c-.3 0-.5.1-.8.1L6 8.3V13h2V9.6l1.8-.7z" />
  {:else if name === 'arrow_right'}
    <path d="M10 17l5-5-5-5v10z" />
  {:else if name === 'lines'}
    <path d="M4 6a2 2 0 1 1 0 4 2 2 0 0 1 0-4zm5 1h11v2H9V7zm-5 5a2 2 0 1 1 0 4 2 2 0 0 1 0-4zm5 1h11v2H9v-2zm-5 5a2 2 0 1 1 0 4 2 2 0 0 1 0-4zm5 1h11v2H9v-2z" />
  {:else if name === 'install'}
    <path d="M18 1.01 8 1c-1.1 0-2 .9-2 2v3h2V5h10v14H8v-1H6v3c0 1.1.9 2 2 2h10c1.1 0 2-.9 2-2V3c0-1.1-.9-1.99-2-1.99zM10 15h2V8H5v2h3.59L3 15.59 4.41 17 10 11.41V15z" />
  {:else if name === 'ios_share'}
    <path d="m16 5-1.42 1.42-1.59-1.59V16h-1.98V4.83L9.42 6.42 8 5l4-4 4 4zm4 5v11a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V10c0-1.11.89-2 2-2h3v2H6v11h12V10h-3V8h3a2 2 0 0 1 2 2z" />
  {:else if name === 'check'}
    <path d="M9 16.17 4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41L9 16.17z" />
  {:else if name === 'add'}
    <path d="M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z" />
  {:else if name === 'download'}
    <path d="M5 20h14v-2H5v2zm7-18v10.17l3.59-3.58L17 10l-5 5-5-5 1.41-1.41L11 12.17V2h1z" />
  {/if}
</svg>

<style>
  .m3-icon {
    display: inline-block;
    flex-shrink: 0;
  }
</style>
