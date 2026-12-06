import { useEffect, useState } from 'react';
import {
  Camera,
  Languages,
  Lock,
  Radio,
  Shield,
  ShieldAlert,
  Unlock,
  User,
  X,
} from 'lucide-react';
import type { AppTab, AudioSettings, AuthUser, LanguageCode } from './types/intercom';
import { TRANSLATIONS } from './i18n/translations';
import { MOBILE_COPY } from './i18n/mobileCopy';
import { useIntercom } from './hooks/useIntercom';
import { RadioTransceiverPanel } from './components/RadioTransceiverPanel';
import { CameraMediaPanel } from './components/CameraMediaPanel';
import { ConnectionSecurityPanel } from './components/ConnectionSecurityPanel';
import { LanguageTabPanel } from './components/LanguageTabPanel';
import { PWAInstallButton } from './components/PWAInstallButton';
import { resolveApiUrl } from './utils/serverUrl';

export default function App() {
  const [lang, setLang] = useState<LanguageCode>(() => {
    const saved = localStorage.getItem('wavelink_lang') as LanguageCode | null;
    return saved && saved in TRANSLATIONS ? saved : 'fa';
  });

  const [isDark, setIsDark] = useState<boolean>(() => {
    return localStorage.getItem('wavelink_theme') === 'dark';
  });

  const [activeTab, setActiveTab] = useState<AppTab>('radio');
  const [deviceName, setDeviceName] = useState<string>(() => {
    return localStorage.getItem('wavelink_device') || 'دکل ۱ - تکنسین';
  });
  const [avatarDataUrl, setAvatarDataUrl] = useState<string | undefined>(() => {
    return localStorage.getItem('wavelink_avatar') || undefined;
  });

  const [audioSettings, setAudioSettings] = useState<AudioSettings>(() => {
    try {
      const saved = localStorage.getItem('wavelink_audio');
      if (saved) return JSON.parse(saved) as AudioSettings;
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
    };
  });

  // Bearer token kept strictly in React memory (never localStorage)
  const [authToken, setAuthToken] = useState<string | null>(null);
  const [authUser, setAuthUser] = useState<AuthUser | null>(null);

  const [screenLocked, setScreenLocked] = useState(false);
  const [sosAlertFrom, setSosAlertFrom] = useState<string | null>(null);

  const t = TRANSLATIONS[lang];
  const mobileCopy = MOBILE_COPY[lang];

  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = t.dir;
    localStorage.setItem('wavelink_lang', lang);
  }, [lang, t.dir]);

  useEffect(() => {
    if (isDark) {
      document.documentElement.classList.add('dark');
      localStorage.setItem('wavelink_theme', 'dark');
    } else {
      document.documentElement.classList.remove('dark');
      localStorage.setItem('wavelink_theme', 'light');
    }
  }, [isDark]);

  useEffect(() => {
    try {
      localStorage.setItem('wavelink_audio', JSON.stringify(audioSettings));
    } catch {
      // ignore
    }
  }, [audioSettings]);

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
    onIncomingSos: (senderName) => {
      setSosAlertFrom(senderName);
    },
  });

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
    { id: 'media', label: t.tabs.media, icon: Camera },
    { id: 'security', label: t.tabs.security, icon: Shield },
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
    <div className="min-h-screen bg-slate-100 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex flex-col">
      {/* Top Bar Contract: Brand wordmark — Desktop nav links — Primary action */}
      <header className="sticky top-0 z-30 h-[52px] bg-white/90 dark:bg-slate-900/90 backdrop-blur-md border-b border-slate-200 dark:border-slate-800 px-4 lg:px-8 flex items-center justify-between gap-4">
        <div className="flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => setActiveTab('security')}
            className="w-8 h-8 rounded-full overflow-hidden bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 flex items-center justify-center shrink-0"
            aria-label={mobileCopy.avatarTitle}
          >
            {avatarDataUrl ? (
              <img src={avatarDataUrl} alt={deviceName} className="w-full h-full object-cover" />
            ) : (
              <User className="w-4 h-4 text-slate-500" />
            )}
          </button>
          <span className="text-lg font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap shrink-0">
            {t.brand}
          </span>
        </div>

        <nav className="hidden lg:flex items-center gap-6 text-sm font-medium text-slate-600 dark:text-slate-400">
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

        <div className="flex items-center gap-2 shrink-0">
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
            onClick={() => setScreenLocked(true)}
            className="min-h-[38px] px-3.5 py-1.5 rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <Lock className="w-3.5 h-3.5" />
            <span>{t.security.screenLock}</span>
          </button>
        </div>
      </header>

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
      <main className="flex-1 w-full max-w-7xl mx-auto px-4 lg:px-8 pt-4 pb-24 lg:pb-8">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Primary Column */}
          <div
            className={`${
              activeTab === 'radio' || activeTab === 'media'
                ? 'lg:col-span-6'
                : 'lg:col-span-8 lg:col-start-3'
            }`}
          >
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
                isTalking={intercom.isTalking}
                micError={intercom.micError}
                connectError={intercom.connectError}
                spectrum={intercom.spectrum}
                receivingFrom={intercom.receivingFrom}
                audioSettings={audioSettings}
                offlineConnected={intercom.offlineConnected}
                isVideoCallActive={intercom.isVideoCallActive}
                localVideoStream={intercom.localVideoStream}
                remoteVideoStreams={intercom.remoteVideoStreams}
                remoteVideoFrames={intercom.remoteVideoFrames}
                onToggleVideoCall={intercom.toggleVideoCall}
                onFlipCallCamera={intercom.flipCallCamera}
                onToggleOpenMic={() =>
                  setAudioSettings((prev) => ({ ...prev, openMic: !prev.openMic }))
                }
                onConnect={intercom.connect}
                onDisconnect={() => {
                  intercom.disconnect();
                  intercom.closeOfflineDirect();
                }}
                onStartTalking={intercom.startTalking}
                onStopTalking={intercom.stopTalking}
                onSendStatus={async (statusCode, label) => {
                  await intercom.sendMessage({ kind: 'status', statusCode, text: label });
                }}
                onSendSos={async () => {
                  await intercom.sendMessage({ kind: 'sos', text: t.radio.sosButton });
                }}
                onOpenSecurityTab={() => setActiveTab('security')}
                onOpenCameraTab={() => setActiveTab('media')}
              />
            ) : null}

            {activeTab === 'media' ? (
              <CameraMediaPanel
                t={t}
                mobileCopy={mobileCopy}
                isConnected={isLinkReady}
                messages={intercom.messages}
                onSendPhoto={async (imageDataUrl, caption) => {
                  await intercom.sendMessage({ kind: 'photo', imageDataUrl, caption });
                }}
                onSendVideo={async (videoDataUrl, caption) => {
                  await intercom.sendMessage({ kind: 'video', videoDataUrl, caption });
                }}
                onSendText={async (text) => {
                  await intercom.sendMessage({ kind: 'text', text });
                }}
              />
            ) : null}

            {activeTab === 'security' ? (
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
                authUser={authUser}
                onAuthSuccess={handleAuthSuccess}
                onSignOut={() => {
                  setAuthToken(null);
                  setAuthUser(null);
                }}
                onQuickJoinChannel={(code) => {
                  intercom.setChannelCode(code);
                  setActiveTab('radio');
                }}
                isDark={isDark}
                onToggleTheme={() => setIsDark((d) => !d)}
                onLockScreen={() => setScreenLocked(true)}
                offlineRole={intercom.offlineRole}
                offlineOfferCode={intercom.offlineOfferCode}
                offlineAnswerCode={intercom.offlineAnswerCode}
                offlineConnected={intercom.offlineConnected}
                offlineGenerating={intercom.offlineGenerating}
                onStartOfflineHost={intercom.startOfflineHost}
                onJoinOfflineHost={intercom.joinOfflineHost}
                onCompleteOfflineHost={intercom.completeOfflineHost}
                onCloseOfflineDirect={intercom.closeOfflineDirect}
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

          {/* Desktop Companion Column */}
          {activeTab === 'radio' || activeTab === 'media' ? (
            <div className="hidden lg:block lg:col-span-6">
              {activeTab === 'radio' ? (
                <CameraMediaPanel
                  t={t}
                  mobileCopy={mobileCopy}
                  isConnected={isLinkReady}
                  messages={intercom.messages}
                  onSendPhoto={async (imageDataUrl, caption) => {
                    await intercom.sendMessage({ kind: 'photo', imageDataUrl, caption });
                  }}
                  onSendVideo={async (videoDataUrl, caption) => {
                    await intercom.sendMessage({ kind: 'video', videoDataUrl, caption });
                  }}
                  onSendText={async (text) => {
                    await intercom.sendMessage({ kind: 'text', text });
                  }}
                />
              ) : (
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
                  authUser={authUser}
                  onAuthSuccess={handleAuthSuccess}
                  onSignOut={() => {
                    setAuthToken(null);
                    setAuthUser(null);
                  }}
                  onQuickJoinChannel={(code) => {
                    intercom.setChannelCode(code);
                    setActiveTab('radio');
                  }}
                  isDark={isDark}
                  onToggleTheme={() => setIsDark((d) => !d)}
                  onLockScreen={() => setScreenLocked(true)}
                  offlineRole={intercom.offlineRole}
                  offlineOfferCode={intercom.offlineOfferCode}
                  offlineAnswerCode={intercom.offlineAnswerCode}
                  offlineConnected={intercom.offlineConnected}
                  offlineGenerating={intercom.offlineGenerating}
                  onStartOfflineHost={intercom.startOfflineHost}
                  onJoinOfflineHost={intercom.joinOfflineHost}
                  onCompleteOfflineHost={intercom.completeOfflineHost}
                  onCloseOfflineDirect={intercom.closeOfflineDirect}
                />
              )}
            </div>
          ) : null}
        </div>
      </main>

      {/* Mobile Fixed Bottom Tab Bar */}
      <nav className="lg:hidden fixed bottom-0 left-0 right-0 z-40 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border-t border-slate-200 dark:border-slate-800 pb-safe">
        <div className="grid grid-cols-4 items-center h-16">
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
                <Icon className="w-[22px] h-[22px]" />
                <span className="text-[11px] font-semibold tracking-tight whitespace-nowrap">
                  {item.label}
                </span>
              </button>
            );
          })}
        </div>
      </nav>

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
