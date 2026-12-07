import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';

// Prevent stale Workbox Service Worker caches across in-place Capacitor Android APK updates
if (typeof window !== 'undefined') {
  const isCapacitorNative =
    window.location.protocol === 'capacitor:' ||
    (window.location.hostname === 'localhost' && !window.location.port) ||
    Boolean((window as unknown as { WaveLinkNative?: unknown }).WaveLinkNative);

  if (isCapacitorNative && 'serviceWorker' in navigator) {
    void navigator.serviceWorker.getRegistrations().then((regs) => {
      for (const reg of regs) {
        void reg.unregister();
      }
    }).catch(() => {});
    if ('caches' in window) {
      void caches.keys().then((keys) => {
        for (const k of keys) {
          void caches.delete(k);
        }
      }).catch(() => {});
    }
  }
}

createRoot(document.getElementById('root')!).render(<App />);
