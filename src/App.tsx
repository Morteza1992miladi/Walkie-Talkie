import { useEffect, useState } from 'react';
import {
  BellRing,
  Clock,
  Eye,
  EyeOff,
  History,
  Languages,
  Lock,
  PhoneCall,
  Radio,
  Settings,
  ShieldAlert,
  Unlock,
  User,
  X,
} from 'lucide-react';
import type {
  AppTab,
  AudioSettings,
  AuthUser,
  CameraSettings,
  LanguageCode,
  ThemeConfig,
} from './types/intercom';
import { TRANSLATIONS } from './i18n/translations';
import { MOBILE_COPY } from './i18n/mobileCopy';
import { useIntercom } from './hooks/useIntercom';
import { RadioTransceiverPanel } from './components/RadioTransceiverPanel';
import { ConnectionSecurityPanel } from './components/ConnectionSecurityPanel';
import { LanguageTabPanel } from './components/LanguageTabPanel';
import { HistoryTabPanel, formatDuration } from './components/HistoryTabPanel';
import { PWAInstallButton } from './components/PWAInstallButton';
import { resolveApiUrl } from './utils/serverUrl';
import { normalizeAsciiDigits } from './utils/normalizeInput';

export function isLightWindowActive(now: Date, lightStart: string, darkStart: string): boolean {
  const parseMin = (hhmm: string, fallback: number): number => {
    const parts = hhmm.split(':');
    const h = Number(parts[0]);
    const m = Number(parts[1]);
    if (Number.isNaN(h) || Number.isNaN(m)) return fallback;
    return Math.max(0, Math.min(1439, h * 60 + m));
  };
  const lightMin = parseMin(lightStart, 7 * 60);
  const darkMin = parseMin(darkStart, 19 * 60);
  const nowMin = now.getHours() * 60 + now.getMinutes();
  if (lightMin === darkMin) return false;
  if (lightMin < darkMin) {
    return nowMin >= lightMin && nowMin < darkMin;
  }
  return nowMin >= lightMin || nowMin < darkMin;
}

