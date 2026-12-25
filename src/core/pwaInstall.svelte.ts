// PWA install & background update state:
// - Captures `beforeinstallprompt` early before lazy UI loads.
// - Registers Service Worker and listens for background GitHub Pages app/data updates.

import { onAssetUpdateAvailable, type UpdateKind } from './cachedAsset';

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

export type InstallPlatform = 'ios' | 'mac-safari' | 'firefox' | 'chromium' | 'other';

function detectPlatform(): InstallPlatform {
  if (typeof navigator === 'undefined') return 'other';
  const ua = navigator.userAgent;
  const iPadOS = navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;
  if (/iPhone|iPad|iPod/.test(ua) || iPadOS) return 'ios';
  if (/Firefox|FxiOS/.test(ua)) return 'firefox';
  if (/Macintosh/.test(ua) && /Safari/.test(ua) && !/Chrome|Chromium|Edg|OPR/.test(ua)) {
    return 'mac-safari';
  }
  if (/Chrome|Chromium|Edg|OPR|SamsungBrowser/.test(ua)) return 'chromium';
  return 'other';
}

function detectStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  const nav = navigator as Navigator & { standalone?: boolean };
  return (
    nav.standalone === true ||
    ['standalone', 'fullscreen', 'minimal-ui', 'window-controls-overlay'].some(
      (m) => window.matchMedia(`(display-mode: ${m})`).matches,
    )
  );
}

class PwaInstallState {
  canPrompt = $state(false);
  installed = $state(false);
  updateAvailable = $state(false);
  updateKind = $state<UpdateKind | null>(null);
  platform: InstallPlatform = 'other';
  private deferred: BeforeInstallPromptEvent | null = null;
  private swReg: ServiceWorkerRegistration | null = null;

  init(): void {
    if (typeof window === 'undefined') return;
    this.platform = detectPlatform();
    this.installed = detectStandalone();

    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      this.deferred = e as BeforeInstallPromptEvent;
      this.canPrompt = true;
    });
    window.addEventListener('appinstalled', () => {
      this.deferred = null;
      this.canPrompt = false;
      this.installed = true;
    });

    onAssetUpdateAvailable((kind) => {
      this.markUpdateAvailable(kind);
    });

    if (import.meta.env.PROD && 'serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', (e: MessageEvent) => {
        const msg = e.data as { type?: string; kind?: UpdateKind } | null;
        if (msg?.type === 'BIRT_UPDATE_AVAILABLE') {
          this.markUpdateAvailable(msg.kind ?? 'app');
        }
      });

      const registerSw = () => {
        navigator.serviceWorker
          .register('./sw.js')
          .then((reg) => {
            this.swReg = reg;
            // Check GitHub Pages for a newer SW or cached shell right after startup settles
            setTimeout(() => {
              this.checkForUpdates();
            }, 1500);
          })
          .catch(() => undefined);
      };
      if (document.readyState === 'complete') {
        registerSw();
      } else {
        window.addEventListener('load', registerSw, { once: true });
      }
    }
  }

  markUpdateAvailable(kind: UpdateKind): void {
    // Prefer 'app' over 'data' if both changed since a reload refreshes everything
    if (!this.updateAvailable || kind === 'app') {
      this.updateKind = kind;
    }
    this.updateAvailable = true;
  }

  dismissUpdate(): void {
    this.updateAvailable = false;
  }

  applyUpdate(): void {
    if (typeof window !== 'undefined') {
      window.location.reload();
    }
  }

  checkForUpdates(): void {
    if (typeof navigator === 'undefined' || navigator.onLine === false) return;
    this.swReg?.update().catch(() => undefined);
    const active = this.swReg?.active ?? navigator.serviceWorker?.controller;
    active?.postMessage({ type: 'BIRT_CHECK_UPDATES' });
  }

  /** Shows the native install prompt; returns 'manual' when the browser needs manual steps. */
  async install(): Promise<'accepted' | 'dismissed' | 'manual'> {
    const evt = this.deferred;
    if (!evt) return 'manual';
    await evt.prompt();
    const { outcome } = await evt.userChoice;
    this.deferred = null;
    this.canPrompt = false;
    if (outcome === 'accepted') this.installed = true;
    return outcome;
  }
}

export const pwaInstall = new PwaInstallState();
