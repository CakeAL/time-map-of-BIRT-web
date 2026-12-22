<script lang="ts">
  import { appState } from '../core/layerStore.svelte';
  import type { LineInfo, NetworkData, RoutePlan, StationInfo } from '../core/types';
  import { formatClockHM, formatDistanceKm, formatDurationMin } from './formatters';

  interface Props {
    net: NetworkData;
    lineMap: Map<string, LineInfo>;
    onSelectOrigin: (id: number) => void;
    onSelectDest: (id: number) => void;
    onSwap: () => void;
    onSelectRoute: (idx: number) => void;
    onTrackTrip: (tripIdx: number, departSec?: number) => void;
    onFocusStation: (id: number) => void;
  }

  let {
    net,
    lineMap,
    onSelectOrigin,
    onSelectDest,
    onSwap,
    onSelectRoute,
    onTrackTrip,
    onFocusStation,
  }: Props = $props();

  let activeInput = $state<'origin' | 'dest' | null>(null);
  let originQuery = $state('');
  let destQuery = $state('');

  // Keep input labels synced with selected station IDs
  $effect(() => {
    if (activeInput !== 'origin') {
      originQuery =
        appState.originStationId !== null ? (net.stations[appState.originStationId]?.name ?? '') : '';
    }
  });

  $effect(() => {
    if (activeInput !== 'dest') {
      destQuery =
        appState.destinationStationId !== null
          ? (net.stations[appState.destinationStationId]?.name ?? '')
          : '';
    }
  });

  const filteredStations = $derived.by(() => {
    const q = (activeInput === 'origin' ? originQuery : activeInput === 'dest' ? destQuery : '')
      .trim()
      .toLowerCase();
    if (!q || !activeInput) return [] as StationInfo[];
    const matches: StationInfo[] = [];
    for (const s of net.stations) {
      if (
        s.name.toLowerCase().includes(q) ||
        s.enName.toLowerCase().includes(q) ||
        s.lines.some((l) => l.toLowerCase().includes(q))
      ) {
        matches.push(s);
        if (matches.length >= 12) break;
      }
    }
    return matches;
  });

  function pickStation(st: StationInfo) {
    if (activeInput === 'origin') {
      originQuery = st.name;
      onSelectOrigin(st.id);
    } else if (activeInput === 'dest') {
      destQuery = st.name;
      onSelectDest(st.id);
    }
    activeInput = null;
  }

  function routeLineBadge(code: string) {
    const l = lineMap.get(code);
    return {
      name: l?.shortName ?? code,
      fullName: l?.name ?? code,
      bg: appState.darkMode ? (l?.darkColor ?? '#3b82f6') : (l?.color ?? '#1d4ed8'),
    };
  }

  function closeMobileSheet() {
    appState.showRoutePanel = false;
    if (appState.activeMobileTab === 'route') appState.activeMobileTab = 'map';
  }
</script>

<!-- Desktop top-left floating M3 Search & Route Card; Mobile collapsible Bottom Sheet -->
<aside
  class="route-panel"
  class:mobile-open={appState.showRoutePanel}
  aria-label="路线规划面板"
