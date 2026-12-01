/**
 * Есть ли на сервере ключ ИИ (поле ai в /api/me). Без него: микрофоны в полях и «✨ Проверить» прячутся, фото еды — недоступно,
 * «Описать словами» и «Скажи — Lumi запишет» разбирают текст сами (справочник и правила). Пока не знаем — считаем, что есть.
 */
import { useSyncExternalStore } from 'react';

let on = true;
const subs = new Set<() => void>();
export const setAiOn = (v: boolean) => { if (v === on) return; on = v; subs.forEach(f => f()); };
export const aiOn = () => on;
export const useAiOn = () => useSyncExternalStore(f => { subs.add(f); return () => { subs.delete(f); }; }, aiOn, aiOn);
