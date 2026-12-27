<script lang="ts">
  import type { LineInfo } from '../core/types';
  import { AI_LINE_GLYPH_PATHS } from './aiLineLogos';
  import {
    AI_AIRPORT_PLANE_PATH,
    AI_LINE_BADGE_VIEWBOX,
    AI_SEAL_10_PATH,
    AI_SEAL_12_PATH,
    AI_SEAL_16_PATH,
    AI_SEAL_22_PATH,
    AI_SR_S1_PATHS,
    AI_SR_S2_PATHS,
    AI_SR_S5_NOTCHES,
    AI_SR_S5_PETALS,
    AI_SR_S6_PATHS,
  } from './aiSymbols';

  interface Props {
    line: LineInfo;
    size?: number;
    darkMode?: boolean;
    /** Set true when rendered over a vivid line-colored hero banner */
    onHero?: boolean;
  }

  let { line, size = 44, darkMode = false, onHero = false }: Props = $props();

  type BadgeSpec =
    | { kind: 'num1'; seal: string; glyphPath: string }
    | { kind: 'num2'; seal: string; glyphPath: string }
    | { kind: 'named'; seal: string; glyphPath: string }
    | { kind: 'airport'; seal: string }
    | { kind: 'suburban'; seal: string; code: string };

  const spec = $derived.by<BadgeSpec>(() => {
    if (line.style === 'suburban_double') {
      return { kind: 'suburban', seal: AI_SEAL_22_PATH, code: line.code };
    }
    if (line.style === 'airport' || line.code === 'M34' || line.code === 'M35') {
      return { kind: 'airport', seal: AI_SEAL_22_PATH };
    }
    const glyphPath = AI_LINE_GLYPH_PATHS[line.code] ?? '';
    const numMatch = line.shortName.match(/^(\d+)$/);
    if (numMatch) {
      if (numMatch[1].length === 1) {
        return { kind: 'num1', seal: AI_SEAL_10_PATH, glyphPath };
      }
      return { kind: 'num2', seal: AI_SEAL_12_PATH, glyphPath };
    }
    return {
      kind: 'named',
      seal: AI_SEAL_16_PATH,
      glyphPath,
    };
  });

  // On colored hero headers, always render the crisp light-pastel porcelain badge so it pops cleanly against activeColor
  const useDarkPalette = $derived(darkMode && !onHero);
  const accentHex = $derived(useDarkPalette ? line.darkColor : line.color);

  const sealFill = $derived.by(() => {
    if (spec.kind === 'suburban') {
      return useDarkPalette
        ? `color-mix(in srgb, ${line.color} 82%, #181c28)`
        : `color-mix(in srgb, ${line.color} 78%, #0d1018)`;
    }
    return useDarkPalette
      ? `color-mix(in srgb, ${accentHex} 26%, #1b2234)`
      : `color-mix(in srgb, ${accentHex} 22%, #ffffff)`;
  });

  const sealStroke = $derived.by(() => {
    if (spec.kind === 'num1' || spec.kind === 'num2') {
      return useDarkPalette
        ? `color-mix(in srgb, ${accentHex} 84%, #ffffff)`
        : `color-mix(in srgb, ${accentHex} 74%, #ffffff)`;
    }
    if (spec.kind === 'suburban') {
      if (onHero) return 'rgba(255, 255, 255, 0.56)';
      if (useDarkPalette) return 'rgba(255, 255, 255, 0.18)';
      return 'none';
    }
    if (onHero) return 'rgba(255, 255, 255, 0.55)';
    return 'none';
  });

  const sealStrokeWidth = $derived.by(() => {
    if (spec.kind === 'num1' || spec.kind === 'num2') return 1.45;
    if (sealStroke !== 'none') return 1.15;
    return 0;
  });

  const inkColor = $derived.by(() => {
    if (spec.kind === 'suburban') {
      return useDarkPalette
        ? '#ffffff'
        : `color-mix(in srgb, ${line.color} 10%, #ffffff)`;
    }
    return useDarkPalette
      ? `color-mix(in srgb, ${accentHex} 24%, #ffffff)`
      : `color-mix(in srgb, ${accentHex} 46%, #14171f)`;
  });
</script>

<span
  class={['ai-line-badge', { 'on-hero': onHero }]}
  style:width={`${size}px`}
  style:height={`${size}px`}
  aria-hidden="true"
>
  <svg viewBox={AI_LINE_BADGE_VIEWBOX} class="badge-svg">
    <path
      d={spec.seal}
      fill={sealFill}
      stroke={sealStroke}
      stroke-width={sealStrokeWidth}
      stroke-linejoin="round"
    />

    {#if spec.kind === 'num1' || spec.kind === 'num2' || spec.kind === 'named'}
      {#if spec.glyphPath}
        <path d={spec.glyphPath} fill={inkColor} />
      {:else}
        <text
          x="24"
          y="24.5"
          fill={inkColor}
          font-family="'Barlow Semi Condensed', sans-serif"
          font-size={spec.kind === 'num1' ? '28' : spec.kind === 'num2' ? '24' : '15'}
          font-weight="700"
          text-anchor="middle"
          dominant-baseline="central"
        >{line.shortName}</text>
      {/if}
    {:else if spec.kind === 'airport'}
      <path d={AI_AIRPORT_PLANE_PATH} fill={inkColor} />
    {:else if spec.kind === 'suburban'}
      {#if spec.code === 'SR_S1'}
        {#each AI_SR_S1_PATHS as d, i (i)}
          <path {d} fill={inkColor} />
        {/each}
      {:else if spec.code === 'SR_S2'}
        {#each AI_SR_S2_PATHS as d, i (i)}
          <path {d} fill={inkColor} />
        {/each}
      {:else if spec.code === 'SR_S5'}
        {#each AI_SR_S5_PETALS as d, i (i)}
          <path {d} fill="none" stroke={inkColor} stroke-width="6.26" stroke-linecap="butt" />
        {/each}
        {#each AI_SR_S5_NOTCHES as d, i (i)}
          <path {d} fill={sealFill} />
        {/each}
      {:else if spec.code === 'SR_S6'}
        {#each AI_SR_S6_PATHS as d, i (i)}
          <path {d} fill={inkColor} />
        {/each}
      {/if}
    {/if}
  </svg>
</span>

<style>
  .ai-line-badge {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    user-select: none;
  }

  .ai-line-badge.on-hero {
    filter: drop-shadow(0 2px 6px rgba(6, 12, 28, 0.24));
  }

  .badge-svg {
    width: 100%;
    height: 100%;
    display: block;
    overflow: visible;
  }
</style>
