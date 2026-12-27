<script lang="ts">
  import { tick, untrack } from 'svelte';
  import { appState } from '../core/layerStore.svelte';
  import type {
    LineInfo,
    NetworkData,
    RouteLegSummary,
    RouteSegmentDetail,
    RouteStageSummary,
    StationInfo,
  } from '../core/types';
  import {
    AI_QUATREFOIL_PATH,
    AI_QUATREFOIL_VIEWBOX,
    AI_RAILWAY_STATION_PATH,
    AI_SUBURBAN_TIME_SHIELD_PATH,
    AI_SUBURBAN_TIME_SHIELD_VIEWBOX,
    AI_TRANSFER_ARROW_BODY_1,
    AI_TRANSFER_ARROW_BODY_2,
    AI_TRANSFER_ARROW_COLOR,
    AI_TRANSFER_ARROW_WING_1,
    AI_TRANSFER_ARROW_WING_2,
  } from './aiSymbols';
  import { formatClockHM, formatDistanceKm, formatDurationMin } from './formatters';
  import Icon from './Icon.svelte';
  import { buildM3StyleVars, contrastOnHex } from './theme/m3Dynamic';

  interface Props {
    net: NetworkData;
    lineMap: Map<string, LineInfo>;
    onSelectOrigin: (id: number) => void;
    onSelectDest: (id: number) => void;
    onSelectWaypoint: (index: number, id: number | null) => void;
    onAddNextStopSlot: () => void;
    onRemoveWaypoint: (index: number) => void;
    onRemoveDest: () => void;
    onSwap: () => void;
    onSelectRoute: (idx: number) => void;
    onTrackTrip: (tripIdx: number, departSec?: number) => void;
    onFocusStation: (id: number) => void;
    onChangeRouteTime: (sec: number) => void;
    onResetNow: () => void;
    onExportScreenshot: () => Promise<void>;
  }

  let {
    net,
    lineMap,
    onSelectOrigin,
    onSelectDest,
    onSelectWaypoint,
    onAddNextStopSlot,
    onRemoveWaypoint,
    onRemoveDest,
    onSwap,
    onSelectRoute,
    onTrackTrip,
    onFocusStation,
    onChangeRouteTime,
    onResetNow,
    onExportScreenshot,
  }: Props = $props();

  const departHHMM = $derived.by(() => {
    const wrapped = ((Math.floor(appState.clockSec) % 86400) + 86400) % 86400;
    const hh = Math.floor(wrapped / 3600);
    const mm = Math.floor((wrapped % 3600) / 60);
    return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
  });

  function handleTimeInput(e: Event) {
    const val = (e.currentTarget as HTMLInputElement).value;
    if (!val || !val.includes(':')) return;
    const [hStr, mStr] = val.split(':');
    const h = Number(hStr);
    const m = Number(mStr);
    if (!Number.isFinite(h) || !Number.isFinite(m)) return;
    onChangeRouteTime(h * 3600 + m * 60);
  }

  function handleResetNow() {
    onResetNow();
  }

  type ActiveInputSlot =
    | { kind: 'origin' }
    | { kind: 'dest' }
    | { kind: 'waypoint'; index: number }
    | null;

  let activeInput = $state<ActiveInputSlot>(null);
  let originQuery = $state('');
  let waypointQueries = $state<string[]>([]);
  let destQuery = $state('');
  let destInputEl = $state<HTMLInputElement | null>(null);
  let expandedLegs = $state<Record<number, boolean>>({});
  let exportState = $state<'idle' | 'busy' | 'done'>('idle');
  let exportResetTimer: ReturnType<typeof setTimeout> | null = null;

  async function handleExportClick() {
    if (exportState === 'busy') return;
    exportState = 'busy';
    try {
      await onExportScreenshot();
      exportState = 'done';
      if (exportResetTimer) clearTimeout(exportResetTimer);
      exportResetTimer = setTimeout(() => {
        exportState = 'idle';
        exportResetTimer = null;
      }, 2200);
    } catch (err) {
      console.error('Export route screenshot failed:', err);
      exportState = 'idle';
    }
  }

  async function handleAddNextStopClick() {
    onAddNextStopSlot();
    await tick();
    activeInput = { kind: 'dest' };
    destInputEl?.focus();
  }

  // Reset expanded legs when active route changes
  $effect(() => {
    void appState.activeRoute?.id;
    expandedLegs = {};
  });

  function toggleLegExpand(idx: number) {
    expandedLegs = { ...expandedLegs, [idx]: !expandedLegs[idx] };
  }

  // Mobile draggable M3 Bottom Sheet state (half 46vh / default 68vh / expanded 78vh)
  let sheetHeightVh = $state(68);
  let dragStartY = 0;
  let dragStartH = 68;
  let dragStartTime = 0;
  let isDraggingSheet = $state(false);
  let resetHeightTimer: ReturnType<typeof setTimeout> | null = null;

  // Always sync input text cleanly whenever origin/waypoint/destination IDs change externally
  // Use untrack for activeInput so focusing/typing in the input never retriggers this effect and clears focus state.
  $effect(() => {
    const oid = appState.originStationId;
    originQuery = oid !== null ? (net.stations[oid]?.name ?? '') : '';
    untrack(() => {
      if (activeInput?.kind === 'origin') activeInput = null;
    });
  });

  $effect(() => {
    const wps = appState.waypointStationIds;
    waypointQueries = wps.map((id) => (id !== null ? (net.stations[id]?.name ?? '') : ''));
    untrack(() => {
      if (activeInput?.kind === 'waypoint' && activeInput.index >= wps.length) {
        activeInput = null;
      }
    });
  });

  $effect(() => {
    const did = appState.destinationStationId;
    destQuery = did !== null ? (net.stations[did]?.name ?? '') : '';
    untrack(() => {
      if (activeInput?.kind === 'dest' && did !== null) activeInput = null;
    });
  });

  const primaryRouteColor = $derived.by(() => {
    const firstLeg = appState.activeRoute?.legs[0];
    if (!firstLeg) return '#0B173B';
    return lineMap.get(firstLeg.lineCode)?.color ?? '#0B173B';
  });

  const m3Style = $derived(buildM3StyleVars(primaryRouteColor, appState.darkMode));

  const filteredStations = $derived.by(() => {
    const raw =
      activeInput?.kind === 'origin'
        ? originQuery
        : activeInput?.kind === 'dest'
          ? destQuery
          : activeInput?.kind === 'waypoint'
            ? (waypointQueries[activeInput.index] ?? '')
            : '';
    const q = raw.trim().toLowerCase();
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

  // Precompute clean timeline steps (including multi-stage headers when A -> B -> C -> D!)
  type TimelineItem =
    | {
        kind: 'stage';
        stage: RouteStageSummary;
        fromName: string;
        toName: string;
      }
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
    const hasStages = Boolean(plan.stages && plan.stages.length > 1);
    const stageBySegStart = new Map<number, RouteStageSummary>();
    if (hasStages && plan.stages) {
      for (const st of plan.stages) stageBySegStart.set(st.segStart, st);
    }

    let legIdx = 0;
    let i = 0;
    while (i < plan.segments.length) {
      const stageHead = stageBySegStart.get(i);
      if (stageHead) {
        items.push({
          kind: 'stage',
          stage: stageHead,
          fromName: net.stations[stageHead.fromStationId]?.name ?? '',
          toName: net.stations[stageHead.toStationId]?.name ?? '',
        });
      }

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
        const tripIndex = seg.tripIndex;
        const stageLimit =
          hasStages && plan.stages
            ? (plan.stages.find((s) => i >= s.segStart && i < s.segEnd)?.segEnd ?? plan.segments.length)
            : plan.segments.length;
        while (
          i < stageLimit &&
          plan.segments[i].kind === 'ride' &&
          (plan.segments[i].lineCode === lineCode ||
            (tripIndex !== undefined && plan.segments[i].tripIndex === tripIndex))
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
    if (activeInput?.kind === 'origin') {
      originQuery = st.name;
      onSelectOrigin(st.id);
    } else if (activeInput?.kind === 'dest') {
      destQuery = st.name;
      onSelectDest(st.id);
    } else if (activeInput?.kind === 'waypoint') {
      const idx = activeInput.index;
      waypointQueries = waypointQueries.map((v, k) => (k === idx ? st.name : v));
      onSelectWaypoint(idx, st.id);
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
    if ((e.target as HTMLElement | null)?.closest('button')) return;
    if (resetHeightTimer) {
      clearTimeout(resetHeightTimer);
      resetHeightTimer = null;
    }
    isDraggingSheet = true;
    dragStartY = e.clientY;
    dragStartH = sheetHeightVh;
    dragStartTime = performance.now();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  }

  function onSheetHandleMove(e: PointerEvent) {
    if (!isDraggingSheet) return;
    const dy = dragStartY - e.clientY;
    const deltaVh = (dy / window.innerHeight) * 100;
    sheetHeightVh = Math.max(18, Math.min(82, dragStartH + deltaVh));
  }

  function onSheetHandleUp(e: PointerEvent) {
    if (!isDraggingSheet) return;
    isDraggingSheet = false;
    const dy = e.clientY - dragStartY;
    const dt = Math.max(1, performance.now() - dragStartTime);
    const velPxPerMs = dy / dt;

    if (sheetHeightVh < 32 || (velPxPerMs > 0.55 && dy > 48)) {
      closeMobileSheet();
      // Keep current sheetHeightVh while animating off-screen so height never jumps & flickers!
      resetHeightTimer = setTimeout(() => {
        if (!appState.showRoutePanel) sheetHeightVh = 68;
        resetHeightTimer = null;
      }, 320);
    } else if (sheetHeightVh < 54) {
      sheetHeightVh = 46;
    } else {
      sheetHeightVh = 78;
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

  <div class="panel-scroll">
  <div class="search-box">
    <div class="inputs-col">
      <div class={['field', { focused: activeInput?.kind === 'origin' }]}>
        <span class="dot origin"></span>
        <input
          type="text"
          placeholder="输入起点站（或点击地图站点）"
          bind:value={originQuery}
          onfocus={() => (activeInput = { kind: 'origin' })}
          oninput={() => (activeInput = { kind: 'origin' })}
          onkeydown={(e) => {
            if (e.key === 'Escape') activeInput = null;
            else if (e.key === 'Enter' && activeInput?.kind === 'origin' && filteredStations.length > 0) {
              pickStation(filteredStations[0]);
            }
          }}
        />
      </div>

      {#each appState.waypointStationIds as _wpId, wIdx (wIdx)}
        <div
          class={[
            'field waypoint-field',
            { focused: activeInput?.kind === 'waypoint' && activeInput.index === wIdx },
          ]}
        >
          <span class="wp-badge tabular-nums">{wIdx + 1}</span>
          <input
            type="text"
            placeholder={`输入途经站 ${wIdx + 1}`}
            value={waypointQueries[wIdx] ?? ''}
            onfocus={() => (activeInput = { kind: 'waypoint', index: wIdx })}
            oninput={(e) => {
              const val = (e.currentTarget as HTMLInputElement).value;
              waypointQueries = waypointQueries.map((v, k) => (k === wIdx ? val : v));
              activeInput = { kind: 'waypoint', index: wIdx };
            }}
            onkeydown={(e) => {
              if (e.key === 'Escape') activeInput = null;
              else if (
                e.key === 'Enter' &&
                activeInput?.kind === 'waypoint' &&
                activeInput.index === wIdx &&
                filteredStations.length > 0
              ) {
                pickStation(filteredStations[0]);
              }
            }}
          />
          <button
            class="wp-remove-btn"
            onclick={() => onRemoveWaypoint(wIdx)}
            title={`移除途经站 ${wIdx + 1}`}
            aria-label={`移除途经站 ${wIdx + 1}`}
          >
            <Icon name="close" size={14} />
          </button>
        </div>
      {/each}

      <div
        class={[
          'field',
          {
            focused: activeInput?.kind === 'dest',
            'waypoint-field': appState.waypointStationIds.length > 0,
          },
        ]}
      >
        <span class="dot dest"></span>
        <input
          bind:this={destInputEl}
          type="text"
          placeholder={appState.waypointStationIds.length > 0 ? '输入下一站 / 终点站' : '输入终点站'}
          bind:value={destQuery}
          onfocus={() => (activeInput = { kind: 'dest' })}
          oninput={() => (activeInput = { kind: 'dest' })}
          onkeydown={(e) => {
            if (e.key === 'Escape') activeInput = null;
            else if (e.key === 'Enter' && activeInput?.kind === 'dest' && filteredStations.length > 0) {
              pickStation(filteredStations[0]);
            }
          }}
        />
        {#if appState.waypointStationIds.length > 0}
          <button
            class="wp-remove-btn"
            onclick={onRemoveDest}
            title="删除最后一个终点站（上一途经站变为终点）"
            aria-label="删除最后一个终点站"
          >
            <Icon name="close" size={14} />
          </button>
        {/if}
      </div>
    </div>
    <div class="swap-col">
      <button
        class="round-btn"
        onclick={onSwap}
        title={appState.waypointStationIds.length > 0 ? '反转全程顺序' : '互换起终点'}
        aria-label={appState.waypointStationIds.length > 0 ? '反转全程顺序' : '互换起终点'}
      >
        <Icon name="swap" size={18} />
      </button>
      {#if appState.originStationId !== null || appState.destinationStationId !== null || appState.waypointStationIds.length > 0}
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

  <!-- Multi-stop & Screenshot Export Utility Strip -->
  {#if appState.originStationId !== null || appState.destinationStationId !== null}
    <div class="route-quick-bar">
      <button
        class="quick-pill"
        onclick={handleAddNextStopClick}
        title="继续添加下一站，规划 A → B → C → D 多段路程"
      >
        <Icon name="add" size={15} />
        <span>添加下一站</span>
      </button>

      {#if appState.activeRoute}
        <button
          class={['quick-pill export', { done: exportState === 'done' }]}
          onclick={handleExportClick}
          disabled={exportState === 'busy'}
          title="导出含矢量路线图与完整行程的高清长截图 PNG"
        >
          <Icon name={exportState === 'done' ? 'check' : 'download'} size={15} />
          <span>
            {exportState === 'busy'
              ? '生成中…'
              : exportState === 'done'
                ? '已保存截图'
                : '下载路线截图'}
          </span>
        </button>
      {/if}
    </div>
  {/if}

  <!-- Departure Time (当前 + persistent 此刻 reset button) & Weekday/Weekend Selector -->
  <div class="depart-controls">
    <label class="time-chip" title="调整出发时刻，重新计算最近班次与候车时间">
      <Icon name="timer" size={14} />
      <span class="time-prefix">当前</span>
      <input
        type="time"
        class="time-input tabular-nums"
        value={departHHMM}
        oninput={handleTimeInput}
        aria-label="当前出发时刻"
      />
    </label>

    <button class="now-reset-btn" onclick={handleResetNow} title="恢复为当前真实时刻与今日日历">
      此刻
    </button>

    <div class="cal-seg" role="group" aria-label="日历类型">
      <button
        class={['cal-btn', { active: appState.calendar === 'weekday' }]}
        onclick={() => (appState.calendar = 'weekday')}
      >
        平日
      </button>
      <button
        class={['cal-btn', { active: appState.calendar === 'weekend' }]}
        onclick={() => (appState.calendar = 'weekend')}
      >
        双休日
      </button>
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
    <div
      class={['route-tabs', { 'is-scroll': appState.routes.length > 3 }]}
      style:--tab-cnt={Math.min(3, appState.routes.length)}
    >
      {#each appState.routes as plan, idx (plan.id)}
        <button
          class={['plan-tab', { active: appState.activeRouteIndex === idx }]}
          onclick={() => onSelectRoute(idx)}
        >
          <div class="plan-top-row">
            <span class={['plan-tag', { through: plan.legs.some((l) => l.isThrough) }]}>{plan.tag}</span>
            <span class="fare-pill tabular-nums">{plan.fareYuan === 0 ? '¥0' : `¥${plan.fareYuan}`}</span>
          </div>
          <strong class="plan-dur tabular-nums">{formatDurationMin(plan.totalDurationSec)}</strong>
          <span class="plan-meta tabular-nums">
            {#if plan.isWalkOnly}
              步行 {plan.totalDistanceMeters}m
            {:else}
              {formatDistanceKm(plan.totalDistanceMeters)} · {plan.transferCount === 0 ? '直达' : `${plan.transferCount}换`}
            {/if}
          </span>
          {#if plan.legs.some((l) => l.serviceStatus === 'ended')}
            <span class="plan-sub meta-ended">{plan.legs.every((l) => l.serviceStatus === 'ended') ? '已结束营运' : '含已停运段'}</span>
          {:else if plan.legs.some((l) => l.serviceStatus === 'not_started')}
            <span class="plan-sub meta-not-started">未到首班</span>
          {:else if !plan.isWalkOnly && plan.totalWaitSec >= 60}
            <span class="plan-sub tabular-nums">另候车 {Math.round(plan.totalWaitSec / 60)} 分钟</span>
          {/if}
        </button>
      {/each}
    </div>

    {#if appState.activeRoute && !appState.activeRoute.isWalkOnly}
      <button
        type="button"
        role="switch"
        aria-checked={appState.onlyRouteTrains}
        class={['route-train-filter', { on: appState.onlyRouteTrains }]}
        onclick={() => (appState.onlyRouteTrains = !appState.onlyRouteTrains)}
        title="开启后，实时车辆图层仅显示当前规划路线需要乘坐的列车"
      >
        <span class="rtf-left">
          <Icon name="train" size={15} />
          <span class="rtf-label">仅显示所乘车辆</span>
        </span>
        <span class="m3-switch-track" aria-hidden="true">
          <span class="m3-switch-thumb"></span>
        </span>
      </button>
    {/if}

    {#if appState.activeRoute && appState.activeRoute.fareParts.some((p) => p.separate)}
      <div class="fare-breakdown-bar tabular-nums">
        <span class="fb-title">计费明细</span>
        <span class="fb-parts">
          {#each appState.activeRoute.fareParts as part, pi (pi)}
            {#if pi > 0} + {/if}
            <span class={['fb-item', { sep: Boolean(part.separate) }]}>{part.label} ¥{part.yuan}</span>
          {/each}
        </span>
      </div>
    {/if}

    {#if timelineItems.length > 0}
      <div class="route-detail">
        {#each timelineItems as item, idx (idx)}
          {#if item.kind === 'stage'}
            <div class="stage-banner">
              <div class="stage-title">
                <span class="stage-num tabular-nums">第 {item.stage.index + 1} 程</span>
                <strong>{item.fromName} → {item.toName}</strong>
              </div>
              <span class="stage-meta tabular-nums">
                {formatDurationMin(item.stage.durationSec)} · {formatClockHM(item.stage.departClockSec)}–{formatClockHM(item.stage.arriveClockSec)}
              </span>
            </div>
          {:else if item.kind === 'transfer'}
            <div
              class={[
                'xfer-row',
                { long: Boolean(item.seg.isLongTransfer), virtual: Boolean(item.seg.isVirtualTransfer) },
              ]}
            >
              <Icon name={item.seg.isVirtualTransfer ? 'walk' : 'transfer'} size={18} />
              <div class="xfer-text">
                <strong>
                  {#if appState.activeRoute?.isWalkOnly}
                    {item.stationName} → {net.stations[item.seg.toStationId]?.name} · 直接步行可达
                  {:else}
                    {item.stationName}
                    {item.seg.isVirtualTransfer
                      ? item.seg.fromStationId !== item.seg.toStationId
                        ? ' · 出站虚拟换乘'
                        : ' · 出站换乘'
                      : item.seg.isLongTransfer
                        ? ' · 长距离换乘'
                        : ' · 站内换乘'}
                  {/if}
                </strong>
                <span class="tabular-nums">
                  步行约 {item.mins} 分钟{#if item.seg.distanceMeters > 0} · {item.seg.distanceMeters} m{:else if item.seg.isEstimatedTransfer}（经验估算）{/if}
                </span>
              </div>
            </div>
          {:else}
            <div class={['leg-card', { ended: item.leg.serviceStatus === 'ended' }]} style:--leg-col={item.lineColor}>
              <div class="leg-accent"></div>
              <div class="leg-content">
                <div class="leg-head">
                  <span
                    class="line-badge"
                    style:background={item.lineColor}
                    style:color={contrastOnHex(item.lineColor)}
                  >{item.lineName}</span>
                  {#if item.leg.trainNo}
                    <span class="train-no-chip tabular-nums">{item.leg.trainNo}次</span>
                  {/if}
                  {#if item.leg.isThrough}
                    <span class="through-chip">{item.leg.planName || '房-9跨线车'}</span>
                  {/if}
                  {#if item.leg.direction}
                    <span class="leg-dir">{item.leg.direction}</span>
                  {/if}
                  {#if item.leg.isExpress}
                    <span class="express-chip">大站快车</span>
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
                      {#if item.leg.waitSec >= 60}<span class="wait-inline">候车{Math.round(item.leg.waitSec / 60)}分</span> · {/if}{formatClockHM(item.leg.departSec)}–{formatClockHM(item.leg.arriveSec)}
                    </span>
                  {:else if item.leg.serviceStatus === 'ended'}
                    <span
                      class="service-pill ended tabular-nums"
                      title={item.leg.serviceHintSec !== undefined
                        ? `末班车 ${formatClockHM(item.leg.serviceHintSec)} 已发车`
                        : '今日营运已结束'}
                    >
                      已结束营运{#if item.leg.serviceHintSec !== undefined} · 末班 {formatClockHM(item.leg.serviceHintSec)}{/if}
                    </span>
                  {:else if item.leg.serviceStatus === 'not_started'}
                    <span class="service-pill not-started tabular-nums">
                      未开行{#if item.leg.serviceHintSec !== undefined} · 首班 {formatClockHM(item.leg.serviceHintSec)}{/if}
                    </span>
                  {:else if item.leg.serviceStatus === 'gap'}
                    <span class="service-pill gap tabular-nums">
                      暂歇{#if item.leg.serviceHintSec !== undefined} · 下班 {formatClockHM(item.leg.serviceHintSec)}{/if}
                    </span>
                  {:else if item.leg.serviceStatus === 'no_timetable'}
                    <span class="service-pill muted">暂无时刻表</span>
                  {/if}
                </div>

                <div class="leg-actions">
                  {#if item.leg.tripIndex !== undefined}
                    <button
                      class="track-btn"
                      onclick={() => onTrackTrip(item.leg.tripIndex!, item.leg.departSec)}
                    >
                      <Icon name="train" size={15} />
                      <span>追踪这趟列车</span>
                    </button>
                  {/if}
                  {#if item.leg.stops.length >= 2}
                    <button
                      class="expand-stops-btn"
                      onclick={() => toggleLegExpand(idx)}
                      aria-expanded={Boolean(expandedLegs[idx])}
                    >
                      <span>{expandedLegs[idx] ? '收起逐站' : `展开 ${item.leg.stopCount} 站与用时`}</span>
                      <span class={['chev', { open: Boolean(expandedLegs[idx]) }]}>▾</span>
                    </button>
                  {/if}
                </div>

                <!-- Authentic BJMINI.ai-styled per-station vertical schematic (4-petal metro quatrefoil OR 6-lobe suburban shield & flower!) -->
                {#if expandedLegs[idx] && item.leg.stops.length >= 2}
                  <div
                    class={['ai-stops-list', { suburban: item.leg.lineCode.startsWith('SR_') }]}
                    style:--line-hex={item.lineColor}
                  >
                    {#each item.leg.stops as step, si (step.stationId)}
                      {#if si > 0}
                        <div class="ai-seg-row">
                          <div class="ai-rail-col">
                            <span
                              class={['ai-rail-line', { suburban: item.leg.lineCode.startsWith('SR_') }]}
                            ></span>
                            {#if item.leg.lineCode.startsWith('SR_')}
                              <span class="ai-sub-shield tabular-nums" title={`市郊区间约 ${step.intervalMin} 分钟`}>
                                <svg viewBox={AI_SUBURBAN_TIME_SHIELD_VIEWBOX} class="qf-svg" aria-hidden="true">
                                  <path
                                    d={AI_SUBURBAN_TIME_SHIELD_PATH}
                                    fill="var(--md-surface-low)"
                                    stroke="var(--line-hex)"
                                    stroke-width="1.65"
                                    stroke-linejoin="round"
                                  />
                                </svg>
                                <span class="qf-num">{step.intervalMin}</span>
                              </span>
                            {:else}
                              <span class="ai-quatrefoil tabular-nums" title={`区间约 ${step.intervalMin} 分钟`}>
                                <svg viewBox={AI_QUATREFOIL_VIEWBOX} class="qf-svg" aria-hidden="true">
                                  <path d={AI_QUATREFOIL_PATH} fill="var(--qf-fill)" />
                                </svg>
                                <span class="qf-num">{step.intervalMin}</span>
                              </span>
                            {/if}
                          </div>
                          <span class="ai-seg-hint tabular-nums">{step.intervalMin} 分钟{#if step.skippedCount && step.skippedCount > 0} · 越行 {step.skippedCount} 站{/if}</span>
                        </div>
                      {/if}
                      <button
                        class={['ai-stop-row', { terminal: si === 0 || si === item.leg.stops.length - 1 }]}
                        onclick={() => onFocusStation(step.stationId)}
                      >
                        <span class="ai-node-col">
                          {#if net.stations[step.stationId]?.symbolType === 'suburban_station' || net.stations[step.stationId]?.symbolType === 'metro_near_railway'}
                            <svg viewBox="0 0 32 32" class="ai-xfer-svg" aria-hidden="true">
                              <path
                                d={AI_RAILWAY_STATION_PATH}
                                fill="var(--md-surface-low)"
                                stroke="var(--line-hex)"
                                stroke-width="3.6"
                                stroke-linejoin="round"
                              />
                            </svg>
                          {:else if (net.stations[step.stationId]?.lines.length ?? 0) >= 2}
                            <svg viewBox="0 0 32 32" class="ai-xfer-svg" aria-hidden="true">
                              <circle cx="16" cy="16" r="12.2" fill="var(--md-surface-low)" stroke="var(--md-on-surface)" stroke-width="3.2" />
                              <path d={AI_TRANSFER_ARROW_BODY_1} fill="var(--md-surface-low)" stroke={AI_TRANSFER_ARROW_COLOR} stroke-width="0.6" />
                              <path d={AI_TRANSFER_ARROW_BODY_2} fill="var(--md-surface-low)" stroke={AI_TRANSFER_ARROW_COLOR} stroke-width="0.6" />
                              <path d={AI_TRANSFER_ARROW_WING_1} fill={AI_TRANSFER_ARROW_COLOR} />
                              <path d={AI_TRANSFER_ARROW_WING_2} fill={AI_TRANSFER_ARROW_COLOR} />
                            </svg>
                          {:else}
                            <span
                              class={[
                                'ai-station-dot',
                                { terminal: si === 0 || si === item.leg.stops.length - 1 },
                              ]}
                            ></span>
                          {/if}
                        </span>
                        <span class="ai-stop-name">{net.stations[step.stationId]?.name}</span>
                        {#if step.arrivalSec !== undefined}
                          <span class="ai-stop-time tabular-nums">{formatClockHM(step.arrivalSec)}</span>
                        {/if}
                      </button>
                    {/each}
                  </div>
                {/if}
              </div>
            </div>
          {/if}
        {/each}
      </div>
    {/if}
  {/if}
  </div>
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
    overflow: hidden;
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

  .panel-scroll {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    gap: 10px;
    overflow-y: auto;
    overflow-x: hidden;
    overscroll-behavior: contain;
    touch-action: pan-y;
    -webkit-overflow-scrolling: touch;
    padding-right: 2px;
    scrollbar-width: thin;
  }

  .search-box {
    display: flex;
    gap: 8px;
    align-items: center;
    flex-shrink: 0;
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

  .wp-badge {
    width: 17px;
    height: 17px;
    border-radius: 999px;
    background: #d97706;
    color: #ffffff;
    font-size: 10.5px;
    font-weight: 800;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }

  .waypoint-field {
    padding-right: 8px;
  }

  .wp-remove-btn {
    width: 24px;
    height: 24px;
    border-radius: 999px;
    border: 0;
    background: transparent;
    color: var(--md-on-surface-variant);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    flex-shrink: 0;
    transition: background 150ms, color 150ms;
  }

  .wp-remove-btn:hover {
    background: rgba(220, 38, 38, 0.12);
    color: #dc2626;
  }

  .route-quick-bar {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
  }

  .quick-pill {
    flex: 1;
    height: 30px;
    padding: 0 10px;
    border-radius: 999px;
    border: 1px dashed var(--md-outline-variant);
    background: var(--md-surface-low);
    color: var(--md-on-surface);
    font-size: 11.5px;
    font-weight: 700;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 4px;
    white-space: nowrap;
    cursor: pointer;
    transition: background 160ms, border-color 160ms, transform 120ms;
  }

  .quick-pill:hover:not(:disabled) {
    background: var(--md-secondary-container);
    border-style: solid;
    border-color: var(--md-primary);
  }

  .quick-pill:active:not(:disabled) {
    transform: scale(0.97);
  }

  .quick-pill:disabled {
    opacity: 0.48;
    cursor: not-allowed;
  }

  .quick-pill.export {
    border-style: solid;
    background: var(--md-secondary-container);
    color: var(--md-on-secondary-container);
    border-color: transparent;
  }

  .quick-pill.export.done {
    background: #16a34a;
    color: #ffffff;
  }

  .stage-banner {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 7px 11px;
    border-radius: 13px;
    background: color-mix(in srgb, var(--md-primary) 12%, var(--md-surface-low));
    border: 1px solid color-mix(in srgb, var(--md-primary) 24%, transparent);
  }

  .stage-title {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 12px;
    color: var(--md-on-surface);
  }

  .stage-num {
    padding: 1px 6px;
    border-radius: 999px;
    background: var(--md-primary);
    color: var(--md-on-primary);
    font-size: 10.5px;
    font-weight: 800;
    flex-shrink: 0;
  }

  .stage-meta {
    font-size: 11px;
    color: var(--md-on-surface-variant);
    padding-left: 2px;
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

  /* M3 Expressive Departure Time & Calendar Row */
  .depart-controls {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: nowrap;
    flex-shrink: 0;
  }

  .time-chip {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    height: 30px;
    padding: 0 8px 0 9px;
    border-radius: 999px;
    background: var(--md-surface-highest);
    border: 1px solid var(--md-outline-variant);
    color: var(--md-on-surface);
    font-size: 11.5px;
    cursor: pointer;
    transition: border-color 160ms, background 160ms;
  }

  .time-chip:focus-within {
    border-color: var(--md-primary);
    background: var(--md-surface-low);
  }

  .time-prefix {
    font-weight: 700;
    color: var(--md-primary);
    white-space: nowrap;
  }

  .time-input {
    border: 0;
    background: transparent;
    color: var(--md-on-surface);
    font-family: var(--font-num);
    font-size: 12px;
    font-weight: 700;
    outline: none;
    padding: 0;
    width: 66px;
    cursor: pointer;
  }

  .time-input::-webkit-calendar-picker-indicator {
    opacity: 0.55;
    cursor: pointer;
    margin-left: -2px;
  }

  :global(:root[data-theme='dark']) .time-input {
    color-scheme: dark;
  }

  .now-reset-btn {
    height: 28px;
    padding: 0 8px;
    border-radius: 999px;
    border: 1px solid var(--md-outline-variant);
    background: var(--md-secondary-container);
    color: var(--md-on-secondary-container);
    font-size: 11px;
    font-weight: 700;
    cursor: pointer;
    white-space: nowrap;
  }

  .cal-seg {
    margin-left: auto;
    display: inline-flex;
    padding: 2px;
    border-radius: 999px;
    background: var(--md-surface-highest);
    border: 1px solid var(--md-outline-variant);
  }

  .cal-btn {
    height: 24px;
    padding: 0 9px;
    border: 0;
    border-radius: 999px;
    background: transparent;
    color: var(--md-on-surface-variant);
    font-size: 11px;
    font-weight: 700;
    cursor: pointer;
    white-space: nowrap;
    transition: background 180ms var(--m3-easing-standard), color 180ms;
  }

  .cal-btn.active {
    background: var(--md-primary);
    color: var(--md-on-primary);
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
    overscroll-behavior: contain;
    touch-action: pan-y;
    -webkit-overflow-scrolling: touch;
    flex-shrink: 0;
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
    display: grid;
    grid-template-columns: repeat(var(--tab-cnt, 3), minmax(0, 1fr));
    gap: 6px;
    flex-shrink: 0;
  }

  .route-tabs.is-scroll {
    display: flex;
    overflow-x: auto;
    overflow-y: hidden;
    overscroll-behavior-x: contain;
    touch-action: pan-x;
    -webkit-overflow-scrolling: touch;
    scroll-snap-type: x proximity;
    padding-bottom: 4px;
    scrollbar-width: thin;
  }

  .plan-tab {
    min-width: 0;
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 2px;
    padding: 8px 9px;
    border-radius: 16px;
    border: 1.5px solid var(--md-outline-variant);
    background: var(--md-surface-low);
    color: var(--md-on-surface);
    text-align: left;
    cursor: pointer;
    transition: all 200ms var(--m3-easing-standard);
  }

  .route-tabs.is-scroll .plan-tab {
    flex: 0 0 104px;
    scroll-snap-align: start;
  }

  .plan-tab.active {
    border-color: var(--md-primary);
    background: var(--md-primary-container);
    color: var(--md-on-primary-container);
  }

  .plan-top-row {
    width: 100%;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 4px;
    min-width: 0;
  }

  .fare-pill {
    font-size: 10.5px;
    font-weight: 800;
    padding: 1px 6px;
    border-radius: 999px;
    background: rgba(15, 23, 42, 0.09);
    color: var(--md-on-surface);
    flex-shrink: 0;
    white-space: nowrap;
  }

  .plan-tab.active .fare-pill {
    background: rgba(255, 255, 255, 0.36);
    color: var(--md-on-primary-container);
  }

  .route-train-filter {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    width: 100%;
    flex-shrink: 0;
    padding: 6px 10px 6px 12px;
    border-radius: 14px;
    border: 1px solid var(--md-outline-variant);
    background: var(--md-surface-low);
    color: var(--md-on-surface);
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
    transition: background 180ms, border-color 180ms;
  }

  .route-train-filter.on {
    background: color-mix(in srgb, var(--md-primary-container) 55%, var(--md-surface-low));
    border-color: color-mix(in srgb, var(--md-primary) 42%, var(--md-outline-variant));
  }

  .rtf-left {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    color: var(--md-on-surface);
  }

  .route-train-filter.on .rtf-left {
    color: var(--md-primary);
  }

  .rtf-label {
    font-weight: 700;
  }

  .m3-switch-track {
    position: relative;
    width: 38px;
    height: 22px;
    border-radius: 999px;
    background: var(--md-surface-highest);
    border: 1.5px solid var(--md-outline);
    flex-shrink: 0;
    transition: background 200ms var(--m3-easing-standard), border-color 200ms;
  }

  .route-train-filter.on .m3-switch-track {
    background: var(--md-primary);
    border-color: var(--md-primary);
  }

  .m3-switch-thumb {
    position: absolute;
    top: 50%;
    left: 3px;
    width: 12px;
    height: 12px;
    border-radius: 999px;
    background: var(--md-outline);
    transform: translateY(-50%);
    transition:
      transform 240ms cubic-bezier(0.34, 1.56, 0.64, 1),
      width 180ms,
      height 180ms,
      background 180ms;
  }

  .route-train-filter.on .m3-switch-thumb {
    width: 16px;
    height: 16px;
    background: var(--md-on-primary);
    transform: translate(15px, -50%);
  }

  .fare-breakdown-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 7px 12px;
    border-radius: 14px;
    background: var(--md-surface-low);
    border: 1px dashed var(--md-outline-variant);
    font-size: 11px;
    color: var(--md-on-surface-variant);
    flex-shrink: 0;
  }

  .fb-title {
    font-weight: 700;
    flex-shrink: 0;
  }

  .fb-parts {
    text-align: right;
  }

  .fb-item.sep {
    font-weight: 700;
    color: var(--md-primary);
  }

  .plan-tag {
    font-size: 10.5px;
    font-weight: 700;
    color: var(--md-primary);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .plan-tag.through {
    color: #9333ea;
  }

  :global(:root[data-theme='dark']) .plan-tag.through {
    color: #d8b4fe;
  }

  .plan-tab.active .plan-tag {
    color: var(--md-on-primary-container);
  }

  .plan-dur {
    font-size: 14.5px;
    line-height: 1.15;
    white-space: nowrap;
  }

  .plan-meta {
    font-size: 10px;
    opacity: 0.8;
    white-space: nowrap;
  }

  .plan-sub {
    font-size: 9.5px;
    opacity: 0.78;
    white-space: nowrap;
  }

  .through-chip {
    font-size: 10px;
    font-weight: 700;
    padding: 2px 7px;
    border-radius: 999px;
    background: #9333ea;
    color: #ffffff;
  }

  .route-detail {
    flex: none;
    min-height: auto;
    overflow: visible;
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding-bottom: 4px;
  }

  .leg-card {
    display: flex;
    flex-shrink: 0;
    border-radius: 18px;
    overflow: hidden;
    background: var(--md-surface-low);
    border: 1px solid var(--md-outline-variant);
  }

  .leg-card.ended {
    border-style: dashed;
    border-color: rgba(220, 38, 38, 0.38);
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
    flex-wrap: wrap;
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
    white-space: nowrap;
  }

  .wait-inline {
    font-weight: 700;
    color: var(--md-primary);
  }

  .meta-ended {
    color: #dc2626;
    font-weight: 700;
  }

  .meta-not-started {
    color: #b45309;
    font-weight: 700;
  }

  :global(:root[data-theme='dark']) .meta-ended {
    color: #fca5a5;
  }

  :global(:root[data-theme='dark']) .meta-not-started {
    color: #fcd34d;
  }

  .service-pill {
    margin-left: auto;
    font-size: 10.5px;
    font-weight: 700;
    padding: 2px 8px;
    border-radius: 999px;
    white-space: nowrap;
  }

  .service-pill.ended {
    background: rgba(220, 38, 38, 0.13);
    color: #b91c1c;
    border: 1px solid rgba(220, 38, 38, 0.34);
  }

  .service-pill.not-started {
    background: rgba(217, 119, 6, 0.14);
    color: #b45309;
    border: 1px solid rgba(217, 119, 6, 0.36);
  }

  .service-pill.gap {
    background: var(--md-secondary-container);
    color: var(--md-on-secondary-container);
  }

  .service-pill.muted {
    background: var(--md-surface-highest);
    color: var(--md-on-surface-variant);
  }

  :global(:root[data-theme='dark']) .service-pill.ended {
    background: rgba(248, 113, 113, 0.18);
    color: #fca5a5;
    border-color: rgba(248, 113, 113, 0.42);
  }

  :global(:root[data-theme='dark']) .service-pill.not-started {
    background: rgba(251, 191, 36, 0.18);
    color: #fcd34d;
    border-color: rgba(251, 191, 36, 0.4);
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

  .leg-actions {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px;
  }

  .train-no-chip {
    font-size: 10.5px;
    font-weight: 800;
    padding: 2px 7px;
    border-radius: 999px;
    background: var(--md-secondary-container);
    color: var(--md-on-secondary-container);
  }

  .express-chip {
    font-size: 10px;
    font-weight: 700;
    padding: 2px 7px;
    border-radius: 999px;
    border: 1.5px solid #0284c7;
    color: #0284c7;
  }

  :global(:root[data-theme='dark']) .express-chip {
    border-color: #38bdf8;
    color: #38bdf8;
  }

  .expand-stops-btn {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    border: 1px solid var(--md-outline-variant);
    border-radius: 999px;
    padding: 5px 10px;
    background: var(--md-surface-container);
    color: var(--md-on-surface-variant);
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;
    transition: background 160ms;
  }

  .expand-stops-btn:hover {
    background: var(--md-secondary-container);
    color: var(--md-on-secondary-container);
  }

  .chev {
    display: inline-block;
    transition: transform 200ms var(--m3-easing-standard);
  }

  .chev.open {
    transform: rotate(180deg);
  }

  .ai-stops-list {
    --qf-fill: color-mix(in srgb, var(--line-hex) 18%, #ffffff);
    margin-top: 4px;
    padding: 8px 6px 4px;
    border-top: 1px dashed var(--md-outline-variant);
    display: flex;
    flex-direction: column;
  }

  :global(:root[data-theme='dark']) .ai-stops-list {
    --qf-fill: color-mix(in srgb, var(--line-hex) 26%, #131b2e);
  }

  .ai-stop-row {
    position: relative;
    z-index: 2;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 2px 6px;
    border: 0;
    border-radius: 10px;
    background: transparent;
    color: var(--md-on-surface);
    font-size: 12.5px;
    text-align: left;
    cursor: pointer;
    transition: background 140ms;
  }

  .ai-stop-row:hover {
    background: var(--md-secondary-container);
  }

  .ai-stop-row.terminal .ai-stop-name {
    font-weight: 700;
  }

  .ai-node-col,
  .ai-rail-col {
    position: relative;
    width: 26px;
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }

  .ai-xfer-svg {
    width: 18px;
    height: 18px;
    display: block;
  }

  .ai-station-dot {
    width: 13px;
    height: 13px;
    border-radius: 999px;
    background: #ffffff;
    border: 2.8px solid var(--line-hex);
    box-shadow: 0 0 0 1.5px var(--md-surface-low);
    box-sizing: border-box;
  }

  :global(:root[data-theme='dark']) .ai-station-dot {
    background: #0d1321;
  }

  .ai-station-dot.terminal {
    width: 14px;
    height: 14px;
    border-width: 3.2px;
  }

  .ai-seg-row {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 0 6px;
    height: 26px;
  }

  .ai-rail-line {
    position: absolute;
    top: -10px;
    bottom: -10px;
    left: 50%;
    width: 4.5px;
    transform: translateX(-50%);
    background: var(--line-hex);
  }

  .ai-rail-line.suburban {
    width: 5.5px;
    background: var(--line-hex);
  }

  .ai-rail-line.suburban::after {
    content: '';
    position: absolute;
    inset: 0 1.8px;
    background: repeating-linear-gradient(
      180deg,
      var(--md-surface-low) 0 6px,
      transparent 6px 12px
    );
  }

  .ai-sub-shield {
    position: relative;
    z-index: 1;
    width: 22px;
    height: 25px;
    display: grid;
    place-items: center;
  }

  .ai-quatrefoil {
    position: relative;
    z-index: 1;
    width: 24px;
    height: 23px;
    display: grid;
    place-items: center;
    filter: drop-shadow(0 0 1.2px var(--md-surface-low));
  }

  .qf-svg {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
  }

  .qf-num {
    position: relative;
    font-size: 10px;
    font-weight: 800;
    color: var(--line-hex);
    line-height: 1;
  }

  :global(:root[data-theme='dark']) .qf-num {
    color: #f1f5ff;
  }

  .ai-seg-hint {
    font-size: 10.5px;
    color: var(--md-on-surface-variant);
    opacity: 0.78;
  }

  .ai-stop-name {
    flex: 1;
    min-width: 0;
  }

  .ai-stop-time {
    font-size: 11px;
    color: var(--md-on-surface-variant);
  }

  .xfer-row {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-shrink: 0;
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
      height: var(--sheet-h, 68vh);
      max-height: min(82dvh, 82vh);
      padding: 6px 12px 12px;
      gap: 6px;
      border-radius: 24px 24px 0 0;
      transform: translate3d(0, 115%, 0);
      opacity: 0;
      pointer-events: none;
      will-change: transform, height;
      transition:
        background-color 260ms var(--m3-easing-standard),
        height 260ms var(--m3-easing-emphasized-decel),
        transform 260ms var(--m3-easing-emphasized-decel),
        opacity 200ms;
    }

    .route-panel.dragging {
      transition: none;
    }

    .route-panel.mobile-open {
      transform: translate3d(0, 0, 0);
      opacity: 1;
      pointer-events: auto;
    }

    .sheet-handle-row {
      display: flex;
      align-items: center;
      justify-content: center;
      position: relative;
      flex-shrink: 0;
      padding: 4px 0 6px;
      touch-action: none;
      cursor: grab;
    }

    /* Unified scroll container on mobile so search/time/tabs scroll cleanly up out of the way */
    .panel-scroll {
      gap: 7px;
      overflow-y: auto;
      overflow-x: hidden;
      overscroll-behavior: contain;
      touch-action: pan-y;
      -webkit-overflow-scrolling: touch;
      padding-bottom: 6px;
    }

    .route-detail {
      flex: none;
      min-height: auto;
      overflow: visible;
      padding-right: 0;
    }

    .inputs-col {
      gap: 5px;
    }

    .field {
      height: 36px;
      padding: 0 12px;
      gap: 8px;
    }

    .swap-col {
      gap: 5px;
    }

    .round-btn {
      width: 34px;
      height: 34px;
    }

    .route-train-filter {
      padding: 5px 10px;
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
