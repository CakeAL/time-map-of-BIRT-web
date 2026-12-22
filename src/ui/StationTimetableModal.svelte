<script lang="ts">
  import { appState } from '../core/layerStore.svelte';
  import type {
    LineInfo,
    NetworkData,
    StationDeparture,
    TimetableDataset,
  } from '../core/types';
  import { formatClockHM } from './formatters';

  interface Props {
    net: NetworkData;
    lineMap: Map<string, LineInfo>;
    timetable: TimetableDataset | null;
    onTrackTrip: (tripIdx: number, departSec: number) => void;
  }

  let { net, lineMap, timetable, onTrackTrip }: Props = $props();

  let searchText = $state('');
  let selectedLineCode = $state('');
  let selectedDir = $state('');

  const station = $derived(
    appState.timetableStationId !== null ? (net.stations[appState.timetableStationId] ?? null) : null,
  );

  // Sync line & direction defaults when station or timetable changes
  $effect(() => {
    if (!station) return;
    if (!selectedLineCode || !station.lines.includes(selectedLineCode)) {
      selectedLineCode = station.lines[0] ?? '';
    }
  });

  const directions = $derived.by(() => {
    if (!station || !timetable || !selectedLineCode) return [] as string[];
    const dirMap = timetable.stationIndex.get(station.id)?.get(selectedLineCode);
    return dirMap ? [...dirMap.keys()] : [];
  });

  $effect(() => {
    if (directions.length > 0 && !directions.includes(selectedDir)) {
      selectedDir = directions[0];
    }
  });

  const departures = $derived.by(() => {
    if (!station || !timetable || !selectedLineCode || !selectedDir) return [] as StationDeparture[];
    return timetable.stationIndex.get(station.id)?.get(selectedLineCode)?.get(selectedDir) ?? [];
  });

  // Group departures by hour (05..23, 00) — Railbox style
  const hourGroups = $derived.by(() => {
    const groups = new Map<number, StationDeparture[]>();
    for (const d of departures) {
      const hr = Math.floor(d.departSec / 3600);
      const list = groups.get(hr) ?? [];
      list.push(d);
      groups.set(hr, list);
    }
    return [...groups.entries()].sort((a, b) => a[0] - b[0]);
  });

  // Find next upcoming departure after current virtual clock
  const nextDep = $derived.by(() => {
    const now = appState.clockSec;
    return departures.find((d) => d.departSec >= now) ?? departures[0] ?? null;
  });

  const searchResults = $derived.by(() => {
    const q = searchText.trim().toLowerCase();
    if (!q) return [];
    return net.stations
      .filter((s) => s.name.toLowerCase().includes(q) || s.enName.toLowerCase().includes(q))
      .slice(0, 10);
  });

  function close() {
    appState.showTimetableModal = false;
    if (appState.activeMobileTab === 'timetable') appState.activeMobileTab = 'map';
  }

  function pickTrain(dep: StationDeparture) {
    onTrackTrip(dep.tripIndex, dep.departSec);
    close();
  }
</script>

