import { useState } from 'react';
import { Check, Languages, Search } from 'lucide-react';
import type { LanguageCode } from '../types/intercom';
import { LANGUAGE_LIST, type TranslationDict } from '../i18n/translations';

interface LanguageTabPanelProps {
  t: TranslationDict;
  currentLang: LanguageCode;
  onSelectLanguage: (lang: LanguageCode) => void;
}

export function LanguageTabPanel({
  t,
  currentLang,
  onSelectLanguage,
}: LanguageTabPanelProps) {
  const [query, setQuery] = useState('');
  const cleaned = query.trim().toLowerCase();
  const filtered = cleaned
    ? LANGUAGE_LIST.filter(
        (item) =>
          item.nativeName.toLowerCase().includes(cleaned) ||
          item.langName.toLowerCase().includes(cleaned) ||
          item.code.toLowerCase().includes(cleaned),
      )
    : LANGUAGE_LIST;

  return (
    <section className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 flex flex-col gap-4">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-xl bg-orange-600/10 text-orange-600 flex items-center justify-center shrink-0">
            <Languages className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
              {t.languageTab.title}
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              {t.languageTab.subtitle}
            </p>
          </div>
        </div>
        <span className="font-mono text-xs font-bold text-slate-500 dark:text-slate-400 shrink-0 tabular-nums">
          {LANGUAGE_LIST.length}
        </span>
      </div>

      <div className="relative flex items-center">
        <Search className="w-4 h-4 text-slate-400 absolute start-3.5 pointer-events-none" />
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search language / جستجوی زبان..."
          className="w-full min-h-[42px] ps-10 pe-3.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-orange-600"
        />
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        {filtered.map((item) => {
          const active = item.code === currentLang;
          return (
            <button
              key={item.code}
              type="button"
              onClick={() => onSelectLanguage(item.code)}
              className={`min-h-[54px] px-4 py-2.5 rounded-xl border text-start flex items-center justify-between gap-3 transition-all active:scale-[0.98] ${
                active
                  ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 border-slate-900 dark:border-slate-100'
                  : 'bg-slate-50 dark:bg-slate-800/60 text-slate-900 dark:text-slate-100 border-slate-200 dark:border-slate-700 hover:border-slate-300 dark:hover:border-slate-600'
              }`}
            >
              <div className="flex flex-col min-w-0">
                <span className="font-bold text-sm truncate">{item.nativeName}</span>
                <span
                  className={`text-xs ${
                    active ? 'text-slate-300 dark:text-slate-600' : 'text-slate-500 dark:text-slate-400'
                  }`}
                >
                  {item.langName} · {item.dir.toUpperCase()}
                </span>
              </div>
              {active ? <Check className="w-5 h-5 text-orange-500 shrink-0" /> : null}
            </button>
          );
        })}
      </div>
    </section>
  );
}
