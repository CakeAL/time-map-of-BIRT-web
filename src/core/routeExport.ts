import type {
  CalendarType,
  LineInfo,
  NetworkData,
  RouteLegSummary,
  RoutePlan,
} from './types';
import { formatClockHM, formatDistanceKm, formatDurationMin } from '../ui/formatters';
import { contrastOnHex } from '../ui/theme/m3Dynamic';

export interface RouteMapSnapshot {
  canvas: HTMLCanvasElement;
  pins: Array<{ x: number; y: number; kind: 'origin' | 'waypoint' | 'dest'; label: string }>;
}

export interface RouteExportOptions {
  plan: RoutePlan;
  net: NetworkData;
  lineMap: Map<string, LineInfo>;
  calendar: CalendarType;
  departClockSec: number;
  darkMode: boolean;
  mapSnapshot: RouteMapSnapshot | null;
}

type CardItem =
  | { kind: 'stage'; title: string; meta: string }
  | { kind: 'transfer'; title: string; sub: string; isLong: boolean }
  | {
      kind: 'leg';
      lineName: string;
      lineColor: string;
      badgeFg: string;
      chips: string[];
      stat: string;
      endpoints: string;
      timeText: string;
      isEnded: boolean;
    };

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rad = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

function buildItems(
  plan: RoutePlan,
  net: NetworkData,
  lineMap: Map<string, LineInfo>,
  darkMode: boolean,
): CardItem[] {
  const items: CardItem[] = [];
  const hasStages = Boolean(plan.stages && plan.stages.length > 1);
  const stageBySegStart = new Map<number, number>();
  if (hasStages && plan.stages) {
    for (const st of plan.stages) {
      stageBySegStart.set(st.segStart, st.index);
    }
  }

  let legIdx = 0;
  let i = 0;
  while (i < plan.segments.length) {
    const stIdx = stageBySegStart.get(i);
    if (stIdx !== undefined && plan.stages) {
      const st = plan.stages[stIdx];
      const fName = net.stations[st.fromStationId]?.name ?? '';
      const tName = net.stations[st.toStationId]?.name ?? '';
      const timeRange = `${formatClockHM(st.departClockSec)}–${formatClockHM(st.arriveClockSec)}`;
      items.push({
        kind: 'stage',
        title: `第 ${st.index + 1} 程 · ${fName} → ${tName}`,
        meta: `${formatDurationMin(st.durationSec)} · ¥${st.fareYuan} · ${timeRange}`,
      });
    }

    const seg = plan.segments[i];
    if (seg.kind === 'transfer') {
      const fromName = net.stations[seg.fromStationId]?.name ?? '';
      const toName = net.stations[seg.toStationId]?.name ?? '';
      const mins = Math.max(1, Math.round(seg.durationSec / 60));
      const title = plan.isWalkOnly
        ? `${fromName} → ${toName} · 直接步行可达`
        : `${fromName} · ${
            seg.isVirtualTransfer
              ? seg.fromStationId !== seg.toStationId
                ? '出站虚拟换乘'
                : '出站换乘'
              : seg.isLongTransfer
                ? '长距离换乘'
                : '站内换乘'
          }`;
      const sub =
        seg.distanceMeters > 0
          ? `步行约 ${mins} 分钟 · ${seg.distanceMeters} m`
          : `步行约 ${mins} 分钟`;
      items.push({ kind: 'transfer', title, sub, isLong: Boolean(seg.isLongTransfer || seg.isVirtualTransfer) });
      i++;
      continue;
    }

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

    const leg: RouteLegSummary | undefined = plan.legs[legIdx++];
    if (!leg) continue;
    const lInfo = lineMap.get(leg.lineCode);
    const lineColor = darkMode ? (lInfo?.darkColor ?? '#60a5fa') : (lInfo?.color ?? '#1d4ed8');
    const chips: string[] = [];
    if (leg.trainNo) chips.push(`${leg.trainNo}次`);
    if (leg.isThrough) chips.push(leg.planName || '跨线直通');
    if (leg.direction) chips.push(leg.direction);
    if (leg.isExpress) chips.push('大站快车');
    if (leg.isShortTurn && leg.terminusStationId !== undefined) {
      const term = net.stations[leg.terminusStationId]?.name;
      if (term) chips.push(`区间→${term}`);
    }

    let timeText = '';
    if (leg.departSec !== undefined && leg.arriveSec !== undefined) {
      const waitPrefix = leg.waitSec >= 60 ? `候车${Math.round(leg.waitSec / 60)}分 · ` : '';
      timeText = `${waitPrefix}${formatClockHM(leg.departSec)}–${formatClockHM(leg.arriveSec)}`;
    } else if (leg.serviceStatus === 'ended') {
      timeText =
        leg.serviceHintSec !== undefined
          ? `已结束营运 · 末班 ${formatClockHM(leg.serviceHintSec)}`
          : '已结束营运';
    } else if (leg.serviceStatus === 'not_started') {
      timeText =
        leg.serviceHintSec !== undefined
          ? `未开行 · 首班 ${formatClockHM(leg.serviceHintSec)}`
          : '未开行';
    } else if (leg.serviceStatus === 'gap') {
      timeText =
        leg.serviceHintSec !== undefined
          ? `暂歇 · 下班 ${formatClockHM(leg.serviceHintSec)}`
          : '暂歇';
    } else if (leg.serviceStatus === 'no_timetable') {
      timeText = '暂无时刻表';
    }

    const fromName = net.stations[leg.fromStationId]?.name ?? '';
    const toName = net.stations[leg.toStationId]?.name ?? '';
    items.push({
      kind: 'leg',
      lineName: lInfo?.name ?? leg.lineCode,
      lineColor,
      badgeFg: contrastOnHex(lineColor),
      chips,
      stat: `${leg.stopCount}站 · ${formatDurationMin(leg.durationSec)} · ${formatDistanceKm(leg.distanceMeters)}`,
      endpoints: `${fromName} → ${toName}`,
      timeText,
      isEnded: leg.serviceStatus === 'ended',
    });
  }

  return items;
}

