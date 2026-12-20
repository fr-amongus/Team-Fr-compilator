let registrationPromise: Promise<boolean> | null = null;

export async function registerRuntimeServiceWorker(): Promise<boolean> {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) {
    return false;
  }

  if (window.tfcElectron) {
    return false;
  }

  if (!registrationPromise) {
    registrationPromise = (async () => {
      try {
        const swUrl = new URL('./sw.js', window.location.href).href;
        const registration = await navigator.serviceWorker.register(swUrl, {
          scope: './',
        });

        await registration.update().catch(() => {});

        if (registration.waiting) {
          registration.waiting.postMessage({ type: 'SKIP_WAITING' });
        }

        if (navigator.serviceWorker.controller) {
          return true;
        }

        await Promise.race([
          navigator.serviceWorker.ready,
          new Promise((resolve) => setTimeout(resolve, 2000)),
        ]);

        // Wait briefly for clients.claim()
        for (let i = 0; i < 10; i++) {
          if (navigator.serviceWorker.controller) return true;
          await new Promise((r) => setTimeout(r, 100));
        }

        return Boolean(navigator.serviceWorker.controller || registration.active);
      } catch {
        return false;
      }
    })();
  }

  return registrationPromise;
}

export async function ensureServiceWorkerControlling(): Promise<boolean> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
    return false;
  }
  if (navigator.serviceWorker.controller) return true;
  return registerRuntimeServiceWorker();
}

export function isServiceWorkerControlling(): boolean {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
    return false;
  }
  return Boolean(navigator.serviceWorker.controller);
}
