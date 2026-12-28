<script lang="ts">
  import { appState } from '../core/layerStore.svelte';
  import type { LineInfo, StationInfo } from '../core/types';
  import Icon from './Icon.svelte';
  import { buildM3StyleVars, contrastOnHex, hexToRgba } from './theme/m3Dynamic';
  import { m3EmphasizedAccel, m3Sheet } from './transitions';

  interface Props {
    station: StationInfo | null;
    lineMap: Map<string, LineInfo>;
    canAddNextStop?: boolean;
    onSetOrigin: (id: number) => void;
    onSetDest: (id: number) => void;
    onAddNextStop?: (id: number) => void;
    onOpenTimetable: (id: number, lineCode?: string) => void;
  }

  let {
    station,
    lineMap,
    canAddNextStop = false,
    onSetOrigin,
    onSetDest,
    onAddNextStop,
    onOpenTimetable,
  }: Props = $props();

  let activeLineCode = $state('');

  $effect(() => {
    if (station && (!activeLineCode || !station.lines.includes(activeLineCode))) {
      activeLineCode = station.lines[0] ?? '';
    }
  });

  const activeLine = $derived(activeLineCode ? (lineMap.get(activeLineCode) ?? null) : null);
  const seedColor = $derived(activeLine?.color ?? '#0B173B');
  const heroBg = $derived(
    activeLine ? (appState.darkMode ? activeLine.darkColor : activeLine.color) : '#0B173B',
  );
  const heroFg = $derived(contrastOnHex(heroBg));
  const m3Style = $derived(buildM3StyleVars(seedColor, appState.darkMode));

  const stationLines = $derived(
    station
      ? station.lines
          .map((code) => lineMap.get(code))
          .filter((l): l is LineInfo => l !== undefined)
      : [],
  );

  function typeBadge(sym: StationInfo['symbolType']): string {
    switch (sym) {
      case 'metro_long_transfer':
        return '长距离换乘站';
      case 'metro_transfer':
        return '换乘枢纽';
      case 'metro_near_railway':
        return '临近火车站';
      case 'suburban_station':
        return '市郊铁路站';
      default:
        return '地铁车站';
    }
  }
</script>

