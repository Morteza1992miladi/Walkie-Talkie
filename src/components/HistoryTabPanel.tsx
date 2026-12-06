import { Clock, Globe, History, PhoneCall, Trash2, User, Users, Video, Wifi } from 'lucide-react';
import type { CallHistoryEntry, TrustedContact } from '../types/intercom';
import type { MobileCopy } from '../i18n/mobileCopy';

interface HistoryTabPanelProps {
  mobileCopy: MobileCopy;
  historyEntries: CallHistoryEntry[];
  trustedContacts: TrustedContact[];
  onClearHistory: () => void;
  onReconnectTrusted: (contact: TrustedContact) => Promise<boolean>;
}

export function formatDuration(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  if (h > 0) {
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function HistoryTabPanel({
  mobileCopy,
  historyEntries,
  trustedContacts,
  onClearHistory,
  onReconnectTrusted,
}: HistoryTabPanelProps) {
  return (
    <div className="flex flex-col gap-4">
      <section className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <History className="w-5 h-5 text-orange-600" />
            <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
              {mobileCopy.historyTab}
            </h2>
          </div>
          {historyEntries.length > 0 ? (
            <button
              type="button"
              onClick={onClearHistory}
              className="min-h-[38px] px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-red-50 dark:hover:bg-red-950/40 text-slate-700 dark:text-slate-300 hover:text-red-600 text-xs font-semibold flex items-center gap-1.5"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>{mobileCopy.historyClearBtn}</span>
            </button>
          ) : null}
        </div>

        {historyEntries.length === 0 ? (
          <div className="py-12 flex flex-col items-center justify-center gap-2 text-center text-slate-500 dark:text-slate-400">
            <Clock className="w-8 h-8 opacity-40" />
            <p className="text-sm">{mobileCopy.historyEmpty}</p>
          </div>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {historyEntries.map((entry) => {
              const matchingTrusted = trustedContacts.find((c) => c.channelCode === entry.channelCode);
              const firstParticipant = entry.participants[0];
              const namesJoined = entry.participants.map((p) => p.name).join('، ');
              return (
                <article key={entry.id} className="py-3 flex flex-col gap-2">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      {firstParticipant?.avatarDataUrl ? (
                        <img
                          src={firstParticipant.avatarDataUrl}
                          alt={firstParticipant.name}
                          className="w-11 h-11 rounded-full object-cover border border-slate-200 dark:border-slate-700 shrink-0"
                        />
                      ) : (
                        <div className="w-11 h-11 rounded-full bg-slate-100 dark:bg-slate-800 flex items-center justify-center text-slate-600 dark:text-slate-300 shrink-0">
                          {entry.sessionType === 'group' ? (
                            <Users className="w-5 h-5 text-orange-600" />
                          ) : (
                            <User className="w-5 h-5" />
                          )}
                        </div>
                      )}
                      <div className="min-w-0">
                        <div className="text-sm font-bold text-slate-900 dark:text-slate-100 truncate">
                          {namesJoined || entry.channelCode}
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                          <span className="font-mono font-semibold">{entry.channelCode}</span>
                          <span aria-hidden="true">·</span>
                          <span>
                            {entry.sessionType === 'group'
                              ? `${mobileCopy.historyGroup} (${entry.maxTotalParticipants} ${mobileCopy.historyParticipants})`
                              : mobileCopy.historyOneToOne}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="inline-flex items-center gap-1">
                            {entry.mode === 'hotspot' ? <Wifi className="w-3 h-3" /> : <Globe className="w-3 h-3" />}
                            {entry.mode === 'hotspot' ? 'Wi-Fi' : 'Internet'}
                          </span>
                          {entry.hadVideo ? (
                            <>
                              <span aria-hidden="true">·</span>
                              <Video className="w-3.5 h-3.5 text-orange-600" />
                            </>
                          ) : null}
                        </div>
                      </div>
                    </div>

                    <div className="text-end shrink-0">
                      <div className="font-mono text-sm font-bold text-slate-900 dark:text-slate-100">
                        {formatDuration(entry.durationSec)}
                      </div>
                      <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                        {new Date(entry.startedAt).toLocaleString([], {
                          month: 'short',
                          day: 'numeric',
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </div>
                    </div>
                  </div>

                  {matchingTrusted ? (
                    <button
                      type="button"
                      onClick={() => void onReconnectTrusted(matchingTrusted)}
                      className="self-end min-h-[36px] px-3 py-1 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center gap-1.5 whitespace-nowrap"
                    >
                      <PhoneCall className="w-3.5 h-3.5" />
                      <span>{mobileCopy.historyReconnectBtn}</span>
                    </button>
                  ) : null}
                </article>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
