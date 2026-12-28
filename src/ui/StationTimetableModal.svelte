<script lang="ts">
  import { appState } from '../core/layerStore.svelte';
  import type {
    LineInfo,
    NetworkData,
    StationDeparture,
    TimetableDataset,
  } from '../core/types';
  import { formatClockHM } from './formatters';
  import Icon from './Icon.svelte';
  import LineBadge from './LineBadge.svelte';
  import { buildM3StyleVars, contrastOnHex, hexToRgba } from './theme/m3Dynamic';
  import { m3Backdrop, m3EmphasizedAccel, m3Modal } from './transitions';

  interface Props {
    net: NetworkData;
    lineMap: Map<string, LineInfo>;
    timetable: TimetableDataset | null;
    initialLineCode?: string;
    onTrackTrip: (tripIdx: number, departSec: number) => void;
  }

  let { net, lineMap, timetable, initialLineCode = '', onTrackTrip }: Props = $props();

  let searchText = $state('');
  let selectedLineCode = $state('');
  let selectedDir = $state('');

  // High-contrast M3 ring colors for distinct short-turn termini (matching Beijing Subway green/red/amber)
  const RING_COLORS = ['#22c55e', '#ef4444', '#f59e0b', '#a855f7', '#ec4899'];
  const EXPRESS_COLOR = '#0ea5e9';
  const LAYOVER_COLOR = '#38bdf8';

  const station = $derived(
    appState.timetableStationId !== null ? (net.stations[appState.timetableStationId] ?? null) : null,
  );

  const stationLines = $derived(
    station
      ? station.lines
          .map((lc) => lineMap.get(lc))
          .filter((l): l is LineInfo => l !== undefined)
      : [],
  );

  // Sync line when station or initialLineCode changes
  $effect(() => {
    if (!station) return;
    if (initialLineCode && station.lines.includes(initialLineCode)) {
      selectedLineCode = initialLineCode;
    } else if (!selectedLineCode || !station.lines.includes(selectedLineCode)) {
      selectedLineCode = station.lines[0] ?? '';
    }
  });

  const activeLine = $derived(selectedLineCode ? (lineMap.get(selectedLineCode) ?? null) : null);
  const heroColor = $derived(
    activeLine ? (appState.darkMode ? activeLine.darkColor : activeLine.color) : '#0B173B',
  );
  const heroFg = $derived(contrastOnHex(heroColor));
  const m3Style = $derived(buildM3StyleVars(activeLine?.color ?? '#0B173B', appState.darkMode));

  interface DirectionTabInfo {
    rawDir: string;
    displayLabel: string;
    mainTerminusName: string;
    nextStationName: string;
  }

  // Derive clear terminus-based direction labels:
  // - Regular lines: "开往 金安桥方向"
  // - Loop lines (Line 2 / Line 10): "内环 · 开往 分钟寺方向" (shows immediate NEXT station along the loop!)
  const directionTabs = $derived.by((): DirectionTabInfo[] => {
    if (!station || !timetable || !selectedLineCode) return [];
    const dirMap = timetable.stationIndex.get(station.id)?.get(selectedLineCode);
    if (!dirMap) return [];
    const isLoop = activeLine?.isLoop ?? false;
    const out: DirectionTabInfo[] = [];
    for (const [rawDir, deps] of dirMap.entries()) {
      const fullDep =
        deps.find((d) => !d.isShortTurn && !d.isExpress && !d.isThrough) ??
        deps.find((d) => !d.isShortTurn) ??
        deps[0];
      const termName = fullDep ? (net.stations[fullDep.terminusStationId]?.name ?? '') : '';

      // Find immediate next station along this direction for loop lines
      let nextStationName = '';
      if (isLoop && fullDep) {
        const pat = timetable.patterns[fullDep.patternId];
        if (pat) {
          const idx = pat.stationIds.indexOf(station.id);
          if (idx >= 0 && idx + 1 < pat.stationIds.length) {
            nextStationName = net.stations[pat.stationIds[idx + 1]]?.name ?? '';
          }
        }
      }

      // Capital Airport Express (M34) is compiled as a single balloon loop ending back at 北新桥,
      // so outbound departures (北新桥/东直门/三元桥 → T3/T2) must be labeled "开往 首都机场方向".
      const isM34Outbound = selectedLineCode === 'M34' && rawDir.includes('出城');
      const displayLabel = isM34Outbound
        ? '开往 首都机场方向'
        : isLoop
          ? nextStationName
            ? `${rawDir} · 开往 ${nextStationName}方向`
            : rawDir
          : termName
            ? `开往 ${termName}方向`
            : rawDir;
      out.push({ rawDir, displayLabel, mainTerminusName: termName, nextStationName });
    }
    return out;
  });

  $effect(() => {
    if (directionTabs.length > 0 && !directionTabs.some((d) => d.rawDir === selectedDir)) {
      selectedDir = directionTabs[0].rawDir;
    }
  });

  const activeDirTab = $derived(directionTabs.find((d) => d.rawDir === selectedDir) ?? null);

  const departures = $derived.by((): StationDeparture[] => {
    if (!station || !timetable || !selectedLineCode || !selectedDir) return [];
    return timetable.stationIndex.get(station.id)?.get(selectedLineCode)?.get(selectedDir) ?? [];
  });

  // Assign one distinct clean M3 ring color per short-turn terminus in this direction
  const shortTurnLegend = $derived.by(() => {
    const map = new Map<number, { terminusId: number; name: string; color: string }>();
    for (const d of departures) {
      if (!d.isShortTurn) continue;
      if (!map.has(d.terminusStationId)) {
        const idx = map.size % RING_COLORS.length;
        map.set(d.terminusStationId, {
          terminusId: d.terminusStationId,
          name: net.stations[d.terminusStationId]?.name ?? d.planName,
          color: RING_COLORS[idx],
        });
      }
    }
    return map;
  });

  // Collect express (大站快车 / 不停站) & overtaking/layover (预计停留 N 分钟) legends for this direction
  const expressLegends = $derived.by(() => {
    const map = new Map<string, { planName: string; skipNames: string[] }>();
    for (const d of departures) {
      if (!d.isExpress || !d.skipStationIds?.length) continue;
      const skipNames = d.skipStationIds
        .map((id) => net.stations[id]?.name)
        .filter((n): n is string => Boolean(n));
      const key = skipNames.join(',');
      if (!map.has(key)) {
        map.set(key, { planName: d.planName, skipNames });
      }
    }
    return [...map.values()];
  });

  const throughLegends = $derived.by(() => {
    const map = new Map<number, { terminusId: number; name: string; planName: string }>();
    for (const d of departures) {
      if (!d.isThrough) continue;
      if (!map.has(d.terminusStationId)) {
        map.set(d.terminusStationId, {
          terminusId: d.terminusStationId,
          name: net.stations[d.terminusStationId]?.name ?? '',
          planName: d.planName || '跨线车',
        });
      }
    }
    return [...map.values()];
  });

  const layoverLegends = $derived.by(() => {
    const map = new Map<string, { stationName: string; minutes: number }>();
    for (const d of departures) {
      if (!d.stoppingTimes) continue;
      for (const [sidStr, mins] of Object.entries(d.stoppingTimes)) {
        const stName = net.stations[Number(sidStr)]?.name;
        if (!stName || mins <= 0) continue;
        const key = `${stName}|${mins}`;
        if (!map.has(key)) map.set(key, { stationName: stName, minutes: mins });
      }
    }
    return [...map.values()];
  });

  function withStationSuffix(name: string): string {
    return name.endsWith('站') ? name : `${name}站`;
  }

  function formatLayoverText(stMap?: Record<number, number>): string {
    if (!stMap) return '';
    const parts: string[] = [];
    for (const [sidStr, mins] of Object.entries(stMap)) {
      const name = net.stations[Number(sidStr)]?.name;
      if (name && mins > 0) parts.push(`${withStationSuffix(name)}预计停留${mins}分钟`);
    }
    return parts.join('、');
  }

  const nextDep = $derived.by(() => {
    const now = appState.clockSec;
    return (
      departures.find((d) => !d.isTerminusOnly && d.departSec >= now) ??
      departures.find((d) => !d.isTerminusOnly) ??
      departures[0] ??
      null
    );
  });

  const nextDiffMin = $derived(
    nextDep ? Math.max(0, Math.round((nextDep.departSec - appState.clockSec) / 60)) : 0,
  );

  interface HourRowEntry {
    hr: number;
    hrLabel: string;
    items: Array<{
      dep: StationDeparture;
      mm: string;
      isNext: boolean;
      ringColor: string | null;
      isExpress: boolean;
      isThrough: boolean;
      isDepotSolid: boolean;
      hasLayover: boolean;
      title: string;
    }>;
  }

  const hourRows = $derived.by((): HourRowEntry[] => {
    const groups = new Map<number, StationDeparture[]>();
    for (const d of departures) {
      const hr = Math.floor(d.departSec / 3600);
      const list = groups.get(hr) ?? [];
      list.push(d);
      groups.set(hr, list);
    }
    const nextTripIdx = nextDep?.tripIndex ?? -1;
    return [...groups.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([hr, list]) => ({
        hr,
        hrLabel: String(hr % 24).padStart(2, '0'),
        items: list.map((dep) => {
          const mm = String(Math.floor((dep.departSec % 3600) / 60)).padStart(2, '0');
          const legend = dep.isShortTurn ? shortTurnLegend.get(dep.terminusStationId) : undefined;
          const termName = net.stations[dep.terminusStationId]?.name ?? '';
          const hasLayover = Boolean(dep.stoppingTimes && Object.keys(dep.stoppingTimes).length > 0);
          const skipNames = (dep.skipStationIds ?? [])
            .map((id) => net.stations[id]?.name)
            .filter(Boolean);
          const notes: string[] = [];
          if (dep.isTerminusOnly) notes.push(`终点站 ${withStationSuffix(termName)}（本站清客回库）`);
          else if (dep.isThrough) notes.push(`${dep.planName || '跨线车'} · 直通终到 ${withStationSuffix(termName)}`);
          else if (dep.isShortTurn) notes.push(`区间/回库 · 终到 ${withStationSuffix(termName)}`);
          else if (dep.isLoop) notes.push('全程环行（循环车）');
          else notes.push(`全程（终到 ${withStationSuffix(termName)}）`);
          if (dep.isExpress && skipNames.length > 0) {
            notes.push(`大站快车 · 不停靠 ${skipNames.join('、')}`);
          }
          if (hasLayover) notes.push(`列车在${formatLayoverText(dep.stoppingTimes)}`);
          const isDepotSolid = Boolean(dep.isTerminusOnly);
          return {
            dep,
            mm,
            isNext: dep.tripIndex === nextTripIdx && !dep.isTerminusOnly,
            ringColor: isDepotSolid
              ? '#0284c7'
              : dep.isThrough
                ? '#9333ea'
                : (legend?.color ?? (dep.isExpress ? EXPRESS_COLOR : null)),
            isExpress: dep.isExpress,
            isThrough: Boolean(dep.isThrough),
            isDepotSolid,
            hasLayover,
            title: `${formatClockHM(dep.departSec)} · ${notes.join(' · ')} — 点击追踪`,
          };
        }),
      }));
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
  <div
    class="tt-backdrop"
    role="presentation"
    onclick={close}
    in:m3Backdrop={{ duration: 220 }}
    out:m3Backdrop={{ duration: 180 }}
  >
    <div
      class="tt-modal"
      style={m3Style}
      role="dialog"
      aria-modal="true"
      aria-label="站点列车时刻表"
      tabindex="-1"
      onclick={(e) => e.stopPropagation()}
      onkeydown={(e) => e.key === 'Escape' && close()}
      in:m3Modal={{ duration: 300, y: 18, startScale: 0.94 }}
      out:m3Modal={{ duration: 190, y: 10, startScale: 0.96, easing: m3EmphasizedAccel, reverse: true }}
    >
      <!-- Dynamic Large Line-Color M3 Hero Header (smoothly re-themes when switching lines!) -->
      <div
        class="tt-hero"
        style:background={heroColor}
        style:color={heroFg}
        style:--hero-btn-bg={hexToRgba(heroFg, 0.16)}
      >
        <div class="hero-main">
          {#if activeLine}
            <LineBadge line={activeLine} size={46} darkMode={appState.darkMode} onHero />
          {/if}
          <div class="hero-titles">
            <h3>{station ? `${withStationSuffix(station.name)} · 列车时刻表` : '车站列车时刻表'}</h3>
            {#if station?.enName}
              <span class="hero-en">{station.enName}{activeLine ? ` · ${activeLine.name}` : ''}</span>
            {/if}
          </div>
        </div>
        <button class="tt-close" onclick={close} aria-label="关闭">
          <Icon name="close" size={20} />
        </button>
      </div>

      <!-- Controls Bar: Station Switcher + Weekday/Weekend M3 Segmented Control -->
      <div class="tt-controls">
        <div class="tt-search-box">
          <Icon name="search" size={17} />
          <input
            type="text"
            placeholder="切换车站（如：安华桥、新发地、西直门）"
            bind:value={searchText}
          />
        </div>
        <div class="cal-switch" role="group" aria-label="日期类型">
          {#if selectedLineCode === 'SR_S1' || selectedLineCode === 'SR_S5' || selectedLineCode === 'SR_S6'}
            <span class="cal-daily-pill">每日</span>
          {:else if selectedLineCode === 'SR_S2'}
            <button
              class={['cal-btn', { active: appState.calendar === 'weekday' }]}
              onclick={() => (appState.calendar = 'weekday')}
            >周二至周四</button>
            <button
              class={['cal-btn', { active: appState.calendar === 'weekend' }]}
              onclick={() => (appState.calendar = 'weekend')}
            >周五至周一及节假日</button>
          {:else}
            <button
              class={['cal-btn', { active: appState.calendar === 'weekday' }]}
              onclick={() => (appState.calendar = 'weekday')}
            >工作日</button>
            <button
              class={['cal-btn', { active: appState.calendar === 'weekend' }]}
              onclick={() => (appState.calendar = 'weekend')}
            >双休日</button>
          {/if}
        </div>
      </div>

      {#if searchResults.length > 0}
        <div class="st-picker-list">
          {#each searchResults as s (s.id)}
            <button
              class="picker-chip"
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
        <!-- Line Switcher + Terminus Direction Bar -->
        <div class="selectors-wrap">
          {#if stationLines.length > 1}
            <div class="line-row">
              {#each stationLines as line (line.code)}
                <button
                  class={['line-chip', { active: selectedLineCode === line.code }]}
                  style:--chip-col={appState.darkMode ? line.darkColor : line.color}
                  style:--chip-fg={contrastOnHex(appState.darkMode ? line.darkColor : line.color)}
                  onclick={() => (selectedLineCode = line.code)}
                >
                  <span class="chip-dot"></span>
                  <span>{line.name}</span>
                </button>
              {/each}
            </div>
          {/if}

          {#if directionTabs.length > 0}
            <div class="dir-row">
              {#each directionTabs as dt (dt.rawDir)}
                <button
                  class={['dir-tab', { active: selectedDir === dt.rawDir }]}
                  onclick={() => (selectedDir = dt.rawDir)}
                >
                  {dt.displayLabel}
                </button>
              {/each}
            </div>
          {/if}
        </div>

        <!-- Next Departure M3 Tonal Highlight Banner -->
        {#if nextDep}
          <div class="next-banner">
            <div class="next-left">
              <span class="next-tag">下一班</span>
              <strong class="next-time tabular-nums">{formatClockHM(nextDep.departSec)}</strong>
              <span class="next-cd tabular-nums">
                {nextDep.departSec >= appState.clockSec ? `${nextDiffMin} 分钟后` : '明日首班'}
              </span>
              {#if nextDep.trainNo}
                <span class="status-pill full tabular-nums">{nextDep.trainNo}次</span>
              {/if}
              {#if nextDep.isThrough}
                <span class="status-pill through">
                  {nextDep.planName || '跨线车'} · 直通 {net.stations[nextDep.terminusStationId]?.name}
                </span>
              {:else if nextDep.isShortTurn}
                <span class="status-pill short">
                  区间/回库 · 终到 {net.stations[nextDep.terminusStationId]?.name}
                </span>
              {:else if nextDep.isLoop}
                <span class="status-pill full">全程环行</span>
              {:else if selectedLineCode === 'M34' && selectedDir.includes('出城')}
                <span class="status-pill full">全程 · 经3号/2号航站楼终到 {activeDirTab?.mainTerminusName || '北新桥'}</span>
              {:else if activeDirTab?.mainTerminusName}
                <span class="status-pill full">全程 · 终到 {activeDirTab.mainTerminusName}</span>
              {/if}
              {#if nextDep.isExpress}
                <span class="status-pill express">大站快车</span>
              {/if}
              {#if nextDep.stoppingTimes && Object.keys(nextDep.stoppingTimes).length > 0}
                <span class="status-pill layover">{formatLayoverText(nextDep.stoppingTimes)}</span>
              {/if}
            </div>
            <button class="track-btn" onclick={() => pickTrain(nextDep)}>
              <Icon name="train" size={15} />
              <span>追踪此车</span>
            </button>
          </div>
        {/if}

        <!-- Clean Zebra-Striped Hour Grid with M3 Circular Ring Badges for Short-Turn Trains -->
        <div class="tt-scroll">
          {#key `${station?.id}:${selectedLineCode}:${selectedDir}:${appState.calendar}`}
          <div class="tt-grid-stage">
          {#if appState.timetableLoading || !timetable}
            <div class="empty-msg">正在加载{appState.calendar === 'weekday' ? '工作日' : '双休日'}时刻表…</div>
          {:else if hourRows.length === 0}
            <div class="empty-msg">该线路此方向暂无发车数据（可能为终点下客站）</div>
          {:else}
            {#each hourRows as row, rIdx (row.hr)}
              <div class={['hour-row', { zebra: rIdx % 2 === 1 }]}>
                <div class="hour-col tabular-nums">{row.hrLabel}</div>
                <div class="mins-col">
                  {#each row.items as item (item.dep.tripIndex)}
                    <button
                      class={[
                        'min-btn tabular-nums',
                        {
                          'has-ring':
                            item.ringColor !== null && !item.isExpress && !item.isThrough && !item.isDepotSolid,
                          'is-depot-solid': item.isDepotSolid,
                          'is-through': item.isThrough,
                          'is-express': item.isExpress,
                          'has-layover': item.hasLayover,
                          'has-train-no': Boolean(item.dep.trainNo),
                          'is-next': item.isNext,
                        },
                      ]}
                      style:--ring-col={item.ringColor ?? 'transparent'}
                      style:--layover-col={LAYOVER_COLOR}
                      onclick={() => pickTrain(item.dep)}
                      title={item.title}
                    >
                      {#if item.dep.trainNo}
                        <span class="tno-tag">{item.dep.trainNo}</span>
                      {/if}
                      <span>{item.mm}</span>
                    </button>
                  {/each}
                </div>
              </div>
            {/each}
          {/if}
          </div>
          {/key}
        </div>

        <!-- Official-Style Bottom Legend (Short-turn rings + Through-running + Express non-stop + Layover dashed boxes) -->
        <div class="tt-footer">
          {#if shortTurnLegend.size > 0 || throughLegends.length > 0 || expressLegends.length > 0 || layoverLegends.length > 0}
            <div class="legend-rings">
              {#each [...shortTurnLegend.values()] as entry (entry.terminusId)}
                <span class="ring-legend-item">
                  <span
                    class={[
                      'legend-circle',
                      { 'depot-solid': activeLine?.isLoop && entry.terminusId === station?.id },
                    ]}
                    style:border-color={activeLine?.isLoop && entry.terminusId === station?.id ? '#0284c7' : entry.color}
                  ></span>
                  <span>
                    终到 <strong>{withStationSuffix(entry.name)}</strong>{#if activeLine?.isLoop && entry.terminusId === station?.id}（清客回库）{/if}
                  </span>
                </span>
              {/each}
              {#if activeLine?.isLoop}
                <span class="ring-legend-item">
                  <span class="legend-plain-sample">06</span>
                  <span>无圈 = <strong>全程环行（循环车）</strong></span>
                </span>
              {/if}
              {#each throughLegends as th (th.terminusId)}
                <span class="ring-legend-item">
                  <span class="legend-circle through"></span>
                  <span><strong>{th.planName}</strong>（直通终到 <strong>{withStationSuffix(th.name)}</strong>）</span>
                </span>
              {/each}
              {#each expressLegends as exp, eIdx (eIdx)}
                <span class="ring-legend-item" title={`不停靠：${exp.skipNames.join('、')}`}>
                  <span class="legend-circle express" style:border-color={EXPRESS_COLOR}></span>
                  <span>
                    <strong>大站快车</strong>（不停靠 {exp.skipNames.slice(0, 4).join('、')}{exp.skipNames.length > 4 ? ` 等 ${exp.skipNames.length} 站` : ''}）
                  </span>
                </span>
              {/each}
              {#each layoverLegends as lay, lIdx (lIdx)}
                <span class="ring-legend-item">
                  <span class="legend-dashed-box" style:border-color={LAYOVER_COLOR}></span>
                  <span>列车在<strong>{withStationSuffix(lay.stationName)}</strong>预计停留 {lay.minutes} 分钟</span>
                </span>
              {/each}
            </div>
          {/if}
          <span class="footer-tip">点击任意发车分钟可在地图实时追踪该趟列车</span>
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
    -webkit-backdrop-filter: blur(8px);
    backdrop-filter: blur(8px);
    display: grid;
    place-items: center;
    padding: 14px;
  }

  .tt-modal {
    width: min(760px, 100%);
    max-height: 88vh;
    display: flex;
    flex-direction: column;
    overflow: hidden;
    border-radius: 28px;
    background: var(--md-surface-container);
    color: var(--md-on-surface);
    border: 1px solid var(--md-outline-variant);
    box-shadow: 0 24px 64px rgba(4, 10, 28, 0.44);
    will-change: transform, opacity;
    transition: background-color 260ms var(--m3-easing-standard);
  }

  /* Dynamic Full-Bleed Line Color Hero */
  .tt-hero {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-shrink: 0;
    gap: 12px;
    padding: 18px 20px;
    color: #ffffff;
    transition: background-color 300ms var(--m3-easing-standard);
  }

  .hero-main {
    display: flex;
    align-items: center;
    gap: 14px;
    min-width: 0;
  }

  .hero-titles h3 {
    margin: 0;
    font-size: 20px;
    font-weight: 700;
    letter-spacing: 0.2px;
  }

  .hero-en {
    font-size: 12px;
    opacity: 0.86;
  }

  .tt-close {
    width: 36px;
    height: 36px;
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

  .tt-controls {
    display: flex;
    align-items: center;
    flex-shrink: 0;
    gap: 10px;
    padding: 12px 18px 8px;
    flex-wrap: wrap;
  }

  .tt-search-box {
    flex: 1;
    min-width: 200px;
    height: 40px;
    padding: 0 14px;
    border-radius: 999px;
    background: var(--md-surface-highest);
    color: var(--md-on-surface-variant);
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .tt-search-box input {
    flex: 1;
    border: 0;
    background: transparent;
    color: var(--md-on-surface);
    font-size: 13px;
    outline: none;
  }

  .cal-switch {
    display: inline-flex;
    padding: 3px;
    border-radius: 999px;
    background: var(--md-surface-highest);
    gap: 2px;
  }

  .cal-btn {
    border: 0;
    padding: 0 14px;
    height: 34px;
    border-radius: 999px;
    background: transparent;
    color: var(--md-on-surface-variant);
    font-size: 12.5px;
    font-weight: 600;
    cursor: pointer;
    transition: all 200ms var(--m3-easing-standard);
  }

  .cal-btn.active {
    background: var(--md-primary);
    color: var(--md-on-primary);
  }

  .cal-daily-pill {
    display: inline-flex;
    align-items: center;
    padding: 7px 14px;
    border-radius: 999px;
    background: var(--md-primary);
    color: var(--md-on-primary);
    font-size: 12px;
    font-weight: 700;
    white-space: nowrap;
  }

  .st-picker-list {
    display: flex;
    flex-wrap: wrap;
    flex-shrink: 0;
    gap: 6px;
    padding: 0 18px 8px;
    max-height: 112px;
    overflow-y: auto;
    overscroll-behavior: contain;
    touch-action: pan-y;
    -webkit-overflow-scrolling: touch;
  }

  .picker-chip {
    display: inline-flex;
    gap: 6px;
    align-items: center;
    padding: 6px 12px;
    border-radius: 999px;
    border: 1px solid var(--md-outline-variant);
    background: var(--md-secondary-container);
    color: var(--md-on-secondary-container);
    font-size: 12px;
    cursor: pointer;
  }

  .selectors-wrap {
    display: flex;
    flex-direction: column;
    flex-shrink: 0;
    gap: 8px;
    padding: 2px 18px 10px;
  }

  .line-row,
  .dir-row {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
  }

  .line-chip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 6px 13px;
    border-radius: 999px;
    border: 1.5px solid var(--chip-col);
    background: transparent;
    color: var(--md-on-surface);
    font-size: 12.5px;
    font-weight: 700;
    cursor: pointer;
    transition: all 200ms var(--m3-easing-standard);
  }

  .chip-dot {
    width: 8px;
    height: 8px;
    border-radius: 999px;
    background: var(--chip-col);
  }

  .line-chip.active {
    background: var(--chip-col);
    color: var(--chip-fg, #ffffff);
  }

  .line-chip.active .chip-dot {
    background: currentColor;
  }

  .dir-tab {
    flex: 1;
    min-width: 150px;
    height: 38px;
    padding: 0 16px;
    border-radius: 14px;
    border: 1px solid var(--md-outline-variant);
    background: var(--md-surface-low);
    color: var(--md-on-surface-variant);
    font-size: 13px;
    font-weight: 700;
    cursor: pointer;
    transition: all 220ms var(--m3-easing-standard);
  }

  .dir-tab.active {
    background: var(--md-primary-container);
    color: var(--md-on-primary-container);
    border-color: var(--md-primary);
  }

  .next-banner {
    margin: 0 18px 10px;
    padding: 10px 14px;
    flex-shrink: 0;
    border-radius: 18px;
    background: var(--md-primary-container);
    color: var(--md-on-primary-container);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    flex-wrap: wrap;
    transition: background-color 260ms var(--m3-easing-standard);
  }

  .next-left {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
    font-size: 13px;
  }

  .next-tag {
    font-size: 11px;
    font-weight: 700;
    opacity: 0.8;
  }

  .next-time {
    font-size: 18px;
    font-weight: 800;
  }

  .next-cd {
    font-size: 12px;
    opacity: 0.85;
  }

  .status-pill {
    padding: 2px 9px;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 700;
    background: rgba(0, 0, 0, 0.1);
  }

  .track-btn {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 34px;
    padding: 0 14px;
    border-radius: 999px;
    border: 0;
    background: var(--md-primary);
    color: var(--md-on-primary);
    font-size: 12px;
    font-weight: 700;
    cursor: pointer;
  }

  /* Clean Zebra-Striped Compact Hour Grid */
  .tt-scroll {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
    touch-action: pan-y;
    -webkit-overflow-scrolling: touch;
    margin: 0 18px;
    border-radius: 20px;
    border: 1px solid var(--md-outline-variant);
    background: var(--md-surface-low);
  }

  .tt-grid-stage {
    animation: ttSharedAxisIn 240ms var(--m3-easing-emphasized-decel) both;
  }

  @keyframes ttSharedAxisIn {
    from {
      opacity: 0;
      transform: translate3d(14px, 0, 0);
    }
    to {
      opacity: 1;
      transform: translate3d(0, 0, 0);
    }
  }

  .empty-msg {
    padding: 40px 16px;
    text-align: center;
    color: var(--md-on-surface-variant);
    font-size: 13px;
  }

  .hour-row {
    display: flex;
    align-items: flex-start;
    padding: 7px 10px;
    gap: 10px;
  }

  .hour-row.zebra {
    background: var(--md-surface-high);
  }

  .hour-col {
    width: 34px;
    height: 30px;
    flex-shrink: 0;
    border-radius: 10px;
    background: var(--md-primary-container);
    color: var(--md-on-primary-container);
    font-size: 14px;
    font-weight: 800;
    display: grid;
    place-items: center;
  }

  .mins-col {
    display: flex;
    flex-wrap: wrap;
    gap: 4px 5px;
    flex: 1;
    align-items: center;
  }

  .min-btn {
    width: 30px;
    height: 30px;
    padding: 0;
    border-radius: 999px;
    border: 2px solid transparent;
    background: transparent;
    color: var(--md-on-surface);
    font-size: 13.5px;
    font-weight: 600;
    display: grid;
    place-items: center;
    cursor: pointer;
    transition: all 160ms var(--m3-easing-standard);
  }

  .min-btn:hover {
    background: var(--md-secondary-container);
    color: var(--md-on-secondary-container);
    transform: scale(1.1);
  }

  /* Clean M3 Circle Ring Badge for Short-Turn Trains (matching official Beijing Subway!) */
  .min-btn.has-ring {
    border-color: var(--ring-col);
    font-weight: 700;
  }

  /* Official Beijing Subway Timetable Style: Solid Sky-Blue Circle for Loop Depot Return at Home Station */
  .min-btn.is-depot-solid {
    background: #0284c7;
    border-color: #0284c7;
    color: #ffffff;
    font-weight: 800;
  }

  .legend-circle.depot-solid {
    background: #0284c7;
    border-color: #0284c7;
  }

  .legend-plain-sample {
    font-family: var(--font-num);
    font-size: 11px;
    font-weight: 700;
    padding: 0 4px;
    border-radius: 4px;
    background: var(--md-surface-highest);
    color: var(--md-on-surface);
  }

  /* Official Beijing Subway Timetable Style: Solid Purple Filled Circle for 房-9跨线车! */
  .min-btn.is-through {
    background: #9333ea;
    border-color: #9333ea;
    color: #ffffff;
    font-weight: 800;
  }

  .status-pill.through {
    background: #9333ea;
    color: #ffffff;
  }

  .legend-circle.through {
    background: #9333ea;
    border-color: #9333ea;
  }

  /* Express Train (大站快车 / 通勤快速) distinct crisp ring */
  .min-btn.is-express {
    border-color: #0ea5e9;
    background: rgba(14, 165, 233, 0.16);
    font-weight: 800;
  }

  /* Overtaking / Layover Train (e.g. 常营站预计停留2分钟) dashed square border matching Official Line 6! */
  .min-btn.has-layover {
    border-radius: 7px;
    border: 1.8px dashed var(--layover-col, #38bdf8);
    font-weight: 700;
  }

  .legend-circle.express {
    background: rgba(14, 165, 233, 0.22);
  }

  .legend-dashed-box {
    width: 14px;
    height: 14px;
    border-radius: 4px;
    border: 1.8px dashed currentColor;
    display: inline-block;
  }

  .min-btn.is-next {
    background: var(--md-primary);
    color: var(--md-on-primary);
    font-weight: 800;
    box-shadow: 0 2px 8px rgba(0, 0, 0, 0.22);
  }

  /* Clean Compact Bottom Legend Bar */
  .min-btn.has-train-no {
    display: inline-flex;
    flex-direction: row;
    align-items: center;
    justify-content: center;
    width: auto;
    height: 28px;
    padding: 0 10px;
    gap: 5px;
    border-radius: 999px;
    background: var(--md-surface-highest);
    line-height: 1;
    white-space: nowrap;
  }

  .min-btn.has-train-no.is-next {
    background: var(--md-primary);
    color: var(--md-on-primary);
  }

  .tno-tag {
    font-size: 11px;
    font-weight: 800;
    color: var(--md-primary);
  }

  .min-btn.is-next .tno-tag {
    color: var(--md-on-primary);
    opacity: 0.92;
  }

  .tt-footer {
    padding: 12px 18px 16px;
    flex-shrink: 0;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    flex-wrap: wrap;
    font-size: 12px;
    color: var(--md-on-surface-variant);
  }

  .legend-rings {
    display: flex;
    align-items: center;
    gap: 14px;
    flex-wrap: wrap;
  }

  .ring-legend-item {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    color: var(--md-on-surface);
  }

  .legend-circle {
    width: 14px;
    height: 14px;
    border-radius: 999px;
    border: 2.2px solid currentColor;
    display: inline-block;
  }

  .footer-tip {
    font-size: 11px;
    opacity: 0.78;
    margin-left: auto;
  }

  @media (max-width: 767px) {
    .tt-backdrop {
      padding: 10px;
    }

    .tt-modal {
      max-height: 92vh;
      max-height: min(92dvh, 92vh);
      border-radius: 24px;
    }

    .tt-hero {
      padding: 12px 14px;
    }

    .hero-titles h3 {
      font-size: 17px;
    }

    .tt-controls {
      padding: 10px 14px 6px;
      gap: 8px;
    }

    .tt-search-box {
      min-width: 140px;
      height: 36px;
    }

    .selectors-wrap {
      padding: 2px 14px 8px;
      gap: 6px;
    }

    .dir-tab {
      min-width: 0;
      height: 34px;
      padding: 0 10px;
      font-size: 12px;
    }

    .next-banner {
      margin: 0 14px 8px;
      padding: 8px 12px;
      gap: 8px;
    }

    .next-time {
      font-size: 16px;
    }

    .tt-scroll {
      margin: 0 14px;
    }

    .tt-footer {
      padding: 8px 14px 12px;
      max-height: 92px;
      overflow-y: auto;
      overscroll-behavior: contain;
      touch-action: pan-y;
    }

    .footer-tip {
      margin-left: 0;
    }
  }
</style>