>
  <div class="sheet-handle-row">
    <div class="sheet-handle"></div>
    <button class="mobile-close" onclick={closeMobileSheet}>收起</button>
  </div>

  <div class="search-box">
    <div class="inputs-col">
      <div class="field">
        <span class="dot origin"></span>
        <input
          type="text"
          placeholder="输入起点站（或点击地图站点）"
          bind:value={originQuery}
          onfocus={() => (activeInput = 'origin')}
        />
      </div>
      <div class="field">
        <span class="dot dest"></span>
        <input
          type="text"
          placeholder="输入终点站"
          bind:value={destQuery}
          onfocus={() => (activeInput = 'dest')}
        />
      </div>
    </div>
    <div class="swap-col">
      <button class="round-btn" onclick={onSwap} title="互换起终点">⇅</button>
      {#if appState.originStationId !== null || appState.destinationStationId !== null}
        <button class="round-btn clear" onclick={() => appState.clearRoute()} title="清除路线">✕</button>
      {/if}
    </div>
  </div>

  {#if activeInput && filteredStations.length > 0}
    <ul class="suggestions">
      {#each filteredStations as st}
        <li>
          <button onclick={() => pickStation(st)}>
            <span class="sug-name">{st.name}</span>
            <span class="sug-lines">
              {#each st.lines.slice(0, 3) as lc}
                {@const b = routeLineBadge(lc)}
                <span class="mini-pill" style:background={b.bg}>{b.name}</span>
              {/each}
            </span>
          </button>
        </li>
      {/each}
    </ul>
  {/if}

  {#if appState.routes.length > 0}
    <div class="route-tabs">
      {#each appState.routes as plan, idx}
        <button
          class="plan-tab"
          class:active={appState.activeRouteIndex === idx}
          onclick={() => onSelectRoute(idx)}
        >
          <span class="plan-tag">{plan.tag}</span>
          <strong class="tabular-nums">{formatDurationMin(plan.totalDurationSec)}</strong>
          <span class="plan-meta tabular-nums">
            {formatDistanceKm(plan.totalDistanceMeters)} · {plan.transferCount === 0 ? '直达' : `${plan.transferCount}换乘`}
          </span>
        </button>
      {/each}
    </div>

    {#if appState.activeRoute}
      {@const plan = appState.activeRoute as RoutePlan}
      <div class="route-detail">
        {#each plan.segments as seg, si}
          {#if seg.kind === 'transfer'}
            <div class="xfer-row" class:long={seg.isLongTransfer} class:virtual={seg.isVirtualTransfer}>
              <span class="xfer-icon">{seg.isVirtualTransfer ? '🚶‍♂️' : seg.isLongTransfer ? '⏱' : '⇄'}</span>
              <div class="xfer-text">
                <strong>
                  {net.stations[seg.fromStationId]?.name}
                  {seg.isVirtualTransfer ? '（出站虚拟换乘）' : seg.isLongTransfer ? '（长距离换乘）' : '（站内换乘）'}
                </strong>
                <span class="tabular-nums">
                  步行约 {Math.max(1, Math.round(seg.durationSec / 60))} 分钟 · {seg.distanceMeters} m
                </span>
              </div>
            </div>
          {:else}
            {@const isLegStart = si === 0 || plan.segments[si - 1].kind !== 'ride' || plan.segments[si - 1].lineCode !== seg.lineCode}
            {#if isLegStart}
              {@const leg = plan.legs.find((l) => l.lineCode === seg.lineCode && l.fromStationId === seg.fromStationId)}
              {#if leg}
                {@const b = routeLineBadge(leg.lineCode)}
                <div class="leg-card">
                  <div class="leg-head">
                    <span class="line-badge" style:background={b.bg}>{b.fullName}</span>
                    {#if leg.direction}
                      <span class="leg-dir">{leg.direction}</span>
                    {/if}
                    {#if leg.isShortTurn && leg.terminusStationId !== undefined}
                      <span class="short-chip">区间车→{net.stations[leg.terminusStationId]?.name}</span>
                    {/if}
                    <span class="leg-stat tabular-nums">
                      {leg.stopCount}站 · {formatDurationMin(leg.durationSec)} · {formatDistanceKm(leg.distanceMeters)}
                    </span>
                  </div>

                  <div class="leg-endpoints">
                    <button class="st-link" onclick={() => onFocusStation(leg.fromStationId)}>
                      {net.stations[leg.fromStationId]?.name}
                    </button>
                    <span class="arrow">→</span>
                    <button class="st-link" onclick={() => onFocusStation(leg.toStationId)}>
                      {net.stations[leg.toStationId]?.name}
                    </button>
                    {#if leg.departSec !== undefined && leg.arriveSec !== undefined}
                      <span class="leg-time tabular-nums">
                        {formatClockHM(leg.departSec)} – {formatClockHM(leg.arriveSec)}
                      </span>
                    {/if}
                  </div>

                  {#if leg.tripIndex !== undefined}
                    <button
                      class="track-btn"
                      onclick={() => onTrackTrip(leg.tripIndex!, leg.departSec)}
                    >
                      🚆 在地图上追踪这趟车
                    </button>
                  {/if}
                </div>
              {/if}
            {/if}
          {/if}
        {/each}
      </div>
    {/if}
  {/if}
</aside>

<style>
  .route-panel {
    position: fixed;
    top: 14px;
    left: 14px;
    z-index: 38;
    width: 346px;
    max-height: calc(100vh - 104px);
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 12px;
    border-radius: 22px;
    background: rgba(255, 255, 255, 0.95);
    color: #0f172a;
    border: 1px solid rgba(15, 23, 42, 0.1);
    box-shadow: 0 14px 36px rgba(8, 16, 40, 0.18);
    backdrop-filter: blur(16px);
    transition: transform 280ms var(--m3-easing-emphasized-decel), opacity 220ms;
  }

  :global(:root[data-theme='dark']) .route-panel {
    background: rgba(20, 27, 45, 0.95);
    color: #e6ecff;
    border-color: rgba(164, 189, 255, 0.18);
  }

  .sheet-handle-row {
    display: none;
  }

  .search-box {
    display: flex;
    gap: 8px;
    align-items: center;
  }

  .inputs-col {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .field {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 0 10px;
    height: 38px;
    border-radius: 12px;
    background: rgba(100, 116, 155, 0.1);
  }

  .field input {
    flex: 1;
    border: 0;
    background: transparent;
    color: inherit;
    font-size: 13px;
    outline: none;
    min-width: 0;
  }

  .dot {
    width: 9px;
    height: 9px;
    border-radius: 999px;
    flex-shrink: 0;
  }

  .dot.origin {
    background: #16a34a;
  }

  .dot.dest {
    background: #dc2626;
  }

  .swap-col {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .round-btn {
    width: 34px;
    height: 34px;
    border-radius: 10px;
    border: 0;
    background: rgba(37, 99, 235, 0.12);
    color: #1d4ed8;
    font-weight: 700;
    cursor: pointer;
  }

  .round-btn.clear {
    background: rgba(220, 38, 38, 0.12);
    color: #dc2626;
  }

  :global(:root[data-theme='dark']) .round-btn {
    background: rgba(96, 165, 250, 0.18);
    color: #93c5fd;
  }

  .suggestions {
    list-style: none;
    margin: 0;
    padding: 4px;
    border-radius: 14px;
    background: rgba(100, 116, 155, 0.08);
    max-height: 220px;
    overflow-y: auto;
  }

  .suggestions button {
    width: 100%;
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 8px 10px;
    border: 0;
    border-radius: 10px;
    background: transparent;
    color: inherit;
    cursor: pointer;
    font-size: 13px;
  }

  .suggestions button:hover {
    background: rgba(37, 99, 235, 0.12);
  }

  .sug-lines {
    display: flex;
    gap: 4px;
  }

  .mini-pill {
    font-size: 10px;
    font-weight: 700;
    color: #fff;
    padding: 2px 6px;
    border-radius: 6px;
  }

  .route-tabs {
    display: flex;
    gap: 6px;
    overflow-x: auto;
    padding-bottom: 2px;
  }

  .plan-tab {
    flex: 1;
    min-width: 96px;
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 2px;
    padding: 8px 10px;
    border-radius: 14px;
    border: 1.5px solid rgba(100, 116, 155, 0.22);
    background: rgba(100, 116, 155, 0.07);
    color: inherit;
    cursor: pointer;
    transition: all 180ms var(--m3-easing-standard);
  }

  .plan-tab.active {
    border-color: #2563eb;
    background: rgba(37, 99, 235, 0.13);
  }

  .plan-tag {
    font-size: 10px;
    font-weight: 700;
    color: #2563eb;
  }

  :global(:root[data-theme='dark']) .plan-tag {
    color: #93c5fd;
  }

  .plan-tab strong {
    font-size: 14px;
  }

  .plan-meta {
    font-size: 10.5px;
    opacity: 0.72;
  }

  .route-detail {
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding-right: 2px;
  }

  .leg-card {
    padding: 10px 12px;
    border-radius: 14px;
    background: rgba(100, 116, 155, 0.09);
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .leg-head {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px;
    font-size: 11.5px;
  }

  .line-badge {
    color: #fff;
    font-weight: 700;
    padding: 2px 7px;
    border-radius: 7px;
    font-size: 11px;
  }

  .leg-dir {
    font-weight: 600;
    opacity: 0.78;
  }

  .short-chip {
    font-size: 10px;
    font-weight: 700;
    padding: 2px 6px;
    border-radius: 6px;
    background: rgba(217, 119, 6, 0.16);
    color: #b45309;
    border: 1px solid rgba(217, 119, 6, 0.35);
  }

  :global(:root[data-theme='dark']) .short-chip {
    color: #fcd34d;
  }

  .leg-stat {
    margin-left: auto;
    opacity: 0.75;
    font-size: 11px;
  }

  .leg-endpoints {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 13px;
    font-weight: 600;
  }

  .st-link {
    border: 0;
    background: transparent;
    color: inherit;
    font-weight: 700;
    padding: 0;
    cursor: pointer;
    text-decoration: underline dotted rgba(128, 140, 170, 0.5);
  }

  .leg-time {
    margin-left: auto;
    font-size: 11.5px;
    opacity: 0.75;
  }

  .track-btn {
    align-self: flex-start;
    border: 0;
    border-radius: 999px;
    padding: 5px 10px;
    background: #1d4ed8;
    color: #fff;
    font-size: 11.5px;
    font-weight: 600;
    cursor: pointer;
  }

  .xfer-row {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 8px 10px;
    border-radius: 12px;
    background: rgba(37, 99, 235, 0.08);
    border-left: 3px solid #2563eb;
    font-size: 12px;
  }

  .xfer-row.long {
    background: rgba(217, 119, 6, 0.12);
    border-left-color: #d97706;
  }

  .xfer-row.virtual {
    background: rgba(220, 38, 38, 0.12);
    border-left-color: #dc2626;
  }

  .xfer-text {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .xfer-text span {
    font-size: 11px;
    opacity: 0.78;
  }

  @media (max-width: 767px) {
    .route-panel {
      top: auto;
      left: 0;
      right: 0;
      bottom: calc(62px + env(safe-area-inset-bottom, 0px));
      width: 100%;
      max-height: 70vh;
      border-radius: 24px 24px 0 0;
      transform: translateY(115%);
      opacity: 0;
      pointer-events: none;
    }

    .route-panel.mobile-open {
      transform: translateY(0);
      opacity: 1;
      pointer-events: auto;
    }

    .sheet-handle-row {
      display: flex;
      align-items: center;
      justify-content: center;
      position: relative;
      padding-bottom: 4px;
    }

    .sheet-handle {
      width: 38px;
      height: 4px;
      border-radius: 999px;
      background: rgba(128, 140, 170, 0.45);
    }

    .mobile-close {
      position: absolute;
      right: 0;
      border: 0;
      background: transparent;
      color: #2563eb;
      font-size: 12.5px;
      font-weight: 700;
      cursor: pointer;
    }
  }
</style>
