/**
 * M3 Expressive / Standard Spring Camera Controller
 * Zero per-frame object allocations; supports momentum pan, cursor-anchored zoom,
 * pinch-to-zoom, and safe-area-aware Fly-to focusing.
 */
export interface ViewportPadding {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export class CameraSpring {
  // Current camera state in world coordinates
  x = 1134;
  y = 1060;
  zoom = 0.55;

  // Target state for M3 spring interpolation
  targetX = 1134;
  targetY = 1060;
  targetZoom = 0.55;

  // Spring velocities
  private vx = 0;
  private vy = 0;
  private vz = 0;

  // Inertial pan velocity (pixels/sec)
  private panVx = 0;
  private panVy = 0;

  readonly minZoom = 0.28;
  readonly maxZoom = 6.5;

  readonly worldW: number;
  readonly worldH: number;
  viewportW = 1280;
  viewportH = 800;

  private flyActive = false;

  constructor(worldW: number, worldH: number) {
    this.worldW = worldW;
    this.worldH = worldH;
  }

  resize(vw: number, vh: number): void {
    this.viewportW = Math.max(1, vw);
    this.viewportH = Math.max(1, vh);
  }

  fitWorld(padding: ViewportPadding, instant = false): void {
    const availW = Math.max(120, this.viewportW - padding.left - padding.right);
    const availH = Math.max(120, this.viewportH - padding.top - padding.bottom);
    const z = Math.min(availW / this.worldW, availH / this.worldH) * 0.96;
    const clampedZ = Math.max(this.minZoom, Math.min(this.maxZoom, z));
    const offsetScreenX = (padding.left - padding.right) * 0.5;
    const offsetScreenY = (padding.top - padding.bottom) * 0.5;
    const tx = this.worldW * 0.5 - offsetScreenX / clampedZ;
    const ty = this.worldH * 0.5 - offsetScreenY / clampedZ;
    if (instant) {
      this.x = this.targetX = tx;
      this.y = this.targetY = ty;
      this.zoom = this.targetZoom = clampedZ;
      this.vx = this.vy = this.vz = 0;
      this.flyActive = false;
    } else {
      this.flyTo(this.worldW * 0.5, this.worldH * 0.5, clampedZ, padding);
    }
  }

  /**
   * Critically-damped smooth camera follow for tracking moving trains (zero spring overshoot/wobble at 1x–120x!).
   */
  follow(worldX: number, worldY: number, padding: ViewportPadding, dt: number): boolean {
    const clampedDt = Math.min(0.05, Math.max(0.001, dt));
    const offsetScreenX = (padding.left - padding.right) * 0.5;
    const offsetScreenY = (padding.top - padding.bottom) * 0.5;
    const tx = worldX - offsetScreenX / this.zoom;
    const ty = worldY - offsetScreenY / this.zoom;
    const alpha = 1 - Math.exp(-16 * clampedDt);
    const dx = tx - this.x;
    const dy = ty - this.y;
    this.x += dx * alpha;
    this.y += dy * alpha;
    this.clampPosition();
    this.targetX = this.x;
    this.targetY = this.y;
    this.vx = 0;
    this.vy = 0;
    this.panVx = 0;
    this.panVy = 0;
    this.flyActive = false;
    return Math.abs(dx) > 0.05 || Math.abs(dy) > 0.05;
  }

  flyTo(worldX: number, worldY: number, zoom: number, padding: ViewportPadding): void {
    const z = Math.max(this.minZoom, Math.min(this.maxZoom, zoom));
    const offsetScreenX = (padding.left - padding.right) * 0.5;
    const offsetScreenY = (padding.top - padding.bottom) * 0.5;
    this.targetX = worldX - offsetScreenX / z;
    this.targetY = worldY - offsetScreenY / z;
    this.targetZoom = z;
    this.panVx = 0;
    this.panVy = 0;
    this.flyActive = true;
  }

  fitBounds(
    minX: number,
    minY: number,
    maxX: number,
    maxY: number,
    padding: ViewportPadding,
  ): void {
    const bw = Math.max(140, maxX - minX + 120);
    const bh = Math.max(140, maxY - minY + 120);
    const availW = Math.max(120, this.viewportW - padding.left - padding.right);
    const availH = Math.max(120, this.viewportH - padding.top - padding.bottom);
    const z = Math.min(availW / bw, availH / bh) * 0.88;
    this.flyTo((minX + maxX) * 0.5, (minY + maxY) * 0.5, Math.min(2.6, Math.max(0.55, z)), padding);
  }

