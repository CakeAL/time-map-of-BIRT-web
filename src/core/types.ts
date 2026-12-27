export type LineStyleKind =
  | 'metro'
  | 'metro_express'
  | 'suburban_double'
  | 'airport'
  | 'tram';

export type StationSymbolType =
  | 'metro_normal'
  | 'metro_near_railway'
  | 'metro_transfer'
  | 'metro_long_transfer'
  | 'suburban_station';

export interface LineInfo {
  code: string;
  name: string;
  shortName: string;
  color: string;
  darkColor: string;
  style: LineStyleKind;
  isLoop: boolean;
}

export interface StationInfo {
  id: number;
  name: string;
  enName: string;
  x: number;
  y: number;
  symbolType: StationSymbolType;
  /** Adjacent national railway station name (e.g. 北京通州站, 顺义站, 北京北站) */
  nearRailwayName?: string;
  lines: string[];
  label: {
    x: number;
    y: number;
    dx: number;
    dy: number;
    size: number;
    color: string;
    vertical: boolean;
    enX?: number;
    enY?: number;
    enSize?: number;
  };
}

export interface TrackEdge {
  id: number;
  lineCode: string;
  fromStationId: number;
  toStationId: number;
  waypoints: number[]; // flat [x0, y0, x1, y1, ...]
  arcLength: number;
  distanceMeters: number;
  nominalDurationSec: number;
  displayMin: number;
  style: LineStyleKind;
  /** Directed-only edge (e.g. Capital Airport Express one-way loop: 三元桥→T3→T2→三元桥) */
  oneWay?: boolean;
  /** Exact OCG 101 interval time shield center in BJMINI.ai world coordinates */
  badgeX?: number;
  badgeY?: number;
  /** Additional OCG 101 shields when an edge passes through an unopened station (e.g. M14 红庙) */
  extraBadges?: Array<[number, number]>;
}

export interface TransferRule {
  stationId: number;
  toStationId?: number;
  fromLine: string;
  toLine: string;
  walkSec: number;
  distanceM: number;
  isLong: boolean;
  isVirtual: boolean;
  /** Exact OCG 101 scalloped transfer seal center in BJMINI.ai world coordinates */
  badgeX?: number;
  badgeY?: number;
}

export interface VirtualLink {
  fromStationId: number;
  toStationId: number;
  points: number[];
  walkSec: number;
}

export interface NetworkData {
  version: string;
  bounds: {
    width: number;
    height: number;
  };
  lines: LineInfo[];
  stations: StationInfo[];
  edges: TrackEdge[];
  transfers: TransferRule[];
  virtualLinks: VirtualLink[];
}

export interface EdgeRuntimeGeom {
  edge: TrackEdge;
  /** Cumulative arc lengths at each waypoint vertex (length = waypoints.length / 2) */
  cumArc: Float32Array;
  midX: number;
  midY: number;
}

export interface CompiledPattern {
  id: number;
  lineCode: string;
  direction: string;
  planName: string;
  trainNo?: string;
  isShortTurn: boolean;
  isExpress: boolean;
  isLoop: boolean;
  /** True for cross-line through-running trains (e.g. 房-9跨线车) */
  isThrough?: boolean;
  /** Continuing line code after throughSplitIdx (e.g. 'M9' or 'M25') */
  throughLineCode?: string;
  /** Continuing direction label on throughLineCode */
  throughDirection?: string;
  /** Stop index where the train crosses from lineCode onto throughLineCode (e.g. 郭公庄) */
  throughSplitIdx?: number;
  stationIds: number[];
  terminusStationId: number;
  skipStationIds?: number[];
  /** Runtime O(1) lookup set populated once in decodeTimetableBinary (zero hot-loop scans) */
  skipSet?: Set<number>;
  stoppingTimes?: Record<number, number>;
  loopCutoffStopIdx?: number;
  loopNextTerminusId?: number;
}

export type CalendarType = 'weekday' | 'weekend';

export interface StationDeparture {
  tripIndex: number;
  patternId: number;
  departSec: number;
  isShortTurn: boolean;
  isExpress: boolean;
  isLoop: boolean;
  isThrough?: boolean;
  /** True for loop-line depot-return arrival entries shown on official Beijing Subway station posters (e.g. 西直门回库车 at 西直门) */
  isTerminusOnly?: boolean;
  terminusStationId: number;
  planName: string;
  trainNo?: string;
  skipStationIds?: number[];
  stoppingTimes?: Record<number, number>;
}

