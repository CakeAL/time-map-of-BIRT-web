import type { TransitionConfig } from 'svelte/transition';

/**
 * Material Design 3 Expressive Motion — analytical physics springs & M3 easing tokens.
 *
 * M3 Expressive splits motion into two channels:
 * - Spatial springs (underdamped, dampingRatio ~0.82-0.88): organic tactile settle for position, scale, and shape.
 * - Effects springs / curves (critically damped, zero overshoot): clean opacity, scrim, and color crossfades.
 */

function createSpringEasing(stiffness: number, dampingRatio: number, durationSec: number): (t: number) => number {
  const omega0 = Math.sqrt(stiffness);
  const zeta = dampingRatio;
  if (zeta < 1) {
    const omegaD = omega0 * Math.sqrt(1 - zeta * zeta);
    const raw = (x: number) => {
      const s = x * durationSec;
      return 1 - Math.exp(-zeta * omega0 * s) * (Math.cos(omegaD * s) + (zeta * omega0 / omegaD) * Math.sin(omegaD * s));
    };
    const end = raw(1);
    return (t: number) => {
      if (t <= 0) return 0;
      if (t >= 1) return 1;
      return raw(t) / end;
    };
  }
  const raw = (x: number) => {
    const s = x * durationSec;
    return 1 - Math.exp(-omega0 * s) * (1 + omega0 * s);
  };
  const end = raw(1);
  return (t: number) => {
    if (t <= 0) return 0;
    if (t >= 1) return 1;
    return raw(t) / end;
  };
}

function cubicBezier(x1: number, y1: number, x2: number, y2: number): (t: number) => number {
  const cx = 3 * x1;
  const bx = 3 * (x2 - x1) - cx;
  const ax = 1 - cx - bx;
  const cy = 3 * y1;
  const by = 3 * (y2 - y1) - cy;
  const ay = 1 - cy - by;
  const sampleX = (u: number) => ((ax * u + bx) * u + cx) * u;
  const sampleY = (u: number) => ((ay * u + by) * u + cy) * u;
  const sampleDX = (u: number) => (3 * ax * u + 2 * bx) * u + cx;

  return (t: number) => {
    if (t <= 0) return 0;
    if (t >= 1) return 1;
    let u = t;
    for (let i = 0; i < 6; i++) {
      const dx = sampleX(u) - t;
      if (Math.abs(dx) < 1e-5) break;
      const d = sampleDX(u);
      if (Math.abs(d) < 1e-6) break;
      u -= dx / d;
    }
    return sampleY(Math.max(0, Math.min(1, u)));
  };
}

/** M3 Expressive Default Spatial Spring (gentle organic overshoot, ~1.5%, crisp settle) */
export const m3SpringSpatial = createSpringEasing(380, 0.84, 0.46);

/** M3 Expressive Fast Spatial Spring (snappy sheet/card pop) */
export const m3SpringFastSpatial = createSpringEasing(520, 0.86, 0.34);

/** M3 Expressive Critically-Damped Effects Spring (zero overshoot, smooth opacity/collapse) */
export const m3SpringEffects = createSpringEasing(440, 1.0, 0.32);

/** M3 Emphasized Decelerate: cubic-bezier(0.05, 0.7, 0.1, 1.0) */
export const m3EmphasizedDecel = cubicBezier(0.05, 0.7, 0.1, 1.0);

/** M3 Emphasized Accelerate: cubic-bezier(0.3, 0.0, 0.8, 0.15) — fast crisp exits */
export const m3EmphasizedAccel = cubicBezier(0.3, 0.0, 0.8, 0.15);

/** M3 Standard: cubic-bezier(0.2, 0.0, 0.0, 1.0) */
export const m3Standard = cubicBezier(0.2, 0.0, 0.0, 1.0);

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** Smooth M3 scrim/backdrop fade */
export function m3Backdrop(
  _node: Element,
  { duration = 240 }: { duration?: number } = {},
): TransitionConfig {
  const dur = prefersReducedMotion() ? 0 : duration;
  return {
    duration: dur,
    easing: m3Standard,
    css: (t) => `opacity: ${t};`,
  };
}

/**
 * M3 Expressive Modal (Shared-Axis Z + Spatial Spring):
 * Separates spatial spring (scale & lift) from effects opacity so modals feel alive without flickering.
 */
