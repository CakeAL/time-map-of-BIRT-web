<script lang="ts">
  import { onMount } from 'svelte';
  import {
    buildEdgeRuntimeGeoms,
    loadNetworkData,
    loadTimetableDataset,
  } from './core/dataLoader';
  import { appState } from './core/layerStore.svelte';
  import { pwaInstall } from './core/pwaInstall.svelte';
  import type { RouteMapSnapshot } from './core/routeExport';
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
  import type LayerDrawer from './ui/LayerDrawer.svelte';
  import type LegendInfoDialog from './ui/LegendInfoDialog.svelte';
  import type LineExplorerModal from './ui/LineExplorerModal.svelte';
  import RouteEndpointPins from './ui/RouteEndpointPins.svelte';
  import type SearchRoutePanel from './ui/SearchRoutePanel.svelte';
  import type StationCard from './ui/StationCard.svelte';
  import type StationTimetableModal from './ui/StationTimetableModal.svelte';
  import type TrainTrackerPill from './ui/TrainTrackerPill.svelte';

  let SearchRoutePanelComp = $state<typeof SearchRoutePanel | null>(null);
  let StationCardComp = $state<typeof StationCard | null>(null);
  let TrainTrackerPillComp = $state<typeof TrainTrackerPill | null>(null);
  let LayerDrawerComp = $state<typeof LayerDrawer | null>(null);
  let LegendDialogComp = $state<typeof LegendInfoDialog | null>(null);
  let LineExplorerComp = $state<typeof LineExplorerModal | null>(null);
  let TimetableModalComp = $state<typeof StationTimetableModal | null>(null);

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
  let routePinsRef = $state<{ sync: (cam: CameraSpring) => void } | null>(null);
  let wakeRenderLoop: (() => void) | null = null;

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

  const originStation = $derived(
    network && appState.originStationId !== null
      ? (network.stations[appState.originStationId] ?? null)
      : null,
  );

  const waypointStations = $derived.by(() => {
    if (!network || appState.waypointStationIds.length === 0) return [];
    const list = [];
    for (const id of appState.waypointStationIds) {
      if (id !== null && network.stations[id]) {
        list.push(network.stations[id]);
      }
    }
    return list;
  });

  const destStation = $derived(
    network && appState.destinationStationId !== null
      ? (network.stations[appState.destinationStationId] ?? null)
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

  // Lazy-load secondary UI panels & modals on demand (keeps initial JS & M3 color engine off the critical path!)
  $effect(() => {
    if ((appState.showRoutePanel || appState.validRouteStopIds.length > 0) && !SearchRoutePanelComp) {
      void import('./ui/SearchRoutePanel.svelte').then((m) => (SearchRoutePanelComp = m.default));
    }
    if (appState.selectedStationId !== null && !StationCardComp) {
      void import('./ui/StationCard.svelte').then((m) => (StationCardComp = m.default));
    }
    if (trackedTrainInfo !== null && !TrainTrackerPillComp) {
      void import('./ui/TrainTrackerPill.svelte').then((m) => (TrainTrackerPillComp = m.default));
    }
    if (appState.showLayerDrawer && !LayerDrawerComp) {
      void import('./ui/LayerDrawer.svelte').then((m) => (LayerDrawerComp = m.default));
    }
    if (appState.showLinesModal && !LineExplorerComp) {
      void import('./ui/LineExplorerModal.svelte').then((m) => (LineExplorerComp = m.default));
    }
    if (appState.showTimetableModal && !TimetableModalComp) {
      void import('./ui/StationTimetableModal.svelte').then((m) => (TimetableModalComp = m.default));
    }
    if (appState.showLegendDialog && !LegendDialogComp) {
      void import('./ui/LegendInfoDialog.svelte').then((m) => (LegendDialogComp = m.default));
    }
  });

  // Lazy-load active calendar timetable ONLY when needed (Live Trains, Route Planning, or Timetable Modal)
  $effect(() => {
    const cal = appState.calendar;
    const hasRoutePair = appState.validRouteStopIds.length >= 2;
    const needTimetable = appState.showLiveTrains || appState.showTimetableModal || hasRoutePair;
    if (network && needTimetable) {
      void ensureTimetable(cal).then(() => {
        if (appState.validRouteStopIds.length >= 2) {
          recomputeRoutes();
        }
        wakeRenderLoop?.();
      });
    }
  });

  // Wake demand-driven rAF loop whenever any reactive render parameter changes (0% GPU when idle!)
  $effect(() => {
    void appState.darkMode;
    void appState.showGrid;
    void appState.showIntervalTimes;
    void appState.showLiveTrains;
    void appState.showSuburbanRail;
    void appState.onlyRouteTrains;
    void appState.isPlaying;
    void appState.clockSec;
    void appState.speed;
    void appState.selectedStationId;
    void appState.originStationId;
    void appState.waypointStationIds;
    void appState.destinationStationId;
    void appState.activeRoute;
    void appState.trackedTripIndex;
    void activeTimetable;
    wakeRenderLoop?.();
  });

  function recomputeRoutes(clearSelectedOnRoute = false) {
    if (!planner || !network) return;
    const stopIds = appState.validRouteStopIds;
    if (stopIds.length < 2) {
      appState.routes = [];
      appState.activeRouteIndex = 0;
      appState.restorePreRouteLayers();
      return;
    }
    const hadRoute = appState.routes.length > 0;
    const plans = planner.planMultiStageRoutes(stopIds, activeTimetable, appState.clockSec);
    appState.routes = plans;
    appState.activeRouteIndex = 0;
    if (plans.length > 0) {
      if (clearSelectedOnRoute || !hadRoute) {
        appState.selectedStationId = null;
        appState.activateRouteMode();
      }
      if (!appState.showRoutePanel) {
        appState.showRoutePanel = true;
      }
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
        wakeRenderLoop?.();
      }
    }
  }

  function focusStation(id: number, targetZoom?: number) {
    if (!network || !camera) return;
    const s = network.stations[id];
    if (!s) return;
    appState.selectedStationId = id;
    camera.flyTo(s.x, s.y, targetZoom ?? Math.max(camera.zoom, 1.55), getSafePadding());
    wakeRenderLoop?.();
  }

  function handleSetOrigin(id: number) {
    appState.originStationId = id;
    recomputeRoutes(true);
  }

  function handleSetDest(id: number) {
    appState.destinationStationId = id;
    recomputeRoutes(true);
  }

  function handleAddNextStopFromCard(id: number) {
    appState.appendNextStop(id);
    recomputeRoutes(true);
  }

  function handleSetWaypoint(index: number, id: number | null) {
    appState.setWaypointAt(index, id);
    recomputeRoutes(true);
  }

  function handleAddNextStopSlot() {
    appState.addNextStopSlot();
    recomputeRoutes(false);
  }

  function handleRemoveWaypoint(index: number) {
    appState.removeWaypointAt(index);
    recomputeRoutes(false);
  }

  function handleRemoveDest() {
    appState.removeDestinationStop();
    recomputeRoutes(false);
  }

  function handleSwap() {
    appState.reverseRouteStops();
    recomputeRoutes(true);
  }

  function captureRouteMapSnapshot(): RouteMapSnapshot | null {
    const plan = appState.activeRoute;
    if (!plan || !network || !renderer || !camera || !canvasEl || !simulator) return null;

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const sid of plan.stationIds) {
      const s = network.stations[sid];
      if (!s) continue;
      if (s.x < minX) minX = s.x;
      if (s.x > maxX) maxX = s.x;
      if (s.y < minY) minY = s.y;
      if (s.y > maxY) maxY = s.y;
    }
    if (!Number.isFinite(minX)) return null;

    // Fit an offscreen camera synchronously (leaves user's camera completely untouched!)
    const snapCam = new CameraSpring(network.bounds.width, network.bounds.height);
    snapCam.resize(camera.viewportW, camera.viewportH);
    const padX = Math.max(48, Math.round(camera.viewportW * 0.1));
    const padY = Math.max(56, Math.round(camera.viewportH * 0.14));
    snapCam.fitBounds(minX, minY, maxX, maxY, { top: padY, right: padX, bottom: padY, left: padX });
    snapCam.x = snapCam.targetX;
    snapCam.y = snapCam.targetY;
    snapCam.zoom = snapCam.targetZoom;

    const nowSec = performance.now() * 0.001;
    const renderParams = {
      dt: 0,
      timeSec: nowSec,
      darkMode: appState.darkMode,
      showGrid: appState.showGrid,
      showIntervalTimes: appState.showIntervalTimes,
      showLiveTrains: false,
      selectedStationId: null,
      activeRoute: plan,
      trainBuffer: simulator.buffer,
      trainCount: 0,
      suburbanLabels: simulator.activeSuburbanLabels,
    };

    // Draw fitted route -> copy synchronously before WebGL buffer swap -> immediately restore user frame
    renderer.render(snapCam, renderParams);
    const copy = document.createElement('canvas');
    copy.width = canvasEl.width;
    copy.height = canvasEl.height;
    const copyCtx = copy.getContext('2d');
    if (copyCtx) {
      copyCtx.drawImage(canvasEl, 0, 0);
    }

    // Restore live screen frame synchronously in the exact same JS turn (0 visual flicker)
    renderer.render(camera, {
      dt: 0,
      timeSec: nowSec,
      darkMode: appState.darkMode,
      showGrid: appState.showGrid,
      showIntervalTimes: appState.showIntervalTimes,
      showLiveTrains: appState.showLiveTrains,
      selectedStationId: appState.selectedStationId,
      activeRoute: plan,
      trainBuffer: simulator.buffer,
      trainCount: activeTrainCount,
      suburbanLabels: simulator.activeSuburbanLabels,
    });
    wakeRenderLoop?.();

    if (!copyCtx) return null;

    const dprX = copy.width / Math.max(1, snapCam.viewportW);
    const dprY = copy.height / Math.max(1, snapCam.viewportH);
    const stopIds =
      plan.waypointIds && plan.waypointIds.length >= 2
        ? plan.waypointIds
        : [plan.originId, plan.destinationId];
    const pins: RouteMapSnapshot['pins'] = [];
    for (let idx = 0; idx < stopIds.length; idx++) {
      const st = network.stations[stopIds[idx]];
      if (!st) continue;
      const isFirst = idx === 0;
      const isLast = idx === stopIds.length - 1;
      pins.push({
        x: snapCam.worldToScreenX(st.x) * dprX,
        y: snapCam.worldToScreenY(st.y) * dprY,
        kind: isFirst ? 'origin' : isLast ? 'dest' : 'waypoint',
        label: isFirst ? '起点' : isLast ? '终点' : `经${idx}`,
      });
    }
    return { canvas: copy, pins };
  }

  async function handleExportRouteScreenshot(): Promise<void> {
    const plan = appState.activeRoute;
    if (!plan || !network) return;
    const mapSnapshot = captureRouteMapSnapshot();
    const { exportRouteScreenshot } = await import('./core/routeExport');
    await exportRouteScreenshot({
      plan,
      net: network,
      lineMap,
      calendar: appState.calendar,
      departClockSec: appState.clockSec,
      darkMode: appState.darkMode,
      mapSnapshot,
    });
  }

  function handleChangeRouteTime(sec: number) {
    appState.setClockSec(sec);
    recomputeRoutes();
  }

  function handleResetRouteNow() {
    const now = new Date();
    const day = now.getDay();
    appState.calendar = day === 0 || day === 6 ? 'weekend' : 'weekday';
    appState.setClockSec(now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds());
    recomputeRoutes();
  }

  function handleResetView() {
    appState.trackedTripIndex = null;
    if (camera) {
      camera.fitWorld(getSafePadding(true), false);
      wakeRenderLoop?.();
    }
  }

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
        wakeRenderLoop?.();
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
    let hadMultiTouch = false;
    let pinchLiftGuardUntil = 0;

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

        // Demand-driven 60-120fps render loop (sleeps at 0% GPU when completely settled!)
        let lastFrameMs = performance.now();
        let hudThrottle = 0;
        const trackedPosScratch = { x: 0, y: 0 };

        function tick(nowMs: number) {
          rafId = 0;
          if (disposed) return;
          const dt = Math.min(0.05, Math.max(0.001, (nowMs - lastFrameMs) / 1000));
          lastFrameMs = nowMs;

          const livePlaying = appState.showLiveTrains && appState.isPlaying && activeTimetable !== null;
          if (livePlaying) {
            appState.setClockSec(appState.clockSec + dt * appState.speed);
          }

          let tCount = 0;
          let followedMoved = false;
          if (appState.showLiveTrains && simulator && activeTimetable) {
            // Seamlessly hand off tracked loop trains (Line 2 / Line 10) to their continuing next lap!
            if (appState.trackedTripIndex !== null) {
              const nextLap = simulator.findLoopContinuation(
                activeTimetable,
                appState.trackedTripIndex,
                appState.clockSec,
              );
              if (nextLap >= 0) {
                appState.trackedTripIndex = nextLap;
              }
            }
            tCount = simulator.update(
              activeTimetable,
              appState.clockSec,
              appState.darkMode,
              appState.showSuburbanRail,
              appState.trackedTripIndex,
              appState.activeRoute?.tripIndices ?? null,
              appState.onlyRouteTrains,
            );
            // Smooth 120fps critically-damped follow every frame (eliminates 150ms spring step wobble!)
            if (
              appState.trackedTripIndex !== null &&
              camera &&
              simulator.getActiveTrainPos(appState.trackedTripIndex, trackedPosScratch)
            ) {
              followedMoved = camera.follow(
                trackedPosScratch.x,
                trackedPosScratch.y,
                getSafePadding(),
                dt,
              );
            }
            hudThrottle += dt;
            if (hudThrottle >= 0.15 || !livePlaying) {
              hudThrottle = 0;
              activeTrainCount = tCount;
              if (appState.trackedTripIndex !== null) {
                trackedTrainInfo = simulator.getTripDetail(
                  activeTimetable,
                  appState.trackedTripIndex,
                  appState.clockSec,
                );
              } else if (trackedTrainInfo !== null) {
                trackedTrainInfo = null;
              }
            }
          } else if (trackedTrainInfo !== null) {
            trackedTrainInfo = null;
          }

          const cameraMoved = camera!.step(dt) || followedMoved;
          const rendererAnimating = renderer!.render(camera!, {
            dt,
            timeSec: nowMs * 0.001,
            darkMode: appState.darkMode,
            showGrid: appState.showGrid,
            showIntervalTimes: appState.showIntervalTimes,
            showLiveTrains: appState.showLiveTrains,
            selectedStationId: appState.selectedStationId,
            activeRoute: appState.activeRoute,
            trainBuffer: simulator!.buffer,
            trainCount: tCount,
            suburbanLabels: simulator!.activeSuburbanLabels,
          });

          // Zero-GC direct DOM sync for M3 Expressive Origin/Destination teardrop pins
          routePinsRef?.sync(camera!);

          // Demand-driven idle sleep: stop rAF completely once camera, transitions & pulses settle!
          if (
            cameraMoved ||
            rendererAnimating ||
            livePlaying ||
            (appState.showLiveTrains && tCount > 0)
          ) {
            rafId = requestAnimationFrame(tick);
          }
        }

        const requestRender = () => {
          if (disposed || rafId !== 0) return;
          lastFrameMs = performance.now();
          rafId = requestAnimationFrame(tick);
        };
        wakeRenderLoop = requestRender;
        renderer.onMeshLoaded = requestRender;

        const doResize = () => {
          if (!camera || !renderer) return;
          camera.resize(window.innerWidth, window.innerHeight);
          renderer.resize(window.innerWidth, window.innerHeight);
          requestRender();
        };

        doResize();
        camera.fitWorld(getSafePadding(true), true);

        window.addEventListener('resize', doResize);
        cleanupListeners.push(() => window.removeEventListener('resize', doResize));

        const getCanvasPt = (e: { clientX: number; clientY: number }) => {
          const rect = canvas.getBoundingClientRect();
          return { x: e.clientX - rect.left, y: e.clientY - rect.top };
        };

        const syncAfterPointerRemove = () => {
          if (pointers.size < 2 && (pinchDist > 0 || hadMultiTouch)) {
            pinchDist = 0;
            panVelX = 0;
            panVelY = 0;
            camera?.setPanMomentum(0, 0);
            if (pointers.size === 1) {
              const rem = [...pointers.values()][0];
              lastPanX = rem.x;
              lastPanY = rem.y;
              lastPanT = performance.now();
              // Absorb lift-off jitter and prevent stale-anchor jumps on 2->1 transitions
              pinchLiftGuardUntil = lastPanT + 120;
            }
          }
          if (pointers.size === 0) {
            hadMultiTouch = false;
            pinchDist = 0;
            pinchLiftGuardUntil = 0;
          }
        };

        // Pointer + Multi-touch Pinch-Zoom handlers (touch-action: none + primary-pointer stale guard!)
        const onPointerDown = (e: PointerEvent) => {
          // Primary finger/mouse down resets any orphaned pointerIds left by interrupted touch gestures
          if (e.isPrimary) {
            pointers.clear();
            pinchDist = 0;
            hadMultiTouch = false;
            pinchLiftGuardUntil = 0;
          }
          try {
            canvas.setPointerCapture(e.pointerId);
          } catch {
            // Ignore synthetic touch capture restrictions in mobile emulators
          }
          const pt = getCanvasPt(e);
          pointers.set(e.pointerId, pt);
          if (pointers.size === 1) {
            dragStartX = lastPanX = pt.x;
            dragStartY = lastPanY = pt.y;
            lastPanT = performance.now();
            panVelX = panVelY = 0;
            movedDist = 0;
            camera?.setPanMomentum(0, 0);
          } else if (pointers.size === 2) {
            const pts = [...pointers.values()];
            pinchDist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
            hadMultiTouch = true;
            movedDist = 99;
            panVelX = panVelY = 0;
            camera?.setPanMomentum(0, 0);
          }
          requestRender();
        };

        const onPointerMove = (e: PointerEvent) => {
          if (!pointers.has(e.pointerId) || !camera) return;
          const pt = getCanvasPt(e);
          pointers.set(e.pointerId, pt);

          if (pointers.size === 1) {
            const now = performance.now();
            // After lifting one finger from a pinch, re-anchor silently during the guard window
            if (hadMultiTouch && now < pinchLiftGuardUntil) {
              lastPanX = pt.x;
              lastPanY = pt.y;
              lastPanT = now;
              panVelX = 0;
              panVelY = 0;
              return;
            }
            const dx = pt.x - lastPanX;
            const dy = pt.y - lastPanY;
            const dtSec = Math.max(0.004, (now - lastPanT) / 1000);
            panVelX = panVelX * 0.45 + (dx / dtSec) * 0.55;
            panVelY = panVelY * 0.45 + (dy / dtSec) * 0.55;
            movedDist += Math.hypot(dx, dy);
            camera.panByScreen(dx, dy);
            lastPanX = pt.x;
            lastPanY = pt.y;
            lastPanT = now;
            if (movedDist > 8) appState.trackedTripIndex = null;
          } else if (pointers.size === 2) {
            const pts = [...pointers.values()];
            const newDist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
            if (pinchDist > 4 && newDist > 4) {
              const rawRatio = newDist / pinchDist;
              if (Number.isFinite(rawRatio)) {
                const cx = (pts[0].x + pts[1].x) * 0.5;
                const cy = (pts[0].y + pts[1].y) * 0.5;
                camera.zoomAtScreen(cx, cy, Math.max(0.5, Math.min(2.0, rawRatio)));
              }
            }
            pinchDist = newDist;
            movedDist = 99;
          }
          requestRender();
        };

        const onPointerCancel = (e: PointerEvent) => {
          pointers.delete(e.pointerId);
          syncAfterPointerRemove();
        };

        const onLostPointerCapture = (e: PointerEvent) => {
          if (!pointers.has(e.pointerId)) return;
          pointers.delete(e.pointerId);
          syncAfterPointerRemove();
        };

        const onWindowBlur = () => {
          pointers.clear();
          hadMultiTouch = false;
          pinchDist = 0;
          pinchLiftGuardUntil = 0;
          panVelX = 0;
          panVelY = 0;
        };

        const onPointerUp = (e: PointerEvent) => {
          const wasSingle = pointers.size === 1 && pointers.has(e.pointerId);
          const wasMulti = hadMultiTouch;
          const pastLiftGuard = performance.now() >= pinchLiftGuardUntil;
          pointers.delete(e.pointerId);
          syncAfterPointerRemove();
          if (!camera) return;

          const tapSlop = e.pointerType === 'touch' ? 14 : 7;
          if (wasSingle && !wasMulti && movedDist < tapSlop) {
            const wx = camera.screenToWorldX(dragStartX);
            const wy = camera.screenToWorldY(dragStartY);
            const hitBase = e.pointerType === 'touch' ? 30 : 22;
            const pickRad = Math.max(14, hitBase / camera.zoom);

            if (appState.showLiveTrains && simulator && activeTimetable) {
              const hitTrip = simulator.pickTrain(wx, wy, pickRad * 0.85);
              if (hitTrip >= 0) {
                appState.trackedTripIndex = hitTrip;
                const info = simulator.getTripDetail(activeTimetable, hitTrip, appState.clockSec);
                if (info) {
                  trackedTrainInfo = info;
                  camera.flyTo(info.x, info.y, Math.max(camera.zoom, 1.75), getSafePadding());
                }
                requestRender();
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
            requestRender();
          } else if (wasSingle && movedDist >= tapSlop && (!wasMulti || pastLiftGuard)) {
            camera.setPanMomentum(
              Math.max(-2400, Math.min(2400, panVelX)),
              Math.max(-2400, Math.min(2400, panVelY)),
            );
            requestRender();
          }
        };

        // Mouse Wheel & Trackpad gesture discriminator (Google Maps / Amap feel + trackpad pan):
        // - Trackpad pinch-to-zoom (Safari gesturechange OR Chrome/Edge/Firefox ctrlKey/metaKey wheel) -> zoom
        // - Trackpad horizontal/diagonal two-finger swipe (|deltaX| > 0.5) -> smooth 1:1 map pan (kept through inertia)
        // - Mouse wheel & pure-vertical wheel (works across macOS/Windows/Linux & smooth-scroll mice) -> cursor-anchored zoom
        let wheelSessionMode: 'pan' | 'zoom' | null = null;
        let lastWheelMs = 0;
        let gestureActive = false;

        const onWheel = (e: WheelEvent) => {
          e.preventDefault();
          if (!camera || gestureActive) return;

          const pt = getCanvasPt(e);
          const now = performance.now();
          if (e.ctrlKey || e.metaKey) {
            const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * 100 : e.deltaY;
            const capped = Math.sign(dy) * Math.min(100, Math.abs(dy));
            const factor = Math.max(0.78, Math.min(1.28, Math.exp(-capped * 0.008)));
            camera.zoomAtScreen(pt.x, pt.y, factor);
            wheelSessionMode = 'zoom';
            lastWheelMs = now;
            requestRender();
            return;
          }

          const absX = Math.abs(e.deltaX);
          const absY = Math.abs(e.deltaY);
          const legacyDeltaY = (e as unknown as { wheelDeltaY?: number }).wheelDeltaY ?? 0;
          const isDiscreteNotch =
            e.deltaMode !== 0 ||
            (absX <= 0.5 &&
              (absY === 100 ||
                absY === 120 ||
                (legacyDeltaY !== 0 && Math.abs(legacyDeltaY) % 120 === 0)));

          if (absX > 0.5) {
            wheelSessionMode = 'pan';
          } else if (isDiscreteNotch) {
            wheelSessionMode = 'zoom';
          } else if (now - lastWheelMs > 220 || wheelSessionMode === null) {
            // Default pure-vertical wheel to zoom so macOS / smooth-scroll mice never get stuck panning
            wheelSessionMode = 'zoom';
          }
          lastWheelMs = now;

          if (wheelSessionMode === 'pan') {
            const dx = e.deltaMode === 1 ? e.deltaX * 16 : e.deltaX;
            const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
            camera.setPanMomentum(0, 0);
            camera.panByScreen(-dx, -dy);
          } else {
            // Smooth & capped step so Windows high-DPI / G502 free-spin wheels never jump massively in one tick
            const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * 100 : e.deltaY;
            const capped = Math.sign(dy) * Math.min(100, Math.abs(dy));
            const factor = Math.max(0.86, Math.min(1.16, Math.exp(-capped * 0.0014)));
            camera.zoomAtScreen(pt.x, pt.y, factor);
          }
          requestRender();
        };

        // Native Safari macOS trackpad pinch-to-zoom gesture support
        let lastGestureScale = 1;
        const onGestureStart = (e: Event) => {
          e.preventDefault();
          gestureActive = true;
          lastGestureScale = (e as unknown as { scale?: number }).scale ?? 1;
        };
        const onGestureChange = (e: Event) => {
          e.preventDefault();
          if (!camera) return;
          const ge = e as unknown as { scale?: number; clientX?: number; clientY?: number };
          const sc = ge.scale ?? 1;
          if (lastGestureScale > 0.01 && sc > 0.01) {
            const rect = canvas.getBoundingClientRect();
            const cx = (ge.clientX ?? window.innerWidth * 0.5) - rect.left;
            const cy = (ge.clientY ?? window.innerHeight * 0.5) - rect.top;
            camera.zoomAtScreen(cx, cy, sc / lastGestureScale);
            requestRender();
          }
          lastGestureScale = sc;
        };
        const onGestureEnd = (e: Event) => {
          e.preventDefault();
          gestureActive = false;
          lastGestureScale = 1;
        };

        const onKeyDown = (e: KeyboardEvent) => {
          if (e.code !== 'Space' && e.key !== ' ') return;
          const el = e.target as HTMLElement | null;
          if (
            el &&
            (el.tagName === 'INPUT' ||
              el.tagName === 'TEXTAREA' ||
              el.tagName === 'SELECT' ||
              el.isContentEditable)
          ) {
            return;
          }
          if (appState.showLinesModal || appState.showTimetableModal || appState.showLegendDialog) {
            return;
          }
          if (!appState.showLiveTrains) return;
          e.preventDefault();
          appState.isPlaying = !appState.isPlaying;
          requestRender();
        };

        canvas.addEventListener('pointerdown', onPointerDown);
        canvas.addEventListener('pointermove', onPointerMove);
        canvas.addEventListener('pointerup', onPointerUp);
        canvas.addEventListener('pointercancel', onPointerCancel);
        canvas.addEventListener('lostpointercapture', onLostPointerCapture);
        canvas.addEventListener('wheel', onWheel, { passive: false });
        canvas.addEventListener('gesturestart', onGestureStart, { passive: false });
        canvas.addEventListener('gesturechange', onGestureChange, { passive: false });
        canvas.addEventListener('gestureend', onGestureEnd, { passive: false });
        window.addEventListener('keydown', onKeyDown);
        window.addEventListener('blur', onWindowBlur);
        cleanupListeners.push(() => {
          canvas.removeEventListener('pointerdown', onPointerDown);
          canvas.removeEventListener('pointermove', onPointerMove);
          canvas.removeEventListener('pointerup', onPointerUp);
          canvas.removeEventListener('pointercancel', onPointerCancel);
          canvas.removeEventListener('lostpointercapture', onLostPointerCapture);
          canvas.removeEventListener('wheel', onWheel);
          canvas.removeEventListener('gesturestart', onGestureStart);
          canvas.removeEventListener('gesturechange', onGestureChange);
          canvas.removeEventListener('gestureend', onGestureEnd);
          window.removeEventListener('keydown', onKeyDown);
          window.removeEventListener('blur', onWindowBlur);
        });

        // Background prefetch current calendar timetable right after first frame renders
        setTimeout(() => {
          if (!disposed) void ensureTimetable(appState.calendar);
        }, 120);

        requestRender();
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

  <!-- Crisp M3 Expressive Origin (起点) / Waypoint (途经) / Destination (终点) Capsule Tags -->
  <RouteEndpointPins
    bind:this={routePinsRef}
    {originStation}
    waypoints={waypointStations}
    {destStation}
    onMountSync={() => {
      if (camera) routePinsRef?.sync(camera);
    }}
  />

  <!-- Silent GitHub Pages Update Toast (non-blocking; appears only when newer app or data is cached) -->
  {#if pwaInstall.updateAvailable}
    <div class="update-toast" role="status" aria-live="polite">
      <span>{pwaInstall.updateKind === 'data' ? '发现新版路网/时刻表数据' : '发现新版时间图应用'}</span>
      <button class="update-apply-btn" onclick={() => pwaInstall.applyUpdate()}>刷新更新</button>
      <button class="update-close-btn" onclick={() => pwaInstall.dismissUpdate()} aria-label="忽略提示">
        <Icon name="close" size={14} />
      </button>
    </div>
  {/if}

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

  <!-- Live Tracked Train M3 Pill with Express Pass-Through & Horizontal Timeline Axis -->
  {#if trackedTrainInfo && network && TrainTrackerPillComp}
    <TrainTrackerPillComp
      info={trackedTrainInfo}
      net={network}
      {lineMap}
      clockSec={appState.clockSec}
      onFocusStation={(id) => {
        appState.trackedTripIndex = null;
        focusStation(id);
      }}
      onClose={() => (appState.trackedTripIndex = null)}
    />
  {/if}

  {#if loadError}
    <div class="error-banner">加载失败：{loadError}</div>
  {/if}

  {#if network}
    {#if SearchRoutePanelComp}
      <SearchRoutePanelComp
        net={network}
        {lineMap}
        onSelectOrigin={handleSetOrigin}
        onSelectDest={handleSetDest}
        onSelectWaypoint={handleSetWaypoint}
        onAddNextStopSlot={handleAddNextStopSlot}
        onRemoveWaypoint={handleRemoveWaypoint}
        onRemoveDest={handleRemoveDest}
        onSwap={handleSwap}
        onSelectRoute={(idx) => (appState.activeRouteIndex = idx)}
        onTrackTrip={handleTrackTrip}
        onFocusStation={(id) => focusStation(id)}
        onChangeRouteTime={handleChangeRouteTime}
        onResetNow={handleResetRouteNow}
        onExportScreenshot={handleExportRouteScreenshot}
      />
    {/if}

    {#if StationCardComp}
      <StationCardComp
        station={selectedStation}
        {lineMap}
        canAddNextStop={appState.originStationId !== null && appState.destinationStationId !== null}
        onSetOrigin={handleSetOrigin}
        onSetDest={handleSetDest}
        onAddNextStop={handleAddNextStopFromCard}
        onOpenTimetable={(id, lc) => handleOpenTimetable(id, lc)}
      />
    {/if}

    {#if LayerDrawerComp}
      <LayerDrawerComp />
    {/if}

    {#if LineExplorerComp}
      <LineExplorerComp
        net={network}
        {lineMap}
        onJumpToStation={(id) => focusStation(id, 1.85)}
        onOpenTimetable={(id, lc) => handleOpenTimetable(id, lc)}
      />
    {/if}

    {#if TimetableModalComp}
      <TimetableModalComp
        net={network}
        {lineMap}
        timetable={activeTimetable}
        initialLineCode={timetableInitLine}
        onTrackTrip={handleTrackTrip}
      />
    {/if}

    {#if LegendDialogComp}
      <LegendDialogComp />
    {/if}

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
    touch-action: none;
    user-select: none;
    -webkit-user-select: none;
    -webkit-touch-callout: none;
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

  .update-toast {
    position: fixed;
    top: 16px;
    left: 50%;
    transform: translateX(-50%);
    z-index: 65;
    display: inline-flex;
    align-items: center;
    gap: 8px;
    padding: 6px 8px 6px 14px;
    border-radius: 999px;
    background: rgba(11, 23, 59, 0.94);
    color: #eef3ff;
    border: 1px solid rgba(173, 198, 255, 0.28);
    box-shadow: 0 10px 28px rgba(5, 10, 30, 0.32);
    -webkit-backdrop-filter: blur(14px);
    backdrop-filter: blur(14px);
    font-size: 12.5px;
    font-weight: 600;
    white-space: nowrap;
  }

  .update-apply-btn {
    border: 0;
    border-radius: 999px;
    padding: 5px 11px;
    background: #d8e5ff;
    color: #0b173b;
    font-size: 12px;
    font-weight: 700;
    cursor: pointer;
  }

  .update-close-btn {
    width: 24px;
    height: 24px;
    border: 0;
    border-radius: 999px;
    background: rgba(255, 255, 255, 0.12);
    color: #dbeafe;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
  }

  @media (max-width: 767px) {
    .update-toast {
      top: max(62px, calc(env(safe-area-inset-top, 0px) + 56px));
      font-size: 12px;
    }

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
      min-width: 0;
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
      -webkit-backdrop-filter: blur(14px);
      backdrop-filter: blur(14px);
      cursor: pointer;
    }

    .m-search-pill span {
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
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
      flex-shrink: 0;
      white-space: nowrap;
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
  }
</style>