{#if station}
  <div
    class="station-card"
    style={m3Style}
    role="region"
    aria-label="站点详情"
    in:m3Sheet={{ duration: 260, y: -12, startScale: 0.94 }}
    out:m3Sheet={{ duration: 170, y: -8, startScale: 0.96, easing: m3EmphasizedAccel, reverse: true }}
  >
    <div
      class="card-hero"
      style:background={heroBg}
      style:color={heroFg}
      style:--hero-chip-bg={hexToRgba(heroFg, 0.18)}
      style:--hero-btn-bg={hexToRgba(heroFg, 0.16)}
    >
      <div class="hero-left">
        <div class="title-row">
          <h4>{station.name}</h4>
          {#if station.symbolType === 'metro_near_railway' && station.nearRailwayName}
            <span class="kind-chip">临近{station.nearRailwayName}</span>
          {:else}
            <span class="kind-chip">{typeBadge(station.symbolType)}</span>
            {#if station.nearRailwayName}
              <span class="kind-chip">临近{station.nearRailwayName}</span>
            {/if}
          {/if}
        </div>
        {#if station.enName}
          <div class="en-name">{station.enName}</div>
        {/if}
      </div>
      <button
        class="close-btn"
        onclick={() => (appState.selectedStationId = null)}
        aria-label="关闭"
      >
        <Icon name="close" size={18} />
      </button>
    </div>

    <div class="card-body">
      <div class="line-chips">
        {#each stationLines as line (line.code)}
          <button
            class={['line-pill', { selected: activeLineCode === line.code }]}
            style:--pill-col={appState.darkMode ? line.darkColor : line.color}
            style:--pill-fg={contrastOnHex(appState.darkMode ? line.darkColor : line.color)}
            onclick={() => (activeLineCode = line.code)}
          >
            {line.name}
          </button>
        {/each}
      </div>

      <div class={['actions', { four: canAddNextStop && Boolean(onAddNextStop) }]}>
        <button class="m3-tonal-btn" onclick={() => onSetOrigin(station.id)}>
          <span class="pin-dot origin"></span>
          <span>设为起点</span>
        </button>
        <button class="m3-tonal-btn" onclick={() => onSetDest(station.id)}>
          <span class="pin-dot dest"></span>
          <span>设为终点</span>
        </button>
        {#if canAddNextStop && onAddNextStop}
          <button class="m3-tonal-btn next-stop" onclick={() => onAddNextStop(station.id)}>
            <Icon name="add" size={15} />
            <span>下一站</span>
          </button>
        {/if}
        <button
          class="m3-filled-btn"
          onclick={() => onOpenTimetable(station.id, activeLineCode)}
        >
          <Icon name="schedule" size={16} />
          <span>时刻表</span>
        </button>
      </div>
    </div>
  </div>
{/if}

<style>
  .station-card {
    position: fixed;
    top: 16px;
    right: 16px;
    z-index: 38;
    width: 316px;
    max-width: calc(100vw - 24px);
    border-radius: 26px;
    overflow: hidden;
    background: var(--md-surface-container);
    color: var(--md-on-surface);
    border: 1px solid var(--md-outline-variant);
    box-shadow: 0 16px 40px rgba(8, 16, 40, 0.22);
    will-change: transform, opacity;
    transition: background-color 260ms var(--m3-easing-standard), border-color 260ms;
  }

  .card-hero {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: 10px;
    padding: 14px 16px;
    color: #ffffff;
    transition: background-color 280ms var(--m3-easing-standard);
  }

  .title-row {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }

  h4 {
    margin: 0;
    font-size: 18px;
    font-weight: 700;
    letter-spacing: 0.2px;
    text-shadow: 0 1px 2px rgba(0, 0, 0, 0.16);
  }

  .kind-chip {
    font-size: 10.5px;
    font-weight: 600;
    padding: 2px 8px;
    border-radius: 999px;
    background: var(--hero-chip-bg);
    color: inherit;
  }

  .en-name {
    font-size: 11.5px;
    opacity: 0.84;
    margin-top: 2px;
  }

  .close-btn {
    width: 30px;
    height: 30px;
    border-radius: 999px;
    border: 0;
    background: var(--hero-btn-bg);
    color: inherit;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    flex-shrink: 0;
  }

  .card-body {
    padding: 12px 14px 14px;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  .line-chips {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }

  .line-pill {
    font-size: 12px;
    font-weight: 700;
    padding: 5px 11px;
    border-radius: 999px;
    border: 1.5px solid var(--pill-col);
    background: transparent;
    color: var(--md-on-surface);
    cursor: pointer;
    transition: all 200ms var(--m3-easing-standard);
  }

  .line-pill.selected {
    background: var(--pill-col);
    color: var(--pill-fg, #ffffff);
  }

  .actions {
    display: grid;
    grid-template-columns: 1fr 1fr 1fr;
    gap: 8px;
  }

  .actions.four {
    grid-template-columns: 1fr 1fr;
  }

  .m3-tonal-btn,
  .m3-filled-btn {
    height: 38px;
    border-radius: 999px;
    border: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    font-size: 12px;
    font-weight: 700;
    cursor: pointer;
    transition: transform 150ms var(--m3-easing-standard), filter 160ms;
  }

  .m3-tonal-btn {
    background: var(--md-secondary-container);
    color: var(--md-on-secondary-container);
  }

  .m3-filled-btn {
    background: var(--md-primary);
    color: var(--md-on-primary);
  }

  .m3-tonal-btn:active,
  .m3-filled-btn:active {
    transform: scale(0.95);
  }

  .pin-dot {
    width: 8px;
    height: 8px;
    border-radius: 999px;
  }

  .pin-dot.origin {
    background: #16a34a;
  }

  .pin-dot.dest {
    background: #dc2626;
  }

  @media (max-width: 767px) {
    .station-card {
      top: max(66px, calc(env(safe-area-inset-top, 0px) + 58px));
      left: 12px;
      right: 12px;
      width: auto;
    }
  }
</style>
