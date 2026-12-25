import type {
  CalendarType,
  MobileTab,
  RoutePlan,
  SpeedOption,
} from './types';

interface RouteLayerSnapshot {
  showIntervalTimes: boolean;
  showLiveTrains: boolean;
}

function detectInitialCalendar(): CalendarType {
  const day = new Date().getDay();
  return day === 0 || day === 6 ? 'weekend' : 'weekday';
}

function detectInitialClockSec(): number {
  const now = new Date();
  const sec = now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds();
  // Default to morning peak 08:15 if opened during late-night maintenance (00:30–05:00)
  return sec >= 30 * 60 && sec < 5 * 3600 ? 8 * 3600 + 15 * 60 : sec;
}

function detectInitialDark(): boolean {
  if (typeof window === 'undefined') return false;
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
}

export class AppStateStore {
  // === Visual Layers (strict mutual exclusion between showIntervalTimes & showLiveTrains) ===
  showIntervalTimes = $state(true);
  showLiveTrains = $state(false);
  showSuburbanRail = $state(true);
  showGrid = $state(true);
  showDecorations = $state(true);
  /** In route mode with live trains active, hide unrelated trains by default so boarded trains stay crystal clear */
  onlyRouteTrains = $state(true);
  /** Exclusive data-layer selection from immediately before the current route began. */
  private routeLayerSnapshot: RouteLayerSnapshot | null = null;

  // === Theme ===
  darkMode = $state(detectInitialDark());

  // === Clock & Timetable Controls ===
  calendar = $state<CalendarType>(detectInitialCalendar());
  /** Seconds in [0, 86400) */
  clockSec = $state(detectInitialClockSec());
  isPlaying = $state(true);
  speed = $state<SpeedOption>(20);
  timetableLoading = $state(false);

  // === Selection, Route Planning & Tracking ===
  selectedStationId = $state<number | null>(null);
  originStationId = $state<number | null>(null);
  /** Intermediate waypoints between origin and destination for A -> B -> C -> D trips */
  waypointStationIds = $state<(number | null)[]>([]);
  destinationStationId = $state<number | null>(null);
  routes = $state<RoutePlan[]>([]);
  activeRouteIndex = $state(0);
  trackedTripIndex = $state<number | null>(null);

  // === Top-layer UI Panels ===
  activeMobileTab = $state<MobileTab>('map');
  showRoutePanel = $state(typeof window !== 'undefined' ? window.innerWidth >= 768 : true);
  showLinesModal = $state(false);
  explorerLineCode = $state<string | null>(null);
  showTimetableModal = $state(false);
  timetableStationId = $state<number | null>(null);
  showLayerDrawer = $state(false);
  showLegendDialog = $state(false);

  get activeRoute(): RoutePlan | null {
    return this.routes[this.activeRouteIndex] ?? null;
  }

  /** Valid ordered stop IDs for routing (filters nulls and consecutive duplicates) */
  get validRouteStopIds(): number[] {
    const raw: Array<number | null> = [
      this.originStationId,
      ...this.waypointStationIds,
      this.destinationStationId,
    ];
    const out: number[] = [];
    for (const id of raw) {
      if (id === null) continue;
      if (out.length === 0 || out[out.length - 1] !== id) {
        out.push(id);
      }
    }
    return out;
  }

  /** Push current destination into waypoints and open a fresh destination slot */
  addNextStopSlot(): boolean {
    if (this.destinationStationId !== null) {
      this.waypointStationIds = [...this.waypointStationIds, this.destinationStationId];
      this.destinationStationId = null;
    } else {
      this.waypointStationIds = [...this.waypointStationIds, null];
    }
    return true;
  }

  /** Append a chosen station as the next stop in an ongoing A -> B -> C itinerary */
  appendNextStop(stationId: number): void {
    if (this.originStationId === null) {
      this.originStationId = stationId;
      return;
    }
    if (this.destinationStationId === null) {
      this.destinationStationId = stationId;
      return;
    }
    if (this.destinationStationId === stationId) return;
    this.waypointStationIds = [...this.waypointStationIds, this.destinationStationId];
    this.destinationStationId = stationId;
  }

  setWaypointAt(index: number, stationId: number | null): void {
    if (index < 0 || index >= this.waypointStationIds.length) return;
    const next = [...this.waypointStationIds];
    next[index] = stationId;
    this.waypointStationIds = next;
  }