  panByScreen(dx: number, dy: number): void {
    this.flyActive = false;
    const wx = dx / this.zoom;
    const wy = dy / this.zoom;
    this.x -= wx;
    this.y -= wy;
    this.clampPosition();
    this.targetX = this.x;
    this.targetY = this.y;
    this.vx = 0;
    this.vy = 0;
  }

  setPanMomentum(vxScreen: number, vyScreen: number): void {
    this.panVx = vxScreen;
    this.panVy = vyScreen;
  }

  zoomAtScreen(screenX: number, screenY: number, factor: number): void {
    this.flyActive = false;
    const beforeX = this.screenToWorldX(screenX);
    const beforeY = this.screenToWorldY(screenY);
    const nextZoom = Math.max(this.minZoom, Math.min(this.maxZoom, this.zoom * factor));
    this.zoom = nextZoom;
    this.targetZoom = nextZoom;
    this.vz = 0;
    const afterX = this.screenToWorldX(screenX);
    const afterY = this.screenToWorldY(screenY);
    this.x += beforeX - afterX;
    this.y += beforeY - afterY;
    this.clampPosition();
    this.targetX = this.x;
    this.targetY = this.y;
  }

  screenToWorldX(sx: number): number {
    return this.x + (sx - this.viewportW * 0.5) / this.zoom;
  }

  screenToWorldY(sy: number): number {
    return this.y + (sy - this.viewportH * 0.5) / this.zoom;
  }

  worldToScreenX(wx: number): number {
    return (wx - this.x) * this.zoom + this.viewportW * 0.5;
  }

  worldToScreenY(wy: number): number {
    return (wy - this.y) * this.zoom + this.viewportH * 0.5;
  }

  private clampPosition(): void {
    const margin = 280;
    if (this.x < -margin) this.x = -margin;
    else if (this.x > this.worldW + margin) this.x = this.worldW + margin;
    if (this.y < -margin) this.y = -margin;
    else if (this.y > this.worldH + margin) this.y = this.worldH + margin;
  }

  /** Step M3 damped spring + inertial pan (dt in seconds). Returns true if camera moved. */
  step(dt: number): boolean {
    const clampedDt = Math.min(0.05, Math.max(0.001, dt));
    let moved = false;

    if (this.flyActive) {
      // M3 Standard Spatial Spring (critically slightly under-damped feel)
      const stiffness = 170;
      const damping = 24;

      const ax = (this.targetX - this.x) * stiffness - this.vx * damping;
      const ay = (this.targetY - this.y) * stiffness - this.vy * damping;
      const az = (this.targetZoom - this.zoom) * stiffness - this.vz * damping;

      this.vx += ax * clampedDt;
      this.vy += ay * clampedDt;
      this.vz += az * clampedDt;

      this.x += this.vx * clampedDt;
      this.y += this.vy * clampedDt;
      this.zoom = Math.max(this.minZoom, Math.min(this.maxZoom, this.zoom + this.vz * clampedDt));
      moved = true;

      if (
        Math.abs(this.targetX - this.x) < 0.15 &&
        Math.abs(this.targetY - this.y) < 0.15 &&
        Math.abs(this.targetZoom - this.zoom) < 0.001 &&
        Math.abs(this.vx) < 0.5 &&
        Math.abs(this.vy) < 0.5
      ) {
        this.x = this.targetX;
        this.y = this.targetY;
        this.zoom = this.targetZoom;
        this.vx = this.vy = this.vz = 0;
        this.flyActive = false;
      }
    } else if (Math.abs(this.panVx) > 2 || Math.abs(this.panVy) > 2) {
      const decay = Math.exp(-7.5 * clampedDt);
      this.x -= (this.panVx * clampedDt) / this.zoom;
      this.y -= (this.panVy * clampedDt) / this.zoom;
      this.clampPosition();
      this.targetX = this.x;
      this.targetY = this.y;
      this.panVx *= decay;
      this.panVy *= decay;
      moved = true;
    } else {
      this.panVx = 0;
      this.panVy = 0;
    }

    return moved;
  }
}
