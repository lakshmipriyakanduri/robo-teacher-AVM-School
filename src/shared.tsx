import { useEffect, useState } from "react";
import { ApiError, type LessonLang } from "./api";

export const errMsg = (x: unknown) => (x instanceof ApiError ? x.message : "Network problem. Try again.");
export const LANGS: { id: LessonLang; label: string }[] = [{ id: "en", label: "English" }, { id: "te", label: "తెలుగు" }, { id: "hi", label: "हिन्दी" }];

/** The student's chosen language is remembered on this device only (a convenience; everything works without it). */
export function useLang(): [LessonLang, (l: LessonLang) => void] {
  const [lang, set] = useState<LessonLang>(() => {
    try { const v = localStorage.getItem("rt:lang"); if (v === "te" || v === "hi" || v === "en") return v; } catch {}
    return "en";
  });
  return [lang, (l) => { set(l); try { localStorage.setItem("rt:lang", l); } catch {} }];
}

export function LangPicker({ lang, onChange }: { lang: LessonLang; onChange: (l: LessonLang) => void }) {
  return (
    <div className="langs" role="group" aria-label="Language">
      {LANGS.map((l) => <button key={l.id} className={`btn alt sm${lang === l.id ? " on" : ""}`} aria-pressed={lang === l.id} onClick={() => onChange(l.id)}>{l.label}</button>)}
    </div>
  );
}

const SPEECH: Record<LessonLang, string> = { en: "en-IN", te: "te-IN", hi: "hi-IN" };
const canSpeak = (l: LessonLang) => {
  try { return "speechSynthesis" in window && speechSynthesis.getVoices().some((v) => v.lang.toLowerCase().replace("_", "-").startsWith(l)); } catch { return false; }
};

/** 🔊 button. Hidden when this device has no voice for the language (many phones have no Telugu voice). */
export function Speak({ text, lang }: { text: string; lang: LessonLang }) {
  const [ok, setOk] = useState(() => canSpeak(lang));
  const [on, setOn] = useState(false);
  useEffect(() => {
    setOk(canSpeak(lang));
    const h = () => setOk(canSpeak(lang));
    try { speechSynthesis.addEventListener("voiceschanged", h); } catch {}
    return () => { try { speechSynthesis.removeEventListener("voiceschanged", h); speechSynthesis.cancel(); } catch {} };
  }, [lang, text]);
  if (!ok) return null;
  const toggle = () => {
    try {
      if (on) { speechSynthesis.cancel(); setOn(false); return; }
      speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = SPEECH[lang]; u.rate = 0.9;
      u.onend = u.onerror = () => setOn(false);
      setOn(true); speechSynthesis.speak(u);
    } catch { setOn(false); }
  };
  return <button className="btn say sm" onClick={toggle} aria-label={on ? "Stop reading" : "Read aloud"}>{on ? "⏹ Stop" : "🔊 Listen"}</button>;
}
