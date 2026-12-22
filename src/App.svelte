<script lang="ts">
  import { onMount } from 'svelte';
  import {
    buildEdgeRuntimeGeoms,
    loadNetworkData,
    loadTimetableDataset,
  } from './core/dataLoader';
  import { appState } from './core/layerStore.svelte';
  import { RoutePlanner } from './core/routePlanner';
  import { TrainSimulator, type ActiveTrainInfo } from './core/trainSimulator';
  import type {
    CalendarType,
    LineInfo,
    NetworkData,
    TimetableDataset,
  } from './core/types';
  import { CameraSpring, type ViewportPadding } from './engine/CameraSpring';
  import { StationSpatialGrid } from './engine/SpatialGrid';
  import { WebGLMapRenderer } from './engine/WebGLMapRenderer';
  import BottomDockBar from './ui/BottomDockBar.svelte';
  import Icon from './ui/Icon.svelte';
  import LayerDrawer from './ui/LayerDrawer.svelte';
  import LegendInfoDialog from './ui/LegendInfoDialog.svelte';
  import SearchRoutePanel from './ui/SearchRoutePanel.svelte';
  import StationCard from './ui/StationCard.svelte';
  import StationTimetableModal from './ui/StationTimetableModal.svelte';
  import { formatClockHM } from './ui/formatters';

  let canvasEl = $state<HTMLCanvasElement | null>(null);
  let network = $state<NetworkData | null>(null);
  let loadError = $state<string | null>(null);
  let activeTrainCount = $state(0);
  let trackedTrainInfo = $state<ActiveTrainInfo | null>(null);
  let timetableInitLine = $state('');

  const timetables = new Map<CalendarType, TimetableDataset>();
  let activeTimetable = $state<TimetableDataset | null>(null);

  let camera: CameraSpring | null = null;
  let renderer: WebGLMapRenderer | null = null;
  let spatialGrid: StationSpatialGrid | null = null;
  let simulator: TrainSimulator | null = null;
  let planner: RoutePlanner | null = null;

  const lineMap = $derived.by(() => {
    const m = new Map<string, LineInfo>();
    if (network) {
      for (const l of network.lines) m.set(l.code, l);
    }
    return m;
  });

  const selectedStation = $derived(
    network && appState.selectedStationId !== null
      ? (network.stations[appState.selectedStationId] ?? null)
      : null,
  );

  function getSafePadding(forOverview = false): ViewportPadding {
    const mobile = window.innerWidth < 768;
    if (mobile) {
      return {
        top: 64,
        right: 16,
        bottom: appState.showLiveTrains ? 148 : 84,
        left: 16,
      };
    }
    return {
      top: 18,
      right: !forOverview && appState.selectedStationId !== null ? 316 : 24,
      bottom: 88,
      left: !forOverview && appState.activeRoute !== null ? 368 : 24,
    };
  }

  async function ensureTimetable(cal: CalendarType): Promise<TimetableDataset | null> {
    const cached = timetables.get(cal);
    if (cached) {
      activeTimetable = cached;
      return cached;
    }
    appState.timetableLoading = true;
    try {
      const ds = await loadTimetableDataset(cal);
      timetables.set(cal, ds);
      if (appState.calendar === cal) {
        activeTimetable = ds;
      }
      return ds;
    } catch (e) {
      console.error('Failed to load timetable:', e);
      return null;
    } finally {
      appState.timetableLoading = false;
    }
  }

  // Lazy-load active calendar timetable automatically on calendar switch or Live Trains activation
  $effect(() => {
    const cal = appState.calendar;
    if (network) {
      void ensureTimetable(cal).then(() => {
        if (appState.originStationId !== null && appState.destinationStationId !== null) {
          recomputeRoutes();
        }
      });
    }
  });

  function recomputeRoutes() {
    if (!planner || !network) return;
    if (appState.originStationId === null || appState.destinationStationId === null) {
      appState.routes = [];
      appState.activeRouteIndex = 0;
      return;
    }
    const plans = planner.planRoutes(
      appState.originStationId,
      appState.destinationStationId,
      activeTimetable,
      appState.clockSec,
    );
    appState.routes = plans;
    appState.activeRouteIndex = 0;
    if (plans.length > 0 && !appState.showRoutePanel) {
      appState.showRoutePanel = true;
    }
    if (plans[0] && camera) {
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const sid of plans[0].stationIds) {
        const s = network.stations[sid];
        if (!s) continue;
        if (s.x < minX) minX = s.x;
        if (s.x > maxX) maxX = s.x;
        if (s.y < minY) minY = s.y;
        if (s.y > maxY) maxY = s.y;
      }
      if (Number.isFinite(minX)) {
        camera.fitBounds(minX, minY, maxX, maxY, getSafePadding());
      }
    }
  }

  function focusStation(id: number, targetZoom?: number) {
    if (!network || !camera) return;
    const s = network.stations[id];
    if (!s) return;
    appState.selectedStationId = id;
    camera.flyTo(s.x, s.y, targetZoom ?? Math.max(camera.zoom, 1.55), getSafePadding());
  }

  function handleSetOrigin(id: number) {
    appState.originStationId = id;
    recomputeRoutes();
  }

  function handleSetDest(id: number) {
    appState.destinationStationId = id;
    recomputeRoutes();
  }

  function handleSwap() {
    const tmp = appState.originStationId;
    appState.originStationId = appState.destinationStationId;
    appState.destinationStationId = tmp;
    recomputeRoutes();
  }

  function handleResetView() {
    appState.trackedTripIndex = null;
    if (camera) camera.fitWorld(getSafePadding(true), false);
  }

  const trackedLine = $derived(
    trackedTrainInfo ? (lineMap.get(trackedTrainInfo.lineCode) ?? null) : null,
  );

  function handleOpenTimetable(stationId?: number, lineCode?: string) {
    if (!network) return;
    const targetId =
      stationId ??
      appState.selectedStationId ??
      appState.originStationId ??
      network.stations.find((s) => s.name === '新发地')?.id ??
      0;
    timetableInitLine = lineCode ?? '';
    appState.openStationTimetable(targetId);
    void ensureTimetable(appState.calendar);
  }

  function handleTrackTrip(tripIdx: number, departSec?: number) {
    appState.trackTrip(tripIdx, departSec);
    if (activeTimetable && simulator && camera) {
      const info = simulator.getTripDetail(activeTimetable, tripIdx, appState.clockSec);
      if (info) {
        trackedTrainInfo = info;
        camera.flyTo(info.x, info.y, Math.max(camera.zoom, 1.85), getSafePadding());
      }
    }
  }

  onMount(() => {
    document.documentElement.dataset.theme = appState.darkMode ? 'dark' : 'light';

    let rafId = 0;
    let disposed = false;

    const pointers = new Map<number, { x: number; y: number }>();
    let dragStartX = 0;
    let dragStartY = 0;
    let lastPanX = 0;
    let lastPanY = 0;
    let lastPanT = 0;
    let panVelX = 0;
    let panVelY = 0;
    let movedDist = 0;
    let pinchDist = 0;

    const cleanupListeners: Array<() => void> = [];

    (async () => {
      try {
        const net = await loadNetworkData();
        if (disposed) return;
        network = net;

        const { geoms, byPairKey } = buildEdgeRuntimeGeoms(net);
        spatialGrid = new StationSpatialGrid(net.stations, net.bounds.width, net.bounds.height);
        simulator = new TrainSimulator(net, byPairKey);
        planner = new RoutePlanner(net);

        camera = new CameraSpring(net.bounds.width, net.bounds.height);
        const canvas = canvasEl;
        if (!canvas) return;
        renderer = new WebGLMapRenderer(canvas, net, geoms);

        const doResize = () => {
          if (!camera || !renderer) return;
          camera.resize(window.innerWidth, window.innerHeight);
          renderer.resize(window.innerWidth, window.innerHeight);
        };
        doResize();
        camera.fitWorld(getSafePadding(true), true);

        window.addEventListener('resize', doResize);
        cleanupListeners.push(() => window.removeEventListener('resize', doResize));

        // Pointer + Multi-touch Pinch-Zoom handlers
        const onPointerDown = (e: PointerEvent) => {
          canvas.setPointerCapture(e.pointerId);
          pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
          if (pointers.size === 1) {
            dragStartX = lastPanX = e.clientX;
            dragStartY = lastPanY = e.clientY;
            lastPanT = performance.now();
            panVelX = panVelY = 0;
            movedDist = 0;
            camera?.setPanMomentum(0, 0);
          } else if (pointers.size === 2) {
            const pts = [...pointers.values()];
            pinchDist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
          }
        };

        const onPointerMove = (e: PointerEvent) => {
          if (!pointers.has(e.pointerId) || !camera) return;
          pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

          if (pointers.size === 1) {
            const dx = e.clientX - lastPanX;
            const dy = e.clientY - lastPanY;
            const now = performance.now();
            const dtSec = Math.max(0.004, (now - lastPanT) / 1000);
            panVelX = panVelX * 0.45 + (dx / dtSec) * 0.55;
            panVelY = panVelY * 0.45 + (dy / dtSec) * 0.55;
            movedDist += Math.hypot(dx, dy);
            camera.panByScreen(dx, dy);
            lastPanX = e.clientX;
            lastPanY = e.clientY;
            lastPanT = now;
            if (movedDist > 8) appState.trackedTripIndex = null;
          } else if (pointers.size === 2) {
            const pts = [...pointers.values()];
            const newDist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
            if (pinchDist > 4) {
              const cx = (pts[0].x + pts[1].x) * 0.5;
              const cy = (pts[0].y + pts[1].y) * 0.5;
              camera.zoomAtScreen(cx, cy, newDist / pinchDist);
            }
            pinchDist = newDist;
            movedDist = 99;
          }
        };

        const onPointerUp = (e: PointerEvent) => {
          const wasSingle = pointers.size === 1;
          pointers.delete(e.pointerId);
          if (!camera) return;

          if (wasSingle && movedDist < 7) {
            // Tap / Click hit-test: check live train first (if visible), then nearest station
            const wx = camera.screenToWorldX(dragStartX);
            const wy = camera.screenToWorldY(dragStartY);
            const pickRad = Math.max(12, 22 / camera.zoom);

            if (appState.showLiveTrains && simulator && activeTimetable) {
              const hitTrip = simulator.pickTrain(wx, wy, pickRad * 0.85);
              if (hitTrip >= 0) {
                appState.trackedTripIndex = hitTrip;
                const info = simulator.getTripDetail(activeTimetable, hitTrip, appState.clockSec);
                if (info) {
                  trackedTrainInfo = info;
                  camera.flyTo(info.x, info.y, Math.max(camera.zoom, 1.75), getSafePadding());
                }
                return;
              }
            }

            if (spatialGrid) {
              const hitSt = spatialGrid.findNearest(wx, wy, pickRad);
              if (hitSt >= 0) {
                focusStation(hitSt);
                return;
              }
            }
            appState.selectedStationId = null;
          } else if (wasSingle && movedDist >= 7) {
            camera.setPanMomentum(
              Math.max(-2400, Math.min(2400, panVelX)),
              Math.max(-2400, Math.min(2400, panVelY)),
            );
          }
        };

        const onWheel = (e: WheelEvent) => {
          e.preventDefault();
          if (!camera) return;
          // Normalize line-mode wheel ticks; boost sensitivity ~7x when e.ctrlKey is set (macOS trackpad pinch-to-zoom!)
          const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
          const sens = e.ctrlKey ? 0.0125 : 0.0028;
          const clampedDy = Math.max(-240, Math.min(240, dy));
          const factor = Math.exp(-clampedDy * sens);
          camera.zoomAtScreen(e.clientX, e.clientY, factor);
        };

        // Native Safari macOS trackpad pinch-to-zoom gesture support (1:1 Apple Preview feel!)
        let lastGestureScale = 1;
        const onGestureStart = (e: Event) => {
          e.preventDefault();
          lastGestureScale = (e as unknown as { scale?: number }).scale ?? 1;
        };
        const onGestureChange = (e: Event) => {
          e.preventDefault();
          if (!camera) return;
          const ge = e as unknown as { scale?: number; clientX?: number; clientY?: number };
          const sc = ge.scale ?? 1;
          if (lastGestureScale > 0.01 && sc > 0.01) {
            const cx = ge.clientX ?? window.innerWidth * 0.5;
            const cy = ge.clientY ?? window.innerHeight * 0.5;
            camera.zoomAtScreen(cx, cy, sc / lastGestureScale);
          }
          lastGestureScale = sc;
        };
        const onGestureEnd = (e: Event) => {
          e.preventDefault();
          lastGestureScale = 1;
        };

        canvas.addEventListener('pointerdown', onPointerDown);
        canvas.addEventListener('pointermove', onPointerMove);
        canvas.addEventListener('pointerup', onPointerUp);
        canvas.addEventListener('pointercancel', onPointerUp);
        canvas.addEventListener('wheel', onWheel, { passive: false });
        canvas.addEventListener('gesturestart', onGestureStart, { passive: false });
        canvas.addEventListener('gesturechange', onGestureChange, { passive: false });
        canvas.addEventListener('gestureend', onGestureEnd, { passive: false });
        cleanupListeners.push(() => {
          canvas.removeEventListener('pointerdown', onPointerDown);
          canvas.removeEventListener('pointermove', onPointerMove);
          canvas.removeEventListener('pointerup', onPointerUp);
          canvas.removeEventListener('pointercancel', onPointerUp);
          canvas.removeEventListener('wheel', onWheel);
          canvas.removeEventListener('gesturestart', onGestureStart);
          canvas.removeEventListener('gesturechange', onGestureChange);
          canvas.removeEventListener('gestureend', onGestureEnd);
        });

        // Background prefetch current calendar timetable right after first frame renders
        setTimeout(() => {
          if (!disposed) void ensureTimetable(appState.calendar);
        }, 120);

        // Zero-GC 60-120fps render loop
        let lastFrameMs = performance.now();
        let hudThrottle = 0;

        const tick = (nowMs: number) => {
          if (disposed) return;
          const dt = Math.min(0.05, Math.max(0.001, (nowMs - lastFrameMs) / 1000));
          lastFrameMs = nowMs;

          // Advance virtual clock smoothly when Live Trains playing
          if (appState.showLiveTrains && appState.isPlaying && activeTimetable) {
            appState.setClockSec(appState.clockSec + dt * appState.speed);
          }

          let tCount = 0;
          if (appState.showLiveTrains && simulator && activeTimetable) {
            tCount = simulator.update(
              activeTimetable,
              appState.clockSec,
              appState.darkMode,
              appState.showSuburbanRail,
              appState.trackedTripIndex,
              appState.activeRoute?.tripIndices ?? null,
            );
            hudThrottle += dt;
            if (hudThrottle >= 0.15) {
              hudThrottle = 0;
              activeTrainCount = tCount;
              if (appState.trackedTripIndex !== null) {
                const detail = simulator.getTripDetail(
                  activeTimetable,
                  appState.trackedTripIndex,
                  appState.clockSec,
                );
                trackedTrainInfo = detail;
                if (detail && camera) {
                  camera.flyTo(detail.x, detail.y, camera.zoom, getSafePadding());
                }
              } else if (trackedTrainInfo !== null) {
                trackedTrainInfo = null;
              }
            }
          } else if (trackedTrainInfo !== null) {
            trackedTrainInfo = null;
          }

          camera!.step(dt);
          renderer!.render(camera!, {
            dt,
            timeSec: nowMs * 0.001,
            darkMode: appState.darkMode,
            showGrid: appState.showGrid,
            showIntervalTimes: appState.showIntervalTimes,
            showLiveTrains: appState.showLiveTrains,
            fontScale: appState.fontScaleMultiplier,
            selectedStationId: appState.selectedStationId,
            originStationId: appState.originStationId,
            destinationStationId: appState.destinationStationId,
            activeRoute: appState.activeRoute,
            trainBuffer: simulator!.buffer,
            trainCount: tCount,
          });

          rafId = requestAnimationFrame(tick);
        };

        rafId = requestAnimationFrame(tick);
      } catch (err) {
        loadError = err instanceof Error ? err.message : String(err);
      }
    })();

    return () => {
      disposed = true;
      cancelAnimationFrame(rafId);
      for (const fn of cleanupListeners) fn();
      renderer?.destroy();
    };
  });
