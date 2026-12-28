<script lang="ts">
  import { appState } from '../core/layerStore.svelte';
  import type { LineInfo, NetworkData, StationInfo, TrackEdge } from '../core/types';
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
  import { formatDistanceKm } from './formatters';
  import Icon from './Icon.svelte';
  import LineBadge from './LineBadge.svelte';
  import {
    buildM3Palette,
    buildM3StyleVars,
    contrastOnHex,
    hexToRgba,
    mixHex,
  } from './theme/m3Dynamic';
  import {
    type ContainerSourceRect,
    m3Backdrop,
    m3ContainerTransform,
    m3EmphasizedAccel,
    m3Modal,
  } from './transitions';

  interface Props {
    net: NetworkData;
    lineMap: Map<string, LineInfo>;
    onJumpToStation: (stationId: number) => void;
    onOpenTimetable: (stationId: number, lineCode: string) => void;
  }

  let { net, lineMap, onJumpToStation, onOpenTimetable }: Props = $props();

  let selectedLineCode = $state<string | null>(null);
  let reversed = $state(false);
  let selectedBranch = $state<'main' | 'branch'>('main');
  let axisEl = $state<HTMLDivElement | null>(null);
  let modalEl = $state<HTMLDivElement | null>(null);
  let originRect = $state<ContainerSourceRect | null>(null);

  function measureTileRect(tileEl: Element | null): ContainerSourceRect | null {
    if (!tileEl) return null;
    const tr = tileEl.getBoundingClientRect();
    if (tr.width <= 0 || tr.height <= 0) return null;
    // Skip off-screen / scrolled-out tiles so Container Transform never flies off the viewport
    const cx = tr.left + tr.width * 0.5;
    const cy = tr.top + tr.height * 0.5;
    const clipBounds = modalEl?.querySelector('.lx-grid-body')?.getBoundingClientRect() ?? modalEl?.getBoundingClientRect();
    const minX = Math.max(0, clipBounds?.left ?? 0);
    const maxX = Math.min(window.innerWidth, clipBounds?.right ?? window.innerWidth);
    const minY = Math.max(0, clipBounds?.top ?? 0);
    const maxY = Math.min(window.innerHeight, clipBounds?.bottom ?? window.innerHeight);
    if (cx < minX || cx > maxX || cy < minY || cy > maxY) return null;
    return { left: tr.left, top: tr.top, width: tr.width, height: tr.height };
  }

  // Sync open/close state: always clear previous selection when closed or opened without a target line
  $effect(() => {
    if (appState.showLinesModal) {
      if (appState.explorerLineCode) {
        if (selectedLineCode !== appState.explorerLineCode) {
          originRect = null;
        }
        selectedLineCode = appState.explorerLineCode;
        reversed = false;
        selectedBranch = 'main';
      } else {
        selectedLineCode = null;
        originRect = null;
      }
    } else {
      selectedLineCode = null;
      appState.explorerLineCode = null;
      originRect = null;
    }
  });

  const metroLines = $derived(net.lines.filter((l) => l.style !== 'suburban_double'));
  const suburbanLines = $derived(net.lines.filter((l) => l.style === 'suburban_double'));

  const activeLine = $derived(
    selectedLineCode ? (lineMap.get(selectedLineCode) ?? null) : null,
  );

  const activeColor = $derived(
    activeLine
      ? appState.darkMode
        ? activeLine.darkColor
        : activeLine.color
      : '#0B173B',
  );
  const activeFg = $derived(contrastOnHex(activeColor));
  const gridM3Style = $derived(buildM3StyleVars('#0B173B', appState.darkMode));
  const gridPalette = $derived(buildM3Palette('#0B173B', appState.darkMode));
  const m3Style = $derived(buildM3StyleVars(activeLine?.color ?? '#0B173B', appState.darkMode));
  const detailQfFill = $derived(
    mixHex(activeColor, appState.darkMode ? 26 : 18, appState.darkMode ? '#131b2e' : '#ffffff'),
  );

  interface SchematicNode {
    station: StationInfo;
    intervalMinFromPrev: number;
    distFromPrevM: number;
    cumMin: number;
    cumDistM: number;
    otherLines: LineInfo[];
  }

  // Reconstruct ordered schematic station chain (including loop closing segment and SR_S6 Miyunbei/Huairoubei branch!)
  const lineSchematic = $derived.by(() => {
    if (!activeLine) {
      return { nodes: [] as SchematicNode[], totalMin: 0, totalDistM: 0, hasBranch: false, loopCloseMin: 0 };
    }
    const lineEdges = net.edges.filter((e) => e.lineCode === activeLine.code);
    if (lineEdges.length === 0) {
      return { nodes: [] as SchematicNode[], totalMin: 0, totalDistM: 0, hasBranch: false, loopCloseMin: 0 };
    }

    // Special exact one-way balloon loop order for Capital Airport Express (M34):
    // 北新桥 → 东直门 → 三元桥 → 3号航站楼 → 2号航站楼 → 三元桥 → 东直门 → 北新桥
    if (activeLine.code === 'M34') {
      const seqNames = ['北新桥', '东直门', '三元桥', '3号航站楼', '2号航站楼', '三元桥', '东直门', '北新桥'];
      const stByName = new Map<string, StationInfo>();
      for (const s of net.stations) {
        if (s.lines.includes('M34')) stByName.set(s.name, s);
      }
      const seqIds = seqNames.map((n) => stByName.get(n)?.id).filter((id): id is number => id !== undefined);
      const nodes: SchematicNode[] = [];
      let cumMin = 0;
      let cumDistM = 0;
      for (let i = 0; i < seqIds.length; i++) {
        const st = net.stations[seqIds[i]];
        if (!st) continue;
        let segMin = 0;
        let segDist = 0;
        if (i > 0) {
          const prevId = seqIds[i - 1];
          const edge =
            lineEdges.find((e) => e.fromStationId === prevId && e.toStationId === st.id) ??
            lineEdges.find((e) => !e.oneWay && e.fromStationId === st.id && e.toStationId === prevId);
          segMin = edge ? edge.displayMin || Math.max(1, Math.round(edge.nominalDurationSec / 60)) : 5;
          segDist = edge?.distanceMeters ?? 0;
        }
        cumMin += segMin;
        cumDistM += segDist;
        const otherLines = st.lines
          .filter((lc) => lc !== activeLine.code)
          .map((lc) => lineMap.get(lc))
          .filter((l): l is LineInfo => Boolean(l));
        nodes.push({
          station: st,
          intervalMinFromPrev: segMin,
          distFromPrevM: segDist,
          cumMin,
          cumDistM,
          otherLines,
        });
      }
      return { nodes, totalMin: cumMin, totalDistM: cumDistM, hasBranch: false, loopCloseMin: 0 };
    }

    // Detect branch (e.g. SR_S6 通密线 splits at 怀柔站 into 怀柔北支线 and 密云北主线)
    const outMap = new Map<number, TrackEdge[]>();
    for (const e of lineEdges) {
      const arr = outMap.get(e.fromStationId) ?? [];
      arr.push(e);
      outMap.set(e.fromStationId, arr);
    }
    const hasBranch = [...outMap.values()].some((arr) => arr.length > 1);

    const orderedEdges: TrackEdge[] = [];
    const visited = new Set<number>();
    let cur = lineEdges[0].fromStationId;
    let loopCloseMin = 0;

    while (true) {
      visited.add(cur);
      const outs = (outMap.get(cur) ?? []).filter((e) => !visited.has(e.toStationId));
      if (outs.length === 0) {
        // Check loop closing edge back to start
        const closing = (outMap.get(cur) ?? []).find((e) => e.toStationId === lineEdges[0].fromStationId);
        if (closing) loopCloseMin = closing.displayMin || Math.max(1, Math.round(closing.nominalDurationSec / 60));
        break;
      }
      let nextEdge = outs[0];
      if (outs.length > 1) {
        // Handle branch splits: SR_S6 (密云北主线 vs 怀柔北支线) and SR_S2 (延庆方向 vs 康庄·沙城方向)
        const mainBranchEdge = outs.find((e) => {
          const nm = net.stations[e.toStationId]?.name ?? '';
          return nm.includes('密云') || nm.includes('延庆');
        });
        const otherEdge = outs.find((e) => e !== mainBranchEdge) ?? outs[0];
        nextEdge = selectedBranch === 'main' && mainBranchEdge ? mainBranchEdge : otherEdge;
      }
      orderedEdges.push(nextEdge);
      cur = nextEdge.toStationId;
    }

    let edgeSeq = orderedEdges;
    if (reversed) {
      edgeSeq = [...orderedEdges].reverse().map((e) => ({
        ...e,
        fromStationId: e.toStationId,
        toStationId: e.fromStationId,
      }));
    }

    const nodes: SchematicNode[] = [];
    let cumMin = 0;
    let cumDistM = 0;

    const pushSt = (sid: number, segMin: number, segDist: number) => {
      const st = net.stations[sid];
      if (!st) return;
      cumMin += segMin;
      cumDistM += segDist;
      const otherLines = st.lines
        .filter((lc) => lc !== activeLine.code)
        .map((lc) => lineMap.get(lc))
        .filter((l): l is LineInfo => Boolean(l));
      nodes.push({
        station: st,
        intervalMinFromPrev: segMin,
        distFromPrevM: segDist,
        cumMin,
        cumDistM,
        otherLines,
      });
    };

    if (edgeSeq.length > 0) {
      pushSt(edgeSeq[0].fromStationId, 0, 0);
      for (const e of edgeSeq) {
        const mins = e.displayMin || Math.max(1, Math.round(e.nominalDurationSec / 60));
        pushSt(e.toStationId, mins, e.distanceMeters);
      }
    }

    return {
      nodes,
      totalMin: cumMin + (activeLine.isLoop ? loopCloseMin : 0),
      totalDistM: cumDistM,
      hasBranch,
      loopCloseMin,
    };
  });

  // Precompute station count per line for the grid tiles
  const lineStationCount = $derived.by(() => {
    const counts = new Map<string, number>();
    for (const st of net.stations) {
      for (const lc of st.lines) counts.set(lc, (counts.get(lc) ?? 0) + 1);
    }
    return counts;
  });

  function openLine(code: string, sourceEl?: Element | null) {
    const targetTile = sourceEl ?? modalEl?.querySelector(`[data-line-code="${code}"]`) ?? null;
    originRect = measureTileRect(targetTile);
    selectedLineCode = code;
    appState.explorerLineCode = code;
    reversed = false;
    selectedBranch = 'main';
    if (axisEl) {
      axisEl.scrollLeft = 0;
      axisEl.scrollTop = 0;
    }
  }

  function backToGrid() {
    if (selectedLineCode && modalEl) {
      const tileEl = modalEl.querySelector(`[data-line-code="${selectedLineCode}"]`);
      originRect = measureTileRect(tileEl);
    } else {
      originRect = null;
    }
    selectedLineCode = null;
    appState.explorerLineCode = null;
  }

  function close() {
    appState.showLinesModal = false;
    if (appState.activeMobileTab === 'lines') appState.activeMobileTab = 'map';
  }

  function handleStationClick(stationId: number) {
    close();
    onJumpToStation(stationId);
  }

  function onAxisWheel(e: WheelEvent) {
    if (!axisEl || window.innerWidth < 768) return;
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
      e.preventDefault();
      axisEl.scrollLeft += e.deltaY * 1.15;
    }
  }

  function scrollAxis(deltaPx: number) {
    axisEl?.scrollBy({ left: deltaPx, behavior: 'smooth' });
  }

  function lineBg(l: LineInfo): string {
    return appState.darkMode ? l.darkColor : l.color;
  }

  function lineFg(l: LineInfo): string {
    return contrastOnHex(lineBg(l));
  }

  function lineTileStyle(l: LineInfo): string {
    const hex = lineBg(l);
    const p = gridPalette;
    if (appState.darkMode) {
      return [
        `--tile-hex:${hex}`,
        `--tile-light-hex:${l.color}`,
        `--tile-ink:${mixHex(hex, 34, '#f1f5ff')}`,
        `--tile-border:${mixHex(hex, 26, p.outlineVariant)}`,
        `--tile-bg:${mixHex(hex, 10, p.surfaceHigh)}`,
        `--tile-bg-hover:${mixHex(hex, 18, p.surfaceHighest)}`,
        `--tile-border-hover:${mixHex(hex, 56, p.outlineVariant)}`,
        `--tile-shadow-hover:0 8px 22px rgba(2, 6, 18, 0.42)`,
      ].join(';');
    }
    return [
      `--tile-hex:${hex}`,
      `--tile-light-hex:${l.color}`,
      `--tile-ink:${mixHex(l.color, 62, '#181c24')}`,
      `--tile-border:${mixHex(hex, 20, p.outlineVariant)}`,
      `--tile-bg:${mixHex(hex, 6, p.surfaceLow)}`,
      `--tile-bg-hover:${mixHex(hex, 13, p.surfaceLow)}`,
      `--tile-border-hover:${mixHex(hex, 48, p.outlineVariant)}`,
      `--tile-shadow-hover:0 6px 18px ${hexToRgba(mixHex(hex, 42, '#081028'), 0.22)}`,
    ].join(';');
  }

  // Official Beijing Rail internal/suburban numbering displayed in parentheses on non-numeric lines
  const LINE_CODE_HINT: Record<string, string> = {
    M24: '24号线',
    M25: '25号线',
    M25Y: '25号线支线',
    M26: '26号线',
    M27: '27号线',
    M29: '29号线',
    M34: '34号线',
    M35: '35号线',
    SR_S1: 'S1',
    SR_S2: 'S2',
    SR_S5: 'S5',
    SR_S6: 'S6',
  };

  // Official BJMINI.ai English line subtitles
  const LINE_EN_NAME: Record<string, string> = {
    M1: 'Line 1 · Ba Tong',
    M2: 'Line 2',
    M3: 'Line 3',
    M4: 'Line 4 · Da Xing',
    M5: 'Line 5',
    M6: 'Line 6',
    M7: 'Line 7',
    M8: 'Line 8',
    M9: 'Line 9',
    M10: 'Line 10',
    M11: 'Line 11',
    M12: 'Line 12',
    M13: 'Line 13',
    M14: 'Line 14',
    M15: 'Line 15',
    M16: 'Line 16',
    M17: 'Line 17',
    M18: 'Line 18',
    M19: 'Line 19',
    M22: 'Line 22 · Ping Gu',
    M24: 'Yi Zhuang Line',
    M25: 'Fang Shan Line',
    M25Y: 'Yan Fang Line',
    M26: 'Line S1',
    M27: 'Chang Ping Line',
    M29: 'Xi Jiao Line',
    T1: 'Yi Zhuang T1 Line',
    M34: 'Capital Airport Express',
    M35: 'Daxing Airport Express',
    SR_S1: 'Suburban Railway Line S1',
    SR_S2: 'Suburban Railway Line S2',
    SR_S5: 'Suburban Railway Line S5',
    SR_S6: 'Suburban Railway Line S6',
  };


