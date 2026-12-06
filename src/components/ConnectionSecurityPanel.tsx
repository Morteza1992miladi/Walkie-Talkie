import { useCallback, useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import {
  Camera,
  Check,
  Copy,
  Lock,
  LogOut,
  Moon,
  QrCode,
  ScanLine,
  Shield,
  Smartphone,
  Sun,
  Trash2,
  User,
  Volume2,
  Wifi,
  X,
} from 'lucide-react';
import type { AudioSettings, AuthUser, NetworkInfo, TransportMode } from '../types/intercom';
import type { TranslationDict } from '../i18n/translations';
import type { MobileCopy } from '../i18n/mobileCopy';
import { QrCodeDisplay } from './QrCodeDisplay';
import { PWAInstallButton } from './PWAInstallButton';
import { getCustomServerUrl, resolveApiUrl, setCustomServerUrl } from '../utils/serverUrl';
import { compressAvatarToDataUrl } from '../utils/imageCompress';

interface ConnectionSecurityPanelProps {
  t: TranslationDict;
  mobileCopy: MobileCopy;
  mode: TransportMode;
  deviceName: string;
  onChangeDeviceName: (name: string) => void;
  avatarDataUrl?: string;
  onChangeAvatar: (avatarUrl: string | undefined) => void;
  audioSettings: AudioSettings;
  onUpdateAudioSettings: (patch: Partial<AudioSettings>) => void;
  authUser: AuthUser | null;
  onAuthSuccess: (token: string, user: AuthUser) => void;
  onSignOut: () => void;
  onQuickJoinChannel: (code: string) => void;
  isDark: boolean;
  onToggleTheme: () => void;
  onLockScreen: () => void;
  offlineRole: 'none' | 'host' | 'guest';
  offlineOfferCode: string;
  offlineAnswerCode: string;
  offlineConnected: boolean;
  offlineGenerating: boolean;
  onStartOfflineHost: () => Promise<string>;
  onJoinOfflineHost: (offerCode: string) => Promise<string>;
  onCompleteOfflineHost: (answerCode: string) => Promise<void>;
  onCloseOfflineDirect: () => void;
}

export function ConnectionSecurityPanel({
  t,
  mobileCopy,
  mode,
  deviceName,
  onChangeDeviceName,
  avatarDataUrl,
  onChangeAvatar,
  audioSettings,
  onUpdateAudioSettings,
  authUser,
  onAuthSuccess,
  onSignOut,
  onQuickJoinChannel,
  isDark,
  onToggleTheme,
  onLockScreen,
  offlineRole,
  offlineOfferCode,
  offlineAnswerCode,
  offlineConnected,
  offlineGenerating,
  onStartOfflineHost,
  onJoinOfflineHost,
  onCompleteOfflineHost,
  onCloseOfflineDirect,
}: ConnectionSecurityPanelProps) {
  const [networkInfo, setNetworkInfo] = useState<NetworkInfo | null>(null);
  const [authTab, setAuthTab] = useState<'login' | 'register'>('login');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [authLoading, setAuthLoading] = useState(false);

  const [pasteInput, setPasteInput] = useState('');
  const [offlineError, setOfflineError] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [scanningQr, setScanningQr] = useState(false);
  const [serverUrlInput, setServerUrlInput] = useState(() => getCustomServerUrl());
  const [serverUrlSaved, setServerUrlSaved] = useState(false);

  const avatarInputRef = useRef<HTMLInputElement | null>(null);
  const scanVideoRef = useRef<HTMLVideoElement | null>(null);
  const scanStreamRef = useRef<MediaStream | null>(null);
  const scanRafRef = useRef<number | null>(null);

  useEffect(() => {
    fetch(resolveApiUrl('/api/network-info'))
      .then((r) => (r.ok ? r.json() : null))
      .then((data: NetworkInfo | null) => {
        if (data) setNetworkInfo(data);
      })
      .catch(() => {});
  }, []);

  const stopQrScanner = useCallback(() => {
    if (scanRafRef.current !== null) {
      cancelAnimationFrame(scanRafRef.current);
      scanRafRef.current = null;
    }
    if (scanStreamRef.current) {
      for (const track of scanStreamRef.current.getTracks()) track.stop();
      scanStreamRef.current = null;
    }
    setScanningQr(false);
  }, []);

  useEffect(() => {
    return () => stopQrScanner();
  }, [stopQrScanner]);

  const applyCodeValue = async (rawCode: string) => {
    setOfflineError(null);
    const cleaned = rawCode.trim();
    if (!cleaned.startsWith('WL1:') && !cleaned.startsWith('WL0:')) {
      setOfflineError(
        t.dir === 'rtl'
          ? 'کد نامعتبر است. ابتدا روی یکی از گوشی‌ها «ساخت کد اتصال (میزبان)» را بزنید و کد یا QR همان بخش را اسکن یا وارد کنید.'
          : 'Invalid pairing code. Tap "Host Offline Link" on one device first and scan/paste that WL1 code.',
      );
      return;
    }
    try {
      if (offlineRole === 'host') {
        await onCompleteOfflineHost(cleaned);
      } else {
        await onJoinOfflineHost(cleaned);
      }
      setPasteInput('');
    } catch {
      setOfflineError(
        t.dir === 'rtl'
          ? 'برقراری ارتباط مستقیم ناموفق بود. مطمئن شوید هر دو گوشی به یک هات‌اسپات متصل هستند و کد میزبان/مهمان را درست وارد کرده‌اید.'
          : 'Direct hotspot pairing failed. Ensure both phones are on the same Wi-Fi hotspot and retry.',
      );
    }
  };

  const startQrScanner = async () => {
    setOfflineError(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: false,
      });
      scanStreamRef.current = stream;
      setScanningQr(true);

      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d', { willReadFrequently: true });

      const scanFrame = () => {
        const video = scanVideoRef.current;
        if (video && video.readyState >= 2 && ctx) {
          canvas.width = video.videoWidth;
          canvas.height = video.videoHeight;
          ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
          const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
          const code = jsQR(imageData.data, imageData.width, imageData.height);
          if (code?.data) {
            setPasteInput(code.data);
            stopQrScanner();
            void applyCodeValue(code.data);
            return;
          }
        }
        scanRafRef.current = requestAnimationFrame(scanFrame);
      };

      requestAnimationFrame(() => {
        if (scanVideoRef.current) {
          scanVideoRef.current.srcObject = stream;
          void scanVideoRef.current.play().catch(() => {});
        }
        scanRafRef.current = requestAnimationFrame(scanFrame);
      });
    } catch {
      setOfflineError(t.media.cameraDenied);
      stopQrScanner();
    }
  };

  const handleAvatarFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const compressed = await compressAvatarToDataUrl(file);
      onChangeAvatar(compressed);
    } catch {
      // ignore invalid image
    } finally {
      e.target.value = '';
    }
  };

  const handleCopy = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      // Clipboard fallback ignored
    }
  };

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    setAuthLoading(true);
    try {
      const endpoint = authTab === 'login' ? '/api/auth/login' : '/api/auth/register';
      const res = await fetch(resolveApiUrl(endpoint), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username,
          password,
          deviceName,
        }),
      });
      const data = (await res.json()) as {
        error?: string;
        token?: string;
        user?: AuthUser;
      };
      if (!res.ok || !data.token || !data.user) {
        const errCode = data.error ?? 'GENERIC';
        setAuthError(t.errors[errCode as keyof typeof t.errors] ?? t.errors.GENERIC);
        return;
      }
      onAuthSuccess(data.token, data.user);
      setPassword('');
    } catch {
      setAuthError(t.errors.GENERIC);
    } finally {
      setAuthLoading(false);
    }
  };

  const handleStartHostClick = async () => {
    setOfflineError(null);
    try {
      await onStartOfflineHost();
    } catch {
      setOfflineError(
        t.dir === 'rtl'
          ? 'ساخت کد اتصال هات‌اسپات با خطا مواجه شد. لطفاً مجوز میکروفون را بررسی کنید و دوباره تلاش کنید.'
          : 'Failed to create hotspot QR code. Check microphone permission and try again.',
      );
    }
  };

  const hasLanAddress = Boolean(networkInfo && networkInfo.addresses.length > 0);
  const localLanUrl = hasLanAddress
    ? `${window.location.protocol}//${networkInfo!.addresses[0].address}:${networkInfo!.port}`
    : '';

  return (
    <div className="flex flex-col gap-4">
      {/* Personal Profile Photo + Device Name + Theme & Pocket Screen Lock */}
      <section className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 flex flex-col gap-4">
        <div className="flex items-center gap-3.5">
          {avatarDataUrl ? (
            <img
              src={avatarDataUrl}
              alt={deviceName}
              className="w-16 h-16 rounded-full object-cover border-2 border-orange-500 shrink-0"
            />
          ) : (
            <div className="w-16 h-16 rounded-full bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 flex items-center justify-center text-slate-500 shrink-0">
              <User className="w-7 h-7" />
            </div>
          )}
          <div className="flex-1 min-w-0 flex flex-col gap-1.5">
            <span className="text-xs font-bold text-slate-700 dark:text-slate-300">
              {mobileCopy.avatarTitle}
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => avatarInputRef.current?.click()}
                className="min-h-[38px] px-3 py-1.5 rounded-xl bg-orange-600 hover:bg-orange-700 text-white text-xs font-bold flex items-center gap-1.5 whitespace-nowrap"
              >
                <Camera className="w-3.5 h-3.5" />
                <span>{mobileCopy.avatarUploadBtn}</span>
              </button>
              {avatarDataUrl ? (
                <button
                  type="button"
                  onClick={() => onChangeAvatar(undefined)}
                  className="min-h-[38px] px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 text-xs font-semibold flex items-center gap-1"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>{mobileCopy.avatarRemoveBtn}</span>
                </button>
              ) : null}
            </div>
            <input
              ref={avatarInputRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={handleAvatarFile}
            />
          </div>
        </div>

        <div className="flex flex-col gap-1.5">
          <label className="text-xs font-bold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
            <Smartphone className="w-4 h-4 text-orange-600" />
            <span>{t.connection.deviceName}</span>
          </label>
          <input
            type="text"
            value={deviceName}
            maxLength={40}
            onChange={(e) => onChangeDeviceName(e.target.value)}
            placeholder={t.connection.devicePlaceholder}
            className="min-h-[44px] px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm font-semibold text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-orange-600"
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <button
            type="button"
            onClick={onToggleTheme}
            className="min-h-[44px] px-4 py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-900 dark:text-slate-100 font-semibold text-xs flex items-center justify-center gap-2 transition-colors whitespace-nowrap"
          >
            {isDark ? <Sun className="w-4 h-4 text-amber-400" /> : <Moon className="w-4 h-4 text-slate-700" />}
            <span>{isDark ? t.security.themeLight : t.security.themeDark}</span>
          </button>
          <button
            type="button"
            onClick={onLockScreen}
            className="min-h-[44px] px-4 py-2.5 rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 font-semibold text-xs flex items-center justify-center gap-2 transition-colors whitespace-nowrap"
          >
            <Lock className="w-4 h-4" />
            <span>{t.security.screenLock}</span>
          </button>
        </div>
      </section>

      {/* Mobile App Install (PWA) & APK Server Endpoint */}
      <section className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 flex flex-col gap-3">
        <div>
          <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">
            {mobileCopy.mobileSectionTitle}
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            {mobileCopy.mobileSectionDesc}
          </p>
        </div>

        <PWAInstallButton
          variant="card"
          label={mobileCopy.installBtn}
          iosLabel={mobileCopy.iosInstallBtn}
          iosTitle={mobileCopy.iosTitle}
          iosSteps={mobileCopy.iosSteps}
          closeLabel={mobileCopy.closeLabel}
        />

        <div className="flex flex-col gap-1.5 pt-1">
          <label className="text-xs font-semibold text-slate-600 dark:text-slate-400">
            {mobileCopy.serverUrlLabel}
          </label>
          <div className="flex items-center gap-2">
            <input
              type="url"
              dir="ltr"
              value={serverUrlInput}
              onChange={(e) => setServerUrlInput(e.target.value)}
              placeholder={mobileCopy.serverUrlPlaceholder}
              className="flex-1 min-h-[44px] px-3.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-mono text-xs text-slate-900 dark:text-slate-100"
            />
            <button
              type="button"
              onClick={() => {
                setCustomServerUrl(serverUrlInput);
                setServerUrlSaved(true);
                setTimeout(() => setServerUrlSaved(false), 1800);
              }}
              className="min-h-[44px] px-4 rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-bold whitespace-nowrap shrink-0"
            >
              {serverUrlSaved ? mobileCopy.serverUrlSaved : mobileCopy.serverUrlSave}
            </button>
          </div>
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            {mobileCopy.serverUrlHint}
          </p>
        </div>
      </section>

      {/* Wi-Fi Hotspot Direct / Local LAN & Zero-Internet QR Pairing */}
      <section className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Wifi className="w-5 h-5 text-orange-600" />
            <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">
              {t.connection.offlineHotspotTitle}
            </h2>
          </div>
          {offlineConnected ? (
            <span className="text-xs font-mono font-bold text-emerald-600 dark:text-emerald-400">
              P2P OK
            </span>
          ) : null}
        </div>

        {mode === 'hotspot' && hasLanAddress ? (
          <div className="rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 p-3 flex flex-col sm:flex-row items-center gap-3">
            <QrCodeDisplay value={localLanUrl} size={110} />
            <div className="flex-1 min-w-0 flex flex-col gap-1.5">
              <div className="text-xs font-bold text-slate-800 dark:text-slate-200">
                {t.connection.localLinkTitle}
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                {t.connection.localLinkDesc}
              </p>
              <div className="flex items-center gap-2">
                <code className="text-xs font-mono bg-white dark:bg-slate-900 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 truncate flex-1">
                  {localLanUrl}
                </code>
                <button
                  type="button"
                  onClick={() => void handleCopy('lan', localLanUrl)}
                  className="min-h-[36px] px-2.5 rounded-lg bg-slate-200 dark:bg-slate-700 text-xs font-semibold flex items-center gap-1 shrink-0"
                >
                  {copiedKey === 'lan' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                </button>
              </div>
            </div>
          </div>
        ) : null}

        <p className="text-xs text-slate-500 dark:text-slate-400">
          {t.connection.offlineHotspotDesc}
        </p>

        <div className="grid grid-cols-2 gap-2.5">
          <button
            type="button"
            disabled={offlineGenerating}
            onClick={() => void handleStartHostClick()}
            className="min-h-[44px] px-3 py-2 rounded-xl bg-orange-600 hover:bg-orange-700 disabled:opacity-60 text-white text-xs font-bold flex items-center justify-center gap-1.5 whitespace-nowrap"
          >
            <QrCode className="w-4 h-4" />
            <span>{t.connection.createOfflineHost}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              onCloseOfflineDirect();
              setOfflineError(null);
              void startQrScanner();
            }}
            className="min-h-[44px] px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-900 dark:text-slate-100 text-xs font-bold flex items-center justify-center gap-1.5 whitespace-nowrap"
          >
            <ScanLine className="w-4 h-4" />
            <span>{t.connection.joinOfflinePeer}</span>
          </button>
        </div>

        {offlineGenerating ? (
          <div className="rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 p-4 text-center text-xs font-semibold text-slate-600 dark:text-slate-300">
            {mobileCopy.generatingQr}
          </div>
        ) : null}

        {offlineRole === 'host' && offlineOfferCode ? (
          <div className="flex flex-col items-center gap-3 pt-2 border-t border-slate-100 dark:border-slate-800">
            <p className="text-xs text-slate-600 dark:text-slate-300 self-start">{t.connection.step1Host}</p>
            <QrCodeDisplay value={offlineOfferCode} size={220} />
            <div className="w-full flex items-center gap-2">
              <code className="flex-1 text-[11px] font-mono bg-slate-50 dark:bg-slate-800 px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 truncate">
                {offlineOfferCode}
              </code>
              <button
                type="button"
                onClick={() => void handleCopy('offer', offlineOfferCode)}
                className="min-h-[38px] px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs font-semibold flex items-center gap-1.5 shrink-0"
              >
                {copiedKey === 'offer' ? <Check className="w-4 h-4 text-emerald-600" /> : <Copy className="w-4 h-4" />}
                <span>{copiedKey === 'offer' ? t.connection.copied : t.connection.copyCodeBtn}</span>
              </button>
            </div>
          </div>
        ) : null}

        {offlineRole === 'guest' && offlineAnswerCode ? (
          <div className="flex flex-col items-center gap-3 pt-2 border-t border-slate-100 dark:border-slate-800">
            <p className="text-xs text-slate-600 dark:text-slate-300 self-start">{t.connection.step2Answer}</p>
            <QrCodeDisplay value={offlineAnswerCode} size={220} />
            <div className="w-full flex items-center gap-2">
              <code className="flex-1 text-[11px] font-mono bg-slate-50 dark:bg-slate-800 px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 truncate">
                {offlineAnswerCode}
              </code>
              <button
                type="button"
                onClick={() => void handleCopy('answer', offlineAnswerCode)}
                className="min-h-[38px] px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs font-semibold flex items-center gap-1.5 shrink-0"
              >
                {copiedKey === 'answer' ? <Check className="w-4 h-4 text-emerald-600" /> : <Copy className="w-4 h-4" />}
                <span>{copiedKey === 'answer' ? t.connection.copied : t.connection.copyCodeBtn}</span>
              </button>
            </div>
          </div>
        ) : null}

        {scanningQr ? (
          <div className="relative rounded-xl overflow-hidden bg-black border border-slate-700">
            <video ref={scanVideoRef} autoPlay playsInline muted className="w-full max-h-[240px] object-cover" />
            <button
              type="button"
              onClick={stopQrScanner}
              className="absolute top-2 right-2 min-h-[36px] min-w-[36px] rounded-lg bg-black/70 text-white flex items-center justify-center"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        ) : null}

        {!offlineConnected ? (
          <div className="flex flex-col gap-2 pt-1">
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={pasteInput}
                onChange={(e) => setPasteInput(e.target.value)}
                placeholder={t.connection.pasteCodePlaceholder}
                className="flex-1 min-h-[44px] px-3 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-mono text-xs text-slate-900 dark:text-slate-100"
              />
              <button
                type="button"
                onClick={() => void startQrScanner()}
                className="min-h-[44px] px-3 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200 text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <ScanLine className="w-4 h-4" />
                <span className="hidden sm:inline">{t.connection.scanQrBtn}</span>
              </button>
            </div>
            <button
              type="button"
              disabled={!pasteInput.trim()}
              onClick={() => void applyCodeValue(pasteInput)}
              className="min-h-[44px] px-4 py-2 rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 disabled:opacity-40 text-xs font-bold"
            >
              {t.connection.applyCodeBtn}
            </button>
          </div>
        ) : (
          <div className="rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 px-3.5 py-3 flex items-center justify-between gap-2 text-xs font-bold text-emerald-700 dark:text-emerald-300">
            <span>
              {t.dir === 'rtl'
                ? 'اتصال مستقیم وای‌فای هات‌اسپات برقرار شد! به تب «بی‌سیم» بروید و صحبت کنید.'
                : 'Direct Wi-Fi Hotspot P2P connected! Switch to the Radio tab to talk.'}
            </span>
            <button
              type="button"
              onClick={onCloseOfflineDirect}
              className="min-h-[34px] px-2.5 rounded-lg bg-emerald-600 text-white text-xs shrink-0"
            >
              {t.connection.disconnectBtn}
            </button>
          </div>
        )}

        {offlineError ? (
          <p className="text-xs text-red-600 dark:text-red-400">{offlineError}</p>
        ) : null}
      </section>

      {/* Industrial Audio & Wind Noise Settings (with 300% Boost) */}
      <section className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 flex flex-col gap-3">
        <div className="flex items-center gap-2">
          <Volume2 className="w-5 h-5 text-orange-600" />
          <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">
            {t.security.audioTitle}
          </h2>
        </div>

        {(
          [
            ['noiseSuppression', t.security.noiseSuppression],
            ['echoCancellation', t.security.echoCancellation],
            ['autoGainControl', t.security.autoGain],
            ['rogerBeep', t.security.rogerBeep],
          ] as Array<[keyof AudioSettings, string]>
        ).map(([key, label]) => (
          <label
            key={key}
            className="min-h-[44px] flex items-center justify-between gap-3 py-1 cursor-pointer"
          >
            <span className="text-sm text-slate-700 dark:text-slate-300">{label}</span>
            <input
              type="checkbox"
              checked={Boolean(audioSettings[key])}
              onChange={(e) => onUpdateAudioSettings({ [key]: e.target.checked })}
              className="w-5 h-5 accent-orange-600 rounded cursor-pointer"
            />
          </label>
        ))}

        <div className="flex flex-col gap-1.5 pt-1">
          <div className="flex items-center justify-between text-xs text-slate-600 dark:text-slate-400">
            <span>{t.security.speakerBoost}</span>
            <span className="font-mono font-bold text-orange-600">
              {Math.round(audioSettings.speakerGain * 100)}%
            </span>
          </div>
          <input
            type="range"
            min={0.5}
            max={3.0}
            step={0.1}
            value={audioSettings.speakerGain}
            onChange={(e) => onUpdateAudioSettings({ speakerGain: Number(e.target.value) })}
            className="w-full accent-orange-600"
          />
        </div>
      </section>

      {/* Operator Account (Register / Login / Saved Channels) */}
      <section className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 flex flex-col gap-3">
        <div className="flex items-center gap-2">
          <Shield className="w-5 h-5 text-orange-600" />
          <div>
            <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">
              {t.security.accountTitle}
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">{t.security.accountDesc}</p>
          </div>
        </div>

        {authUser ? (
          <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between gap-2 p-3 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700">
              <div className="flex items-center gap-2.5 min-w-0">
                <User className="w-5 h-5 text-emerald-600 shrink-0" />
                <div className="min-w-0">
                  <div className="text-xs text-slate-500 dark:text-slate-400">{t.security.signedInAs}</div>
                  <div className="font-mono font-bold text-sm text-slate-900 dark:text-slate-100 truncate">
                    {authUser.username}
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={onSignOut}
                className="min-h-[40px] px-3 py-1.5 rounded-xl bg-slate-200 dark:bg-slate-700 text-xs font-semibold flex items-center gap-1.5"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>{t.security.signOutBtn}</span>
              </button>
            </div>

            {authUser.savedChannels.length > 0 ? (
              <div className="flex flex-col gap-2">
                <span className="text-xs font-semibold text-slate-600 dark:text-slate-400">
                  {t.security.savedChannels}
                </span>
                <div className="flex flex-wrap gap-2">
                  {authUser.savedChannels.map((ch) => (
                    <button
                      key={ch}
                      type="button"
                      onClick={() => onQuickJoinChannel(ch)}
                      className="min-h-[36px] px-3 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-orange-600 hover:text-white font-mono text-xs font-bold transition-colors"
                    >
                      {ch}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
        ) : (
          <form onSubmit={handleAuthSubmit} className="flex flex-col gap-3">
            <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-xl">
              <button
                type="button"
                onClick={() => setAuthTab('login')}
                className={`min-h-[38px] rounded-lg text-xs font-bold transition-colors ${
                  authTab === 'login'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                {t.security.loginTab}
              </button>
              <button
                type="button"
                onClick={() => setAuthTab('register')}
                className={`min-h-[38px] rounded-lg text-xs font-bold transition-colors ${
                  authTab === 'register'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                {t.security.registerTab}
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <input
                type="text"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder={t.security.username}
                required
                minLength={3}
                className="min-h-[44px] px-3.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm text-slate-900 dark:text-slate-100"
              />
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={t.security.password}
                required
                minLength={4}
                className="min-h-[44px] px-3.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm text-slate-900 dark:text-slate-100"
              />
            </div>

            {authError ? (
              <p className="text-xs text-red-600 dark:text-red-400">{authError}</p>
            ) : null}

            <button
              type="submit"
              disabled={authLoading}
              className="min-h-[44px] px-4 py-2 rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 font-bold text-xs"
            >
              {authTab === 'login' ? t.security.signInBtn : t.security.signUpBtn}
            </button>
          </form>
        )}
      </section>
    </div>
  );
}