{#if appState.showTimetableModal}
  <div class="tt-backdrop" role="presentation" onclick={close}>
    <div
      class="tt-modal"
      role="dialog"
      aria-modal="true"
      aria-label="站点分方向时刻表"
      tabindex="-1"
      onclick={(e) => e.stopPropagation()}
      onkeydown={(e) => e.key === 'Escape' && close()}
    >
      <div class="tt-header">
        <div class="tt-title-block">
          <h3>{station ? `${station.name} · 时刻表` : '查询站点时刻表'}</h3>
          <span class="tt-hint">参考 Railbox / Beijing-Subway-Tools · 点击任意班次可在地图追踪该车</span>
        </div>
        <button class="tt-close" onclick={close} aria-label="关闭">✕</button>
      </div>

      <!-- Quick station switcher -->
      <div class="tt-search-row">
        <input
          type="text"
          placeholder="搜索并切换任意车站（如：新发地、西直门、国贸、北京西站）"
          bind:value={searchText}
        />
        <div class="cal-switch">
          <button
            class:active={appState.calendar === 'weekday'}
            onclick={() => (appState.calendar = 'weekday')}
          >平日（工作日）</button>
          <button
            class:active={appState.calendar === 'weekend'}
            onclick={() => (appState.calendar = 'weekend')}
          >双休日</button>
        </div>
      </div>

      {#if searchResults.length > 0}
        <div class="st-picker-list">
          {#each searchResults as s}
            <button
              onclick={() => {
                appState.timetableStationId = s.id;
                searchText = '';
              }}
            >
              <strong>{s.name}</strong>
              <span>{s.lines.map((c) => lineMap.get(c)?.shortName ?? c).join(' / ')}</span>
            </button>
          {/each}
        </div>
      {/if}

      {#if station}
        <!-- Line chips -->
        <div class="chip-row">
          {#each station.lines as lc}
            {@const line = lineMap.get(lc)}
            {#if line}
              <button
                class="line-tab"
                class:active={selectedLineCode === lc}
                style:--line-col={appState.darkMode ? line.darkColor : line.color}
                onclick={() => (selectedLineCode = lc)}
              >
                {line.name}
              </button>
            {/if}
          {/each}
        </div>

        <!-- Direction tabs -->
        {#if directions.length > 0}
          <div class="dir-row">
            {#each directions as dir}
              <button
                class="dir-tab"
                class:active={selectedDir === dir}
                onclick={() => (selectedDir = dir)}
              >
                {dir}
              </button>
            {/each}
          </div>
        {/if}

        <!-- Next departure summary & short-turn legend -->
        {#if nextDep}
          {@const diffMin = Math.max(0, Math.round((nextDep.departSec - appState.clockSec) / 60))}
          <div class="next-banner">
            <div>
              <span class="next-lbl">下一班车</span>
              <strong class="tabular-nums">{formatClockHM(nextDep.departSec)}</strong>
              <span class="next-cd tabular-nums">
                {nextDep.departSec >= appState.clockSec ? `（约 ${diffMin} 分钟后）` : '（明日首班）'}
              </span>
              {#if nextDep.isShortTurn}
                <span class="short-badge">区间车 → {net.stations[nextDep.terminusStationId]?.name}</span>
              {:else}
                <span class="full-badge">全程 → {net.stations[nextDep.terminusStationId]?.name}</span>
              {/if}
            </div>
            <button class="track-next" onclick={() => pickTrain(nextDep)}>追踪此车</button>
          </div>
        {/if}

        <!-- Hour-by-hour Railbox grid -->
        <div class="tt-scroll">
          {#if appState.timetableLoading || !timetable}
            <div class="empty-msg">正在加载{appState.calendar === 'weekday' ? '平日' : '双休日'}时刻表…</div>
          {:else if hourGroups.length === 0}
            <div class="empty-msg">该线路此方向暂无发车数据（可能为终点下客站）</div>
          {:else}
            {#each hourGroups as [hr, list]}
              <div class="hour-row">
                <div class="hour-col tabular-nums">{String(hr % 24).padStart(2, '0')}</div>
                <div class="mins-col">
                  {#each list as dep}
                    {@const mm = String(Math.floor((dep.departSec % 3600) / 60)).padStart(2, '0')}
                    {@const isNext = nextDep?.tripIndex === dep.tripIndex}
                    <button
                      class="min-cell tabular-nums"
                      class:short-turn={dep.isShortTurn}
                      class:is-next={isNext}
                      onclick={() => pickTrain(dep)}
                      title={`${formatClockHM(dep.departSec)} · ${dep.planName}（终点：${net.stations[dep.terminusStationId]?.name ?? ''}）— 点击在地图追踪`}
                    >
                      <span class="mm">{mm}</span>
                      {#if dep.isShortTurn}
                        <span class="st-sub">区·{(net.stations[dep.terminusStationId]?.name ?? '').slice(0, 3)}</span>
                      {/if}
                    </button>
                  {/each}
                </div>
              </div>
            {/each}
          {/if}
        </div>
      {/if}
    </div>
  </div>
{/if}

<style>
  .tt-backdrop {
    position: fixed;
    inset: 0;
    z-index: 62;
    background: rgba(6, 12, 30, 0.56);
    backdrop-filter: blur(6px);
    display: grid;
    place-items: center;
    padding: 14px;
  }

  .tt-modal {
    width: min(740px, 100%);
    max-height: 86vh;
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 18px;
    border-radius: 26px;
    background: #ffffff;
    color: #0f172a;
    box-shadow: 0 24px 60px rgba(4, 10, 28, 0.42);
    animation: modalIn 220ms var(--m3-easing-emphasized-decel);
  }

  :global(:root[data-theme='dark']) .tt-modal {
    background: #141c2f;
    color: #e6ecff;
  }

  @keyframes modalIn {
    from {
      opacity: 0;
      transform: translateY(14px) scale(0.96);
    }
    to {
      opacity: 1;
      transform: translateY(0) scale(1);
    }
  }

  .tt-header {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: 10px;
  }

  .tt-title-block h3 {
    margin: 0;
    font-size: 18px;
    font-weight: 700;
  }

  .tt-hint {
    font-size: 11.5px;
    opacity: 0.68;
  }

  .tt-close {
    width: 34px;
    height: 34px;
    border-radius: 999px;
    border: 0;
    background: rgba(128, 140, 170, 0.16);
    color: inherit;
    cursor: pointer;
  }

  .tt-search-row {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
  }

  .tt-search-row input {
    flex: 1;
    min-width: 190px;
    height: 38px;
    padding: 0 12px;
    border-radius: 12px;
    border: 1px solid rgba(100, 116, 155, 0.28);
    background: rgba(100, 116, 155, 0.08);
    color: inherit;
    font-size: 13px;
    outline: none;
  }

  .cal-switch {
    display: inline-flex;
    padding: 3px;
    border-radius: 12px;
    background: rgba(100, 116, 155, 0.14);
    gap: 3px;
  }

  .cal-switch button {
    border: 0;
    padding: 0 12px;
    height: 32px;
    border-radius: 9px;
    background: transparent;
    color: inherit;
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
  }

  .cal-switch button.active {
    background: #1d4ed8;
    color: #fff;
  }

  .st-picker-list {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }

  .st-picker-list button {
    display: inline-flex;
    gap: 6px;
    align-items: center;
    padding: 6px 10px;
    border-radius: 10px;
    border: 1px solid rgba(37, 99, 235, 0.26);
    background: rgba(37, 99, 235, 0.08);
    color: inherit;
    font-size: 12px;
    cursor: pointer;
  }

  .chip-row,
  .dir-row {
    display: flex;
    gap: 6px;
    flex-wrap: wrap;
  }

  .line-tab {
    padding: 6px 12px;
    border-radius: 10px;
    border: 2px solid var(--line-col);
    background: transparent;
    color: inherit;
    font-size: 12.5px;
    font-weight: 700;
    cursor: pointer;
    transition: all 160ms;
  }

  .line-tab.active {
    background: var(--line-col);
    color: #fff;
  }

  .dir-tab {
    padding: 6px 14px;
    border-radius: 999px;
    border: 1px solid rgba(100, 116, 155, 0.25);
    background: rgba(100, 116, 155, 0.08);
    color: inherit;
    font-size: 12.5px;
    font-weight: 600;
    cursor: pointer;
  }

  .dir-tab.active {
    background: #0b173b;
    color: #fff;
    border-color: transparent;
  }

  :global(:root[data-theme='dark']) .dir-tab.active {
    background: #3b82f6;
  }

  .next-banner {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 10px 14px;
    border-radius: 14px;
    background: rgba(37, 99, 235, 0.1);
    font-size: 13px;
    flex-wrap: wrap;
  }

  .next-lbl {
    font-size: 11.5px;
    opacity: 0.72;
    margin-right: 6px;
  }

  .next-cd {
    font-size: 12px;
    opacity: 0.8;
    margin-right: 8px;
  }

  .short-badge {
    display: inline-block;
    padding: 2px 8px;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 700;
    background: rgba(217, 119, 6, 0.18);
    color: #b45309;
  }

  .full-badge {
    display: inline-block;
    padding: 2px 8px;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 600;
    background: rgba(22, 163, 74, 0.15);
    color: #15803d;
  }

  :global(:root[data-theme='dark']) .short-badge {
    color: #fcd34d;
  }

  :global(:root[data-theme='dark']) .full-badge {
    color: #86efac;
  }

  .track-next {
    border: 0;
    border-radius: 999px;
    padding: 6px 12px;
    background: #1d4ed8;
    color: #fff;
    font-size: 12px;
    font-weight: 700;
    cursor: pointer;
  }

  .tt-scroll {
    flex: 1;
    overflow-y: auto;
    border-radius: 16px;
    border: 1px solid rgba(100, 116, 155, 0.18);
    padding: 6px;
  }

  .empty-msg {
    padding: 36px 16px;
    text-align: center;
    opacity: 0.65;
    font-size: 13px;
  }

  .hour-row {
    display: flex;
    border-bottom: 1px solid rgba(100, 116, 155, 0.12);
    padding: 6px 4px;
    gap: 10px;
  }

  .hour-row:last-child {
    border-bottom: 0;
  }

  .hour-col {
    width: 36px;
    flex-shrink: 0;
    font-size: 16px;
    font-weight: 700;
    opacity: 0.72;
    padding-top: 3px;
    text-align: center;
  }

  .mins-col {
    display: flex;
    flex-wrap: wrap;
    gap: 5px;
    flex: 1;
  }

  .min-cell {
    display: inline-flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    min-width: 36px;
    padding: 4px 6px;
    border-radius: 9px;
    border: 1px solid transparent;
    background: rgba(100, 116, 155, 0.09);
    color: inherit;
    cursor: pointer;
    transition: all 140ms;
  }

  .min-cell:hover {
    background: rgba(37, 99, 235, 0.18);
    transform: translateY(-1px);
  }

  .min-cell .mm {
    font-size: 13.5px;
    font-weight: 700;
    line-height: 1.1;
  }

  .min-cell.short-turn {
    border-color: rgba(217, 119, 6, 0.55);
    background: rgba(217, 119, 6, 0.12);
  }

  .min-cell .st-sub {
    font-size: 9px;
    font-weight: 700;
    color: #b45309;
    line-height: 1.1;
  }

  :global(:root[data-theme='dark']) .min-cell .st-sub {
    color: #fcd34d;
  }

  .min-cell.is-next {
    background: #1d4ed8;
    color: #fff;
    box-shadow: 0 0 0 2px rgba(59, 130, 246, 0.45);
  }

  .min-cell.is-next .st-sub {
    color: #fde68a;
  }
</style>
