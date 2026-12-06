import { useState } from 'react';
import {
  AlertTriangle,
  Camera,
  Eye,
  EyeOff,
  Globe,
  Lock,
  Mic,
  MicOff,
  PhoneOff,
  Radio,
  ShieldCheck,
  Users,
  Wifi,
} from 'lucide-react';
import type { AudioSettings, PeerInfo, TransportMode } from '../types/intercom';
import type { TranslationDict } from '../i18n/translations';
import type { MobileCopy } from '../i18n/mobileCopy';

interface RadioTransceiverPanelProps {
  t: TranslationDict;
  mobileCopy: MobileCopy;
  mode: TransportMode;
  onSelectMode: (mode: TransportMode) => void;
  connectionState: 'disconnected' | 'connecting' | 'connected';
  channelCode: string;
  passcode: string;
  deviceName: string;
  peers: PeerInfo[];
  rttMs: number | null;
  isTalking: boolean;
  micError: string | null;
  connectError: string | null;
  spectrum: number[];
  receivingFrom: string | null;
  audioSettings: AudioSettings;
  offlineConnected: boolean;
  onToggleOpenMic: () => void;
  onConnect: (code: string, pass: string, mode: TransportMode) => Promise<boolean>;
  onDisconnect: () => void;
  onStartTalking: () => Promise<void>;
  onStopTalking: () => void;
  onSendStatus: (statusCode: string, label: string) => Promise<void>;
  onSendSos: () => Promise<void>;
  onOpenSecurityTab: () => void;
  onOpenCameraTab: () => void;
}

