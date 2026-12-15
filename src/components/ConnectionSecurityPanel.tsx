import { useEffect, useRef, useState } from 'react';
import {
  BellRing,
  Camera,
  Check,
  Clock,
  Copy,
  Lock,
  LogOut,
  Monitor,
  Moon,
  Play,
  Shield,
  Smartphone,
  Sun,
  Trash2,
  User,
  Volume2,
  Wifi,
} from 'lucide-react';
import type {
  AudioQuality,
  AudioSettings,
  AuthUser,
  CallAlertTone,
  CameraSettings,
  LensMode,
  NetworkInfo,
  ThemeConfig,
  ThemeMode,
  TransportMode,
} from '../types/intercom';
import type { TranslationDict } from '../i18n/translations';
import type { MobileCopy } from '../i18n/mobileCopy';
import { QrCodeDisplay } from './QrCodeDisplay';
import { PWAInstallButton } from './PWAInstallButton';
import { getCustomServerUrl, resolveApiUrl, setCustomServerUrl } from '../utils/serverUrl';
import { compressAvatarToDataUrl } from '../utils/imageCompress';
import { playCallInviteRingtone } from '../utils/audioEngine';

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
  cameraSettings: CameraSettings;
  onUpdateCameraSettings: (patch: Partial<CameraSettings>) => void;
  themeConfig: ThemeConfig;
  onUpdateThemeConfig: (patch: Partial<ThemeConfig>) => void;
  authUser: AuthUser | null;
  onAuthSuccess: (token: string, user: AuthUser) => void;
  onSignOut: () => void;
  onQuickJoinChannel: (code: string) => void;
  onLockScreen: () => void;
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
  cameraSettings,
  onUpdateCameraSettings,
  themeConfig,
  onUpdateThemeConfig,
  authUser,
  onAuthSuccess,
  onSignOut,
  onQuickJoinChannel,
  onLockScreen,
}: ConnectionSecurityPanelProps) {
  const [networkInfo, setNetworkInfo] = useState<NetworkInfo | null>(null);
  const [authTab, setAuthTab] = useState<'login' | 'register'>('login');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [authLoading, setAuthLoading] = useState(false);

  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [serverUrlInput, setServerUrlInput] = useState(() => getCustomServerUrl());
  const [serverUrlSaved, setServerUrlSaved] = useState(false);

  const avatarInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    fetch(resolveApiUrl('/api/network-info'))
      .then((r) => (r.ok ? r.json() : null))
      .then((data: NetworkInfo | null) => {
        if (data) setNetworkInfo(data);
      })
      .catch(() => {});
  }, []);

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
      // ignore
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

  const hasLanAddress = Boolean(networkInfo && networkInfo.addresses.length > 0);
  const localLanUrl = hasLanAddress
    ? `${window.location.protocol}//${networkInfo!.addresses[0].address}:${networkInfo!.port}`
    : '';

  const themeOptions: Array<{ mode: ThemeMode; label: string; icon: typeof Moon }> = [
    { mode: 'dark', label: mobileCopy.themeDarkMode, icon: Moon },
    { mode: 'light', label: mobileCopy.themeLightMode, icon: Sun },
    { mode: 'system', label: mobileCopy.themeSystemMode, icon: Monitor },
    { mode: 'schedule', label: mobileCopy.themeScheduleMode, icon: Clock },
  ];

  return (
    <div className="flex flex-col gap-4">
      {/* Personal Profile Photo + Device Name + Theme & Schedule */}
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

        {/* Theme Mode Selector (Dark / Light / System Sync / Time Schedule) */}
        <div className="flex flex-col gap-2 pt-1 border-t border-slate-100 dark:border-slate-800">
          <span className="text-xs font-bold text-slate-700 dark:text-slate-300">
            {mobileCopy.themeSectionTitle}
          </span>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {themeOptions.map((opt) => {
              const Icon = opt.icon;
              const active = themeConfig.mode === opt.mode;
              return (
                <button
                  key={opt.mode}
                  type="button"
                  onClick={() => onUpdateThemeConfig({ mode: opt.mode })}
                  className={`min-h-[42px] px-3 py-2 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap ${
                    active
                      ? 'bg-orange-600 text-white shadow-sm'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5 shrink-0" />
                  <span>{opt.label}</span>
                </button>
              );
            })}
          </div>

          {themeConfig.mode === 'schedule' ? (
            <div className="grid grid-cols-2 gap-2.5 pt-1">
              <label className="flex flex-col gap-1">
                <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-400">
                  {mobileCopy.themeLightStartLabel}
                </span>
                <input
                  type="time"
                  value={themeConfig.lightStart}
                  onChange={(e) => onUpdateThemeConfig({ lightStart: e.target.value })}
                  className="min-h-[42px] px-3 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-mono text-xs text-slate-900 dark:text-slate-100"
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-400">
                  {mobileCopy.themeDarkStartLabel}
                </span>
                <input
                  type="time"
                  value={themeConfig.darkStart}
                  onChange={(e) => onUpdateThemeConfig({ darkStart: e.target.value })}
                  className="min-h-[42px] px-3 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-mono text-xs text-slate-900 dark:text-slate-100"
                />
              </label>
            </div>
          ) : null}
        </div>

        <button
          type="button"
          onClick={onLockScreen}
          className="min-h-[44px] px-4 py-2.5 rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 font-semibold text-xs flex items-center justify-center gap-2 transition-colors whitespace-nowrap"
        >
          <Lock className="w-4 h-4" />
          <span>{t.security.screenLock}</span>
        </button>
      </section>

      {/* Camera Lenses & Optical Magnifier Settings */}
      <section className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 flex flex-col gap-3">
        <div className="flex items-center gap-2">
          <Camera className="w-5 h-5 text-orange-600" />
          <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">
            {mobileCopy.cameraLensTitle}
          </h2>
        </div>

        <div className="grid grid-cols-3 gap-2">
          {(
            [
              ['wide', mobileCopy.lensWide],
              ['standard', mobileCopy.lensStandard],
              ['macro', mobileCopy.lensMacro],
            ] as Array<[LensMode, string]>
          ).map(([lensKey, label]) => (
            <button
              key={lensKey}
              type="button"
              onClick={() =>
                onUpdateCameraSettings({
                  lensMode: lensKey,
                  zoomLevel:
                    lensKey === 'macro'
                      ? Math.max(2.2, cameraSettings.zoomLevel)
                      : lensKey === 'wide'
                        ? 1.0
                        : 1.0,
                })
              }
              className={`min-h-[42px] px-2.5 py-2 rounded-xl text-xs font-bold transition-colors ${
                cameraSettings.lensMode === lensKey
                  ? 'bg-orange-600 text-white'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex flex-col gap-1">
          <div className="flex items-center justify-between text-xs text-slate-600 dark:text-slate-400">
            <span>{mobileCopy.cameraZoomLabel}</span>
            <span className="font-mono font-bold text-orange-600 tabular-nums">
              {cameraSettings.zoomLevel.toFixed(1)}x
            </span>
          </div>
          <input
            type="range"
            min={1.0}
            max={5.0}
            step={0.2}
            value={cameraSettings.zoomLevel}
            onChange={(e) => onUpdateCameraSettings({ zoomLevel: Number(e.target.value) })}
            className="w-full accent-orange-600"
          />
        </div>
      </section>

      {/* Industrial Audio & Wind Noise Settings (with Quality + 300% Boost) */}
      <section className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 flex flex-col gap-3">
        <div className="flex items-center gap-2">
          <Volume2 className="w-5 h-5 text-orange-600" />
          <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">
            {t.security.audioTitle}
          </h2>
        </div>

        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-semibold text-slate-600 dark:text-slate-400">
            {mobileCopy.audioQualityLabel}
          </span>
          <div className="grid grid-cols-3 gap-1.5 p-1 rounded-xl bg-slate-100 dark:bg-slate-800">
            {(
              [
                ['standard', mobileCopy.audioQualityStd],
                ['high', mobileCopy.audioQualityHigh],
                ['ultra', mobileCopy.audioQualityUltra],
              ] as Array<[AudioQuality, string]>
            ).map(([q, label]) => (
              <button
                key={q}
                type="button"
                onClick={() => onUpdateAudioSettings({ audioQuality: q })}
                className={`min-h-[38px] px-2 rounded-lg text-xs font-bold transition-colors ${
                  audioSettings.audioQuality === q
                    ? 'bg-orange-600 text-white shadow-sm'
                    : 'text-slate-700 dark:text-slate-300'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {(
          [
            ['voxEnabled', mobileCopy.voxLabel],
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
              onChange={(e) => {
                const checked = e.target.checked;
                if (key === 'voxEnabled' && checked) {
                  onUpdateAudioSettings({ voxEnabled: true, openMic: false });
                } else {
                  onUpdateAudioSettings({ [key]: checked });
                }
              }}
              className="w-5 h-5 accent-orange-600 rounded cursor-pointer"
            />
          </label>
        ))}

        <div className="flex flex-col gap-1.5 pt-1">
          <div className="flex items-center justify-between text-xs text-slate-600 dark:text-slate-400">
            <span>{t.security.speakerBoost}</span>
            <span className="font-mono font-bold text-orange-600 tabular-nums">
              {Math.round(audioSettings.speakerGain * 100)}%
            </span>
          </div>
          <input
            type="range"
            min={0.3}
            max={3.0}
            step={0.1}
            value={audioSettings.speakerGain}
            onChange={(e) => onUpdateAudioSettings({ speakerGain: Number(e.target.value) })}
            className="w-full accent-orange-600"
          />
        </div>

        {/* Incoming Call Alert & Ringtone Customization */}
        <div className="pt-3 mt-1 border-t border-slate-100 dark:border-slate-800 flex flex-col gap-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <BellRing className="w-4 h-4 text-orange-600 shrink-0" />
              <span className="text-xs font-bold text-slate-900 dark:text-slate-100 truncate">
                {mobileCopy.callAlertTitle}
              </span>
            </div>
            <button
              type="button"
              onClick={() => {
                const tone = audioSettings.callAlertTone ?? 'gentle';
                const vol = audioSettings.callAlertVolume ?? 0.35;
                playCallInviteRingtone(tone, vol);
                if (audioSettings.callAlertVibrate ?? true) {
                  navigator.vibrate?.(tone === 'classic' ? [180, 90, 180] : [75]);
                }
              }}
              className="min-h-[34px] px-2.5 py-1 rounded-lg bg-orange-50 dark:bg-orange-950/40 hover:bg-orange-100 dark:hover:bg-orange-900/50 text-orange-700 dark:text-orange-300 text-[11px] font-bold flex items-center gap-1 whitespace-nowrap shrink-0"
            >
              <Play className="w-3 h-3" />
              <span>{mobileCopy.callAlertTestBtn}</span>
            </button>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
            {(
              [
                ['gentle', mobileCopy.callAlertToneGentle],
                ['chime', mobileCopy.callAlertToneChime],
                ['classic', mobileCopy.callAlertToneClassic],
                ['silent', mobileCopy.callAlertToneSilent],
              ] as Array<[CallAlertTone, string]>
            ).map(([toneKey, label]) => {
              const active = (audioSettings.callAlertTone ?? 'gentle') === toneKey;
              return (
                <button
                  key={toneKey}
                  type="button"
                  onClick={() => {
                    onUpdateAudioSettings({ callAlertTone: toneKey });
                    const vol = audioSettings.callAlertVolume ?? 0.35;
                    playCallInviteRingtone(toneKey, vol);
                  }}
                  className={`min-h-[38px] px-2 rounded-xl text-[11px] font-bold transition-colors truncate ${
                    active
                      ? 'bg-orange-600 text-white'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200'
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>

          <div className="flex flex-col gap-1">
            <div className="flex items-center justify-between text-xs text-slate-600 dark:text-slate-400">
              <span>{mobileCopy.callAlertVolumeLabel}</span>
              <span className="font-mono font-bold text-orange-600 tabular-nums">
                {Math.round((audioSettings.callAlertVolume ?? 0.35) * 100)}%
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={100}
              step={5}
              value={Math.round((audioSettings.callAlertVolume ?? 0.35) * 100)}
              onChange={(e) => onUpdateAudioSettings({ callAlertVolume: Number(e.target.value) / 100 })}
              className="w-full accent-orange-600"
            />
          </div>

          <label className="min-h-[40px] flex items-center justify-between gap-3 cursor-pointer">
            <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
              {mobileCopy.callAlertVibrateLabel}
            </span>
            <input
              type="checkbox"
              checked={audioSettings.callAlertVibrate ?? true}
              onChange={(e) => onUpdateAudioSettings({ callAlertVibrate: e.target.checked })}
              className="w-5 h-5 accent-orange-600 rounded cursor-pointer"
            />
          </label>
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

        {mode === 'hotspot' && hasLanAddress ? (
          <div className="rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 p-3 flex flex-col sm:flex-row items-center gap-3">
            <QrCodeDisplay value={localLanUrl} size={100} />
            <div className="flex-1 min-w-0 flex flex-col gap-1.5">
              <div className="flex items-center gap-1.5 text-xs font-bold text-slate-800 dark:text-slate-200">
                <Wifi className="w-3.5 h-3.5 text-orange-600" />
                <span>{t.connection.localLinkTitle}</span>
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
