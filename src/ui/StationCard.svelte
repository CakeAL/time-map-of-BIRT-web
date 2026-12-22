<script lang="ts">
  import type { LineInfo, StationInfo } from '../core/types';
  import { appState } from '../core/layerStore.svelte';

  interface Props {
    station: StationInfo | null;
    lineMap: Map<string, LineInfo>;
    onSetOrigin: (id: number) => void;
    onSetDest: (id: number) => void;
    onOpenTimetable: (id: number) => void;
  }

  let { station, lineMap, onSetOrigin, onSetDest, onOpenTimetable }: Props = $props();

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
  <div class="station-card" role="region" aria-label="站点详情">
    <div class="card-top">
      <div>
        <div class="title-row">
          <h4>{station.name}</h4>
          <span class="kind-chip" class:warn={station.symbolType === 'metro_long_transfer'}>
            {typeBadge(station.symbolType)}
          </span>
        </div>
        {#if station.enName}
          <div class="en-name">{station.enName}</div>
        {/if}
      </div>
      <button class="close-btn" onclick={() => (appState.selectedStationId = null)} aria-label="关闭">
        ✕
      </button>
    </div>

    <div class="line-chips">
      {#each station.lines as code}
        {@const line = lineMap.get(code)}
        {#if line}
          <span
            class="line-pill"
            style:background={appState.darkMode ? line.darkColor : line.color}
          >
            {line.name}
          </span>
        {/if}
      {/each}
    </div>

    <div class="actions">
      <button class="act-btn origin" onclick={() => onSetOrigin(station.id)}>设为起点</button>
      <button class="act-btn dest" onclick={() => onSetDest(station.id)}>设为终点</button>
      <button class="act-btn tt" onclick={() => onOpenTimetable(station.id)}>时刻表</button>
    </div>
  </div>
{/if}

<style>
  .station-card {
    position: fixed;
    top: 14px;
    right: 14px;
    z-index: 38;
    width: 292px;
    max-width: calc(100vw - 24px);
    padding: 14px 16px;
    border-radius: 20px;
    background: rgba(255, 255, 255, 0.96);
    color: #0f172a;
    border: 1px solid rgba(15, 23, 42, 0.1);
    box-shadow: 0 14px 36px rgba(8, 16, 40, 0.2);
    backdrop-filter: blur(14px);
    animation: cardPop 240ms var(--m3-easing-emphasized-decel);
  }

  :global(:root[data-theme='dark']) .station-card {
    background: rgba(20, 27, 45, 0.95);
    color: #e6ecff;
    border-color: rgba(164, 189, 255, 0.2);
  }

  @keyframes cardPop {
    from {
      opacity: 0;
      transform: translateY(-8px) scale(0.95);
    }
    to {
      opacity: 1;
      transform: translateY(0) scale(1);
    }
  }

  .card-top {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: 8px;
  }

  .title-row {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }

  h4 {
    margin: 0;
    font-size: 17px;
    font-weight: 700;
  }

  .kind-chip {
    font-size: 10.5px;
    font-weight: 600;
    padding: 2px 7px;
    border-radius: 999px;
    background: rgba(37, 99, 235, 0.12);
    color: #1d4ed8;
  }

  .kind-chip.warn {
    background: rgba(217, 119, 6, 0.16);
    color: #b45309;
  }

  :global(:root[data-theme='dark']) .kind-chip {
    background: rgba(96, 165, 250, 0.18);
    color: #93c5fd;
  }

  :global(:root[data-theme='dark']) .kind-chip.warn {
    background: rgba(251, 191, 36, 0.2);
    color: #fcd34d;
  }

  .en-name {
    font-size: 11px;
    opacity: 0.65;
    margin-top: 2px;
  }

  .close-btn {
    width: 28px;
    height: 28px;
    border-radius: 999px;
    border: 0;
    background: rgba(128, 140, 170, 0.16);
    color: inherit;
    cursor: pointer;
    flex-shrink: 0;
  }

  .line-chips {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin: 10px 0 12px;
  }

  .line-pill {
    font-size: 11px;
    font-weight: 700;
    color: #fff;
    padding: 3px 8px;
    border-radius: 8px;
    text-shadow: 0 1px 2px rgba(0, 0, 0, 0.25);
  }

  .actions {
    display: grid;
    grid-template-columns: 1fr 1fr 1fr;
    gap: 6px;
  }

  .act-btn {
    height: 36px;
    border-radius: 12px;
    border: 0;
    font-size: 12px;
    font-weight: 700;
    cursor: pointer;
    transition: transform 150ms var(--m3-easing-standard), filter 150ms;
  }

  .act-btn:active {
    transform: scale(0.95);
  }

  .act-btn.origin {
    background: #16a34a;
    color: #fff;
  }

  .act-btn.dest {
    background: #dc2626;
    color: #fff;
  }

  .act-btn.tt {
    background: #1d4ed8;
    color: #fff;
  }

  @media (max-width: 767px) {
    .station-card {
      top: 66px;
      left: 12px;
      right: 12px;
      width: auto;
    }
  }
</style>