</script>

{#if appState.showLinesModal}
  <div
    class="lx-backdrop"
    role="presentation"
    onclick={close}
    in:m3Backdrop={{ duration: 220 }}
    out:m3Backdrop={{ duration: 180 }}
  >
    <!-- VIEW 1: Authentic BJMINI.ai + M3 Line Grid (stays mounted & gently recessed behind a soft M3 scrim) -->
    <div
      bind:this={modalEl}
      class={['lx-modal', 'lx-grid-modal', { receded: Boolean(activeLine) }]}
      style={gridM3Style}
      role="dialog"
      aria-modal={!activeLine}
      aria-hidden={Boolean(activeLine)}
      aria-label="北京轨道交通线路图鉴"
      tabindex="-1"
      onclick={(e) => e.stopPropagation()}
      onkeydown={(e) => e.key === 'Escape' && close()}
      in:m3Modal={{ duration: 300, y: 18, startScale: 0.93 }}
      out:m3Modal={{ duration: 190, y: 10, startScale: 0.95, easing: m3EmphasizedAccel, reverse: true }}
    >
      <div class="lx-grid-head">
        <div class="lx-head-left">
          <img src="./assets/icon-scallop-ring.svg" alt="" class="lx-ring-icon" />
          <div>
            <h2>线路图鉴 · 单线区间用时</h2>
            <p>点击任意线路进入原稿风格区间纵览，点击站点即可在地图上精准定位</p>
          </div>
        </div>
        <button class="lx-close light" onclick={close} aria-label="关闭">
          <Icon name="close" size={20} />
        </button>
      </div>

      <div class="lx-grid-body">
        <div class="lx-sec-title">城市轨道交通（地铁 · 有轨电车 · 机场线）</div>
        <div class="line-tile-grid">
          {#each metroLines as line (line.code)}
            <button
              class="line-tile"
              data-line-code={line.code}
              style={lineTileStyle(line)}
              onclick={(e) => openLine(line.code, e.currentTarget)}
            >
              <div class="tile-badge-wrap">
                <LineBadge {line} size={44} darkMode={appState.darkMode} />
              </div>
              <div class="tile-body">
                <div class="tile-main">
                  <span class="tile-name">{line.name}</span>
                  {#if LINE_CODE_HINT[line.code]}
                    <span class="tile-hint tabular-nums">({LINE_CODE_HINT[line.code]})</span>
                  {/if}
                </div>
                {#if LINE_EN_NAME[line.code]}
                  <span class="tile-en">{LINE_EN_NAME[line.code]}</span>
                {/if}
                <span class="tile-meta tabular-nums">
                  {lineStationCount.get(line.code) ?? 0} 站{line.isLoop ? ' · 环线' : ''}
                </span>
              </div>
            </button>
          {/each}
        </div>

        <div class="lx-sec-title sub">北京市郊铁路（不并网单独计费 · 含 12306 车次）</div>
        <div class="line-tile-grid suburban-grid">
          {#each suburbanLines as line (line.code)}
            <button
              class="line-tile sub-tile"
              data-line-code={line.code}
              style={lineTileStyle(line)}
              onclick={(e) => openLine(line.code, e.currentTarget)}
            >
              <div class="tile-badge-wrap">
                <LineBadge {line} size={44} darkMode={appState.darkMode} />
              </div>
              <div class="tile-body">
                <div class="tile-main">
                  <span class="tile-name">{line.name}</span>
                  {#if LINE_CODE_HINT[line.code]}
                    <span class="tile-hint tabular-nums">({LINE_CODE_HINT[line.code]})</span>
                  {/if}
                </div>
                {#if LINE_EN_NAME[line.code]}
                  <span class="tile-en">{LINE_EN_NAME[line.code]}</span>
                {/if}
                <span class="tile-meta tabular-nums">{lineStationCount.get(line.code) ?? 0} 站 · 市郊铁路</span>
              </div>
            </button>
          {/each}
        </div>
      </div>
    </div>

    {#if activeLine}
      <!-- Synchronized M3 inner scrim: keeps the line grid softly visible underneath; clicking it returns smoothly to the grid -->
      <div
        class="lx-detail-scrim"
        role="presentation"
        onclick={(e) => {
          e.stopPropagation();
          backToGrid();
        }}
        in:m3Backdrop={{ duration: 240 }}
        out:m3Backdrop={{ duration: 200 }}
      ></div>

      <!-- VIEW 2: Compact M3 Container Transform card expanding directly out of the clicked line card -->
      <div
        class="lx-modal lx-detail-modal"
        style={`${m3Style};--line-hex:${activeColor};--qf-fill:${detailQfFill}`}
        role="dialog"
        aria-modal="true"
        aria-label={`${activeLine.name} 区间用时`}
        tabindex="-1"
        onclick={(e) => e.stopPropagation()}
        onkeydown={(e) => e.key === 'Escape' && backToGrid()}
        in:m3ContainerTransform={{ sourceRect: originRect, duration: 380 }}
        out:m3ContainerTransform={{ sourceRect: originRect, duration: 250, reverse: true }}
      >
        <div class="lx-detail-hero" style:background={activeColor} style:color={activeFg}>
          <div class="hero-left-group">
            <button class="back-btn" onclick={backToGrid}>
              ← 所有线路
            </button>
            <span class="hero-badge-pop">
              <LineBadge line={activeLine} size={46} darkMode={appState.darkMode} onHero />
            </span>
            <div>
              <h2>{activeLine.name}</h2>
              <p class="tabular-nums">
                共 {lineSchematic.nodes.length} 站 · 全程约 {lineSchematic.totalMin} 分钟 · {formatDistanceKm(lineSchematic.totalDistM)}
                {#if activeLine.isLoop} · 环形线路{/if}
              </p>
            </div>
          </div>

          <div class="hero-right-group">
            {#if lineSchematic.hasBranch}
              <div class="branch-switch">
                <button
                  class={['br-btn', { active: selectedBranch === 'main' }]}
                  onclick={() => (selectedBranch = 'main')}
                >{activeLine.code === 'SR_S2' ? '延庆方向' : '密云北主线'}</button>
                <button
                  class={['br-btn', { active: selectedBranch === 'branch' }]}
                  onclick={() => (selectedBranch = 'branch')}
                >{activeLine.code === 'SR_S2' ? '康庄·沙城（周五-周一）' : '怀柔北支线'}</button>
              </div>
            {/if}
            {#if activeLine.code === 'M34'}
              <span class="dir-flip-btn static-loop">↻ 单向环线 · 经T3→T2</span>
            {:else}
              <button class="dir-flip-btn" onclick={() => (reversed = !reversed)}>
                <Icon name="swap" size={16} />
                <span>
                  {lineSchematic.nodes[0]?.station.name ?? ''} → {lineSchematic.nodes[lineSchematic.nodes.length - 1]?.station.name ?? ''}
                </span>
              </button>
            {/if}
            <div class="axis-scroll-btns">
              <button class="hero-scroll-btn" onclick={() => scrollAxis(-380)} aria-label="向左滚动">◀</button>
              <button class="hero-scroll-btn" onclick={() => scrollAxis(380)} aria-label="向右滚动">▶</button>
            </div>
            <button class="lx-close" onclick={close} aria-label="关闭">
              <Icon name="close" size={20} />
            </button>
          </div>
        </div>

        <!-- Horizontal Scrollable Authentic BJMINI.ai Line Axis -->
        <div class="axis-stage">
          {#key `${activeLine.code}:${reversed}:${selectedBranch}`}
          <div
            class={['h-axis', { suburban: activeLine.style === 'suburban_double' }]}
            bind:this={axisEl}
            onwheel={onAxisWheel}
          >
            {#each lineSchematic.nodes as node, idx (idx)}
              {#if idx > 0}
                <div class="h-seg">
                  {#if activeLine.style === 'suburban_double'}
                    <!-- Authentic BJMINI.ai suburban rail: white outer halo + colored rail + white rounded-pill inner dashes -->
                    <svg class="h-rail-sub-svg" viewBox="0 0 118 14" preserveAspectRatio="none" aria-hidden="true">
                      <line x1="0" y1="7" x2="118" y2="7" stroke="var(--sym-halo)" stroke-width="12.5" />
                      <line x1="0" y1="7" x2="118" y2="7" stroke="var(--line-hex)" stroke-width="9" />
                      <line
                        x1="4"
                        y1="7"
                        x2="114"
                        y2="7"
                        stroke="var(--sym-bg)"
                        stroke-width="3.2"
                        stroke-dasharray="15 15"
                        stroke-linecap="round"
                      />
                    </svg>
                    <div class="v-rail-sub" aria-hidden="true"></div>
                    <!-- Authentic BJMINI.ai 6-lobe stroked suburban time shield sitting neatly above the rail -->
                    <div class="h-sub-shield tabular-nums" title={`市郊站间用时 ${node.intervalMinFromPrev} 分钟`}>
                      <svg viewBox={AI_SUBURBAN_TIME_SHIELD_VIEWBOX} class="h-qf-svg" aria-hidden="true">
                        <path
                          d={AI_SUBURBAN_TIME_SHIELD_PATH}
                          fill="var(--sym-bg)"
                          stroke="var(--line-hex)"
                          stroke-width="1.55"
                          stroke-linejoin="round"
                        />
                      </svg>
                      <span class="h-sub-num">{node.intervalMinFromPrev}</span>
                    </div>
                  {:else}
                    <div class="h-rail"></div>
                    <!-- Exact BJMINI.ai stroke-free plump 4-petal quatrefoil interval shield -->
                    <div class="h-quatrefoil tabular-nums" title={`站间用时 ${node.intervalMinFromPrev} 分钟`}>
                      <svg viewBox={AI_QUATREFOIL_VIEWBOX} class="h-qf-svg" aria-hidden="true">
                        <path d={AI_QUATREFOIL_PATH} fill="var(--qf-fill)" />
                      </svg>
                      <span class="h-qf-num">{node.intervalMinFromPrev}</span>
                    </div>
                  {/if}
                  <span class="v-seg-meta tabular-nums">
                    {node.intervalMinFromPrev} 分钟{#if node.distFromPrevM > 0} · {formatDistanceKm(node.distFromPrevM)}{/if}
                  </span>
                </div>
              {/if}

              <div
                class={[
                  'h-node',
                  {
                    'has-prev': idx > 0,
                    'has-next':
                      idx < lineSchematic.nodes.length - 1 ||
                      (activeLine.isLoop && lineSchematic.loopCloseMin > 0),
                  },
                ]}
              >
                <!-- Top (Desktop) / Left (Mobile): Cumulative Time Pill -->
                <span class="cum-min tabular-nums">
                  {idx === 0 ? '始发' : `+${node.cumMin}分`}
                </span>

                <!-- Center: Exact BJMINI.ai Station Symbol (Normal / Transfer Twin-Arrows / 6-Lobe Railway) -->
                <button
                  class="station-hit"
                  onclick={() => handleStationClick(node.station.id)}
                  title={`在地图上定位 ${node.station.name}`}
                >
                  {#if node.station.symbolType === 'metro_transfer' || node.station.symbolType === 'metro_long_transfer'}
                    <svg viewBox="0 0 32 32" class="st-sym xfer" aria-hidden="true">
                      <circle cx="16" cy="16" r="14.5" fill="var(--sym-halo)" />
                      <circle cx="16" cy="16" r="12.2" fill="var(--sym-bg)" stroke="var(--sym-ink)" stroke-width="3.2" />
                      <path d={AI_TRANSFER_ARROW_BODY_1} fill="var(--sym-bg)" stroke={AI_TRANSFER_ARROW_COLOR} stroke-width="0.6" />
                      <path d={AI_TRANSFER_ARROW_BODY_2} fill="var(--sym-bg)" stroke={AI_TRANSFER_ARROW_COLOR} stroke-width="0.6" />
                      <path d={AI_TRANSFER_ARROW_WING_1} fill={AI_TRANSFER_ARROW_COLOR} />
                      <path d={AI_TRANSFER_ARROW_WING_2} fill={AI_TRANSFER_ARROW_COLOR} />
                    </svg>
                  {:else if node.station.symbolType === 'metro_near_railway' || node.station.symbolType === 'suburban_station'}
                    <svg viewBox="0 0 32 32" class="st-sym rail" aria-hidden="true">
                      <path
                        d={AI_RAILWAY_STATION_PATH}
                        fill="none"
                        stroke="var(--sym-halo)"
                        stroke-width="7.2"
                        stroke-linejoin="round"
                      />
                      <path
                        d={AI_RAILWAY_STATION_PATH}
                        fill="var(--sym-bg)"
                        stroke="var(--line-hex)"
                        stroke-width="3.4"
                        stroke-linejoin="round"
                      />
                    </svg>
                  {:else}
                    <span class="st-dot"></span>
                  {/if}
                </button>

                <!-- Bottom (Desktop) / Right (Mobile): Station Name + English + Transfer Pills + Timetable Shortcut -->
                <div class="st-info">
                  <button class="st-label-btn" onclick={() => handleStationClick(node.station.id)}>
                    <strong class="st-zh">{node.station.name}</strong>
                    {#if node.station.enName}
                      <span class="st-en">{node.station.enName}</span>
                    {/if}
                  </button>

                  {#if node.otherLines.length > 0}
                    <div class="xfer-badges">
                      {#each node.otherLines as ol (ol.code)}
                        <button
                          class="xfer-pill"
                          style:background={lineBg(ol)}
                          style:color={lineFg(ol)}
                          onclick={() => openLine(ol.code)}
                          title={`切换到 ${ol.name}`}
                        >
                          {ol.shortName}
                        </button>
                      {/each}
                    </div>
                  {/if}

                  <button
                    class="tt-mini-btn"
                    onclick={() => {
                      close();
                      onOpenTimetable(node.station.id, activeLine.code);
                    }}
                  >
                    时刻表
                  </button>
                </div>
              </div>
            {/each}

            {#if activeLine.isLoop && lineSchematic.loopCloseMin > 0}
              <div class="h-seg loop-tail">
                <div class="h-rail loop-dash"></div>
                <div class="h-quatrefoil tabular-nums" title={`环线首尾衔接 ${lineSchematic.loopCloseMin} 分钟`}>
                  <svg viewBox={AI_QUATREFOIL_VIEWBOX} class="h-qf-svg" aria-hidden="true">
                    <path d={AI_QUATREFOIL_PATH} fill="var(--qf-fill)" />
                  </svg>
                  <span class="h-qf-num">{lineSchematic.loopCloseMin}</span>
                </div>
                <span class="v-seg-meta tabular-nums">{lineSchematic.loopCloseMin} 分钟 · 环线衔接</span>
              </div>
              <div class="loop-cap">↺ 环行回 {lineSchematic.nodes[0]?.station.name}</div>
            {/if}
          </div>
          {/key}
        </div>
      </div>
    {/if}
  </div>
{/if}

<style>
  .lx-backdrop {
    position: fixed;
    inset: 0;
    z-index: 62;
    background: rgba(5, 11, 28, 0.56);
    -webkit-backdrop-filter: blur(8px);
    backdrop-filter: blur(8px);
    display: grid;
    place-items: center;
    padding: 16px;
  }

  .lx-modal {
    grid-area: 1 / 1;
    position: relative;
    --sym-bg: #ffffff;
    --sym-halo: #ffffff;
    --sym-ink: #0c1324;
    width: min(1040px, 100%);
    max-height: 86vh;
    display: flex;
    flex-direction: column;
    overflow: hidden;
    border-radius: 28px;
    background: var(--md-surface-container);
    color: var(--md-on-surface);
    border: 1px solid var(--md-outline-variant);
    box-shadow: 0 28px 72px rgba(4, 10, 32, 0.45);
    contain: layout style paint;
    will-change: transform, opacity;
  }

  .lx-grid-modal {
    z-index: 1;
    transition: transform 320ms var(--m3-easing-emphasized-decel);
  }

  .lx-grid-modal.receded {
    transform: scale(0.965);
    pointer-events: none;
  }

  .lx-detail-scrim {
    position: fixed;
    inset: 0;
    z-index: 6;
    background: rgba(4, 9, 24, 0.56);
    will-change: opacity;
  }

  .lx-detail-modal {
    z-index: 12;
    height: auto;
  }

  :global(:root[data-theme='dark']) .lx-modal {
    --sym-bg: #0d1321;
    --sym-halo: #0d1321;
    --sym-ink: #f1f5ff;
  }

  @keyframes axisGlideIn {
    from {
      opacity: 0;
      transform: translate3d(14px, 0, 0);
    }
    to {
      opacity: 1;
      transform: translate3d(0, 0, 0);
    }
  }

  @keyframes heroBadgeSpring {
    0% {
      opacity: 0;
      transform: scale(0.76) rotate(-6deg);
    }
    72% {
      opacity: 1;
      transform: scale(1.05) rotate(1deg);
    }
    100% {
      opacity: 1;
      transform: scale(1) rotate(0deg);
    }
  }

  /* Grid View Header matching original BJMINI.ai Indigo Lattice */
  .lx-grid-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-shrink: 0;
    gap: 12px;
    padding: 18px 22px;
    color: #fff;
    background-color: #0b173b;
    background-image: var(--bg-lattice-dark);
    background-size: 86px 87px;
    background-repeat: repeat;
    border-bottom: 1px solid rgba(182, 208, 255, 0.25);
  }

  .lx-head-left {
    display: flex;
    align-items: center;
    gap: 12px;
  }

  .lx-ring-icon {
    width: 28px;
    height: 28px;
    flex-shrink: 0;
  }

  .lx-grid-head h2 {
    margin: 0;
    font-family: var(--font-display);
    font-size: 22px;
    font-weight: 400;
    letter-spacing: 0.6px;
  }

  .lx-grid-head p {
    margin: 2px 0 0;
    font-size: 12px;
    color: #c8dcff;
  }

  .lx-close {
    width: 36px;
    height: 36px;
    border-radius: 999px;
    border: 1px solid rgba(255, 255, 255, 0.28);
    background: rgba(0, 0, 0, 0.16);
    color: inherit;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    flex-shrink: 0;
  }

  .lx-close.light {
    color: #fff;
  }

  .lx-grid-body {
    flex: 1;
    min-height: 0;
    padding: 18px 22px 24px;
    overflow-y: auto;
    overscroll-behavior: contain;
    touch-action: pan-y;
    -webkit-overflow-scrolling: touch;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  .lx-sec-title {
    font-family: var(--font-display);
    font-size: 15px;
    letter-spacing: 0.4px;
    color: var(--md-on-surface-variant);
  }

  .lx-sec-title.sub {
    margin-top: 8px;
  }

  .line-tile-grid {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 10px;
  }

  .line-tile {
    display: flex;
    align-items: center;
    gap: 11px;
    padding: 10px 12px;
    border-radius: 20px;
    border: 1px solid var(--tile-border);
    background: var(--tile-bg);
    color: var(--md-on-surface);
    cursor: pointer;
    text-align: left;
    box-shadow: 0 1px 3px rgba(8, 16, 40, 0.06);
    transition:
      transform 200ms cubic-bezier(0.34, 1.56, 0.64, 1),
      background-color 180ms var(--m3-easing-standard),
      border-color 180ms var(--m3-easing-standard),
      box-shadow 180ms var(--m3-easing-standard);
  }

  :global(:root[data-theme='dark']) .line-tile {
    box-shadow: 0 2px 6px rgba(2, 6, 18, 0.24);
  }

  .line-tile:hover {
    transform: translateY(-2px);
    background: var(--tile-bg-hover);
    border-color: var(--tile-border-hover);
    box-shadow: var(--tile-shadow-hover);
  }

  .line-tile:active {
    transform: scale(0.965);
    border-radius: 14px;
    transition-duration: 90ms;
  }

  .line-tile:hover .tile-badge-wrap {
    transform: scale(1.07);
  }

  .hero-badge-pop {
    display: inline-flex;
    flex-shrink: 0;
    animation: heroBadgeSpring 420ms cubic-bezier(0.05, 0.7, 0.1, 1) 70ms both;
  }

  .tile-badge-wrap {
    display: inline-flex;
    flex-shrink: 0;
    transition: transform 220ms cubic-bezier(0.34, 1.56, 0.64, 1);
  }

  .tile-body {
    display: flex;
    flex-direction: column;
    min-width: 0;
    flex: 1;
    gap: 2px;
  }

  .tile-main {
    display: flex;
    align-items: baseline;
    gap: 4px;
    line-height: 1.2;
    min-width: 0;
  }

  .tile-name {
    font-size: 14.5px;
    font-weight: 700;
    color: var(--tile-ink);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .tile-hint {
    font-size: 11px;
    font-weight: 600;
    color: var(--md-on-surface-variant);
    opacity: 0.85;
    white-space: nowrap;
    flex-shrink: 0;
  }

  .tile-en {
    font-size: 10.5px;
    font-weight: 600;
    color: var(--tile-ink);
    opacity: 0.72;
    line-height: 1.15;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .tile-meta {
    font-size: 10.5px;
    font-weight: 500;
    color: var(--md-on-surface-variant);
    opacity: 0.8;
    margin-top: 1px;
  }

  /* View 2: Detail Hero */
  .lx-detail-hero {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-shrink: 0;
    flex-wrap: wrap;
    gap: 12px;
    padding: 16px 20px;
    transition: background-color 260ms var(--m3-easing-standard);
  }

  .hero-left-group,
  .hero-right-group {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
  }

  .back-btn,
  .dir-flip-btn {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 34px;
    padding: 0 12px;
    border-radius: 999px;
    border: 1px solid rgba(255, 255, 255, 0.34);
    background: rgba(0, 0, 0, 0.16);
    color: inherit;
    font-size: 12.5px;
    font-weight: 700;
    cursor: pointer;
    white-space: nowrap;
  }

  .dir-flip-btn.static-loop {
    cursor: default;
  }

  .lx-detail-hero h2 {
    margin: 0;
    font-size: 20px;
    font-weight: 800;
    line-height: 1.15;
  }

  .lx-detail-hero p {
    margin: 2px 0 0;
    font-size: 12px;
    opacity: 0.9;
  }

  .branch-switch {
    display: inline-flex;
    background: rgba(0, 0, 0, 0.2);
    border-radius: 999px;
    padding: 2px;
  }

  .br-btn {
    border: 0;
    background: transparent;
    color: inherit;
    padding: 5px 10px;
    border-radius: 999px;
    font-size: 11.5px;
    font-weight: 700;
    cursor: pointer;
  }

  .br-btn.active {
    background: #ffffff;
    color: #0f172a;
  }

  .axis-scroll-btns {
    display: flex;
    gap: 6px;
    flex-shrink: 0;
  }

  .hero-scroll-btn {
    width: 34px;
    height: 34px;
    border-radius: 999px;
    border: 1px solid rgba(255, 255, 255, 0.34);
    background: rgba(0, 0, 0, 0.16);
    color: inherit;
    cursor: pointer;
    font-size: 12px;
    display: grid;
    place-items: center;
  }

  /* Horizontal Schematic Stage */
  .axis-stage {
    flex: 1;
    min-height: 0;
    overflow: hidden;
    padding: 16px 20px 22px;
    display: flex;
    flex-direction: column;
    background: var(--md-surface-low);
  }

  .h-axis {
    display: flex;
    align-items: flex-start;
    overflow-x: auto;
    overflow-y: hidden;
    overscroll-behavior: contain;
    touch-action: pan-x;
    -webkit-overflow-scrolling: touch;
    padding: 22px 18px 20px;
    border-radius: 20px;
    background: #ffffff;
    border: 1px solid var(--md-outline-variant);
    /* Ultra-subtle authentic BJMINI.ai paper 田字格 */
    background-image:
      linear-gradient(to right, rgba(148, 163, 184, 0.08) 1px, transparent 1px),
      linear-gradient(to bottom, rgba(148, 163, 184, 0.08) 1px, transparent 1px);
    background-size: 32px 32px;
    animation: axisGlideIn 280ms var(--m3-easing-emphasized-decel);
  }

  .v-rail-sub,
  .v-seg-meta {
    display: none;
  }

  .st-info {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 8px;
    width: 100%;
    min-width: 0;
  }

  :global(:root[data-theme='dark']) .h-axis {
    background-color: #0d1321;
    background-image:
      linear-gradient(to right, rgba(148, 163, 184, 0.07) 1px, transparent 1px),
      linear-gradient(to bottom, rgba(148, 163, 184, 0.07) 1px, transparent 1px);
  }

  .h-node {
    position: relative;
    z-index: 2;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 8px;
    width: 96px;
    flex-shrink: 0;
  }

  @media (prefers-reduced-motion: reduce) {
    .h-axis,
    .hero-badge-pop {
      animation: none !important;
    }
  }

  .cum-min {
    height: 22px;
    line-height: 22px;
    box-sizing: border-box;
    font-size: 11px;
    font-weight: 700;
    color: var(--md-on-surface-variant);
    padding: 0 8px;
    border-radius: 999px;
    background: var(--md-surface-highest);
  }

  .station-hit {
    position: relative;
    z-index: 2;
    width: 34px;
    height: 34px;
    padding: 0;
    border: 0;
    background: transparent;
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    transition: transform 220ms cubic-bezier(0.34, 1.56, 0.64, 1);
  }

  .station-hit:hover {
    transform: scale(1.22);
  }

  .st-sym {
    width: 31px;
    height: 31px;
    display: block;
  }

  .st-dot {
    width: 23px;
    height: 23px;
    border-radius: 999px;
    background: var(--sym-bg);
    border: 4.5px solid var(--line-hex);
    box-sizing: border-box;
    box-shadow: 0 0 0 2.2px var(--sym-halo);
  }

  /* Seamless continuous rail mathematically locked to station-hit center: cum-min (22px) + gap (8px) = 30px! */
  .h-seg {
    position: relative;
    z-index: 1;
    width: 118px;
    height: 34px;
    margin-top: 30px;
    margin-left: -48px;
    margin-right: -48px;
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }

  .h-rail {
    position: absolute;
    left: 0;
    right: 0;
    top: 50%;
    height: 9px;
    transform: translateY(-50%);
    background: var(--line-hex);
  }

  .h-rail-sub-svg {
    position: absolute;
    left: 0;
    right: 0;
    top: 50%;
    width: 100%;
    height: 14px;
    transform: translateY(-50%);
    display: block;
    overflow: visible;
  }

  .h-sub-shield {
    position: relative;
    z-index: 3;
    width: 28px;
    height: 32px;
    transform: translateY(-22px);
    display: grid;
    place-items: center;
    filter: drop-shadow(0 1px 2px rgba(8, 16, 40, 0.12));
  }

  .h-sub-num {
    position: relative;
    font-family: var(--font-num);
    font-size: 11.5px;
    font-weight: 800;
    color: var(--line-hex);
    line-height: 1;
  }

  :global(:root[data-theme='dark']) .h-sub-num {
    color: #f1f5ff;
  }

  .h-axis.suburban {
    padding-top: 30px;
  }

  .h-rail.loop-dash {
    background: repeating-linear-gradient(
      90deg,
      var(--line-hex) 0 8px,
      transparent 8px 14px
    );
  }

  .h-quatrefoil {
    position: relative;
    z-index: 3;
    width: 30px;
    height: 29px;
    display: grid;
    place-items: center;
  }

  .h-qf-svg {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
  }

  .h-qf-num {
    position: relative;
    font-family: var(--font-num);
    font-size: 13px;
    font-weight: 800;
    color: var(--line-hex);
    line-height: 1;
  }

  :global(:root[data-theme='dark']) .h-qf-num {
    color: #f1f5ff;
  }

  .st-label-btn {
    border: 0;
    background: transparent;
    color: var(--md-on-surface);
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 2px;
    cursor: pointer;
    padding: 2px 4px;
    border-radius: 8px;
    text-align: center;
  }

  .st-label-btn:hover {
    background: var(--md-secondary-container);
  }

  .st-zh {
    font-size: 13.5px;
    font-weight: 700;
    line-height: 1.2;
    word-break: keep-all;
  }

  .st-en {
    font-size: 9.5px;
    color: var(--md-on-surface-variant);
    max-width: 90px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .xfer-badges {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 4px;
  }

  .xfer-pill {
    border: 0;
    border-radius: 999px;
    padding: 2px 7px;
    font-size: 10px;
    font-weight: 800;
    cursor: pointer;
    transition: transform 150ms;
  }

  .xfer-pill:hover {
    transform: scale(1.1);
  }

  .tt-mini-btn {
    border: 1px solid var(--md-outline-variant);
    background: var(--md-surface-low);
    color: var(--md-on-surface-variant);
    border-radius: 999px;
    padding: 2px 8px;
    font-size: 10px;
    font-weight: 600;
    cursor: pointer;
  }

  .tt-mini-btn:hover {
    background: var(--md-primary-container);
    color: var(--md-on-primary-container);
    border-color: transparent;
  }

  .loop-cap {
    align-self: center;
    margin-left: 32px;
    padding: 6px 12px;
    border-radius: 999px;
    background: var(--md-primary-container);
    color: var(--md-on-primary-container);
    font-size: 12px;
    font-weight: 700;
    white-space: nowrap;
  }

  @media (max-width: 767px) {
    .lx-backdrop {
      padding: 10px;
    }

    .lx-modal {
      max-height: 90vh;
      max-height: min(90dvh, 90vh);
      border-radius: 24px;
    }

    .lx-grid-head {
      padding: 14px 16px;
    }

    .lx-grid-head h2 {
      font-size: 19px;
    }

    .line-tile-grid {
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 8px;
    }

    .line-tile {
      padding: 8px 10px;
      gap: 8px;
      border-radius: 18px;
    }

    .tile-name {
      font-size: 13.5px;
    }

    .tile-hint {
      display: none;
    }

    .lx-grid-body {
      padding: 14px;
    }

    /* Compact Mobile Detail Hero */
    .lx-detail-hero {
      position: relative;
      flex-direction: column;
      align-items: stretch;
      gap: 10px;
      padding: 12px 14px;
    }

    .lx-detail-hero .lx-close {
      position: absolute;
      top: 12px;
      right: 14px;
    }

    .hero-left-group {
      display: grid;
      grid-template-columns: auto minmax(0, 1fr);
      align-items: center;
      gap: 8px 10px;
      padding-right: 44px;
      width: 100%;
    }

    .hero-left-group .back-btn {
      grid-column: 1 / -1;
      justify-self: start;
      height: 30px;
      font-size: 12px;
    }

    .lx-detail-hero h2 {
      font-size: 18px;
    }

    .lx-detail-hero p {
      font-size: 11.5px;
    }

    .hero-right-group {
      width: 100%;
      gap: 8px;
    }

    .dir-flip-btn {
      max-width: 100%;
      height: 32px;
      font-size: 12px;
    }

    .dir-flip-btn span {
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .axis-scroll-btns {
      display: none;
    }

    /* Vertical Schematic Timeline on Mobile */
    .axis-stage {
      padding: 10px 12px 12px;
    }

    .h-axis,
    .h-axis.suburban {
      flex: 1;
      min-height: 0;
      flex-direction: column;
      align-items: stretch;
      overflow-x: hidden;
      overflow-y: auto;
      overscroll-behavior: contain;
      touch-action: pan-y;
      -webkit-overflow-scrolling: touch;
      padding: 16px 14px 20px;
      border-radius: 18px;
    }

    .h-node {
      position: relative;
      display: grid;
      grid-template-columns: 52px 34px minmax(0, 1fr);
      align-items: center;
      column-gap: 10px;
      width: 100%;
      flex-shrink: 0;
      padding: 6px 0;
    }

    .h-node.has-prev::before,
    .h-node.has-next::after {
      content: '';
      position: absolute;
      left: 79px;
      width: 9px;
      transform: translateX(-50%);
      background: var(--line-hex);
      z-index: 0;
      pointer-events: none;
    }

    .h-node.has-prev::before {
      top: 0;
      bottom: 50%;
    }

    .h-node.has-next::after {
      top: 50%;
      bottom: 0;
    }

    .h-axis.suburban .h-node.has-prev::before,
    .h-axis.suburban .h-node.has-next::after {
      box-shadow: 0 0 0 2px var(--sym-halo);
      background:
        repeating-linear-gradient(
          180deg,
          var(--sym-bg) 0 8px,
          transparent 8px 16px
        )
          center / 3.2px 100% no-repeat,
        var(--line-hex);
    }

    .cum-min {
      grid-column: 1;
      justify-self: end;
      white-space: nowrap;
      font-size: 10.5px;
      padding: 0 7px;
    }

    .station-hit {
      grid-column: 2;
      justify-self: center;
    }

    .st-info {
      grid-column: 3;
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto;
      align-items: center;
      column-gap: 8px;
      row-gap: 5px;
      min-width: 0;
    }

    .st-label-btn {
      align-items: flex-start;
      text-align: left;
      padding: 0;
      min-width: 0;
    }

    .st-zh {
      font-size: 14px;
      word-break: break-word;
    }

    .st-en {
      font-size: 10.5px;
      max-width: 100%;
    }

    .xfer-badges {
      grid-column: 1 / -1;
      justify-content: flex-start;
    }

    .tt-mini-btn {
      grid-column: 2;
      grid-row: 1;
      justify-self: end;
      padding: 5px 10px;
      font-size: 11px;
      white-space: nowrap;
    }

    .h-seg {
      display: grid;
      grid-template-columns: 52px 34px minmax(0, 1fr);
      align-items: center;
      column-gap: 10px;
      width: 100%;
      height: 40px;
      margin: 0;
      flex-shrink: 0;
    }

    .h-rail {
      left: 79px;
      right: auto;
      top: 0;
      bottom: 0;
      width: 9px;
      height: auto;
      transform: translateX(-50%);
    }

    .h-rail.loop-dash {
      background: repeating-linear-gradient(
        180deg,
        var(--line-hex) 0 8px,
        transparent 8px 14px
      );
    }

    .h-rail-sub-svg {
      display: none;
    }

    .v-rail-sub {
      display: block;
      position: absolute;
      left: 79px;
      top: 0;
      bottom: 0;
      width: 9px;
      transform: translateX(-50%);
      box-shadow: 0 0 0 2px var(--sym-halo);
      background:
        repeating-linear-gradient(
          180deg,
          var(--sym-bg) 0 8px,
          transparent 8px 16px
        )
          center / 3.2px 100% no-repeat,
        var(--line-hex);
    }

    .h-quatrefoil,
    .h-sub-shield {
      grid-column: 2;
      justify-self: center;
      transform: none;
    }

    .v-seg-meta {
      display: block;
      grid-column: 3;
      font-size: 11px;
      font-weight: 600;
      color: var(--md-on-surface-variant);
      opacity: 0.78;
    }

    .loop-cap {
      align-self: stretch;
      margin: 8px 0 0;
      text-align: center;
    }
  }
</style>
