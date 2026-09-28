import { useCallback, useEffect, useRef, useState } from "react";
import { companyContact, helpContent, helpTopicIds, type HelpTopicId } from "$lib/help-content";
import { useI18n } from "$lib/i18n-react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { emitTo, listen } from "@tauri-apps/api/event";
import { HELP_WINDOW_EVENT, HELP_WINDOW_READY, type HelpWindowState } from "$lib/help-window";
import { listenSystemTheme } from "$lib/system-theme";
import { recordUiErrorDiagnosticEvent } from "$lib/tauri-commands";
import type { ThemeMode } from "$lib/types";
import "./help-center.css";

export default function HelpCenter() {
  const { locale, setLocale } = useI18n();
  const query = new URLSearchParams(window.location.search);
  const initialTopic = query.get("topic") as HelpTopicId;
  const copy = helpContent[locale];
  const [selected, setSelected] = useState<HelpTopicId>(helpTopicIds.includes(initialTopic) ? initialTopic : "start");
  const [theme, setTheme] = useState<ThemeMode>(() => {
    const value = query.get("theme");
    return value === "dark" || value === "light" ? value : "system";
  });
  const [dark, setDark] = useState(() => window.matchMedia("(prefers-color-scheme: dark)").matches);
  const [copyResult, setCopyResult] = useState<{ field: keyof typeof companyContact; ok: boolean } | null>(null);
  const [copying, setCopying] = useState(false);
  const article = useRef<HTMLElement>(null);
  const topic = copy.topics[selected];
  const navigate = useCallback((id: HelpTopicId) => {
    setSelected(id);
    article.current?.scrollTo({ top: 0 });
    setCopyResult(null);
  }, []);

  useEffect(() => {
    const initialLocale = new URLSearchParams(window.location.search).get("locale");
    if (initialLocale === "zh-CN" || initialLocale === "en") setLocale(initialLocale);
    let disposed = false;
    let stop: (() => void) | undefined;
    void listen<HelpWindowState>(HELP_WINDOW_EVENT, ({ payload }) => {
      setLocale(payload.locale);
      setTheme(payload.theme);
      if (payload.topic) navigate(payload.topic);
    }).then(async unlisten => {
      if (disposed) { unlisten(); return; }
      stop = unlisten;
      await emitTo("main", HELP_WINDOW_READY);
    }).catch(error => recordUiErrorDiagnosticEvent("general", error));
    return () => { disposed = true; stop?.(); };
  }, [setLocale, navigate]);

  useEffect(() => listenSystemTheme(setDark), []);
  useEffect(() => {
    void getCurrentWindow().setTheme(theme === "system" ? null : theme)
      .catch(error => recordUiErrorDiagnosticEvent("general", error));
  }, [theme]);
  useEffect(() => {
    document.documentElement.style.colorScheme = (theme === "system" ? dark : theme === "dark") ? "dark" : "light";
  }, [theme, dark]);

  async function copyContact(field: keyof typeof companyContact) {
    setCopying(true);
    setCopyResult(null);
    try {
      await navigator.clipboard.writeText(companyContact[field]);
      setCopyResult({ field, ok: true });
    } catch {
      setCopyResult({ field, ok: false });
    } finally {
      setCopying(false);
    }
  }

  return <div className="help-window">
      <div className="help-layout">
        <nav className="help-nav" aria-label={copy.contents}>
          {helpTopicIds.map(id => <button key={id} type="button" aria-current={selected === id ? "page" : undefined}
            aria-controls="help-article" onClick={() => navigate(id)} onKeyDown={event => {
              const index = helpTopicIds.indexOf(id);
              const next = event.key === "ArrowDown" ? Math.min(index + 1, helpTopicIds.length - 1)
                : event.key === "ArrowUp" ? Math.max(index - 1, 0)
                : event.key === "Home" ? 0 : event.key === "End" ? helpTopicIds.length - 1 : null;
              if (next === null) return;
              event.preventDefault();
              navigate(helpTopicIds[next]);
              event.currentTarget.parentElement?.querySelectorAll("button")[next]?.focus();
            }}>{copy.topics[id].title}</button>)}
        </nav>
        <article ref={article} className="help-article" id="help-article" tabIndex={0} aria-labelledby="help-topic-title">
          <h1 id="help-topic-title">{topic.title}</h1>
          <p className="help-intro">{topic.intro}</p>
          {selected === "support" && <>
            <dl className="help-contacts">
              {(["phone", "email", "website"] as const).map(field => <div key={field}>
                <dt>{copy[field]}</dt><dd>{companyContact[field]}</dd>
                <dd><button className="help-copy-button" type="button" disabled={copying}
                  aria-label={`${copy.copy} ${copy[field]}`} onClick={() => void copyContact(field)}>
                  {copyResult?.ok && copyResult.field === field ? copy.copied : copy.copy}
                </button></dd>
              </div>)}
            </dl>
            <p className={`help-copy-status ${copyResult && !copyResult.ok ? "text-error" : ""}`} role="status">
              {copyResult ? (copyResult.ok ? `${copy[copyResult.field]} · ${copy.copied}` : copy.copyFailed) : ""}
            </p>
          </>}
          {topic.sections.map(section => <section className="help-section" key={section.title}>
            <h2>{section.title}</h2>
            {section.paragraphs?.map(paragraph => <p key={paragraph}>{paragraph}</p>)}
            {section.steps && <ol>{section.steps.map(step => <li key={step}>{step}</li>)}</ol>}
          </section>)}
        </article>
      </div>
  </div>;
}