</script>

<main class="app-root">
  <!-- 100% Pure WebGL2 120fps Canvas (0 SVG DOM nodes, World-Space Moving Grid + BMG1 Meshes + Live Trains) -->
  <canvas bind:this={canvasEl} class="map-canvas"></canvas>

  <!-- Authentic Original Compass Rose (OCG 108 指北针 extracted directly from BJMINI.ai) -->
  {#if appState.showDecorations}
    <img
      src="./assets/compass-orig.webp"
      alt="指北针"
      class="compass-badge"
      width="56"
      height="56"
      draggable="false"
    />
  {/if}

  <!-- Mobile top M3 Search Bar & Mode Controls -->
  <div class="mobile-top-bar">
    <button
      class="m-search-pill"
      onclick={() => {
        appState.showRoutePanel = true;
        appState.activeMobileTab = 'route';
      }}
    >
      <Icon name="search" size={18} />
      <span>搜索站点 / 规划北京轨交路线</span>
    </button>
    <button
      class={['m-mode-btn', { live: appState.showLiveTrains }]}
      onclick={() =>
        appState.showLiveTrains ? appState.setIntervalTimes(true) : appState.setLiveTrains(true)}
      title="切换 区间用时 / 实时车辆"
    >
      <Icon name={appState.showLiveTrains ? 'train' : 'timer'} size={17} />
      <span>{appState.showLiveTrains ? '实时' : '用时'}</span>
    </button>
    <button
      class="m-icon-btn"
      onclick={() => (appState.showLayerDrawer = !appState.showLayerDrawer)}
      aria-label="图层设置"
    >
      <Icon name="layers" size={20} />
    </button>
  </div>

  <!-- Live Tracked Train HUD -->
  {#if trackedTrainInfo && network}
    <div class="tracked-hud">
      <span
        class="hud-line"
        style:background={appState.darkMode ? (trackedLine?.darkColor ?? '#3b82f6') : (trackedLine?.color ?? '#1d4ed8')}
      >
        {trackedLine?.name ?? trackedTrainInfo.lineCode}
      </span>
      <div class="hud-info">
        <strong>
          {trackedTrainInfo.isShortTurn ? '区间车' : '全程车'} · 往 {network.stations[trackedTrainInfo.terminusStationId]?.name}
        </strong>
        <span class="tabular-nums">
          {trackedTrainInfo.isStopped ? '停靠' : '驶向'} {network.stations[trackedTrainInfo.toStationId]?.name}
          （{formatClockHM(trackedTrainInfo.nextArrivalSec)}）
        </span>
      </div>
      <button class="hud-close" onclick={() => (appState.trackedTripIndex = null)}>取消追踪</button>
    </div>
  {/if}

  {#if loadError}
    <div class="error-banner">加载失败：{loadError}</div>
  {/if}

  {#if network}
    <SearchRoutePanel
      net={network}
      {lineMap}
      onSelectOrigin={handleSetOrigin}
      onSelectDest={handleSetDest}
      onSwap={handleSwap}
      onSelectRoute={(idx) => (appState.activeRouteIndex = idx)}
      onTrackTrip={handleTrackTrip}
      onFocusStation={(id) => focusStation(id)}
    />

    <StationCard
      station={selectedStation}
      {lineMap}
      onSetOrigin={handleSetOrigin}
      onSetDest={handleSetDest}
      onOpenTimetable={(id, lc) => handleOpenTimetable(id, lc)}
    />

    <LayerDrawer />

    <StationTimetableModal
      net={network}
      {lineMap}
      timetable={activeTimetable}
      initialLineCode={timetableInitLine}
      onTrackTrip={handleTrackTrip}
    />

    <LegendInfoDialog />

    <BottomDockBar
      {activeTrainCount}
      onResetView={handleResetView}
      onOpenRoute={() => (appState.showRoutePanel = !appState.showRoutePanel)}
      onOpenTimetable={() => handleOpenTimetable()}
    />
  {/if}
</main>

<style>
  .app-root {
    position: relative;
    width: 100%;
    height: 100%;
    overflow: hidden;
    background: var(--map-paper);
  }

  .map-canvas {
    position: absolute;
    inset: 0;
    display: block;
    width: 100%;
    height: 100%;
    cursor: grab;
  }

  .map-canvas:active {
    cursor: grabbing;
  }

  .compass-badge {
    position: fixed;
    right: 22px;
    bottom: 94px;
    z-index: 20;
    width: 56px;
    height: 56px;
    pointer-events: none;
    filter: drop-shadow(0 4px 12px rgba(8, 16, 40, 0.22));
    transition: opacity 220ms var(--m3-easing-standard);
  }

  .mobile-top-bar {
    display: none;
  }

  .tracked-hud {
    position: fixed;
    top: 16px;
    left: 50%;
    transform: translateX(-50%);
    z-index: 41;
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 8px 12px;
    border-radius: 999px;
    background: rgba(11, 23, 59, 0.94);
    color: #fff;
    border: 1px solid rgba(164, 189, 255, 0.28);
    box-shadow: 0 10px 26px rgba(5, 10, 28, 0.34);
    backdrop-filter: blur(12px);
    animation: hudDrop 220ms var(--m3-easing-emphasized-decel);
  }

  @keyframes hudDrop {
    from {
      opacity: 0;
      transform: translate(-50%, -10px) scale(0.95);
    }
    to {
      opacity: 1;
      transform: translate(-50%, 0) scale(1);
    }
  }

  .hud-line {
    padding: 4px 9px;
    border-radius: 999px;
    font-size: 11.5px;
    font-weight: 700;
    color: #fff;
  }

  .hud-info {
    display: flex;
    flex-direction: column;
    font-size: 12px;
    line-height: 1.25;
  }

  .hud-info span {
    font-size: 11px;
    color: #b7ceff;
  }

  .hud-close {
    border: 0;
    border-radius: 999px;
    padding: 5px 10px;
    background: rgba(255, 255, 255, 0.16);
    color: #fff;
    font-size: 11.5px;
    font-weight: 600;
    cursor: pointer;
  }

  .error-banner {
    position: fixed;
    top: 50%;
    left: 50%;
    transform: translate(-50%, -50%);
    z-index: 80;
    padding: 16px 24px;
    border-radius: 16px;
    background: #fee2e2;
    color: #991b1b;
    font-weight: 600;
  }

  @media (max-width: 767px) {
    .compass-badge {
      display: none;
    }

    .mobile-top-bar {
      position: fixed;
      top: max(10px, env(safe-area-inset-top, 0px));
      left: 10px;
      right: 10px;
      z-index: 39;
      display: flex;
      align-items: center;
      gap: 6px;
    }

    .m-search-pill {
      flex: 1;
      height: 46px;
      padding: 0 14px;
      border-radius: 999px;
      border: 1px solid rgba(15, 23, 42, 0.12);
      background: rgba(255, 255, 255, 0.95);
      color: #334155;
      font-size: 13px;
      display: inline-flex;
      align-items: center;
      gap: 8px;
      text-align: left;
      box-shadow: 0 6px 20px rgba(8, 16, 40, 0.15);
      backdrop-filter: blur(14px);
      cursor: pointer;
    }

    :global(:root[data-theme='dark']) .m-search-pill {
      background: rgba(22, 30, 50, 0.94);
      color: #d6e2ff;
      border-color: rgba(164, 189, 255, 0.22);
    }

    .m-mode-btn,
    .m-icon-btn {
      height: 46px;
      padding: 0 13px;
      border-radius: 999px;
      border: 1px solid rgba(164, 189, 255, 0.24);
      background: rgba(11, 23, 59, 0.94);
      color: #fff;
      font-size: 12.5px;
      font-weight: 700;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 5px;
      box-shadow: 0 6px 20px rgba(8, 16, 40, 0.2);
      cursor: pointer;
    }

    .m-mode-btn.live {
      background: #2563eb;
    }

    .m-icon-btn {
      width: 46px;
      padding: 0;
    }

    .tracked-hud {
      top: 62px;
      max-width: calc(100vw - 20px);
    }
  }
</style>
