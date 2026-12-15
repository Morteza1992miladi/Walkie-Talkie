import { useCallback, useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import {
  BellRing,
  Check,
  Copy,
  Eye,
  EyeOff,
  Globe,
  Lock,
  QrCode,
  Radar,
  RefreshCw,
  ScanLine,
  Settings,
  Trash2,
  User,
  UserCheck,
  Wifi,
  X,
} from 'lucide-react';
import type { RadarPeer, TransportMode, TrustedContact } from '../types/intercom';
import type { TranslationDict } from '../i18n/translations';
import type { MobileCopy } from '../i18n/mobileCopy';
import { QrCodeDisplay } from './QrCodeDisplay';
import { normalizeAsciiDigits, normalizeChannelCodeInput, normalizePasscodeInput } from '../utils/normalizeInput';

interface RadarPanelProps {
  t: TranslationDict;
  mobileCopy: MobileCopy;
  mode: TransportMode;
  radarPeers: RadarPeer[];
  trustedContacts: TrustedContact[];
  channelCode: string;
  passcode: string;
  connectError?: string | null;
  onConnect: (code: string, pass: string, targetMode: TransportMode) => Promise<boolean>;
  onConnectTrusted: (contact: TrustedContact) => Promise<boolean>;
  onRemoveTrusted: (id: string) => void;
  onSendCallRequest: (target: {
    radarId?: string;
    deviceName: string;
    channelCode?: string;
    passcode?: string;
    mode?: TransportMode;
  }) => Promise<void>;
  onOpenWifiSettings: () => void;
  onRescanRadar?: () => void;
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

export function RadarPanel({
  t,
  mobileCopy,
  mode,
  radarPeers,
  trustedContacts,
  channelCode,
  passcode,
  connectError,
  onConnect,
  onConnectTrusted,
  onRemoveTrusted,
  onSendCallRequest,
  onOpenWifiSettings,
  onRescanRadar,
  offlineRole,
  offlineOfferCode,
  offlineAnswerCode,
  offlineConnected,
  offlineGenerating,
  onStartOfflineHost,
  onJoinOfflineHost,
  onCompleteOfflineHost,
  onCloseOfflineDirect,
}: RadarPanelProps) {
  const [selectedPeer, setSelectedPeer] = useState<RadarPeer | null>(null);
  const [selectedChannel, setSelectedChannel] = useState(channelCode || 'TOWER-01');
  const [pairPasscode, setPairPasscode] = useState('');
  const [showPairPass, setShowPairPass] = useState(false);
  const [localPairError, setLocalPairError] = useState<string | null>(null);
  const [ringSentId, setRingSentId] = useState<string | null>(null);
  const [showQrFallback, setShowQrFallback] = useState(false);

  const [pasteInput, setPasteInput] = useState('');
  const [offlineError, setOfflineError] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [scanningQr, setScanningQr] = useState(false);
  const [rescanningRadar, setRescanningRadar] = useState(false);

  const scanVideoRef = useRef<HTMLVideoElement | null>(null);
  const scanStreamRef = useRef<MediaStream | null>(null);
  const scanRafRef = useRef<number | null>(null);
  const selectionCardRef = useRef<HTMLFormElement | null>(null);
  const pairInputRef = useRef<HTMLInputElement | null>(null);

  const triggerRadarScan = useCallback(() => {
    setRescanningRadar(true);
    onRescanRadar?.();
    window.setTimeout(() => setRescanningRadar(false), 1400);
  }, [onRescanRadar]);

  useEffect(() => {
    triggerRadarScan();
  }, [triggerRadarScan]);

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

  const handleCopy = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      // ignore
    }
  };

  const applyCodeValue = async (rawCode: string) => {
    setOfflineError(null);
    const cleaned = rawCode.trim();
    if (!cleaned.startsWith('WL1:') && !cleaned.startsWith('WL0:')) {
      setOfflineError(
        t.dir === 'rtl'
          ? 'کد نامعتبر است. کد یا QR صادر شده از دستگاه مقابل را وارد کنید.'
          : 'Invalid code. Paste or scan the WL1 code from partner device.',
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
          ? 'برقراری ارتباط مستقیم ناموفق بود. هر دو گوشی را روی یک هات‌اسپات قرار دهید و دوباره تلاش کنید.'
          : 'Direct pairing failed. Ensure both devices share the same hotspot and try again.',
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

  const handleStartHostClick = async () => {
    setOfflineError(null);
    try {
      await onStartOfflineHost();
    } catch {
      setOfflineError(
        t.dir === 'rtl'
          ? 'خطا در آماده‌سازی کد. مجوز میکروفون را بررسی کنید و دوباره بزنید.'
          : 'Failed to prepare code. Check mic permission and retry.',
      );
    }
  };

  const handleSendRing = async (
    targetId: string | undefined,
    name: string,
    targetChannel?: string,
    targetPass?: string,
    targetMode?: TransportMode,
  ) => {
    await onSendCallRequest({
      radarId: targetId,
      deviceName: name,
      channelCode: targetChannel || channelCode,
      passcode: targetPass || passcode,
      mode: targetMode || mode,
    });
    const k = targetId || name;
    setRingSentId(k);
    setTimeout(() => setRingSentId(null), 2200);
  };

  const findTrustedForRadar = (peer: RadarPeer): TrustedContact | undefined => {
    const genericDefaults = new Set(['دکل ۱ - تکنسین', 'tower 1 - tech', '']);
    return trustedContacts.find((c) => {
      if (c.radarId && peer.radarId) {
        return c.radarId === peer.radarId;
      }
      const normA = c.deviceName.trim().toLowerCase();
      const normB = peer.deviceName.trim().toLowerCase();
      return !genericDefaults.has(normA) && normA === normB;
    });
  };

  const handleRadarPeerTap = (peer: RadarPeer) => {
    const trusted = findTrustedForRadar(peer);
    setSelectedPeer(peer);
    setSelectedChannel((peer.channelHint || trusted?.channelCode || channelCode || 'TOWER-01').toUpperCase());
    setLocalPairError(null);
    setPairPasscode('');
    requestAnimationFrame(() => {
      selectionCardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      if (!trusted) {
        pairInputRef.current?.focus();
      }
    });
  };

  const handlePairNewPeerSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedPeer) return;
    setLocalPairError(null);
    const ch = normalizeChannelCodeInput(selectedChannel || selectedPeer.channelHint || channelCode || 'TOWER-01');
    const cleanPass = normalizePasscodeInput(pairPasscode);
    if (cleanPass.length < 4) {
      setLocalPairError(t.errors.INVALID_PASSCODE);
      return;
    }
    const targetMode = selectedPeer.source === 'lan-udp' ? 'hotspot' : selectedPeer.mode || mode;
    const peerToRing = selectedPeer;
    const ok = await onConnect(ch, cleanPass, targetMode);
    if (ok) {
      await handleSendRing(peerToRing.radarId, peerToRing.deviceName, ch, undefined, targetMode);
      setSelectedPeer(null);
    }
  };

  const selectedTrusted = selectedPeer ? findTrustedForRadar(selectedPeer) : undefined;
  const activeErrorMsg =
    localPairError ||
    (connectError ? t.errors[connectError as keyof typeof t.errors] ?? t.errors.GENERIC : null);

  return (
    <section className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 flex flex-col gap-3.5">
      {/* Header + 1-Tap Wi-Fi System Opener */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <Radar className="w-5 h-5 text-orange-600 shrink-0" />
          <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100 truncate">
            {mobileCopy.radarTitle}
          </h2>
          {radarPeers.length > 0 ? (
            <span className="font-mono text-xs font-bold text-emerald-600 dark:text-emerald-400 tabular-nums shrink-0">
              ({radarPeers.length})
            </span>
          ) : null}
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={triggerRadarScan}
            className="min-h-[36px] px-2.5 py-1 rounded-xl bg-orange-50 dark:bg-orange-950/40 hover:bg-orange-100 dark:hover:bg-orange-900/50 text-orange-700 dark:text-orange-300 text-xs font-bold flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${rescanningRadar ? 'animate-spin' : ''}`} />
            <span>{t.dir === 'rtl' ? (rescanningRadar ? 'در حال جستجو...' : 'اسکن مجدد') : (rescanningRadar ? 'Scanning...' : 'Rescan')}</span>
          </button>
          {mode === 'hotspot' ? (
            <button
              type="button"
              onClick={onOpenWifiSettings}
              className="min-h-[36px] px-2.5 py-1 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 text-xs font-bold flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Settings className="w-3.5 h-3.5 text-orange-600" />
              <span>{mobileCopy.radarOpenWifiBtn}</span>
            </button>
          ) : null}
        </div>
      </div>

      {mode === 'hotspot' ? (
        <p className="text-[11px] leading-relaxed text-slate-600 dark:text-slate-300 bg-slate-50 dark:bg-slate-800/70 rounded-xl px-3 py-1.5 border border-slate-200 dark:border-slate-700">
          {mobileCopy.hotspotOfflineHint}
        </p>
      ) : null}

      {/* ShareIt-Style Live Visual Radar Dish */}
      <div className="relative rounded-2xl bg-slate-950 border border-slate-800 py-4 px-3 flex flex-col items-center justify-center overflow-hidden">
        <div className="relative w-48 h-48 flex items-center justify-center">
          {/* Concentric rings */}
          <div className="absolute inset-0 rounded-full border border-emerald-500/20" />
          <div className="absolute inset-6 rounded-full border border-emerald-500/25" />
          <div className="absolute inset-12 rounded-full border border-emerald-500/35" />
          {/* Sweep beam */}
          <div
            className="absolute inset-0 rounded-full animate-spin pointer-events-none"
            style={{
              animationDuration: rescanningRadar ? '1.6s' : '4.5s',
              background:
                'conic-gradient(from 0deg, rgba(234,88,12,0.32) 0deg, rgba(234,88,12,0) 65deg, transparent 360deg)',
            }}
          />
          {/* Center Self Radar Node (Tappable to rescan immediately) */}
          <button
            type="button"
            onClick={triggerRadarScan}
            className="relative z-10 w-12 h-12 rounded-full bg-orange-600 hover:bg-orange-500 active:scale-95 text-white border-2 border-orange-300 flex items-center justify-center shadow-lg transition-transform"
            title={t.dir === 'rtl' ? 'جستجوی مجدد رادار' : 'Tap to rescan Radar'}
          >
            {mode === 'hotspot' ? <Wifi className={`w-5 h-5 ${rescanningRadar ? 'animate-pulse' : ''}`} /> : <Globe className={`w-5 h-5 ${rescanningRadar ? 'animate-pulse' : ''}`} />}
          </button>

          {/* Real Discovered Peers plotted around Radar */}
          {radarPeers.slice(0, 6).map((peer, idx) => {
            const angle = ((idx * 360) / Math.max(1, Math.min(6, radarPeers.length)) - 60) * (Math.PI / 180);
            const radius = 78;
            const x = Math.round(Math.cos(angle) * radius);
            const y = Math.round(Math.sin(angle) * radius);
            const trusted = Boolean(findTrustedForRadar(peer));
            const isSelected = selectedPeer?.radarId === peer.radarId;
            return (
              <button
                key={peer.radarId}
                type="button"
                onClick={() => handleRadarPeerTap(peer)}
                style={{ transform: `translate(${x}px, ${y}px)` }}
                className="absolute z-20 flex flex-col items-center gap-0.5 group focus:outline-none touch-manipulation"
              >
                <div
                  className={`w-12 h-12 rounded-full overflow-hidden border-2 flex items-center justify-center shadow-md transition-transform group-hover:scale-110 active:scale-95 ${
                    isSelected
                      ? 'border-white ring-2 ring-orange-500 scale-110 bg-orange-600 text-white'
                      : trusted
                        ? 'border-emerald-400 bg-emerald-950 text-emerald-300'
                        : 'border-orange-400 bg-slate-800 text-white'
                  }`}
                >
                  {peer.avatarDataUrl ? (
                    <img src={peer.avatarDataUrl} alt={peer.deviceName} className="w-full h-full object-cover" />
                  ) : (
                    <User className="w-5 h-5" />
                  )}
                </div>
                <span
                  className={`max-w-[88px] truncate text-[10px] font-bold px-1.5 py-0.5 rounded ${
                    isSelected ? 'bg-orange-600 text-white' : 'text-white bg-black/75'
                  }`}
                >
                  {peer.deviceName}
                </span>
              </button>
            );
          })}
        </div>

        <p className="text-[11px] text-slate-400 mt-3 text-center">
          {radarPeers.length > 0 ? mobileCopy.radarScanning : mobileCopy.radarNoPeers}
        </p>
      </div>

      {/* Interactive Selection Card: Always appears when tapping ANY Radar device */}
      {selectedPeer ? (
        <form
          ref={selectionCardRef}
          onSubmit={handlePairNewPeerSubmit}
          className="rounded-xl bg-orange-50 dark:bg-orange-950/30 border-2 border-orange-400 dark:border-orange-700 p-3.5 flex flex-col gap-2.5"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              {selectedPeer.avatarDataUrl ? (
                <img
                  src={selectedPeer.avatarDataUrl}
                  alt={selectedPeer.deviceName}
                  className="w-8 h-8 rounded-full object-cover border border-orange-300 shrink-0"
                />
              ) : (
                <div className="w-8 h-8 rounded-full bg-orange-600 text-white flex items-center justify-center shrink-0">
                  <User className="w-4 h-4" />
                </div>
              )}
              <div className="min-w-0">
                <div className="text-xs font-bold text-slate-900 dark:text-slate-100 truncate">
                  {selectedPeer.deviceName}
                </div>
                <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                  {selectedPeer.source === 'lan-udp' ? 'Wi-Fi / Hotspot' : 'Internet'}
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setSelectedPeer(null)}
              className="min-h-[34px] min-w-[34px] rounded-lg flex items-center justify-center text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {selectedTrusted ? (
            <button
              type="button"
              onClick={() => void onConnectTrusted(selectedTrusted)}
              className="w-full min-h-[42px] px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center justify-center gap-1.5"
            >
              <UserCheck className="w-4 h-4" />
              <span>{mobileCopy.radarReconnectNoPass}</span>
            </button>
          ) : null}

          <p className="text-[11px] text-slate-700 dark:text-slate-200 font-medium">
            {mobileCopy.radarEnterPassOnce}
          </p>

          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
            <input
              type="text"
              value={selectedChannel}
              onChange={(e) => setSelectedChannel(normalizeAsciiDigits(e.target.value).toUpperCase())}
              placeholder={t.connection.channelPlaceholder}
              required
              className="w-full min-w-0 sm:w-32 min-h-[42px] px-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 font-mono text-xs font-bold text-slate-900 dark:text-slate-100"
            />
            <div className="relative flex-1 min-w-0 flex items-center">
              <input
                ref={pairInputRef}
                type={showPairPass ? 'text' : 'password'}
                value={pairPasscode}
                onChange={(e) => {
                  setLocalPairError(null);
                  setPairPasscode(normalizeAsciiDigits(e.target.value));
                }}
                placeholder={t.connection.passcodePlaceholder}
                required
                minLength={4}
                className="w-full min-w-0 min-h-[42px] px-3 pe-10 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 font-mono text-xs text-slate-900 dark:text-slate-100"
              />
              <button
                type="button"
                onClick={() => setShowPairPass((v) => !v)}
                className="absolute end-1 min-h-[36px] min-w-[36px] flex items-center justify-center text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
              >
                {showPairPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
            <button
              type="submit"
              className="min-h-[42px] px-4 rounded-xl bg-orange-600 hover:bg-orange-700 text-white text-xs font-bold whitespace-nowrap"
            >
              {mobileCopy.radarSendAndPairBtn}
            </button>
          </div>

          {activeErrorMsg ? (
            <p className="text-xs font-semibold text-red-600 dark:text-red-400">{activeErrorMsg}</p>
          ) : null}
        </form>
      ) : null}

      {/* Discovered Live Radar List (Tap device to select & enter passcode) */}
      {radarPeers.length > 0 ? (
        <div className="divide-y divide-slate-100 dark:divide-slate-800">
          {radarPeers.map((peer) => {
            const trusted = findTrustedForRadar(peer);
            const isRinging = ringSentId === peer.radarId;
            const isSelected = selectedPeer?.radarId === peer.radarId;
            return (
              <div
                key={peer.radarId}
                className={`py-2.5 px-2 rounded-xl flex flex-wrap items-center justify-between gap-2 transition-colors ${
                  isSelected ? 'bg-orange-50/80 dark:bg-orange-950/25' : ''
                }`}
              >
                <button
                  type="button"
                  onClick={() => handleRadarPeerTap(peer)}
                  className="flex items-center gap-2.5 min-w-0 flex-1 text-start"
                >
                  {peer.avatarDataUrl ? (
                    <img
                      src={peer.avatarDataUrl}
                      alt={peer.deviceName}
                      className="w-9 h-9 rounded-full object-cover border border-slate-200 dark:border-slate-700 shrink-0"
                    />
                  ) : (
                    <div className="w-9 h-9 rounded-full bg-slate-100 dark:bg-slate-800 flex items-center justify-center shrink-0">
                      <User className="w-4 h-4 text-slate-600 dark:text-slate-300" />
                    </div>
                  )}
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-slate-900 dark:text-slate-100 truncate">
                      {peer.deviceName}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      {peer.source === 'lan-udp' ? 'Wi-Fi / Hotspot' : 'Internet'}
                      {peer.channelHint ? ` · ${peer.channelHint}` : ''}
                    </div>
                  </div>
                </button>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() =>
                      void handleSendRing(
                        peer.radarId,
                        peer.deviceName,
                        trusted?.channelCode || peer.channelHint || channelCode,
                        trusted?.passcode || passcode,
                        peer.mode,
                      )
                    }
                    className="min-h-[38px] px-2.5 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 text-[11px] font-bold flex items-center gap-1 whitespace-nowrap"
                  >
                    <BellRing className={`w-3.5 h-3.5 ${isRinging ? 'text-emerald-600' : 'text-orange-600'}`} />
                    <span>{isRinging ? mobileCopy.radarCallReqSent : mobileCopy.radarSendCallReq}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleRadarPeerTap(peer)}
                    className={`min-h-[38px] px-3 py-1.5 rounded-xl text-white text-[11px] font-bold flex items-center gap-1 whitespace-nowrap ${
                      isSelected ? 'bg-slate-900 dark:bg-orange-500' : 'bg-orange-600 hover:bg-orange-700'
                    }`}
                  >
                    {trusted ? <UserCheck className="w-3.5 h-3.5" /> : <Lock className="w-3.5 h-3.5" />}
                    <span>{trusted ? mobileCopy.radarReconnectNoPass : mobileCopy.radarPairConnectBtn}</span>
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      ) : null}

      {/* Saved / Previously Paired Contacts (1-Tap Reconnect Without Password!) */}
      {trustedContacts.length > 0 ? (
        <div className="pt-2 border-t border-slate-100 dark:border-slate-800 flex flex-col gap-2">
          <div className="text-xs font-bold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
            <UserCheck className="w-4 h-4 text-emerald-600" />
            <span>{mobileCopy.radarTrustedTitle}</span>
          </div>
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {trustedContacts.slice(0, 6).map((c) => {
              const matchingLiveRadar = radarPeers.find(
                (r) => r.radarId === c.radarId || r.deviceName.toLowerCase() === c.deviceName.toLowerCase(),
              );
              const isRinging = ringSentId === c.id;
              return (
                <div key={c.id} className="py-2 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    {c.avatarDataUrl ? (
                      <img
                        src={c.avatarDataUrl}
                        alt={c.deviceName}
                        className="w-8 h-8 rounded-full object-cover border border-slate-200 dark:border-slate-700 shrink-0"
                      />
                    ) : (
                      <div className="w-8 h-8 rounded-full bg-emerald-50 dark:bg-emerald-950/40 flex items-center justify-center text-emerald-700 dark:text-emerald-300 shrink-0">
                        <User className="w-4 h-4" />
                      </div>
                    )}
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-slate-900 dark:text-slate-100 truncate">
                        {c.deviceName}
                      </div>
                      <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                        {c.channelCode} · {c.mode === 'hotspot' ? 'Wi-Fi' : 'Net'}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        void handleSendRing(
                          matchingLiveRadar?.radarId || c.radarId,
                          c.deviceName,
                          c.channelCode,
                          c.passcode,
                          c.mode,
                        );
                        setRingSentId(c.id);
                        setTimeout(() => setRingSentId(null), 2200);
                      }}
                      className="min-h-[36px] min-w-[36px] px-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-[11px] font-semibold flex items-center justify-center gap-1"
                      title={mobileCopy.radarSendCallReq}
                    >
                      <BellRing className={`w-3.5 h-3.5 ${isRinging ? 'text-emerald-600' : 'text-orange-600'}`} />
                    </button>
                    <button
                      type="button"
                      onClick={() => void onConnectTrusted(c)}
                      className="min-h-[36px] px-3 py-1 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold whitespace-nowrap"
                    >
                      {mobileCopy.radarReconnectNoPass}
                    </button>
                    <button
                      type="button"
                      onClick={() => onRemoveTrusted(c.id)}
                      className="min-h-[36px] min-w-[36px] rounded-xl text-slate-400 hover:text-red-600 flex items-center justify-center"
                      aria-label="Remove"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ) : null}

      {/* Direct Zero-Internet QR & Code Fallback Right on Main Screen (Wi-Fi / Hotspot Mode Only) */}
      {mode === 'hotspot' ? (
      <div className="pt-2 border-t border-slate-100 dark:border-slate-800 flex flex-col gap-2.5">
        <button
          type="button"
          onClick={() => setShowQrFallback((v) => !v)}
          className="self-start text-xs font-bold text-slate-600 dark:text-slate-300 hover:text-orange-600 flex items-center gap-1.5"
        >
          <QrCode className="w-4 h-4 text-orange-600" />
          <span>{mobileCopy.radarQrFallbackToggle}</span>
        </button>

        {showQrFallback || offlineRole !== 'none' || offlineConnected ? (
          <div className="flex flex-col gap-3 pt-1">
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
              <div className="rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 p-3 text-center text-xs font-semibold text-slate-600 dark:text-slate-300">
                {mobileCopy.generatingQr}
              </div>
            ) : null}

            {offlineRole === 'host' && offlineOfferCode ? (
              <div className="flex flex-col items-center gap-2.5 pt-2">
                <p className="text-xs text-slate-600 dark:text-slate-300 self-start">{t.connection.step1Host}</p>
                <QrCodeDisplay value={offlineOfferCode} size={196} />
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
              <div className="flex flex-col items-center gap-2.5 pt-2">
                <p className="text-xs text-slate-600 dark:text-slate-300 self-start">{t.connection.step2Answer}</p>
                <QrCodeDisplay value={offlineAnswerCode} size={196} />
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
                <video ref={scanVideoRef} autoPlay playsInline muted className="w-full max-h-[220px] object-cover" />
                <button
                  type="button"
                  onClick={stopQrScanner}
                  className="absolute top-2 end-2 min-h-[36px] min-w-[36px] rounded-lg bg-black/70 text-white flex items-center justify-center"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            ) : null}

            {!offlineConnected ? (
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={pasteInput}
                  onChange={(e) => setPasteInput(e.target.value)}
                  placeholder={t.connection.pasteCodePlaceholder}
                  className="flex-1 min-h-[42px] px-3 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-mono text-xs text-slate-900 dark:text-slate-100"
                />
                <button
                  type="button"
                  disabled={!pasteInput.trim()}
                  onClick={() => void applyCodeValue(pasteInput)}
                  className="min-h-[42px] px-4 rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 disabled:opacity-40 text-xs font-bold whitespace-nowrap"
                >
                  {t.connection.applyCodeBtn}
                </button>
              </div>
            ) : null}

            {offlineError ? <p className="text-xs text-red-600 dark:text-red-400">{offlineError}</p> : null}
          </div>
        ) : null}
      </div>
      ) : null}
    </section>
  );
}