export default function App() {
  const [lang, setLang] = useState<LanguageCode>(() => {
    const saved = localStorage.getItem('wavelink_lang') as LanguageCode | null;
    return saved && saved in TRANSLATIONS ? saved : 'fa';
  });

  const [themeConfig, setThemeConfig] = useState<ThemeConfig>(() => {
    try {
      const saved = localStorage.getItem('wavelink_theme_config');
      if (saved) return JSON.parse(saved) as ThemeConfig;
    } catch {
      // ignore
    }
    const legacy = localStorage.getItem('wavelink_theme');
    return {
      mode: legacy === 'dark' ? 'dark' : legacy === 'light' ? 'light' : 'system',
      lightStart: '07:00',
      darkStart: '19:00',
    };
  });

  const [systemPrefersDark, setSystemPrefersDark] = useState<boolean>(() => {
    return typeof window !== 'undefined' && window.matchMedia
      ? window.matchMedia('(prefers-color-scheme: dark)').matches
      : false;
  });

  const [scheduleTick, setScheduleTick] = useState(0);

  const [activeTab, setActiveTab] = useState<AppTab>('radio');
  const [settingsOpen, setSettingsOpen] = useState(false);

  const [deviceName, setDeviceName] = useState<string>(() => {
    return localStorage.getItem('wavelink_device') || 'دکل ۱ - تکنسین';
  });
  const [avatarDataUrl, setAvatarDataUrl] = useState<string | undefined>(() => {
    return localStorage.getItem('wavelink_avatar') || undefined;
  });

  const [audioSettings, setAudioSettings] = useState<AudioSettings>(() => {
    try {
      const saved = localStorage.getItem('wavelink_audio');
      if (saved) {
        const parsed = JSON.parse(saved) as Partial<AudioSettings>;
        return {
          noiseSuppression: parsed.noiseSuppression ?? true,
          echoCancellation: parsed.echoCancellation ?? true,
          autoGainControl: parsed.autoGainControl ?? true,
          rogerBeep: parsed.rogerBeep ?? true,
          speakerGain: typeof parsed.speakerGain === 'number' ? parsed.speakerGain : 1.6,
          openMic: Boolean(parsed.openMic),
          voxEnabled: Boolean(parsed.voxEnabled),
          audioQuality: parsed.audioQuality ?? 'high',
          callAlertTone: parsed.callAlertTone ?? 'gentle',
          callAlertVolume: typeof parsed.callAlertVolume === 'number' ? parsed.callAlertVolume : 0.35,
          callAlertVibrate: parsed.callAlertVibrate ?? true,
        };
      }
    } catch {
      // ignore
    }
    return {
      noiseSuppression: true,
      echoCancellation: true,
      autoGainControl: true,
      rogerBeep: true,
      speakerGain: 1.6,
      openMic: false,
      voxEnabled: false,
      audioQuality: 'high',
      callAlertTone: 'gentle',
      callAlertVolume: 0.35,
      callAlertVibrate: true,
    };
  });

  const [cameraSettings, setCameraSettings] = useState<CameraSettings>(() => {
    try {
      const saved = localStorage.getItem('wavelink_camera_config');
      if (saved) {
        const parsed = JSON.parse(saved) as Partial<CameraSettings>;
        return {
          lensMode: parsed.lensMode ?? 'standard',
          zoomLevel: typeof parsed.zoomLevel === 'number' ? parsed.zoomLevel : 1.0,
          torchEnabled: Boolean(parsed.torchEnabled),
          flashMode: parsed.flashMode ?? (parsed.torchEnabled ? 'always-on' : 'off'),
          highResVideo: parsed.highResVideo ?? true,
          resolutionPreset: parsed.resolutionPreset,
          customRearDeviceId: parsed.customRearDeviceId,
        };
      }
    } catch {
      // ignore
    }
    return {
      lensMode: 'standard',
      zoomLevel: 1.0,
      torchEnabled: false,
      flashMode: 'off',
      highResVideo: true,
    };
  });

  // Bearer token kept strictly in React memory (never localStorage)
  const [authToken, setAuthToken] = useState<string | null>(null);
  const [authUser, setAuthUser] = useState<AuthUser | null>(null);

  const [screenLocked, setScreenLocked] = useState(false);
  const [sosAlertFrom, setSosAlertFrom] = useState<string | null>(null);
  const [inviteNeedsPass, setInviteNeedsPass] = useState(false);
  const [invitePassInput, setInvitePassInput] = useState('');
  const [showInvitePass, setShowInvitePass] = useState(false);

  const t = TRANSLATIONS[lang];
  const mobileCopy = MOBILE_COPY[lang];

  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = t.dir;
    localStorage.setItem('wavelink_lang', lang);
  }, [lang, t.dir]);

  useEffect(() => {
    if (!window.matchMedia) return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (e: MediaQueryListEvent) => setSystemPrefersDark(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    if (themeConfig.mode !== 'schedule') return;
    const id = window.setInterval(() => setScheduleTick((n) => n + 1), 30_000);
    return () => clearInterval(id);
  }, [themeConfig.mode]);

  const resolvedIsDark = (() => {
    if (themeConfig.mode === 'dark') return true;
    if (themeConfig.mode === 'light') return false;
    if (themeConfig.mode === 'system') return systemPrefersDark;
    // 'schedule'
    void scheduleTick;
    return !isLightWindowActive(new Date(), themeConfig.lightStart, themeConfig.darkStart);
  })();

  useEffect(() => {
    document.documentElement.classList.toggle('dark', resolvedIsDark);
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute('content', resolvedIsDark ? '#020617' : '#ffffff');
    }
    try {
      localStorage.setItem('wavelink_theme_config', JSON.stringify(themeConfig));
      localStorage.setItem('wavelink_theme', resolvedIsDark ? 'dark' : 'light');
    } catch {
      // ignore
    }
  }, [resolvedIsDark, themeConfig]);

  useEffect(() => {
    try {
      localStorage.setItem('wavelink_audio', JSON.stringify(audioSettings));
    } catch {
      // ignore
    }
  }, [audioSettings]);

  useEffect(() => {
    try {
      localStorage.setItem('wavelink_camera_config', JSON.stringify(cameraSettings));
    } catch {
      // ignore
    }
  }, [cameraSettings]);

  const handleDeviceNameChange = (name: string) => {
    setDeviceName(name);
    localStorage.setItem('wavelink_device', name);
    if (authToken) {
      void fetch(resolveApiUrl('/api/auth/device'), {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({ deviceName: name }),
      }).catch(() => {});
    }
  };

  const handleAvatarChange = (nextUrl: string | undefined) => {
    setAvatarDataUrl(nextUrl);
    try {
      if (nextUrl) {
        localStorage.setItem('wavelink_avatar', nextUrl);
      } else {
        localStorage.removeItem('wavelink_avatar');
      }
    } catch {
      // ignore storage quota
    }
  };

  const intercom = useIntercom({
    deviceName,
    avatarDataUrl,
    authToken,
    audioSettings,
    cameraSettings,
    onIncomingSos: (senderName) => {
      setSosAlertFrom(senderName);
    },
  });

  useEffect(() => {
    setInviteNeedsPass(false);
    setInvitePassInput('');
  }, [intercom.incomingCallInvite?.id]);

  // Keyboard Spacebar Push-To-Talk shortcut when not typing in an input
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || e.repeat) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'BUTTON') return;
      if ((intercom.connectionState === 'connected' || intercom.offlineConnected) && !audioSettings.openMic) {
        e.preventDefault();
        void intercom.startTalking();
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code !== 'Space') return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'BUTTON') return;
      if (!audioSettings.openMic) {
        intercom.stopTalking();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [audioSettings.openMic, intercom]);

  const isLinkReady = intercom.connectionState === 'connected' || intercom.offlineConnected;

  const navItems: Array<{ id: AppTab; label: string; icon: typeof Radio }> = [
    { id: 'radio', label: t.tabs.radio, icon: Radio },
    { id: 'history', label: mobileCopy.historyTab, icon: History },
    { id: 'language', label: t.tabs.language, icon: Languages },
  ];

  const handleAuthSuccess = (token: string, user: AuthUser) => {
    setAuthToken(token);
    setAuthUser(user);
    if (user.deviceName) {
      setDeviceName(user.deviceName);
      localStorage.setItem('wavelink_device', user.deviceName);
    }
  };

  return (
    <div className="min-h-screen overflow-x-clip bg-slate-100 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex flex-col">
      {/* Top Bar Contract: Safe-area aware mobile header + desktop nav */}
      <header className="sticky top-0 z-30 w-full pt-safe bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border-b border-slate-200 dark:border-slate-800">
        <div className="min-h-[54px] max-w-7xl mx-auto w-full px-3 sm:px-4 lg:px-8 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0 flex-1 lg:flex-initial">
            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              className="w-9 h-9 rounded-full overflow-hidden bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 flex items-center justify-center shrink-0"
              aria-label={mobileCopy.avatarTitle}
            >
              {avatarDataUrl ? (
                <img src={avatarDataUrl} alt={deviceName} className="w-full h-full object-cover" />
              ) : (
                <User className="w-4 h-4 text-slate-500" />
              )}
            </button>
            <span className="text-base sm:text-lg font-bold tracking-tight text-slate-900 dark:text-slate-100 truncate">
              {t.brand}
            </span>
          </div>

          <nav className="hidden lg:flex items-center gap-5 text-sm font-medium text-slate-600 dark:text-slate-400">
            {navItems.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`py-1 transition-colors whitespace-nowrap shrink-0 ${
                  activeTab === item.id
                    ? 'text-orange-600 font-bold border-b-2 border-orange-600'
                    : 'hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                {item.label}
              </button>
            ))}
          </nav>

          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            {isLinkReady ? (
              <div className="flex items-center gap-1 font-mono text-[11px] sm:text-xs font-bold text-emerald-700 dark:text-emerald-400 tabular-nums whitespace-nowrap">
                <Clock className="w-3.5 h-3.5 shrink-0" />
                <span>{formatDuration(intercom.sessionElapsedSec)}</span>
              </div>
            ) : null}
            <PWAInstallButton
              variant="header"
              label={mobileCopy.installBtn}
              iosLabel={mobileCopy.iosInstallBtn}
              iosTitle={mobileCopy.iosTitle}
              iosSteps={mobileCopy.iosSteps}
              closeLabel={mobileCopy.closeLabel}
            />
            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              className="min-h-[38px] min-w-[38px] rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 flex items-center justify-center shrink-0"
              aria-label={mobileCopy.avatarTitle}
            >
              <Settings className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => setScreenLocked(true)}
              aria-label={t.security.screenLock}
              className="min-h-[38px] min-w-[38px] px-2 sm:px-3 py-1.5 rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-semibold flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Lock className="w-3.5 h-3.5 shrink-0" />
              <span className="hidden sm:inline">{t.security.screenLock}</span>
            </button>
          </div>
        </div>
      </header>

      {/* Incoming Call Request / Ring Notification Banner */}
      {intercom.incomingCallInvite ? (
        <div className="bg-orange-600 text-white px-4 py-3 flex flex-col gap-2.5 shadow-md">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              {intercom.incomingCallInvite.fromAvatar ? (
                <img
                  src={intercom.incomingCallInvite.fromAvatar}
                  alt={intercom.incomingCallInvite.fromName}
                  className="w-10 h-10 rounded-full object-cover border-2 border-white shrink-0"
                />
              ) : (
                <BellRing className="w-5 h-5 shrink-0 animate-bounce" />
              )}
              <div className="min-w-0">
                <div className="text-xs font-bold opacity-90">{mobileCopy.radarIncomingTitle}</div>
                <div className="text-sm font-bold truncate">
                  {intercom.incomingCallInvite.fromName} · {intercom.incomingCallInvite.channelCode}
                </div>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={async () => {
                  setActiveTab('radio');
                  const res = await intercom.acceptCallInvite();
                  if (res.needsPasscode) {
                    setInviteNeedsPass(true);
                  }
                }}
                className="min-h-[38px] px-4 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs flex items-center gap-1.5 whitespace-nowrap"
              >
                <PhoneCall className="w-3.5 h-3.5" />
                <span>{mobileCopy.radarIncomingAccept}</span>
              </button>
              <button
                type="button"
                onClick={intercom.dismissCallInvite}
                className="min-h-[38px] px-3 py-1.5 rounded-xl bg-black/25 hover:bg-black/40 text-white font-bold text-xs whitespace-nowrap"
              >
                {mobileCopy.radarIncomingDecline}
              </button>
            </div>
          </div>

          {inviteNeedsPass ? (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                setActiveTab('radio');
                await intercom.acceptCallInvite(invitePassInput);
              }}
              className="flex flex-wrap items-center gap-2 bg-black/20 rounded-xl p-2"
            >
              <span className="text-xs font-semibold whitespace-nowrap">
                {mobileCopy.radarInviteNeedPass}
              </span>
              <div className="relative flex-1 min-w-[140px] flex items-center">
                <input
                  type={showInvitePass ? 'text' : 'password'}
                  value={invitePassInput}
                  onChange={(e) => setInvitePassInput(normalizeAsciiDigits(e.target.value))}
                  placeholder={t.connection.passcodePlaceholder}
                  required
                  minLength={4}
                  autoFocus
                  className="w-full min-h-[36px] px-3 pe-9 rounded-lg bg-white text-slate-900 font-mono text-xs"
                />
                <button
                  type="button"
                  onClick={() => setShowInvitePass((v) => !v)}
                  className="absolute end-1 min-h-[32px] min-w-[32px] flex items-center justify-center text-slate-500"
                >
                  {showInvitePass ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                </button>
              </div>
              <button
                type="submit"
                className="min-h-[36px] px-3.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold whitespace-nowrap"
              >
                {mobileCopy.radarIncomingAccept}
              </button>
            </form>
          ) : null}
        </div>
      ) : null}

      {/* Incoming Emergency SOS Banner */}
      {sosAlertFrom ? (
        <div className="bg-red-600 text-white px-4 py-3 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 font-bold text-sm">
            <ShieldAlert className="w-5 h-5 shrink-0" />
            <span>
              {t.media.sosBanner} {sosAlertFrom}
            </span>
          </div>
          <button
            type="button"
            onClick={() => setSosAlertFrom(null)}
            className="min-h-[36px] min-w-[36px] rounded-lg bg-white/20 flex items-center justify-center"
            aria-label="Dismiss"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      ) : null}

      {/* Main Content Area */}
      <main className="flex-1 w-full max-w-7xl mx-auto px-3 sm:px-4 lg:px-8 pt-3 sm:pt-4 pb-24 lg:pb-8 min-w-0">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 sm:gap-6 items-start">
          {/* Primary Column */}
          <div className="lg:col-span-8 lg:col-start-3 min-w-0">
            {activeTab === 'radio' ? (
              <RadioTransceiverPanel
                t={t}
                mobileCopy={mobileCopy}
                mode={intercom.mode}
                onSelectMode={intercom.setMode}
                connectionState={intercom.connectionState}
                channelCode={intercom.channelCode}
                passcode={intercom.passcode}
                deviceName={deviceName}
                avatarDataUrl={avatarDataUrl}
                peers={intercom.peers}
                rttMs={intercom.rttMs}
                sessionElapsedSec={intercom.sessionElapsedSec}
                sessionMaxPeers={intercom.sessionMaxPeers}
                isTalking={intercom.isTalking}
                micError={intercom.micError}
                connectError={intercom.connectError}
                spectrum={intercom.spectrum}
                receivingFrom={intercom.receivingFrom}
                uploadProgress={intercom.uploadProgress}
                incomingTransfers={intercom.incomingTransfers}
                onCancelUpload={intercom.cancelLargeMediaTransfer}
                onTypingPreview={(text, targetPeerId) => {
                  intercom.sendTransferPreview({
                    transferId: `typing-${intercom.myPeerId || 'self'}`,
                    kind: 'text',
                    active: Boolean(text.trim()),
                    previewText: text,
                    targetPeerId,
                  });
                }}
                audioSettings={audioSettings}
                onUpdateAudioSettings={(patch) =>
                  setAudioSettings((prev) => ({ ...prev, ...patch }))
                }
                cameraSettings={cameraSettings}
                onUpdateCameraSettings={(patch) =>
                  setCameraSettings((prev) => ({ ...prev, ...patch }))
                }
                offlineConnected={intercom.offlineConnected}
                isVideoCallActive={intercom.isVideoCallActive}
                callFacingMode={intercom.callFacingMode}
                onSetCallFacingMode={intercom.setCallFacingMode}
                localVideoStream={intercom.localVideoStream}
                remoteVideoStreams={intercom.remoteVideoStreams}
                remoteVideoFrames={intercom.remoteVideoFrames}
                callCameraInfo={intercom.callCameraInfo}
                onToggleVideoCall={intercom.toggleVideoCall}
                onFlipCallCamera={intercom.flipCallCamera}
                onToggleOpenMic={() =>
                  setAudioSettings((prev) => ({
                    ...prev,
                    openMic: !prev.openMic,
                    voxEnabled: !prev.openMic ? false : prev.voxEnabled,
                  }))
                }
                onToggleVox={() =>
                  setAudioSettings((prev) => ({
                    ...prev,
                    voxEnabled: !prev.voxEnabled,
                    openMic: !prev.voxEnabled ? false : prev.openMic,
                  }))
                }
                onConnect={intercom.connect}
                onDisconnect={() => {
                  intercom.disconnect();
                  intercom.closeOfflineDirect();
                }}
                onStartTalking={intercom.startTalking}
                onStopTalking={intercom.stopTalking}
                messages={intercom.messages}
                onSendText={async (text, targetPeerId) => {
                  await intercom.sendMessage({ kind: 'text', text, targetPeerId });
                }}
                onSendStatus={async (statusCode, label, targetPeerId) => {
                  await intercom.sendMessage({ kind: 'status', statusCode, text: label, targetPeerId });
                }}
                onSendSos={async () => {
                  await intercom.sendMessage({ kind: 'sos', text: t.radio.sosButton });
                }}
                onSendQuickPhoto={async (imageDataUrl, caption, targetPeerId) => {
                  await intercom.sendMessage({ kind: 'photo', imageDataUrl, caption, targetPeerId });
                }}
                onSendQuickLargeMedia={async (file, fileName, kind, caption, targetPeerId) => {
                  await intercom.sendLargeMediaFile(file, fileName, kind, caption, targetPeerId);
                }}
                onLockScreen={() => setScreenLocked(true)}
                radarPeers={intercom.radarPeers}
                onRescanRadar={intercom.rescanRadar}
                trustedContacts={intercom.trustedContacts}
                onConnectTrusted={intercom.connectTrustedContact}
                onRemoveTrusted={intercom.removeTrustedContact}
                onSendCallRequest={intercom.sendCallRequest}
                onOpenWifiSettings={intercom.openSystemWifiSettings}
                offlineRole={intercom.offlineRole}
                offlineOfferCode={intercom.offlineOfferCode}
                offlineAnswerCode={intercom.offlineAnswerCode}
                offlineGenerating={intercom.offlineGenerating}
                onStartOfflineHost={intercom.startOfflineHost}
                onJoinOfflineHost={intercom.joinOfflineHost}
                onCompleteOfflineHost={intercom.completeOfflineHost}
                onCloseOfflineDirect={intercom.closeOfflineDirect}
              />
            ) : null}

            {activeTab === 'history' ? (
              <HistoryTabPanel
                mobileCopy={mobileCopy}
                historyEntries={intercom.historyEntries}
                trustedContacts={intercom.trustedContacts}
                onClearHistory={intercom.clearHistory}
                onReconnectTrusted={async (contact) => {
                  const ok = await intercom.connectTrustedContact(contact);
                  if (ok) setActiveTab('radio');
                  return ok;
                }}
              />
            ) : null}

            {activeTab === 'language' ? (
              <LanguageTabPanel
                t={t}
                currentLang={lang}
                onSelectLanguage={(next) => setLang(next)}
              />
            ) : null}
          </div>
        </div>
      </main>

      {/* Mobile Fixed Bottom 3-Tab Bar */}
      <nav className="lg:hidden fixed bottom-0 left-0 right-0 z-40 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border-t border-slate-200 dark:border-slate-800 pb-safe">
        <div className="grid grid-cols-3 items-center h-16">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`min-h-[48px] flex flex-col items-center justify-center gap-1 transition-colors ${
                  active
                    ? 'text-orange-600'
                    : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                <Icon className="w-[21px] h-[21px]" />
                <span className="text-[10px] font-semibold tracking-tight whitespace-nowrap truncate max-w-full px-1">
                  {item.label}
                </span>
              </button>
            );
          })}
        </div>
      </nav>

      {/* Device Profile, Theme & Audio Preferences Modal */}
      {settingsOpen ? (
        <div className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="w-full max-w-xl bg-slate-100 dark:bg-slate-950 rounded-t-3xl sm:rounded-3xl border border-slate-200 dark:border-slate-800 max-h-[90vh] flex flex-col overflow-hidden shadow-2xl">
            <div className="px-4 py-3 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <div className="flex items-center gap-2 font-bold text-sm text-slate-900 dark:text-slate-100">
                <Settings className="w-4 h-4 text-orange-600" />
                <span>{deviceName}</span>
              </div>
              <button
                type="button"
                onClick={() => setSettingsOpen(false)}
                className="min-h-[38px] min-w-[38px] rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 flex items-center justify-center"
                aria-label={mobileCopy.closeLabel}
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-4 overflow-y-auto">
              <ConnectionSecurityPanel
                t={t}
                mobileCopy={mobileCopy}
                mode={intercom.mode}
                deviceName={deviceName}
                onChangeDeviceName={handleDeviceNameChange}
                avatarDataUrl={avatarDataUrl}
                onChangeAvatar={handleAvatarChange}
                audioSettings={audioSettings}
                onUpdateAudioSettings={(patch) =>
                  setAudioSettings((prev) => ({ ...prev, ...patch }))
                }
                cameraSettings={cameraSettings}
                onUpdateCameraSettings={(patch) =>
                  setCameraSettings((prev) => ({ ...prev, ...patch }))
                }
                themeConfig={themeConfig}
                onUpdateThemeConfig={(patch) =>
                  setThemeConfig((prev) => ({ ...prev, ...patch }))
                }
                authUser={authUser}
                onAuthSuccess={handleAuthSuccess}
                onSignOut={() => {
                  setAuthToken(null);
                  setAuthUser(null);
                }}
                onQuickJoinChannel={(code) => {
                  intercom.setChannelCode(code);
                  setSettingsOpen(false);
                  setActiveTab('radio');
                }}
                onLockScreen={() => {
                  setSettingsOpen(false);
                  setScreenLocked(true);
                }}
              />
            </div>
          </div>
        </div>
      ) : null}

      {/* Pocket / Tower Screen Lock Overlay */}
      {screenLocked ? (
        <div className="fixed inset-0 z-50 bg-slate-950/95 text-white flex flex-col items-center justify-center p-6 text-center gap-6">
          <div className="w-20 h-20 rounded-full bg-slate-800 border border-slate-700 flex items-center justify-center">
            <Lock className="w-9 h-9 text-orange-500" />
          </div>
          <div className="max-w-xs flex flex-col gap-2">
            <h2 className="text-lg font-bold">{t.security.screenLock}</h2>
            <p className="text-sm text-slate-400">{t.security.unlockPrompt}</p>
          </div>
          <button
            type="button"
            onClick={() => setScreenLocked(false)}
            className="min-h-[52px] px-8 py-3 rounded-2xl bg-orange-600 hover:bg-orange-700 active:scale-95 text-white font-bold text-sm flex items-center gap-2 transition-all"
          >
            <Unlock className="w-5 h-5" />
            <span>{t.security.unlockScreen}</span>
          </button>
        </div>
      ) : null}
    </div>
  );
}
