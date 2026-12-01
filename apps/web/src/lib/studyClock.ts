/**
 * Время во вкладке «Учёба» считается само: пока экран открыт, вкладка браузера видна, окно в фокусе и человек
 * что-то делал за последние 2 минуты (клавиши, мышь, касания, прокрутка). Целые минуты уходят на сервер раз в минуту
 * и при уходе с экрана (POST /api/study/time/tick — встаёт в очередь без сети); недобранные секунды копятся
 * на устройстве (lumi.study.carry) до следующего раза — ничего не теряется и не округляется вверх.
 */
import { useEffect, useRef } from 'react';
import { api } from './api';

const IDLE = 120e3, STEP = 5e3, CARRY = 'lumi.study.carry';
const localDay = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const readCarry = (): { day: string; ms: number } => { try { const c = JSON.parse(localStorage.getItem(CARRY) ?? ''); return c && typeof c.day === 'string' && c.ms >= 0 ? c : { day: localDay(), ms: 0 }; } catch { return { day: localDay(), ms: 0 }; } };
const writeCarry = (c: { day: string; ms: number }) => { try { localStorage.setItem(CARRY, JSON.stringify(c)); } catch { /* без памяти */ } };

/** onTick — сколько минут во вкладке за день стало (ответ сервера) */
export function useStudyClock(onTick?: (tabMinutes: number) => void) {
  const cb = useRef(onTick); cb.current = onTick;
  useEffect(() => {
    let acc = readCarry(), last = Date.now(), input = Date.now();
    const active = () => document.visibilityState === 'visible' && document.hasFocus() && Date.now() - input < IDLE;
    const send = (day: string, minutes: number) => api<{ tab?: number; queued?: boolean }>('/api/study/time/tick', { method: 'POST', body: { day, minutes } }).then(r => { if (r?.tab !== undefined) cb.current?.(r.tab); }, () => { /* не приняли — не повторяем, чтобы не задвоить */ });
    const flush = () => {
      const m = Math.min(60, Math.floor(acc.ms / 60e3));
      if (m > 0) { acc = { day: acc.day, ms: acc.ms - m * 60e3 }; void send(acc.day, m); }
      writeCarry(acc);
    };
    const step = () => {
      const now = Date.now(), dt = Math.min(now - last, STEP * 2); last = now; // сон ноутбука не засчитываем
      if (!active()) return;
      // наступил новый день — прошлый день дописываем отдельно
      if (acc.day !== localDay()) { flush(); acc = { day: localDay(), ms: acc.ms }; }
      acc = { day: acc.day, ms: acc.ms + dt };
      if (acc.ms >= 60e3) flush(); else writeCarry(acc);
    };
    const poke = () => { if (Date.now() - input >= IDLE) last = Date.now(); input = Date.now(); };
    const onHide = () => { step(); flush(); };
    const onBack = () => { last = Date.now(); };
    const onVis = () => { if (document.visibilityState === 'visible') onBack(); else onHide(); };
    const t = setInterval(step, STEP);
    const evs = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart', 'scroll'] as const;
    for (const e of evs) addEventListener(e, poke, { passive: true, capture: true });
    addEventListener('blur', onHide); addEventListener('pagehide', onHide); addEventListener('focus', onBack); document.addEventListener('visibilitychange', onVis);
    return () => {
      clearInterval(t); step(); flush();
      for (const e of evs) removeEventListener(e, poke, { capture: true });
      removeEventListener('blur', onHide); removeEventListener('pagehide', onHide); removeEventListener('focus', onBack); document.removeEventListener('visibilitychange', onVis);
    };
  }, []);
}