export function m3Modal(
  _node: Element,
  {
    duration = 380,
    y = 22,
    startScale = 0.91,
    easing = m3SpringSpatial,
    reverse = false,
  }: {
    duration?: number;
    y?: number;
    startScale?: number;
    easing?: (t: number) => number;
    reverse?: boolean;
  } = {},
): TransitionConfig {
  const dur = prefersReducedMotion() ? 0 : duration;
  return {
    duration: dur,
    css: (rawT) => {
      const u = 1 - rawT;
      const st = reverse ? 1 - easing(u) : easing(rawT);
      const op = reverse
        ? Math.max(0, 1 - m3EmphasizedAccel(u) * 1.15)
        : Math.min(1, m3SpringEffects(rawT) * 1.35);
      const s = startScale + (1 - startScale) * st;
      const ty = (1 - st) * y;
      return `opacity: ${op.toFixed(3)}; transform: translate3d(0, ${ty.toFixed(2)}px, 0) scale(${s.toFixed(4)});`;
    },
  };
}

/** M3 Expressive Floating Sheet / Drawer / Card pop */
export function m3Sheet(
  _node: Element,
  {
    duration = 320,
    y = 16,
    startScale = 0.93,
    easing = m3SpringFastSpatial,
    reverse = false,
  }: {
    duration?: number;
    y?: number;
    startScale?: number;
    easing?: (t: number) => number;
    reverse?: boolean;
  } = {},
): TransitionConfig {
  const dur = prefersReducedMotion() ? 0 : duration;
  return {
    duration: dur,
    css: (rawT) => {
      const u = 1 - rawT;
      const st = reverse ? 1 - easing(u) : easing(rawT);
      const op = reverse
        ? Math.max(0, 1 - m3EmphasizedAccel(u) * 1.15)
        : Math.min(1, m3SpringEffects(rawT) * 1.4);
      const s = startScale + (1 - startScale) * st;
      const ty = (1 - st) * y;
      return `opacity: ${op.toFixed(3)}; transform: translate3d(0, ${ty.toFixed(2)}px, 0) scale(${s.toFixed(4)});`;
    },
  };
}

export interface ContainerSourceRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * Pure GPU-Composited Material Design 3 Container Transform ("从哪来到哪去"):
 * - Animates ONLY compositor-thread `transform: translate3d + scale` and `opacity` (zero clip-path/blur repaints).
 * - On enter (`0 → 1`): expands directly out of the clicked card's viewport center with M3 Emphasized Decelerate.
 * - On exit (`1 → 0`): zips smoothly back into the exact card with true M3 Emphasized Accelerate.
 */
export function m3ContainerTransform(
  node: Element,
  {
    sourceRect,
    duration = 380,
    reverse = false,
  }: {
    sourceRect: ContainerSourceRect | null;
    duration?: number;
    reverse?: boolean;
  },
): TransitionConfig {
  const dur = prefersReducedMotion() ? 0 : duration;
  if (!sourceRect) {
    return {
      duration: Math.min(dur, 300),
      css: (rawT) => {
        const sp = reverse ? 1 - m3EmphasizedAccel(1 - rawT) : m3EmphasizedDecel(rawT);
        const op = Math.min(1, rawT * 1.8);
        const s = 0.92 + 0.08 * sp;
        const ty = (1 - sp) * 16;
        return `opacity: ${op.toFixed(3)}; transform: translate3d(0, ${ty.toFixed(2)}px, 0) scale(${s.toFixed(4)});`;
      },
    };
  }

  const target = node.getBoundingClientRect();
  if (target.width <= 0 || target.height <= 0) {
    return { duration: 0, css: () => '' };
  }

  const dx = sourceRect.left + sourceRect.width / 2 - (target.left + target.width / 2);
  const dy = sourceRect.top + sourceRect.height / 2 - (target.top + target.height / 2);
  const startScale = Math.max(0.28, Math.min(0.44, sourceRect.width / target.width));

  return {
    duration: dur,
    css: (rawT) => {
      const sp = reverse ? 1 - m3EmphasizedAccel(1 - rawT) : m3EmphasizedDecel(rawT);
      const u = 1 - sp;
      const tx = (dx * u).toFixed(2);
      const ty = (dy * u).toFixed(2);
      const s = (startScale + (1 - startScale) * sp).toFixed(4);
      const op = reverse
        ? Math.min(1, rawT * 2.4).toFixed(3)
        : Math.min(1, rawT * 3.8).toFixed(3);
      return `transform: translate3d(${tx}px, ${ty}px, 0) scale(${s}); opacity: ${op};`;
    },
  };
}
