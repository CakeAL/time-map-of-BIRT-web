// PWA install state: captures `beforeinstallprompt` as early as possible (before lazy UI loads),
// detects standalone mode and the platform so the UI can show a native prompt or manual steps.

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
  platform: InstallPlatform = 'other';
  private deferred: BeforeInstallPromptEvent | null = null;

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

    if (import.meta.env.PROD && 'serviceWorker' in navigator) {
      const registerSw = () => {
        navigator.serviceWorker.register('./sw.js').catch(() => undefined);
      };
      if (document.readyState === 'complete') {
        registerSw();
      } else {
        window.addEventListener('load', registerSw, { once: true });
      }
    }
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
