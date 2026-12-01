/**
 * Микрофон: запись голоса (MediaRecorder) до минуты → base64 для /api/assist. Escape отменяет запись (и не закрывает лист),
 * видно, что идёт запись: таймер и «Стоп». MicButton — кнопка в поле: надиктовал — текст встаёт в поле и проходит ту же проверку.
 */
import { useEffect, useRef, useState } from 'react';
import { ApiError } from '../lib/api';
import { useAiOn } from '../lib/ai';
import { dictate, toB64, type AssistContext } from '../lib/assist';
import { buzz } from '../lib/motion';
import { Icon } from './Icon';
import { useToast } from './Toasts';

export const MAX_SEC = 60;
export const canRecord = () => typeof window !== 'undefined' && 'MediaRecorder' in window && !!navigator.mediaDevices?.getUserMedia;
export const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
export type RecState = 'idle' | 'rec' | 'busy';

/** запись голоса: start → (stop → onAudio) | cancel; одна запись за раз */
export function useRecorder(onAudio: (audio: { data: string; mime: string }) => Promise<void>) {
  const toast = useToast(), [state, setState] = useState<RecState>('idle'), [sec, setSec] = useState(0);
  const rec = useRef<MediaRecorder | null>(null), chunks = useRef<Blob[]>([]), timer = useRef(0), dropped = useRef(false), cb = useRef(onAudio);
  cb.current = onAudio;
  const cleanup = () => { clearInterval(timer.current); rec.current?.stream.getTracks().forEach(t => t.stop()); };
  useEffect(() => () => { dropped.current = true; cleanup(); }, []);
  // Escape во время записи — отмена; перехватываем раньше листа, чтобы он не закрылся
  useEffect(() => {
    if (state !== 'rec') return;
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); cancel(); } };
    window.addEventListener('keydown', k, true);
    return () => window.removeEventListener('keydown', k, true);
  }, [state]); // eslint-disable-line react-hooks/exhaustive-deps
  const start = async () => {
    if (state !== 'idle') return;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const type = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm'].find(t => MediaRecorder.isTypeSupported?.(t));
      const r = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
      chunks.current = []; dropped.current = false;
      r.ondataavailable = e => { if (e.data.size) chunks.current.push(e.data); };
      r.onstop = async () => {
        cleanup();
        if (dropped.current) { setState('idle'); return; }
        const blob = new Blob(chunks.current, { type: r.mimeType || type || 'audio/mp4' });
        if (blob.size < 2000) { setState('idle'); toast('Слишком коротко — скажи ещё раз', { err: true }); return; }
        setState('busy');
        try { await cb.current({ data: await toB64(blob), mime: blob.type }); } finally { setState('idle'); }
      };
      r.start(); rec.current = r; setState('rec'); setSec(0); buzz(12);
      timer.current = window.setInterval(() => setSec(s => { if (s + 1 >= MAX_SEC && r.state === 'recording') r.stop(); return s + 1; }), 1000);
    } catch { toast('Нет доступа к микрофону. Разреши его в настройках браузера или телефона.', { err: true }); }
  };
  const stop = () => { if (rec.current?.state === 'recording') rec.current.stop(); };
  const cancel = () => { dropped.current = true; if (rec.current?.state === 'recording') rec.current.stop(); else cleanup(); setState('idle'); toast('Запись отменена'); };
  return { state, sec, start, stop, cancel };
}

/**
 * Кнопка микрофона у поля: нажал — запись с таймером, ещё раз — стоп; текст уходит в onText (поле решает: заменить или дописать).
 * Без MediaRecorder (старые браузеры) и без ключа ИИ на сервере (речь распознаёт ИИ) кнопки нет.
 */
export function MicButton({ onText, context, label = 'Надиктовать', className = '' }: { onText: (text: string) => void; context: AssistContext; label?: string; className?: string }) {
  const toast = useToast(), ai = useAiOn();
  const { state, sec, start, stop, cancel } = useRecorder(async audio => {
    try { const t = await dictate(audio, context); if (t) { onText(t); buzz([8, 30, 8]); } }
    catch (e) { if (!(e instanceof ApiError && e.status === 428)) toast(e instanceof ApiError ? e.message : 'Не получилось распознать', { err: true }); }
  });
  if (!canRecord() || !ai) return null;
  if (state === 'rec') return <span className={`mic-rec ${className}`} role="group" aria-label="Идёт запись">
    <span className="mic-dot" aria-hidden="true" /><span className="mic-t" role="timer" aria-live="off">{clock(sec)}</span>
    <button type="button" className="mic-stop" onClick={stop} aria-label="Остановить запись и распознать"><span aria-hidden="true" />Стоп</button>
    <button type="button" className="mic-x" onClick={cancel} aria-label="Отменить запись (Esc)">×</button>
  </span>;
  return <button type="button" className={`mic-btn ${state} ${className}`} disabled={state === 'busy'} onClick={() => void start()} aria-label={state === 'busy' ? 'Распознаю…' : label} title={label}>
    {state === 'busy' ? <span className="spin" /> : <Icon name="mic" />}
  </button>;
}
/** дописать надиктованное к тексту поля: пусто — заменить, иначе через пробел (или с новой строки в многострочном) */
export const appendText = (cur: string, add: string, multiline = false) => !cur.trim() ? add : `${cur.replace(/\s+$/, '')}${multiline ? '\n' : ' '}${add}`;
