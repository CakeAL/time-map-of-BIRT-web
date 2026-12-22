<script lang="ts">
  import { appState } from '../core/layerStore.svelte';
  import type {
    LineInfo,
    NetworkData,
    RouteLegSummary,
    RouteSegmentDetail,
    StationInfo,
  } from '../core/types';
  import { formatClockHM, formatDistanceKm, formatDurationMin } from './formatters';
  import Icon from './Icon.svelte';
  import { buildM3StyleVars, contrastOnHex } from './theme/m3Dynamic';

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

  // Mobile draggable M3 Bottom Sheet state (0 = expanded 74vh, 1 = half 46vh)
  let sheetHeightVh = $state(62);
  let dragStartY = 0;
  let dragStartH = 62;
  let isDraggingSheet = $state(false);

  // Sync input values cleanly whenever origin/destination IDs change (fixes blank input bug!)
  $effect(() => {
    const oid = appState.originStationId;
    if (activeInput !== 'origin') {
      originQuery = oid !== null ? (net.stations[oid]?.name ?? '') : '';
    }
  });

  $effect(() => {
    const did = appState.destinationStationId;
    if (activeInput !== 'dest') {
      destQuery = did !== null ? (net.stations[did]?.name ?? '') : '';
    }
  });

  const primaryRouteColor = $derived.by(() => {
    const firstLeg = appState.activeRoute?.legs[0];
    if (!firstLeg) return '#0B173B';
    return lineMap.get(firstLeg.lineCode)?.color ?? '#0B173B';
  });

  const m3Style = $derived(buildM3StyleVars(primaryRouteColor, appState.darkMode));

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
        if (matches.length >= 10) break;
      }
    }
    return matches;
  });

  // Precompute clean timeline steps (no {@const} needed -> 0 Svelte 5 warnings!)
  type TimelineItem =
    | { kind: 'transfer'; seg: RouteSegmentDetail; stationName: string; mins: number }
    | {
        kind: 'leg';
        leg: RouteLegSummary;
        lineName: string;
        lineColor: string;
        fromName: string;
        toName: string;
        terminusName: string;
      };

  const timelineItems = $derived.by((): TimelineItem[] => {
    const plan = appState.activeRoute;
    if (!plan) return [];
    const items: TimelineItem[] = [];
    let legIdx = 0;
    let i = 0;
    while (i < plan.segments.length) {
      const seg = plan.segments[i];
      if (seg.kind === 'transfer') {
        items.push({
          kind: 'transfer',
          seg,
          stationName: net.stations[seg.fromStationId]?.name ?? '',
          mins: Math.max(1, Math.round(seg.durationSec / 60)),
        });
        i++;
      } else {
        const lineCode = seg.lineCode;
        while (
          i < plan.segments.length &&
          plan.segments[i].kind === 'ride' &&
          plan.segments[i].lineCode === lineCode
        ) {
          i++;
        }
        const leg = plan.legs[legIdx++];
        if (leg) {
          const lInfo = lineMap.get(leg.lineCode);
          items.push({
            kind: 'leg',
            leg,
            lineName: lInfo?.name ?? leg.lineCode,
            lineColor: appState.darkMode ? (lInfo?.darkColor ?? '#60a5fa') : (lInfo?.color ?? '#1d4ed8'),
            fromName: net.stations[leg.fromStationId]?.name ?? '',
            toName: net.stations[leg.toStationId]?.name ?? '',
            terminusName:
              leg.terminusStationId !== undefined
                ? (net.stations[leg.terminusStationId]?.name ?? '')
                : '',
          });
        }
      }
    }
    return items;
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

  function badgeColor(code: string): string {
    const l = lineMap.get(code);
    return appState.darkMode ? (l?.darkColor ?? '#60a5fa') : (l?.color ?? '#1d4ed8');
  }

  function badgeShort(code: string): string {
    return lineMap.get(code)?.shortName ?? code;
  }

  function closeMobileSheet() {
    appState.showRoutePanel = false;
    if (appState.activeMobileTab === 'route') appState.activeMobileTab = 'map';
  }

  function onSheetHandleDown(e: PointerEvent) {
    isDraggingSheet = true;
    dragStartY = e.clientY;
    dragStartH = sheetHeightVh;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  }

  function onSheetHandleMove(e: PointerEvent) {
    if (!isDraggingSheet) return;
    const dy = dragStartY - e.clientY;
    const deltaVh = (dy / window.innerHeight) * 100;
    sheetHeightVh = Math.max(24, Math.min(82, dragStartH + deltaVh));
  }

  function onSheetHandleUp() {
    if (!isDraggingSheet) return;
    isDraggingSheet = false;
    if (sheetHeightVh < 32) {
      closeMobileSheet();
      sheetHeightVh = 62;
    } else if (sheetHeightVh < 54) {
      sheetHeightVh = 44;
    } else {
      sheetHeightVh = 74;
    }
  }
</script>

<aside
  class={[
    'route-panel',
    {
      'mobile-open': appState.showRoutePanel,
      'desktop-closed': !appState.showRoutePanel,
      dragging: isDraggingSheet,
    },
  ]}
  style={`${m3Style};--sheet-h:${sheetHeightVh}vh`}
  aria-label="路线规划面板"
>
  <!-- Mobile M3 Draggable Handle -->
  <div
    class="sheet-handle-row"
    role="slider"
    tabindex="0"
    aria-label="拖拽调整面板高度"
    aria-valuenow={Math.round(sheetHeightVh)}
    onpointerdown={onSheetHandleDown}
    onpointermove={onSheetHandleMove}
    onpointerup={onSheetHandleUp}
    onpointercancel={onSheetHandleUp}
  >
    <div class="sheet-handle"></div>
    <button class="mobile-close" onclick={closeMobileSheet}>收起</button>
  </div>

  <div class="search-box">
    <div class="inputs-col">
      <div class={['field', { focused: activeInput === 'origin' }]}>
        <span class="dot origin"></span>
        <input
          type="text"
          placeholder="输入起点站（或点击地图站点）"
          bind:value={originQuery}
          onfocus={() => (activeInput = 'origin')}
        />
      </div>
      <div class={['field', { focused: activeInput === 'dest' }]}>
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
      <button class="round-btn" onclick={onSwap} title="互换起终点" aria-label="互换起终点">
        <Icon name="swap" size={18} />
      </button>
      {#if appState.originStationId !== null || appState.destinationStationId !== null}
        <button
          class="round-btn clear"
          onclick={() => appState.clearRoute()}
          title="清除路线"
          aria-label="清除路线"
        >
          <Icon name="close" size={17} />
        </button>
      {/if}
    </div>
  </div>

  {#if activeInput && filteredStations.length > 0}
    <ul class="suggestions">
      {#each filteredStations as st (st.id)}
        <li>
          <button onclick={() => pickStation(st)}>
            <span class="sug-name">{st.name}</span>
            <span class="sug-lines">
              {#each st.lines.slice(0, 3) as lc (lc)}
                <span
                  class="mini-pill"
                  style:background={badgeColor(lc)}
                  style:color={contrastOnHex(badgeColor(lc))}
                >{badgeShort(lc)}</span>
              {/each}
            </span>
          </button>
        </li>
      {/each}
    </ul>
  {/if}

  {#if appState.routes.length > 0}
    <div class="route-tabs">
      {#each appState.routes as plan, idx (plan.id)}
        <button
          class={['plan-tab', { active: appState.activeRouteIndex === idx }]}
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

    {#if timelineItems.length > 0}
      <div class="route-detail">
        {#each timelineItems as item, idx (idx)}
          {#if item.kind === 'transfer'}
            <div
              class={[
                'xfer-row',
                { long: Boolean(item.seg.isLongTransfer), virtual: Boolean(item.seg.isVirtualTransfer) },
              ]}
            >
              <Icon name={item.seg.isVirtualTransfer ? 'walk' : 'transfer'} size={18} />
              <div class="xfer-text">
                <strong>
                  {item.stationName}
                  {item.seg.isVirtualTransfer
                    ? ' · 出站虚拟换乘'
                    : item.seg.isLongTransfer
                      ? ' · 长距离换乘'
                      : ' · 站内换乘'}
                </strong>
                <span class="tabular-nums">
                  步行约 {item.mins} 分钟 · {item.seg.distanceMeters} m
                </span>
              </div>
            </div>
          {:else}
            <div class="leg-card" style:--leg-col={item.lineColor}>
              <div class="leg-accent"></div>
              <div class="leg-content">
                <div class="leg-head">
                  <span
                    class="line-badge"
                    style:background={item.lineColor}
                    style:color={contrastOnHex(item.lineColor)}
                  >{item.lineName}</span>
                  {#if item.leg.direction}
                    <span class="leg-dir">{item.leg.direction}</span>
                  {/if}
                  {#if item.leg.isShortTurn && item.terminusName}
                    <span class="short-chip">区间→{item.terminusName}</span>
                  {/if}
                  <span class="leg-stat tabular-nums">
                    {item.leg.stopCount}站 · {formatDurationMin(item.leg.durationSec)} · {formatDistanceKm(item.leg.distanceMeters)}
                  </span>
                </div>

                <div class="leg-endpoints">
                  <button class="st-link" onclick={() => onFocusStation(item.leg.fromStationId)}>
                    {item.fromName}
                  </button>
                  <Icon name="arrow_right" size={16} />
                  <button class="st-link" onclick={() => onFocusStation(item.leg.toStationId)}>
                    {item.toName}
                  </button>
                  {#if item.leg.departSec !== undefined && item.leg.arriveSec !== undefined}
                    <span class="leg-time tabular-nums">
                      {formatClockHM(item.leg.departSec)}–{formatClockHM(item.leg.arriveSec)}
                    </span>
                  {/if}
                </div>

                {#if item.leg.tripIndex !== undefined}
                  <button
                    class="track-btn"
                    onclick={() => onTrackTrip(item.leg.tripIndex!, item.leg.departSec)}
                  >
                    <Icon name="train" size={15} />
                    <span>追踪这趟列车</span>
                  </button>
                {/if}
              </div>
            </div>
          {/if}
        {/each}
      </div>
    {/if}
  {/if}
</aside>

<style>
  .route-panel {
    position: fixed;
    top: 16px;
    left: 16px;
    z-index: 38;
    width: 356px;
    max-height: calc(100vh - 110px);
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 14px;
    border-radius: 26px;
    background: var(--md-surface-container);
    color: var(--md-on-surface);
    border: 1px solid var(--md-outline-variant);
    box-shadow: 0 14px 38px rgba(8, 16, 40, 0.2);
    transition:
      background-color 260ms var(--m3-easing-standard),
      transform 280ms var(--m3-easing-emphasized-decel),
      opacity 220ms;
  }

  @media (min-width: 768px) {
    .route-panel.desktop-closed {
      transform: translateX(-115%);
      opacity: 0;
      pointer-events: none;
    }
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
    gap: 7px;
  }

  .field {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 0 14px;
    height: 40px;
    border-radius: 999px;
    background: var(--md-surface-highest);
    border: 1.5px solid transparent;
    transition: border-color 180ms var(--m3-easing-standard);
  }

  .field.focused {
    border-color: var(--md-primary);
  }

  .field input {
    flex: 1;
    border: 0;
    background: transparent;
    color: var(--md-on-surface);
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
    gap: 7px;
  }

  .round-btn {
    width: 38px;
    height: 38px;
    border-radius: 999px;
    border: 0;
    background: var(--md-secondary-container);
    color: var(--md-on-secondary-container);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    transition: transform 160ms var(--m3-easing-standard);
  }

  .round-btn:active {
    transform: scale(0.92);
  }

  .round-btn.clear {
    background: rgba(220, 38, 38, 0.14);
    color: #dc2626;
  }

  .suggestions {
    list-style: none;
    margin: 0;
    padding: 6px;
    border-radius: 18px;
    background: var(--md-surface-low);
    border: 1px solid var(--md-outline-variant);
    max-height: 230px;
    overflow-y: auto;
  }

  .suggestions button {
    width: 100%;
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 9px 12px;
    border: 0;
    border-radius: 12px;
    background: transparent;
    color: var(--md-on-surface);
    cursor: pointer;
    font-size: 13px;
  }

  .suggestions button:hover {
    background: var(--md-secondary-container);
  }

  .sug-lines {
    display: flex;
    gap: 4px;
  }

  .mini-pill {
    font-size: 10px;
    font-weight: 700;
    color: #fff;
    padding: 2px 7px;
    border-radius: 999px;
  }

  .route-tabs {
    display: flex;
    gap: 8px;
    overflow-x: auto;
    padding-bottom: 2px;
  }

  .plan-tab {
    flex: 1;
    min-width: 104px;
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 2px;
    padding: 10px 12px;
    border-radius: 18px;
    border: 1.5px solid var(--md-outline-variant);
    background: var(--md-surface-low);
    color: var(--md-on-surface);
    cursor: pointer;
    transition: all 200ms var(--m3-easing-standard);
  }

  .plan-tab.active {
    border-color: var(--md-primary);
    background: var(--md-primary-container);
    color: var(--md-on-primary-container);
  }

  .plan-tag {
    font-size: 10.5px;
    font-weight: 700;
    color: var(--md-primary);
  }

  .plan-tab.active .plan-tag {
    color: var(--md-on-primary-container);
  }

  .plan-tab strong {
    font-size: 15px;
  }

  .plan-meta {
    font-size: 10.5px;
    opacity: 0.78;
  }

  .route-detail {
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding-right: 2px;
  }

  .leg-card {
    display: flex;
    border-radius: 18px;
    overflow: hidden;
    background: var(--md-surface-low);
    border: 1px solid var(--md-outline-variant);
  }

  .leg-accent {
    width: 5px;
    flex-shrink: 0;
    background: var(--leg-col);
  }

  .leg-content {
    flex: 1;
    padding: 10px 12px;
    display: flex;
    flex-direction: column;
    gap: 7px;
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
    padding: 2px 8px;
    border-radius: 999px;
    font-size: 11px;
  }

  .leg-dir {
    font-weight: 600;
    color: var(--md-on-surface-variant);
  }

  .short-chip {
    font-size: 10px;
    font-weight: 700;
    padding: 2px 7px;
    border-radius: 999px;
    border: 1.5px solid #eab308;
    color: var(--md-on-surface);
  }

  .leg-stat {
    margin-left: auto;
    color: var(--md-on-surface-variant);
    font-size: 11px;
  }

  .leg-endpoints {
    display: flex;
    align-items: center;
    gap: 4px;
    font-size: 13.5px;
    font-weight: 600;
  }

  .st-link {
    border: 0;
    background: transparent;
    color: var(--md-on-surface);
    font-weight: 700;
    padding: 0;
    cursor: pointer;
    text-decoration: underline dotted var(--md-outline);
  }

  .leg-time {
    margin-left: auto;
    font-size: 11.5px;
    color: var(--md-on-surface-variant);
  }

  .track-btn {
    align-self: flex-start;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    border: 0;
    border-radius: 999px;
    padding: 6px 12px;
    background: var(--md-primary-container);
    color: var(--md-on-primary-container);
    font-size: 11.5px;
    font-weight: 700;
    cursor: pointer;
    transition: transform 150ms var(--m3-easing-standard);
  }

  .track-btn:active {
    transform: scale(0.95);
  }

  .xfer-row {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 9px 12px;
    border-radius: 16px;
    background: var(--md-secondary-container);
    color: var(--md-on-secondary-container);
    font-size: 12px;
  }

  .xfer-row.long {
    background: rgba(217, 119, 6, 0.16);
    color: var(--md-on-surface);
    border: 1px solid rgba(217, 119, 6, 0.4);
  }

  .xfer-row.virtual {
    background: rgba(220, 38, 38, 0.14);
    color: var(--md-on-surface);
    border: 1px solid rgba(220, 38, 38, 0.4);
  }

  .xfer-text {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .xfer-text span {
    font-size: 11px;
    opacity: 0.8;
  }

  @media (max-width: 767px) {
    .route-panel {
      top: auto;
      left: 0;
      right: 0;
      bottom: calc(72px + env(safe-area-inset-bottom, 0px));
      width: 100%;
      height: var(--sheet-h, 62vh);
      max-height: 82vh;
      border-radius: 28px 28px 0 0;
      transform: translateY(115%);
      opacity: 0;
      pointer-events: none;
    }

    .route-panel.dragging {
      transition: none;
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
      padding: 6px 0 8px;
      touch-action: none;
      cursor: grab;
    }

    .sheet-handle {
      width: 36px;
      height: 4px;
      border-radius: 999px;
      background: var(--md-outline);
      opacity: 0.55;
    }

    .mobile-close {
      position: absolute;
      right: 4px;
      border: 0;
      background: transparent;
      color: var(--md-primary);
      font-size: 12.5px;
      font-weight: 700;
      cursor: pointer;
    }
  }
</style>
