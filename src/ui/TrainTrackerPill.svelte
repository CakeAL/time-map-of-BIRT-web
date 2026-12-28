<script lang="ts">
  import { appState } from '../core/layerStore.svelte';
  import type { ActiveTrainInfo } from '../core/trainSimulator';
  import type { LineInfo, NetworkData } from '../core/types';
  import {
    AI_QUATREFOIL_PATH,
    AI_QUATREFOIL_VIEWBOX,
    AI_RAILWAY_STATION_PATH,
    AI_SUBURBAN_TIME_SHIELD_PATH,
    AI_SUBURBAN_TIME_SHIELD_VIEWBOX,
  } from './aiSymbols';
  import { formatClockHM } from './formatters';
  import Icon from './Icon.svelte';
  import {
    buildM3Palette,
    buildM3StyleVars,
    contrastOnHex,
    hexToRgba,
    mixHex,
  } from './theme/m3Dynamic';

  interface Props {
    info: ActiveTrainInfo;
    net: NetworkData;
    lineMap: Map<string, LineInfo>;
    clockSec: number;
    onFocusStation: (stationId: number) => void;
    onClose: () => void;
  }

  let { info, net, lineMap, clockSec, onFocusStation, onClose }: Props = $props();

  let expanded = $state(false);
  let axisEl = $state<HTMLDivElement | null>(null);

  const line = $derived(lineMap.get(info.lineCode) ?? null);
  const lineColor = $derived(
    appState.darkMode ? (line?.darkColor ?? '#60a5fa') : (line?.color ?? '#1d4ed8'),
  );
  const lineFg = $derived(contrastOnHex(lineColor));
  const isSuburban = $derived(info.lineCode.startsWith('SR_'));
  const seedColor = $derived(line?.color ?? '#0B173B');
  const m3Style = $derived(buildM3StyleVars(seedColor, appState.darkMode));
  const m3Palette = $derived(buildM3Palette(seedColor, appState.darkMode));
  const pillQfFill = $derived(
    mixHex(lineColor, appState.darkMode ? 26 : 18, appState.darkMode ? '#141d31' : '#ffffff'),
  );
  const pillBorder = $derived(mixHex(lineColor, 42, m3Palette.outlineVariant));
  const pillRing = $derived(hexToRgba(lineColor, 0.28));

  const remainMin = $derived(Math.max(0, Math.round((info.etaTerminusSec - clockSec) / 60)));

  const typeLabel = $derived.by(() => {
    if (info.trainNo) return `${info.trainNo}次`;
    if (info.isThrough) return info.planName || '房-9跨线车';
    if (info.isExpress && info.isShortTurn) return '快车 · 区间';
    if (info.isExpress) return '大站快车';
    if (info.isLoop) return '全程环行';
    if (info.isShortTurn) return '区间车';
    return '全程车';
  });

  // Compact mode shows a focused window around current progress (1 prev + current + next 3 stops);
  // Expanded mode renders the entire remaining horizontal schematic axis!
  const visibleStops = $derived.by(() => {
    const all = info.stops;
    if (expanded) return all.map((st, idx) => ({ st, idx }));
    const start = Math.max(0, info.currentStopIndex - 1);
    const end = Math.min(all.length, info.currentStopIndex + 5);
    return all.slice(start, end).map((st, k) => ({ st, idx: start + k }));
  });

  function onAxisWheel(e: WheelEvent) {
    if (!axisEl) return;
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
      e.preventDefault();
      axisEl.scrollLeft += e.deltaY;
    }
  }
</script>

<div
  class={['tracker-pill', { expanded }]}
  style={`${m3Style};--line-hex:${lineColor};--qf-fill:${pillQfFill};--pill-border:${pillBorder};--pill-ring:${pillRing}`}
  role="region"
  aria-label="正在追踪的实时列车"
