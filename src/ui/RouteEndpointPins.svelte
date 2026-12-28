<script lang="ts">
  import type { StationInfo } from '../core/types';
  import type { CameraSpring } from '../engine/CameraSpring';

  interface Props {
    originStation: StationInfo | null;
    waypoints?: StationInfo[];
    destStation: StationInfo | null;
    onMountSync?: () => void;
  }

  let { originStation, waypoints = [], destStation, onMountSync }: Props = $props();

  let originEl = $state<HTMLDivElement | null>(null);
  let destEl = $state<HTMLDivElement | null>(null);
  const waypointEls: Array<HTMLDivElement | null> = [];

  // Grow-on-demand zero-GC scratch arrays (0 per-frame allocations for any number of waypoints)
  let pinCap = 32;
  let lastX = new Float64Array(pinCap);
  let lastY = new Float64Array(pinCap);
  let lastVis = new Uint8Array(pinCap);
  let curX = new Float64Array(pinCap);
  let curY = new Float64Array(pinCap);
  let curVis = new Uint8Array(pinCap);
  let curShift = new Float64Array(pinCap);
  let lastShift = new Float64Array(pinCap);
  lastX.fill(-99999);
  lastY.fill(-99999);

  function ensurePinCapacity(needed: number) {
    if (needed <= pinCap) return;
    while (pinCap < needed) pinCap *= 2;
    lastX = new Float64Array(pinCap);
    lastY = new Float64Array(pinCap);
    lastVis = new Uint8Array(pinCap);
    curX = new Float64Array(pinCap);
    curY = new Float64Array(pinCap);
    curVis = new Uint8Array(pinCap);
    curShift = new Float64Array(pinCap);
    lastShift = new Float64Array(pinCap);
    lastX.fill(-99999);
    lastY.fill(-99999);
  }

  function attachWaypointEl(idx: number) {
    return (el: HTMLDivElement) => {
      ensurePinCapacity(idx + 3);
      waypointEls[idx] = el;
      lastX[idx + 1] = -99999;
      lastY[idx + 1] = -99999;
      lastVis[idx + 1] = 0;
      onMountSync?.();
      return () => {
        if (waypointEls[idx] === el) waypointEls[idx] = null;
      };
    };
  }

  /** Called directly inside rAF (0 Svelte reactivity overhead, 0 allocations, 0 DOM writes when stationary) */
  export function sync(cam: CameraSpring): void {
    const pad = 72;
    const vw = cam.viewportW;
    const vh = cam.viewportH;

    const wpCount = waypoints.length;
    const total = wpCount + 2; // slot 0 = origin, 1..wpCount = waypoints, wpCount+1 = dest
    ensurePinCapacity(total);

    for (let i = 0; i < total; i++) {
      const st = i === 0 ? originStation : i === total - 1 ? destStation : waypoints[i - 1];
      const el = i === 0 ? originEl : i === total - 1 ? destEl : waypointEls[i - 1];
      curShift[i] = 0;
      if (st && el) {
        const sx = cam.worldToScreenX(st.x);
        const sy = cam.worldToScreenY(st.y);
        curX[i] = sx;
        curY[i] = sy;
        curVis[i] = sx > -pad && sx < vw + pad && sy > -pad && sy < vh + pad ? 1 : 0;
      } else {
        curVis[i] = 0;
      }
    }

    // Gently nudge apart horizontally if two visible pins sit very close on screen
    for (let i = 0; i < total; i++) {
      if (!curVis[i]) continue;
      for (let j = i + 1; j < total; j++) {
        if (!curVis[j]) continue;
        if (Math.hypot(curX[j] - curX[i], curY[j] - curY[i]) < 64) {
          if (curX[i] <= curX[j]) {
            curShift[i] -= 14;
            curShift[j] += 14;
          } else {
            curShift[i] += 14;
            curShift[j] -= 14;
          }
        }
      }
    }

    for (let i = 0; i < total; i++) {
      const el = i === 0 ? originEl : i === total - 1 ? destEl : waypointEls[i - 1];
      if (!el) continue;
      const vis = curVis[i];
      if (vis !== lastVis[i]) {
        el.style.visibility = vis ? 'visible' : 'hidden';
        lastVis[i] = vis;
      }
      if (
        vis &&
        (Math.abs(curX[i] - lastX[i]) > 0.08 ||
          Math.abs(curY[i] - lastY[i]) > 0.08 ||
          Math.abs(curShift[i] - lastShift[i]) > 0.08)
      ) {
        el.style.transform = `translate3d(${(curX[i] + curShift[i]).toFixed(1)}px,${curY[i].toFixed(1)}px,0)`;
        lastX[i] = curX[i];
        lastY[i] = curY[i];
        lastShift[i] = curShift[i];
      }
    }
  }

  // Reset cached coords & trigger immediate sync whenever pin set changes
  $effect(() => {
    void originStation?.id;
    void destStation?.id;
    for (let i = 0; i < waypoints.length; i++) void waypoints[i]?.id;
    const hasDom = Boolean(originEl || destEl || waypoints.length > 0);
    lastX.fill(-99999);
    lastY.fill(-99999);
    lastVis.fill(0);
    lastShift.fill(0);
    if (hasDom) onMountSync?.();
  });