  removeWaypointAt(index: number): void {
    if (index < 0 || index >= this.waypointStationIds.length) return;
    this.waypointStationIds = this.waypointStationIds.filter((_, i) => i !== index);
  }

  /** Remove the final destination stop and promote the last waypoint to become the new destination */
  removeDestinationStop(): void {
    if (this.waypointStationIds.length === 0) {
      this.destinationStationId = null;
      return;
    }
    const nextWps = this.waypointStationIds.slice(0, -1);
    const promoted = this.waypointStationIds[this.waypointStationIds.length - 1] ?? null;
    this.waypointStationIds = nextWps;
    this.destinationStationId = promoted;
  }

  reverseRouteStops(): void {
    const all = [this.originStationId, ...this.waypointStationIds, this.destinationStationId].reverse();
    this.originStationId = all[0] ?? null;
    this.destinationStationId = all[all.length - 1] ?? null;
    this.waypointStationIds = all.slice(1, -1);
  }

  /** Strict mutual exclusion: enabling Interval Times turns off Live Trains */
  setIntervalTimes(enabled: boolean, preserveRouteSnapshot = false): void {
    if (!preserveRouteSnapshot) this.routeLayerSnapshot = null;
    this.showIntervalTimes = enabled;
    if (enabled) {
      this.showLiveTrains = false;
      this.trackedTripIndex = null;
    }
  }

  /** Strict mutual exclusion: enabling Live Trains turns off Interval Times */
  setLiveTrains(enabled: boolean, preserveRouteSnapshot = false): void {
    if (!preserveRouteSnapshot) this.routeLayerSnapshot = null;
    this.showLiveTrains = enabled;
    if (enabled) {
      this.showIntervalTimes = false;
    } else {
      this.trackedTripIndex = null;
    }
  }

  toggleIntervalTimes(): void {
    this.setIntervalTimes(!this.showIntervalTimes);
  }

  toggleLiveTrains(): void {
    this.setLiveTrains(!this.showLiveTrains);
  }

  /** Enter route mode with live trains while retaining the user's pre-route layer selection. */
  activateRouteMode(): void {
    if (this.routeLayerSnapshot === null) {
      this.routeLayerSnapshot = {
        showIntervalTimes: this.showIntervalTimes,
        showLiveTrains: this.showLiveTrains,
      };
    }
    if (!this.showLiveTrains) {
      this.setLiveTrains(true, true);
    }
  }

  /** Restore the pre-route exclusive layer selection if the user did not manually override it. */
  restorePreRouteLayers(): void {
    const snapshot = this.routeLayerSnapshot;
    this.routeLayerSnapshot = null;
    if (snapshot !== null) {
      this.showIntervalTimes = snapshot.showIntervalTimes;
      this.showLiveTrains = snapshot.showLiveTrains;
      if (!snapshot.showLiveTrains) this.trackedTripIndex = null;
    }
  }

  setClockSec(sec: number): void {
    const wrapped = ((sec % 86400) + 86400) % 86400;
    this.clockSec = wrapped;
  }

  syncClockToNow(): void {
    const now = new Date();
    this.clockSec = now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds();
    this.speed = 1;
    this.isPlaying = true;
  }

  setDarkMode(dark: boolean): void {
    this.darkMode = dark;
    if (typeof document !== 'undefined') {
      document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    }
  }

  toggleDarkMode(): void {
    this.setDarkMode(!this.darkMode);
  }

  clearRoute(): void {
    this.originStationId = null;
    this.waypointStationIds = [];
    this.destinationStationId = null;
    this.routes = [];
    this.activeRouteIndex = 0;
    this.trackedTripIndex = null;
    this.restorePreRouteLayers();
  }

  openLineExplorer(lineCode?: string): void {
    this.explorerLineCode = lineCode ?? null;
    this.showLinesModal = true;
    this.showTimetableModal = false;
    this.showLegendDialog = false;
    this.activeMobileTab = 'lines';
  }

  openStationTimetable(stationId: number): void {
    this.timetableStationId = stationId;
    this.showTimetableModal = true;
    this.showLinesModal = false;
    this.activeMobileTab = 'timetable';
  }

  trackTrip(tripIndex: number, jumpToSec?: number): void {
    this.setLiveTrains(true);
    this.trackedTripIndex = tripIndex;
    if (jumpToSec !== undefined) {
      this.setClockSec(jumpToSec);
      this.isPlaying = true;
      if (this.speed > 10) this.speed = 5;
    }
  }
}

export const appState = new AppStateStore();