>
  <div class="tracker-head">
    <span class="hud-line" style:background={lineColor} style:color={lineFg}>
      {line?.name ?? info.lineCode}
    </span>

    <span
      class={[
        'hud-type',
        {
          express: info.isExpress,
          through: info.isThrough,
          short: info.isShortTurn && !info.isExpress,
          suburban: Boolean(info.trainNo),
        },
      ]}
    >
      {typeLabel}
    </span>

    <div class="hud-status">
      <div class="hud-line-1">
        {#if info.isPassingSkipped && info.passingStationId !== undefined}
          <strong class="skip-banner">
            通过 {net.stations[info.passingStationId]?.name}（不停靠）
          </strong>
        {:else if info.layoverStationId !== undefined && info.layoverMinutes}
          <strong class="layover-banner">
            {net.stations[info.layoverStationId]?.name}
            {info.trainNo ? ' 停靠中' : ' 待避停留中'}（停 {info.layoverMinutes} 分钟{#if info.layoverDepartSec !== undefined} · {formatClockHM(info.layoverDepartSec)}发{/if}）
          </strong>
        {:else if info.isStopped}
          <strong>
            停靠 {net.stations[info.segmentProgress > 0.5 ? info.toStationId : info.fromStationId]?.name}
          </strong>
        {:else}
          <strong>
            驶向 {net.stations[info.toStationId]?.name}（{formatClockHM(info.nextArrivalSec)}）
          </strong>
        {/if}
        <span class="dest-tag">往 {net.stations[info.terminusStationId]?.name}</span>
      </div>

      <div class="hud-line-2 tabular-nums">
        {#if info.isPassingSkipped}
          <span class="next-stop-hi">
            下一停靠：{net.stations[info.nextStoppingStationId]?.name}（{formatClockHM(info.nextStoppingArrivalSec)}）
          </span>
          <span class="sep">·</span>
        {/if}
        <span>剩 {info.remainingStopsCount} 站</span>
        <span class="sep">·</span>
        <span>约 {remainMin} 分钟到终点（{formatClockHM(info.etaTerminusSec)}）</span>
      </div>
    </div>

    <div class="hud-actions">
      <button
        class="hud-expand"
        onclick={() => (expanded = !expanded)}
        title={expanded ? '收起全程横轴' : '展开剩余站横坐标轴'}
      >
        <span>{expanded ? '收起' : '全程轴'}</span>
        <span class={['chev', { open: expanded }]}>▾</span>
      </button>
      <button class="hud-close" onclick={onClose} aria-label="取消追踪" title="取消追踪">
        <Icon name="close" size={16} />
      </button>
    </div>
  </div>

  <!-- Authentic BJMINI.ai-styled Horizontal Mini Timeline Axis (prev -> live train -> upcoming stops!) -->
  <div class="axis-strip" bind:this={axisEl} onwheel={onAxisWheel}>
    {#each visibleStops as entry, i (entry.idx)}
      {#if i > 0}
        <div
          class={[
            'axis-seg',
            {
              passed: entry.st.passed && entry.idx !== info.currentStopIndex + 1,
              active: entry.idx === info.currentStopIndex + 1,
            },
          ]}
        >
          <div class={['axis-rail', { suburban: isSuburban }]}></div>
          {#if isSuburban}
            <span class="axis-sub-shield tabular-nums" title={`市郊站间约 ${entry.st.segMinFromPrev} 分钟`}>
              <svg viewBox={AI_SUBURBAN_TIME_SHIELD_VIEWBOX} class="qf-svg" aria-hidden="true">
                <path
                  d={AI_SUBURBAN_TIME_SHIELD_PATH}
                  fill="var(--md-surface-container)"
                  stroke="var(--line-hex)"
                  stroke-width="1.65"
                  stroke-linejoin="round"
                />
              </svg>
              <span class="qf-num">{entry.st.segMinFromPrev}</span>
            </span>
          {:else}
            <!-- Authentic BJMINI.ai stroke-free plump 4-petal quatrefoil interval shield -->
            <span class="axis-qf tabular-nums" title={`站间约 ${entry.st.segMinFromPrev} 分钟`}>
              <svg viewBox={AI_QUATREFOIL_VIEWBOX} class="qf-svg" aria-hidden="true">
                <path d={AI_QUATREFOIL_PATH} fill="var(--qf-fill)" />
              </svg>
              <span class="qf-num">{entry.st.segMinFromPrev}</span>
            </span>
          {/if}
          {#if entry.idx === info.currentStopIndex + 1}
            <span
              class="live-dot"
              style:left={`${Math.max(10, Math.min(90, info.segmentProgress * 100))}%`}
              title="列车当前位置"
            ></span>
          {/if}
        </div>
      {/if}

      <button
        class={[
          'axis-stop',
          {
            passed: entry.st.passed,
            skipped: entry.st.isSkipped,
            next: entry.st.stationId === info.nextStoppingStationId,
          },
        ]}
        onclick={() => onFocusStation(entry.st.stationId)}
        title={`定位到 ${net.stations[entry.st.stationId]?.name}`}
      >
        <span class="stop-time tabular-nums">
          {#if entry.st.isSkipped}
            <em class="skip-tag">通过</em>
          {:else if entry.st.layoverMin >= 3}
            {formatClockHM(entry.st.arrivalSec)}/{formatClockHM(entry.st.departSec)}
          {:else}
            {formatClockHM(entry.st.arrivalSec)}
          {/if}
        </span>
        {#if isSuburban}
          <span class="stop-ring-sub">
            <svg viewBox="0 0 32 32" class="stop-sub-svg" aria-hidden="true">
              <path
                d={AI_RAILWAY_STATION_PATH}
                fill="var(--md-surface-container)"
                stroke="var(--line-hex)"
                stroke-width="3.6"
                stroke-linejoin="round"
              />
            </svg>
            {#if entry.st.layoverMin > 0}
              <span class="layover-dot" title={`预计停留 ${entry.st.layoverMin} 分钟`}></span>
            {/if}
          </span>
        {:else}
          <span class="stop-ring">
            {#if entry.st.layoverMin > 0}
              <span class="layover-dot" title={`预计停留 ${entry.st.layoverMin} 分钟`}></span>
            {/if}
          </span>
        {/if}
        <span class="stop-name">{net.stations[entry.st.stationId]?.name}</span>
      </button>
    {/each}
  </div>
</div>

<style>
  .tracker-pill {
    position: fixed;
    top: 14px;
    left: 50%;
    transform: translateX(-50%);
    z-index: 41;
    width: min(640px, calc(100vw - 380px));
    max-width: calc(100vw - 24px);
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 10px 14px 10px;
    border-radius: 24px;
    background: var(--md-surface-container-94);
    color: var(--md-on-surface);
    border: 1.5px solid var(--pill-border);
    box-shadow: 0 14px 36px rgba(6, 13, 38, 0.24);
    -webkit-backdrop-filter: blur(16px);
    backdrop-filter: blur(16px);
    animation: hudDrop 240ms var(--m3-easing-emphasized-decel);
    transition: width 260ms var(--m3-easing-emphasized-decel);
  }

  .tracker-pill.expanded {
    width: min(860px, calc(100vw - 40px));
  }

  @keyframes hudDrop {
    from {
      opacity: 0;
      transform: translate(-50%, -12px) scale(0.95);
    }
    to {
      opacity: 1;
      transform: translate(-50%, 0) scale(1);
    }
  }

  .tracker-head {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }

  .hud-line {
    padding: 4px 10px;
    border-radius: 999px;
    font-size: 11.5px;
    font-weight: 800;
    white-space: nowrap;
    flex-shrink: 0;
  }

  .hud-type {
    padding: 3px 8px;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 700;
    white-space: nowrap;
    flex-shrink: 0;
    background: var(--md-secondary-container);
    color: var(--md-on-secondary-container);
  }

  .hud-type.express {
    background: rgba(14, 165, 233, 0.16);
    color: #0284c7;
    border: 1px solid rgba(14, 165, 233, 0.45);
  }

  :global(:root[data-theme='dark']) .hud-type.express {
    color: #38bdf8;
  }

  .hud-type.through {
    background: rgba(168, 85, 247, 0.16);
    color: #7e22ce;
    border: 1px solid rgba(168, 85, 247, 0.48);
  }

  :global(:root[data-theme='dark']) .hud-type.through {
    color: #d8b4fe;
  }

  .hud-type.short {
    border: 1.5px solid #d97706;
    background: rgba(217, 119, 6, 0.12);
  }

  .hud-type.suburban {
    background: var(--md-primary-container);
    color: var(--md-on-primary-container);
  }

  .hud-status {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .hud-line-1 {
    display: flex;
    align-items: baseline;
    gap: 8px;
    font-size: 13px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .skip-banner {
    color: #0284c7;
  }

  :global(:root[data-theme='dark']) .skip-banner {
    color: #38bdf8;
  }

  .layover-banner {
    color: #d97706;
  }

  .dest-tag {
    font-size: 11.5px;
    color: var(--md-on-surface-variant);
    font-weight: 600;
  }

  .hud-line-2 {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 5px;
    font-size: 11.5px;
    color: var(--md-on-surface-variant);
  }

  .next-stop-hi {
    font-weight: 700;
    color: var(--md-primary);
  }

  .sep {
    opacity: 0.45;
  }

  .hud-actions {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
  }

  .hud-expand {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    height: 30px;
    padding: 0 10px;
    border-radius: 999px;
    border: 1px solid var(--md-outline-variant);
    background: var(--md-surface-low);
    color: var(--md-on-surface);
    font-size: 11.5px;
    font-weight: 600;
    cursor: pointer;
    white-space: nowrap;
  }

  .chev {
    display: inline-block;
    transition: transform 200ms var(--m3-easing-standard);
  }

  .chev.open {
    transform: rotate(180deg);
  }

  .hud-close {
    width: 30px;
    height: 30px;
    border-radius: 999px;
    border: 0;
    background: var(--md-surface-highest);
    color: var(--md-on-surface);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
  }

  /* Horizontal .ai-Style Live Timeline Axis */
  .axis-strip {
    display: flex;
    align-items: center;
    overflow-x: auto;
    overflow-y: hidden;
    overscroll-behavior-x: contain;
    touch-action: pan-x;
    -webkit-overflow-scrolling: touch;
    padding: 4px 6px 2px;
    border-top: 1px dashed var(--md-outline-variant);
    scrollbar-width: thin;
  }

  .axis-stop {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 3px;
    min-width: 58px;
    padding: 3px 4px;
    border: 0;
    border-radius: 10px;
    background: transparent;
    color: var(--md-on-surface);
    cursor: pointer;
    flex-shrink: 0;
    transition: background 140ms;
  }

  .axis-stop:hover {
    background: var(--md-secondary-container);
  }

  .axis-stop.passed {
    opacity: 0.45;
  }

  .axis-stop.skipped .stop-ring {
    border-style: dashed;
    border-color: #38bdf8;
    opacity: 0.72;
  }

  .axis-stop.next .stop-name {
    font-weight: 800;
    color: var(--md-primary);
  }

  .axis-stop.next .stop-ring {
    transform: scale(1.25);
    box-shadow: 0 0 0 3px var(--pill-ring);
  }

  .stop-time {
    font-size: 10px;
    color: var(--md-on-surface-variant);
    line-height: 1;
  }

  .skip-tag {
    font-style: normal;
    font-weight: 700;
    color: #0284c7;
  }

  :global(:root[data-theme='dark']) .skip-tag {
    color: #38bdf8;
  }

  .stop-ring {
    position: relative;
    width: 12px;
    height: 12px;
    border-radius: 999px;
    background: var(--md-surface-container);
    border: 2.8px solid var(--line-hex);
    box-sizing: border-box;
    transition: transform 200ms var(--m3-easing-standard);
  }

  .layover-dot {
    position: absolute;
    inset: -3px;
    border: 1.5px dashed #f59e0b;
    border-radius: 3px;
  }

  .stop-name {
    font-size: 11px;
    font-weight: 600;
    white-space: nowrap;
    max-width: 78px;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .axis-seg {
    position: relative;
    display: flex;
    align-items: center;
    justify-content: center;
    min-width: 58px;
    height: 22px;
    margin-left: -24px;
    margin-right: -24px;
    flex-shrink: 0;
    margin-bottom: 4px;
  }

  .axis-seg.passed {
    opacity: 0.42;
  }

  .axis-rail {
    position: absolute;
    left: 0;
    right: 0;
    top: 50%;
    height: 4.5px;
    transform: translateY(-50%);
    background: var(--line-hex);
  }

  .axis-rail.suburban {
    height: 5.5px;
  }

  .axis-rail.suburban::after {
    content: '';
    position: absolute;
    inset: 1.7px 0;
    background: repeating-linear-gradient(
      90deg,
      var(--md-surface-container) 0 6px,
      transparent 6px 12px
    );
  }

  .axis-sub-shield {
    position: relative;
    z-index: 1;
    width: 21px;
    height: 24px;
    display: grid;
    place-items: center;
  }

  .stop-ring-sub {
    position: relative;
    width: 15px;
    height: 15px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    transition: transform 200ms var(--m3-easing-standard);
  }

  .stop-sub-svg {
    width: 15px;
    height: 15px;
    display: block;
  }

  .axis-stop.next .stop-ring-sub {
    transform: scale(1.25);
  }

  .axis-qf {
    position: relative;
    z-index: 1;
    width: 22px;
    height: 21px;
    display: grid;
    place-items: center;
  }

  .qf-svg {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
  }

  .qf-num {
    position: relative;
    font-size: 9.5px;
    font-weight: 800;
    color: var(--line-hex);
    line-height: 1;
  }

  :global(:root[data-theme='dark']) .qf-num {
    color: #f1f5ff;
  }

  .live-dot {
    position: absolute;
    top: 50%;
    z-index: 3;
    width: 11px;
    height: 11px;
    transform: translate(-50%, -50%);
    border-radius: 999px;
    background: #facc15;
    border: 2px solid #0f172a;
    box-shadow: 0 0 0 3px rgba(250, 204, 21, 0.42);
  }

  @media (max-width: 767px) {
    .tracker-pill,
    .tracker-pill.expanded {
      top: 62px;
      width: calc(100vw - 20px);
      padding: 9px 12px;
      border-radius: 20px;
    }

    .hud-type {
      display: none;
    }
  }
</style>