</script>

{#if originStation || destStation || waypoints.length > 0}
  <div class="route-pins-layer" aria-hidden="true">
    {#if originStation}
      {#key originStation.id}
        <div class="pin-anchor origin" bind:this={originEl}>
          <span class="pin-ring"></span>
          <div class="pin-capsule-wrap">
            <div class="pin-capsule">
              <span class="pin-glyph-dot start"></span>
              <span class="pin-text">起点</span>
            </div>
            <svg class="pin-caret" viewBox="0 0 12 6" width="12" height="6">
              <path d="M1 0 L6 5.4 L11 0 Z" fill="var(--pin-bg)" />
              <path
                d="M0.6 0 L6 5.6 L11.4 0"
                fill="none"
                stroke="var(--pin-rim)"
                stroke-width="1.6"
                stroke-linejoin="round"
              />
            </svg>
          </div>
        </div>
      {/key}
    {/if}

    {#each waypoints as wp, idx (`${idx}-${wp.id}`)}
      <div class="pin-anchor waypoint" {@attach attachWaypointEl(idx)}>
        <span class="pin-ring"></span>
        <div class="pin-capsule-wrap">
          <div class="pin-capsule">
            <span class="pin-wp-num tabular-nums">{idx + 1}</span>
            <span class="pin-text">途经</span>
          </div>
          <svg class="pin-caret" viewBox="0 0 12 6" width="12" height="6">
            <path d="M1 0 L6 5.4 L11 0 Z" fill="var(--pin-bg)" />
            <path
              d="M0.6 0 L6 5.6 L11.4 0"
              fill="none"
              stroke="var(--pin-rim)"
              stroke-width="1.6"
              stroke-linejoin="round"
            />
          </svg>
        </div>
      </div>
    {/each}

    {#if destStation}
      {#key destStation.id}
        <div class="pin-anchor dest" bind:this={destEl}>
          <span class="pin-ring"></span>
          <div class="pin-capsule-wrap">
            <div class="pin-capsule">
              <span class="pin-glyph-dot end"></span>
              <span class="pin-text">终点</span>
            </div>
            <svg class="pin-caret" viewBox="0 0 12 6" width="12" height="6">
              <path d="M1 0 L6 5.4 L11 0 Z" fill="var(--pin-bg)" />
              <path
                d="M0.6 0 L6 5.6 L11.4 0"
                fill="none"
                stroke="var(--pin-rim)"
                stroke-width="1.6"
                stroke-linejoin="round"
              />
            </svg>
          </div>
        </div>
      {/key}
    {/if}
  </div>
{/if}

<style>
  .route-pins-layer {
    position: fixed;
    inset: 0;
    z-index: 18;
    pointer-events: none;
    overflow: hidden;
  }

  .pin-anchor {
    position: absolute;
    top: 0;
    left: 0;
    width: 0;
    height: 0;
    visibility: hidden;
    will-change: transform;
  }

  /* M3 Expressive Flat Tonal Palette (harmonized with BJMINI.ai architectural badges) */
  .pin-anchor.origin {
    --pin-bg: #059669;
    --pin-fg: #ffffff;
    --pin-fg-32: rgba(255, 255, 255, 0.32);
    --pin-fg-20: rgba(255, 255, 255, 0.2);
    --pin-rim: #ffffff;
    --pin-shadow: rgba(5, 150, 105, 0.34);
    --pin-ring: rgba(16, 185, 129, 0.56);
  }

  .pin-anchor.waypoint {
    --pin-bg: #d97706;
    --pin-fg: #ffffff;
    --pin-fg-32: rgba(255, 255, 255, 0.32);
    --pin-fg-20: rgba(255, 255, 255, 0.2);
    --pin-rim: #ffffff;
    --pin-shadow: rgba(217, 119, 6, 0.34);
    --pin-ring: rgba(245, 158, 11, 0.52);
  }

  .pin-anchor.dest {
    --pin-bg: #e11d48;
    --pin-fg: #ffffff;
    --pin-fg-32: rgba(255, 255, 255, 0.32);
    --pin-fg-20: rgba(255, 255, 255, 0.2);
    --pin-rim: #ffffff;
    --pin-shadow: rgba(225, 29, 72, 0.34);
    --pin-ring: rgba(244, 63, 94, 0.56);
  }

  :global(:root[data-theme='dark']) .pin-anchor.origin {
    --pin-bg: #34d399;
    --pin-fg: #022c22;
    --pin-fg-32: rgba(2, 44, 34, 0.32);
    --pin-fg-20: rgba(2, 44, 34, 0.2);
    --pin-rim: #0d1424;
    --pin-shadow: rgba(0, 0, 0, 0.55);
    --pin-ring: rgba(52, 211, 153, 0.65);
  }

  :global(:root[data-theme='dark']) .pin-anchor.waypoint {
    --pin-bg: #fbbf24;
    --pin-fg: #451a03;
    --pin-fg-32: rgba(69, 26, 3, 0.32);
    --pin-fg-20: rgba(69, 26, 3, 0.2);
    --pin-rim: #0d1424;
    --pin-shadow: rgba(0, 0, 0, 0.55);
    --pin-ring: rgba(251, 191, 36, 0.65);
  }

  :global(:root[data-theme='dark']) .pin-anchor.dest {
    --pin-bg: #fb7185;
    --pin-fg: #4c0519;
    --pin-fg-32: rgba(76, 5, 25, 0.32);
    --pin-fg-20: rgba(76, 5, 25, 0.2);
    --pin-rim: #0d1424;
    --pin-shadow: rgba(0, 0, 0, 0.55);
    --pin-ring: rgba(251, 113, 133, 0.65);
  }

  .pin-ring {
    position: absolute;
    left: 0;
    top: 0;
    width: 20px;
    height: 20px;
    margin-left: -10px;
    margin-top: -10px;
    border-radius: 999px;
    border: 2px solid var(--pin-ring);
    animation: m3EndpointPulse 2.4s cubic-bezier(0.2, 0, 0, 1) infinite;
  }

  .pin-capsule-wrap {
    position: absolute;
    left: 0;
    bottom: 13px;
    transform: translateX(-50%);
    transform-origin: 50% 100%;
    display: flex;
    flex-direction: column;
    align-items: center;
    filter:
      drop-shadow(0 5px 12px var(--pin-shadow))
      drop-shadow(0 1.5px 3px rgba(8, 16, 40, 0.16));
    animation: m3CapsuleSpring 420ms cubic-bezier(0.34, 1.56, 0.64, 1) both;
  }

  .pin-capsule {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 25px;
    padding: 0 9px 0 7px;
    border-radius: 999px;
    background: var(--pin-bg);
    color: var(--pin-fg);
    border: 2px solid var(--pin-rim);
    white-space: nowrap;
    box-sizing: border-box;
  }

  .pin-glyph-dot {
    width: 8px;
    height: 8px;
    border-radius: 999px;
    flex-shrink: 0;
    box-sizing: border-box;
  }

  .pin-glyph-dot.start {
    border: 2px solid currentColor;
    background: transparent;
  }

  .pin-glyph-dot.end {
    background: currentColor;
    box-shadow: 0 0 0 2px var(--pin-fg-32);
  }

  .pin-wp-num {
    width: 14px;
    height: 14px;
    border-radius: 999px;
    background: var(--pin-fg-20);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-size: 10px;
    font-weight: 800;
    line-height: 1;
    flex-shrink: 0;
  }

  .pin-text {
    font-family: var(--font-sans);
    font-size: 11.5px;
    font-weight: 800;
    letter-spacing: 0.04em;
    line-height: 1;
  }

  .pin-caret {
    display: block;
    margin-top: -2px;
    overflow: visible;
  }

  @keyframes m3CapsuleSpring {
    0% {
      opacity: 0;
      transform: translateX(-50%) translateY(8px) scale(0.55);
    }
    60% {
      opacity: 1;
      transform: translateX(-50%) translateY(-2px) scale(1.06);
    }
    100% {
      opacity: 1;
      transform: translateX(-50%) translateY(0) scale(1);
    }
  }

  @keyframes m3EndpointPulse {
    0% {
      opacity: 0.85;
      transform: scale(0.75);
    }
    100% {
      opacity: 0;
      transform: scale(2.35);
    }
  }
</style>