function drawPinOnMap(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  kind: 'origin' | 'waypoint' | 'dest',
  label: string,
  darkMode: boolean,
): void {
  const bg =
    kind === 'origin'
      ? darkMode
        ? '#34d399'
        : '#059669'
      : kind === 'dest'
        ? darkMode
          ? '#fb7185'
          : '#e11d48'
        : darkMode
          ? '#fbbf24'
          : '#d97706';
  const fg =
    darkMode
      ? kind === 'origin'
        ? '#022c22'
        : kind === 'dest'
          ? '#4c0519'
          : '#451a03'
      : '#ffffff';
  const rim = darkMode ? '#0d1424' : '#ffffff';

  ctx.save();
  // Anchor dot
  ctx.beginPath();
  ctx.arc(x, y, 5, 0, Math.PI * 2);
  ctx.fillStyle = bg;
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = rim;
  ctx.stroke();

  // Capsule above station
  ctx.font = '700 12px "Noto Sans SC", "PingFang SC", system-ui, sans-serif';
  const tw = ctx.measureText(label).width;
  const cw = Math.max(40, tw + 18);
  const ch = 24;
  const cx = x - cw * 0.5;
  const cy = y - ch - 12;

  ctx.shadowColor = 'rgba(6, 12, 32, 0.34)';
  ctx.shadowBlur = 8;
  ctx.shadowOffsetY = 3;
  roundRect(ctx, cx, cy, cw, ch, 12);
  ctx.fillStyle = bg;
  ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.lineWidth = 2;
  ctx.strokeStyle = rim;
  ctx.stroke();

  // Pointer triangle
  ctx.beginPath();
  ctx.moveTo(x - 5, cy + ch - 1);
  ctx.lineTo(x, cy + ch + 5);
  ctx.lineTo(x + 5, cy + ch - 1);
  ctx.closePath();
  ctx.fillStyle = bg;
  ctx.fill();

  ctx.fillStyle = fg;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, x, cy + ch * 0.5 + 0.5);
  ctx.restore();
}