export interface TimetableDataset {
  calendar: CalendarType;
  patterns: CompiledPattern[];
  tripCount: number;
  tripStartSec: Uint32Array;
  tripPatternId: Uint16Array;
  tripStopOffset: Uint32Array;
  stopRelSec: Uint16Array;
  /** Precomputed endSec per trip for fast binary-search / active filtering */
  tripEndSec: Uint32Array;
  /** stationId -> lineCode -> direction -> sorted departures */
  stationIndex: Map<number, Map<string, Map<string, StationDeparture[]>>>;
}

export interface RouteSegmentDetail {
  kind: 'ride' | 'transfer';
  lineCode: string;
  toLineCode?: string;
  fromStationId: number;
  toStationId: number;
  edgeId?: number;
  durationSec: number;
  waitSec?: number;
  distanceMeters: number;
  isLongTransfer?: boolean;
  isVirtualTransfer?: boolean;
  isEstimatedTransfer?: boolean;
  /** If planned with live timetable */
  tripIndex?: number;
  departSec?: number;
  arriveSec?: number;
  isShortTurn?: boolean;
  terminusStationId?: number;
}

export interface RouteLegStopStep {
  stationId: number;
  edgeId?: number;
  /** Minutes for the interval leading into this station (0 for boarding station) */
  intervalMin: number;
  arrivalSec?: number;
  /** Number of intermediate stations passed non-stop by an express train before reaching this station */
  skippedCount?: number;
}

export type LegServiceStatus = 'ended' | 'not_started' | 'gap' | 'no_timetable';

export interface RouteLegSummary {
  lineCode: string;
  direction?: string;
  fromStationId: number;
  toStationId: number;
  stopCount: number;
  durationSec: number;
  waitSec: number;
  distanceMeters: number;
  tripIndex?: number;
  departSec?: number;
  arriveSec?: number;
  isShortTurn?: boolean;
  isExpress?: boolean;
  isThrough?: boolean;
  planName?: string;
  trainNo?: string;
  terminusStationId?: number;
  serviceStatus?: LegServiceStatus;
  /** Last departure (for ended), first departure (for not_started), or next later departure (for gap) */
  serviceHintSec?: number;
  stops: RouteLegStopStep[];
}

export interface FarePart {
  label: string;
  yuan: number;
  separate?: boolean;
}

export interface RouteStageSummary {
  index: number;
  fromStationId: number;
  toStationId: number;
  departClockSec: number;
  arriveClockSec: number;
  durationSec: number;
  waitSec: number;
  distanceMeters: number;
  transferCount: number;
  fareYuan: number;
  /** Segment slice [segStart, segEnd) inside parent RoutePlan.segments */
  segStart: number;
  segEnd: number;
  /** Leg slice [legStart, legEnd) inside parent RoutePlan.legs */
  legStart: number;
  legEnd: number;
}

export interface RoutePlan {
  id: string;
  tag: string;
  originId: number;
  destinationId: number;
  /** Ordered stop IDs for multi-stage itineraries (length >= 3: [A, B, C, ...]) */
  waypointIds?: number[];
  /** Per-stage breakdown when planning A -> B -> C -> D multi-stage trips */
  stages?: RouteStageSummary[];
  /** Pure travel time (sum of BJMINI.ai ride segments + transfer walks), excluding waiting */
  totalDurationSec: number;
  /** Explicit waiting time for live timetable trains (displayed transparently in UI) */
  totalWaitSec: number;
  totalDistanceMeters: number;
  transferCount: number;
  fareYuan: number;
  fareParts: FarePart[];
  isWalkOnly?: boolean;
  segments: RouteSegmentDetail[];
  legs: RouteLegSummary[];
  /** Edge IDs highlighted along this route */
  edgeIds: Set<number>;
  /** Station IDs along this route */
  stationIds: Set<number>;
  /** Trip indices boarded along this route (when timetable active) */
  tripIndices: Set<number>;
}

export type SpeedOption = 1 | 5 | 10 | 20 | 60 | 120;
export type MobileTab = 'map' | 'route' | 'lines' | 'timetable' | 'legend';