export function RadioTransceiverPanel({
  t,
  mobileCopy,
  mode,
  onSelectMode,
  connectionState,
  channelCode,
  passcode,
  deviceName,
  peers,
  rttMs,
  isTalking,
  micError,
  connectError,
  spectrum,
  receivingFrom,
  audioSettings,
  offlineConnected,
  onToggleOpenMic,
  onConnect,
  onDisconnect,
  onStartTalking,
  onStopTalking,
  onSendStatus,
  onSendSos,
  onOpenSecurityTab,
  onOpenCameraTab,
}: RadioTransceiverPanelProps) {
  const [inputChannel, setInputChannel] = useState(channelCode || 'TOWER-01');
  const [inputPass, setInputPass] = useState(passcode);
  const [showPass, setShowPass] = useState(false);
  const [sosPending, setSosPending] = useState(false);

  const isLinkReady = connectionState === 'connected' || offlineConnected;

  const handleSubmitConnect = async (e: React.FormEvent) => {
    e.preventDefault();
    await onConnect(inputChannel, inputPass, mode);
  };

  const triggerHaptic = (pattern: number | number[]) => {
    try {
      navigator.vibrate?.(pattern);
    } catch {
      // Haptics unsupported on desktop browsers
    }
  };

  const errorMessage = connectError
    ? t.errors[connectError as keyof typeof t.errors] ?? t.errors.GENERIC
    : null;

  const quickStatuses = [
    { code: 'onTower', label: t.radio.statuses.onTower },
    { code: 'powerOff', label: t.radio.statuses.powerOff },
    { code: 'radioCheck', label: t.radio.statuses.radioCheck },
    { code: 'needBackup', label: t.radio.statuses.needBackup },
    { code: 'allClear', label: t.radio.statuses.allClear },
  ];

  // Precision radial ticks for hardware transceiver bezel
  const bezelTicks = Array.from({ length: 24 }, (_, idx) => idx * 15);

  return (
    <div className="flex flex-col gap-3.5">
      {/* Two Tactile Hardware Mode Cards */}
      <div className="grid grid-cols-2 gap-3">
        <button
          type="button"
          onClick={() => onSelectMode('internet')}
          className={`min-h-[108px] p-3.5 rounded-2xl border text-start flex flex-col justify-between gap-2.5 transition-all duration-150 active:scale-[0.98] ${
            mode === 'internet'
              ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 border-slate-900 dark:border-slate-100 shadow-md shadow-slate-900/10'
              : 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
          }`}
        >
          <div className="flex items-center justify-between w-full">
            <div
              className={`w-11 h-11 rounded-xl flex items-center justify-center transition-colors ${
                mode === 'internet'
                  ? 'bg-orange-600 text-white shadow-inner'
                  : 'bg-slate-100 dark:bg-slate-800 text-orange-600'
              }`}
            >
              <Globe className="w-6 h-6" />
            </div>
            {mode === 'internet' ? (
              <span className="text-[11px] font-bold text-orange-400 dark:text-orange-600">
                {t.modes.activeMode}
              </span>
            ) : null}
          </div>
          <div>
            <div className="font-bold text-sm leading-snug">{t.modes.internetTitle}</div>
            <p
              className={`text-[11px] mt-0.5 line-clamp-2 leading-relaxed ${
                mode === 'internet'
                  ? 'text-slate-300 dark:text-slate-600'
                  : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              {t.modes.internetDesc}
            </p>
          </div>
        </button>

        <button
          type="button"
          onClick={() => onSelectMode('hotspot')}
          className={`min-h-[108px] p-3.5 rounded-2xl border text-start flex flex-col justify-between gap-2.5 transition-all duration-150 active:scale-[0.98] ${
            mode === 'hotspot'
              ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 border-slate-900 dark:border-slate-100 shadow-md shadow-slate-900/10'
              : 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
          }`}
        >
          <div className="flex items-center justify-between w-full">
            <div
              className={`w-11 h-11 rounded-xl flex items-center justify-center transition-colors ${
                mode === 'hotspot'
                  ? 'bg-orange-600 text-white shadow-inner'
                  : 'bg-slate-100 dark:bg-slate-800 text-orange-600'
              }`}
            >
              <Wifi className="w-6 h-6" />
            </div>
            {mode === 'hotspot' ? (
              <span className="text-[11px] font-bold text-orange-400 dark:text-orange-600">
                {t.modes.activeMode}
              </span>
            ) : null}
          </div>
          <div>
            <div className="font-bold text-sm leading-snug">{t.modes.hotspotTitle}</div>
            <p
              className={`text-[11px] mt-0.5 line-clamp-2 leading-relaxed ${
                mode === 'hotspot'
                  ? 'text-slate-300 dark:text-slate-600'
                  : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              {t.modes.hotspotDesc}
            </p>
          </div>
        </button>
      </div>

      {/* Quick Channel + Passcode Bar OR Active Link Summary */}
      {!isLinkReady ? (
        <form
          onSubmit={handleSubmitConnect}
          className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 flex flex-col gap-3"
        >
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="flex flex-col gap-1">
              <span className="text-xs font-semibold text-slate-600 dark:text-slate-400">
                {t.connection.channelCode}
              </span>
              <input
                type="text"
                value={inputChannel}
                onChange={(e) => setInputChannel(e.target.value.toUpperCase())}
                placeholder={t.connection.channelPlaceholder}
                required
                className="min-h-[46px] px-3.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-mono text-sm font-semibold text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-orange-600"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-xs font-semibold text-slate-600 dark:text-slate-400">
                {t.connection.passcode}
              </span>
              <div className="relative flex items-center">
                <input
                  type={showPass ? 'text' : 'password'}
                  value={inputPass}
                  onChange={(e) => setInputPass(e.target.value)}
                  placeholder={t.connection.passcodePlaceholder}
                  required
                  minLength={4}
                  className="w-full min-h-[46px] px-3.5 pe-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-mono text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-orange-600"
                />
                <button
                  type="button"
                  onClick={() => setShowPass((v) => !v)}
                  className="absolute end-1 min-h-[40px] min-w-[40px] flex items-center justify-center text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
                  aria-label="Toggle passcode visibility"
                >
                  {showPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </label>
          </div>

          {errorMessage ? (
            <p className="text-xs font-medium text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-950/40 rounded-xl px-3 py-2 border border-red-200 dark:border-red-900/50">
              {errorMessage}
            </p>
          ) : null}

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="submit"
              disabled={connectionState === 'connecting'}
              className="flex-1 min-h-[48px] px-5 py-2.5 rounded-xl bg-orange-600 hover:bg-orange-700 active:scale-[0.98] disabled:opacity-60 text-white font-bold text-sm flex items-center justify-center gap-2 transition-all whitespace-nowrap shrink-0"
            >
              <Lock className="w-4 h-4" />
              <span>
                {connectionState === 'connecting' ? t.connection.connecting : t.connection.connectBtn}
              </span>
            </button>
            {mode === 'hotspot' ? (
              <button
                type="button"
                onClick={onOpenSecurityTab}
                className="min-h-[48px] px-4 py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-900 dark:text-slate-100 font-semibold text-xs whitespace-nowrap shrink-0"
              >
                {t.connection.offlineHotspotTitle}
              </button>
            ) : null}
          </div>
        </form>
      ) : (
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 px-4 py-3 flex items-center justify-between gap-3">
          <div className="flex flex-col min-w-0">
            <div className="flex items-center gap-2">
              <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 shrink-0" />
              <span className="font-mono font-bold text-sm text-slate-900 dark:text-slate-100 truncate">
                {offlineConnected ? 'HOTSPOT-QR' : channelCode}
              </span>
            </div>
            <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              <span className="truncate">{deviceName}</span>
              <span aria-hidden="true">·</span>
              <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400 font-medium">
                <ShieldCheck className="w-3.5 h-3.5" />
                {t.connection.e2eeActive}
              </span>
              {rttMs !== null ? (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono">{rttMs} ms</span>
                </>
              ) : null}
            </div>
          </div>
          <button
            type="button"
            onClick={onDisconnect}
            className="min-h-[44px] px-3.5 py-2 rounded-xl bg-red-50 dark:bg-red-950/50 text-red-700 dark:text-red-300 border border-red-200 dark:border-red-900 font-semibold text-xs flex items-center gap-1.5 hover:bg-red-100 dark:hover:bg-red-900/50 transition-colors whitespace-nowrap shrink-0"
          >
            <PhoneOff className="w-4 h-4" />
            <span>{t.connection.disconnectBtn}</span>
          </button>
        </div>
      )}

      {/* Ergonomic Handset Transceiver Deck */}
      <section className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 p-4 sm:p-5 flex flex-col items-center gap-4">
        {/* Acoustic Grille Status + Hands-Free Switch */}
        <div className="w-full flex items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2 font-bold text-slate-800 dark:text-slate-200 min-w-0">
            <Radio className={`w-4 h-4 shrink-0 ${isTalking ? 'text-orange-600' : receivingFrom ? 'text-emerald-600' : 'text-slate-400'}`} />
            <span className="truncate">
              {receivingFrom
                ? `${t.radio.receivingFrom} ${receivingFrom}`
                : isTalking
                  ? t.radio.transmitting
                  : t.radio.standby}
            </span>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={onOpenCameraTab}
              className="lg:hidden min-h-[38px] px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap"
            >
              <Camera className="w-3.5 h-3.5 text-orange-600" />
              <span>{mobileCopy.quickCamera}</span>
            </button>
            <button
              type="button"
              onClick={onToggleOpenMic}
              className={`min-h-[38px] px-3 py-1.5 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                audioSettings.openMic
                  ? 'bg-emerald-600 text-white'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
              }`}
            >
              {audioSettings.openMic ? <Mic className="w-3.5 h-3.5" /> : <MicOff className="w-3.5 h-3.5" />}
              <span>{audioSettings.openMic ? t.radio.openMicOn : t.radio.openMicOff}</span>
            </button>
          </div>
        </div>

        {/* Acoustic Grille Spectrum Bar */}
        <div className="w-full h-14 bg-slate-950 rounded-2xl border border-slate-800 px-3.5 flex items-center justify-between gap-1.5 shadow-inner">
          {spectrum.map((level, idx) => (
            <div
              key={idx}
              className={`flex-1 rounded-full transition-all duration-75 ${
                isTalking || audioSettings.openMic
                  ? 'bg-orange-500'
                  : receivingFrom
                    ? 'bg-emerald-400'
                    : 'bg-slate-700'
              }`}
              style={{ height: `${Math.max(12, level)}%` }}
            />
          ))}
        </div>

        {/* Machined Concentric PTT Dial (Thumb-Zone Focal Anchor) */}
        <div className="relative flex flex-col items-center justify-center py-2">
          <div className="relative w-52 h-52 flex items-center justify-center">
            {/* Precision Radial Bezel SVG */}
            <svg
              viewBox="0 0 200 200"
              className="absolute inset-0 w-full h-full pointer-events-none"
              aria-hidden="true"
            >
              <circle
                cx="100"
                cy="100"
                r="95"
                fill="none"
                className="stroke-slate-200 dark:stroke-slate-800"
                strokeWidth="2"
              />
              {bezelTicks.map((deg) => (
                <line
                  key={deg}
                  x1="100"
                  y1="8"
                  x2="100"
                  y2={deg % 90 === 0 ? '18' : '14'}
                  transform={`rotate(${deg} 100 100)`}
                  className={
                    isTalking || audioSettings.openMic
                      ? 'stroke-orange-500'
                      : 'stroke-slate-300 dark:stroke-slate-700'
                  }
                  strokeWidth={deg % 90 === 0 ? '2.5' : '1.5'}
                  strokeLinecap="round"
                />
              ))}
            </svg>

            <button
              type="button"
              disabled={!isLinkReady}
              onPointerDown={() => {
                if (isLinkReady && !audioSettings.openMic) {
                  triggerHaptic(25);
                  void onStartTalking();
                }
              }}
              onPointerUp={() => {
                if (!audioSettings.openMic && isTalking) {
                  triggerHaptic([12, 24]);
                  onStopTalking();
                }
              }}
              onPointerLeave={() => {
                if (!audioSettings.openMic && isTalking) {
                  onStopTalking();
                }
              }}
              onPointerCancel={() => {
                if (!audioSettings.openMic) {
                  onStopTalking();
                }
              }}
              className={`relative w-40 h-40 rounded-full flex flex-col items-center justify-center gap-2 select-none touch-none transition-transform duration-150 border-4 ${
                !isLinkReady
                  ? 'bg-slate-200 dark:bg-slate-800 border-slate-300 dark:border-slate-700 text-slate-400 cursor-not-allowed'
                  : isTalking || audioSettings.openMic
                    ? 'bg-orange-600 border-orange-300 dark:border-orange-400 text-white scale-95 shadow-2xl shadow-orange-600/35'
                    : 'bg-slate-900 dark:bg-slate-100 border-slate-700 dark:border-slate-300 text-white dark:text-slate-900 hover:scale-[1.02] active:scale-95 shadow-xl'
              }`}
            >
              <Mic className="w-11 h-11" />
              <span className="text-xs font-bold px-3 text-center leading-tight">
                {isTalking ? t.radio.transmitting : t.radio.holdToTalk}
              </span>
            </button>
          </div>

          {micError ? (
            <p className="text-xs text-red-600 dark:text-red-400 text-center max-w-xs mt-1">
              {t.radio.micPermissionError}
            </p>
          ) : !isLinkReady ? (
            <p className="text-xs text-slate-500 dark:text-slate-400 text-center max-w-xs mt-1">
              {t.radio.connectFirstHint}
            </p>
          ) : null}
        </div>

        {/* Quick Field Status Presets + Emergency SOS */}
        <div className="w-full pt-3 border-t border-slate-100 dark:border-slate-800 flex flex-col gap-2.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">
              {t.radio.quickStatusTitle}
            </span>
            {!sosPending ? (
              <button
                type="button"
                disabled={!isLinkReady}
                onClick={() => setSosPending(true)}
                className="min-h-[40px] px-3.5 py-1.5 rounded-xl bg-red-600 hover:bg-red-700 disabled:opacity-40 text-white font-bold text-xs flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
              >
                <AlertTriangle className="w-4 h-4" />
                <span>{t.radio.sosButton}</span>
              </button>
            ) : (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setSosPending(false);
                    triggerHaptic([80, 40, 80]);
                    void onSendSos();
                  }}
                  className="min-h-[40px] px-3 py-1.5 rounded-xl bg-red-600 text-white font-bold text-xs"
                >
                  {t.radio.sosConfirm}
                </button>
                <button
                  type="button"
                  onClick={() => setSosPending(false)}
                  className="min-h-[40px] px-3 py-1.5 rounded-xl bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300 text-xs font-semibold"
                >
                  ✕
                </button>
              </div>
            )}
          </div>

          <div className="flex gap-2 overflow-x-auto pb-1">
            {quickStatuses.map((s) => (
              <button
                key={s.code}
                type="button"
                disabled={!isLinkReady}
                onClick={() => void onSendStatus(s.code, s.label)}
                className="min-h-[42px] px-3.5 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 active:scale-[0.97] disabled:opacity-40 text-slate-800 dark:text-slate-200 text-xs font-semibold transition-all whitespace-nowrap shrink-0"
              >
                {s.label}
              </button>
            ))}
          </div>
        </div>
      </section>

      {/* Connected Peers Presence List */}
      <section className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 flex flex-col gap-2.5">
        <div className="flex items-center justify-between text-sm font-bold text-slate-900 dark:text-slate-100">
          <div className="flex items-center gap-2">
            <Users className="w-4 h-4 text-slate-500" />
            <span>{t.connection.peersOnline}</span>
          </div>
          <span className="font-mono text-xs text-slate-500 dark:text-slate-400">
            {peers.length + (offlineConnected ? 1 : 0)}
          </span>
        </div>

        {peers.length === 0 && !offlineConnected ? (
          <p className="text-xs text-slate-500 dark:text-slate-400 py-1.5">
            {isLinkReady ? t.connection.waitingPeer : t.connection.noPeers}
          </p>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {offlineConnected ? (
              <div className="py-2.5 flex items-center justify-between text-sm">
                <div className="flex items-center gap-2.5">
                  <Wifi className="w-4 h-4 text-emerald-600" />
                  <span className="font-semibold text-slate-900 dark:text-slate-100">
                    Wi-Fi Hotspot Direct
                  </span>
                </div>
                <span className="text-xs font-mono text-emerald-600 dark:text-emerald-400">
                  P2P LAN
                </span>
              </div>
            ) : null}
            {peers.map((peer) => (
              <div key={peer.peerId} className="py-2.5 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2.5 min-w-0">
                  {peer.mode === 'hotspot' ? (
                    <Wifi className="w-4 h-4 text-orange-600 shrink-0" />
                  ) : (
                    <Globe className="w-4 h-4 text-orange-600 shrink-0" />
                  )}
                  <span className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                    {peer.deviceName}
                  </span>
                </div>
                <div className="flex items-center gap-2 text-xs shrink-0">
                  {peer.talking ? (
                    <span className="font-semibold text-orange-600">{t.radio.talkingNow}</span>
                  ) : null}
                  <span className="font-mono text-slate-500 dark:text-slate-400">
                    {peer.iceType === 'local-lan'
                      ? 'LAN'
                      : peer.iceType === 'p2p-stun'
                        ? 'P2P'
                        : 'Relay'}
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