export async function exportRouteScreenshot(opts: RouteExportOptions): Promise<void> {
  const { plan, net, lineMap, calendar, departClockSec, darkMode, mapSnapshot } = opts;
  const items = buildItems(plan, net, lineMap, darkMode);

  const W = 540;
  const PAD = 20;
  const INNER_W = W - PAD * 2;
  const DPR = 2;

  // Measure dynamic total height
  const HEADER_H = 104;
  const MAP_H = mapSnapshot ? 276 : 0;
  const MAP_GAP = mapSnapshot ? 14 : 0;
  const SUMMARY_H = plan.fareParts.some((p) => p.separate) ? 106 : 82;
  let listH = 0;
  for (const item of items) {
    if (item.kind === 'stage') listH += 36;
    else if (item.kind === 'transfer') listH += 56;
    else listH += 82;
  }
  const FOOTER_H = 44;
  const H = HEADER_H + MAP_GAP + MAP_H + 14 + SUMMARY_H + 14 + listH + FOOTER_H;

  const out = document.createElement('canvas');
  out.width = W * DPR;
  out.height = H * DPR;
  const ctx = out.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context unavailable');
  ctx.scale(DPR, DPR);

  const bgSurface = darkMode ? '#111827' : '#f4f6fb';
  const cardBg = darkMode ? '#1b2438' : '#ffffff';
  const subCardBg = darkMode ? '#222d45' : '#eef2fa';
  const borderCol = darkMode ? 'rgba(173, 198, 255, 0.16)' : 'rgba(15, 23, 42, 0.09)';
  const textPrimary = darkMode ? '#f1f5f9' : '#0f172a';
  const textSecondary = darkMode ? '#94a3b8' : '#475569';
  const uiFont = '"Noto Sans SC", "PingFang SC", "Hiragino Sans GB", system-ui, sans-serif';
  const numFont = '"Barlow Semi Condensed", ui-monospace, system-ui, sans-serif';

  // Background
  ctx.fillStyle = bgSurface;
  ctx.fillRect(0, 0, W, H);

  // 1. Authentic Deep-Indigo Header
  const headerGrad = ctx.createLinearGradient(0, 0, W, HEADER_H);
  headerGrad.addColorStop(0, '#0b173b');
  headerGrad.addColorStop(1, '#16285e');
  ctx.fillStyle = headerGrad;
  ctx.fillRect(0, 0, W, HEADER_H);

  ctx.fillStyle = '#ebf3f8';
  ctx.font = `700 18px ${uiFont}`;
  ctx.fillText('北京轨道交通', PAD, 34);
  const titlePrefixW = ctx.measureText('北京轨道交通').width;
  ctx.fillStyle = '#faebd9';
  ctx.fillText('时间图', PAD + titlePrefixW, 34);

  // Tag pill on top-right
  ctx.font = `700 12px ${uiFont}`;
  const tagText = `${plan.tag} · ${calendar === 'weekday' ? '平日' : '双休日'}`;
  const tagW = ctx.measureText(tagText).width + 20;
  roundRect(ctx, W - PAD - tagW, 17, tagW, 24, 12);
  ctx.fillStyle = 'rgba(216, 229, 255, 0.16)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(216, 229, 255, 0.32)';
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.fillStyle = '#e7f1f9';
  ctx.textAlign = 'center';
  ctx.fillText(tagText, W - PAD - tagW * 0.5, 33);
  ctx.textAlign = 'left';

  // Route title chain (A -> B -> C -> D)
  const stopChainIds =
    plan.waypointIds && plan.waypointIds.length >= 2
      ? plan.waypointIds
      : [plan.originId, plan.destinationId];
  const chainText = stopChainIds.map((id) => net.stations[id]?.name ?? '').join(' → ');
  ctx.fillStyle = '#ffffff';
  ctx.font = `700 16px ${uiFont}`;
  let displayChain = chainText;
  while (ctx.measureText(displayChain).width > INNER_W && displayChain.length > 6) {
    displayChain = `${displayChain.slice(0, -2)}…`;
  }
  ctx.fillText(displayChain, PAD, 64);

  // Sub-meta: departure clock + stage count
  const stageBadge =
    plan.stages && plan.stages.length > 1 ? ` · 共 ${plan.stages.length} 程` : '';
  ctx.fillStyle = '#b9cceb';
  ctx.font = `500 12px ${numFont}, ${uiFont}`;
  ctx.fillText(`出发时刻 ${formatClockHM(departClockSec)}${stageBadge}`, PAD, 87);

  let y = HEADER_H;

  // 2. High-res Vector Map Route Snapshot
  if (mapSnapshot) {
    y += MAP_GAP;
    ctx.save();
    roundRect(ctx, PAD, y, INNER_W, MAP_H, 18);
    ctx.clip();

    const srcW = mapSnapshot.canvas.width;
    const srcH = mapSnapshot.canvas.height;
    // Aspect-fill crop centered on the fitted route
    const scale = Math.max(INNER_W / srcW, MAP_H / srcH);
    const drawW = srcW * scale;
    const drawH = srcH * scale;
    const dx = PAD + (INNER_W - drawW) * 0.5;
    const dy = y + (MAP_H - drawH) * 0.5;
    ctx.drawImage(mapSnapshot.canvas, dx, dy, drawW, drawH);

    // Draw crisp station pins at exact mapped coordinates
    for (const pin of mapSnapshot.pins) {
      const px = dx + pin.x * scale;
      const py = dy + pin.y * scale;
      if (px >= PAD + 14 && px <= PAD + INNER_W - 14 && py >= y + 26 && py <= y + MAP_H - 10) {
        drawPinOnMap(ctx, px, py, pin.kind, pin.label, darkMode);
      }
    }
    ctx.restore();

    roundRect(ctx, PAD, y, INNER_W, MAP_H, 18);
    ctx.strokeStyle = borderCol;
    ctx.lineWidth = 1;
    ctx.stroke();
    y += MAP_H;
  }

  // 3. Summary Metrics Card
  y += 14;
  roundRect(ctx, PAD, y, INNER_W, SUMMARY_H, 18);
  ctx.fillStyle = cardBg;
  ctx.fill();
  ctx.strokeStyle = borderCol;
  ctx.lineWidth = 1;
  ctx.stroke();

  const cols = [
    { label: '乘车/步行', value: formatDurationMin(plan.totalDurationSec) },
    {
      label: '候车时间',
      value: plan.totalWaitSec >= 60 ? `${Math.round(plan.totalWaitSec / 60)} 分钟` : '随到随乘',
    },
    {
      label: '总里程 / 换乘',
      value: `${formatDistanceKm(plan.totalDistanceMeters)} · ${plan.transferCount === 0 ? '直达' : `${plan.transferCount}换`}`,
    },
    { label: '预估票价', value: plan.fareYuan === 0 ? '¥0' : `¥${plan.fareYuan}` },
  ];
  const colW = INNER_W / cols.length;
  for (let c = 0; c < cols.length; c++) {
    const cx = PAD + c * colW + colW * 0.5;
    ctx.textAlign = 'center';
    ctx.fillStyle = textSecondary;
    ctx.font = `600 11px ${uiFont}`;
    ctx.fillText(cols[c].label, cx, y + 26);
    ctx.fillStyle = c === 3 ? (darkMode ? '#93c5fd' : '#1d4ed8') : textPrimary;
    ctx.font = `700 17px ${numFont}, ${uiFont}`;
    ctx.fillText(cols[c].value, cx, y + 54);
  }
  ctx.textAlign = 'left';

  if (plan.fareParts.some((p) => p.separate)) {
    const breakdown = plan.fareParts.map((p) => `${p.label} ¥${p.yuan}`).join('  +  ');
    ctx.fillStyle = textSecondary;
    ctx.font = `500 11px ${uiFont}`;
    let bd = `计费明细：${breakdown}`;
    while (ctx.measureText(bd).width > INNER_W - 28 && bd.length > 8) {
      bd = `${bd.slice(0, -2)}…`;
    }
    ctx.fillText(bd, PAD + 14, y + 88);
  }
  y += SUMMARY_H + 14;

  // 4. Stage & Leg Timeline Cards
  for (const item of items) {
    if (item.kind === 'stage') {
      roundRect(ctx, PAD, y, INNER_W, 28, 10);
      ctx.fillStyle = darkMode ? 'rgba(59, 130, 246, 0.2)' : '#e0e9ff';
      ctx.fill();
      ctx.fillStyle = darkMode ? '#bfdbfe' : '#1e3a8a';
      ctx.font = `700 12px ${uiFont}`;
      ctx.fillText(item.title, PAD + 12, y + 18);
      ctx.textAlign = 'right';
      ctx.font = `600 11.5px ${numFont}, ${uiFont}`;
      ctx.fillText(item.meta, PAD + INNER_W - 12, y + 18);
      ctx.textAlign = 'left';
      y += 36;
    } else if (item.kind === 'transfer') {
      roundRect(ctx, PAD, y, INNER_W, 46, 14);
      ctx.fillStyle = item.isLong
        ? darkMode
          ? 'rgba(245, 158, 11, 0.16)'
          : '#fef3c7'
        : subCardBg;
      ctx.fill();
      ctx.fillStyle = item.isLong ? (darkMode ? '#fcd34d' : '#92400e') : textPrimary;
      ctx.font = `700 12.5px ${uiFont}`;
      ctx.fillText(`⇄  ${item.title}`, PAD + 14, y + 20);
      ctx.fillStyle = textSecondary;
      ctx.font = `500 11.5px ${numFont}, ${uiFont}`;
      ctx.fillText(item.sub, PAD + 32, y + 37);
      y += 56;
    } else {
      const ch = 72;
      roundRect(ctx, PAD, y, INNER_W, ch, 16);
      ctx.fillStyle = cardBg;
      ctx.fill();
      ctx.strokeStyle = borderCol;
      ctx.lineWidth = 1;
      ctx.stroke();

      // Left line-color accent bar
      ctx.save();
      roundRect(ctx, PAD, y, INNER_W, ch, 16);
      ctx.clip();
      ctx.fillStyle = item.lineColor;
      ctx.fillRect(PAD, y, 5, ch);
      ctx.restore();

      // Top row: line badge + chips + stat
      let lx = PAD + 16;
      ctx.font = `700 12px ${uiFont}`;
      const badgeW = ctx.measureText(item.lineName).width + 16;
      roundRect(ctx, lx, y + 12, badgeW, 22, 11);
      ctx.fillStyle = item.lineColor;
      ctx.fill();
      ctx.fillStyle = item.badgeFg;
      ctx.textAlign = 'center';
      ctx.fillText(item.lineName, lx + badgeW * 0.5, y + 27);
      ctx.textAlign = 'left';
      lx += badgeW + 8;

      ctx.font = `600 11px ${uiFont}`;
      const statW = ctx.measureText(item.stat).width;
      const chipMaxX = PAD + INNER_W - statW - 22;
      for (const chText of item.chips) {
        const cw = ctx.measureText(chText).width + 12;
        if (lx + cw > chipMaxX) break;
        roundRect(ctx, lx, y + 13, cw, 20, 10);
        ctx.fillStyle = subCardBg;
        ctx.fill();
        ctx.fillStyle = textSecondary;
        ctx.fillText(chText, lx + 6, y + 27);
        lx += cw + 5;
      }

      ctx.textAlign = 'right';
      ctx.fillStyle = textSecondary;
      ctx.font = `600 11.5px ${numFont}, ${uiFont}`;
      ctx.fillText(item.stat, PAD + INNER_W - 14, y + 27);
      ctx.textAlign = 'left';

      // Bottom row: endpoints + timetable range
      ctx.fillStyle = textPrimary;
      ctx.font = `700 14px ${uiFont}`;
      ctx.fillText(item.endpoints, PAD + 16, y + 54);

      if (item.timeText) {
        ctx.textAlign = 'right';
        ctx.fillStyle = item.isEnded
          ? darkMode
            ? '#fca5a5'
            : '#b91c1c'
          : darkMode
            ? '#93c5fd'
            : '#1d4ed8';
        ctx.font = `700 12px ${numFont}, ${uiFont}`;
        ctx.fillText(item.timeText, PAD + INNER_W - 14, y + 54);
        ctx.textAlign = 'left';
      }

      y += 82;
    }
  }

  // 5. Footer watermark
  ctx.fillStyle = textSecondary;
  ctx.font = `500 11px ${uiFont}`;
  ctx.textAlign = 'center';
  ctx.fillText('北京轨道交通时间图 Web · 用时仅供参考，请预留充足时间', W * 0.5, H - 18);
  ctx.textAlign = 'left';

  // Trigger download (Blob -> ObjectURL -> <a download>)
  const blob = await new Promise<Blob | null>((resolve) => out.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('Failed to generate PNG');

  const originName = net.stations[plan.originId]?.name ?? '起点';
  const destName = net.stations[plan.destinationId]?.name ?? '终点';
  const fileName =
    plan.stages && plan.stages.length > 1
      ? `北京轨交路线_${originName}-经${plan.stages.length - 1}站-${destName}.png`
      : `北京轨交路线_${originName}-${destName}.png`;

  const url = URL.createObjectURL(blob);
  try {
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }
}
