/**
 * «Скрыть суммы»: глаз размывает все деньги (класс .money-blur). Выбор хранится на устройстве (lumi.money.hidden)
 * и общий для всех экранов: смена шлёт событие lumi-money, другие вкладки узнают через storage.
 */
import { useCallback, useEffect, useState } from 'react';
import '../styles/money.css';

const KEY = 'lumi.money.hidden', EVT = 'lumi-money';
const read = () => { try { return localStorage.getItem(KEY) === '1'; } catch { return false; } };

export function useMoneyHidden(): [boolean, (v: boolean) => void] {
  const [hidden, setHidden] = useState(read);
  useEffect(() => {
    const sync = () => setHidden(read());
    const onStorage = (e: StorageEvent) => { if (e.key === KEY || e.key === null) sync(); };
    addEventListener(EVT, sync); addEventListener('storage', onStorage);
    return () => { removeEventListener(EVT, sync); removeEventListener('storage', onStorage); };
  }, []);
  const set = useCallback((v: boolean) => {
    try { if (v) localStorage.setItem(KEY, '1'); else localStorage.removeItem(KEY); } catch { /* без памяти — только до перезагрузки */ }
    setHidden(v); dispatchEvent(new Event(EVT));
  }, []);
  return [hidden, set];
}
