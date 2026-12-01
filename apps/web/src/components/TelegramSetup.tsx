/**
 * Telegram в настройках: подключить бота (одноразовая ссылка t.me/<бот>?start=<код>), выбрать, куда слать напоминания
 * (уведомления браузера, Telegram или оба), отключить. Бот на сервере не настроен — раздела нет.
 * Пока ссылка открыта, раздел раз в 3 секунды спрашивает сервер — подключение видно сразу, без перезагрузки.
 */
import { useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../lib/api';
import { Icon } from './Icon';
import { useToast } from './Toasts';
import '../styles/telegram.css';

type Channel = 'push' | 'telegram' | 'both';
type View = { enabled: boolean; bot: string | null; linked: boolean; username: string | null; channel: Channel };
const CHANNELS: Array<[Channel, string]> = [['both', 'Оба'], ['telegram', 'Telegram'], ['push', 'Уведомления']];

export function TelegramSetup() {
  const toast = useToast(), [v, setV] = useState<View | null>(null), [link, setLink] = useState<string | null>(null), [busy, setBusy] = useState(false);
  const poll = useRef<number | null>(null);
  const stop = () => { if (poll.current) { clearInterval(poll.current); poll.current = null; } };
  useEffect(() => { api<View>('/api/telegram').then(setV, () => setV(null)); return stop; }, []);
  if (!v?.enabled) return null;

  const connect = async () => {
    setBusy(true);
    try {
      const r = await api<{ url: string; expiresInMin: number }>('/api/telegram/link', { method: 'POST' });
      setLink(r.url);
      // открыть сразу; если браузер не дал (Safari после await) — остаётся кнопка-ссылка
      try { window.open(r.url, '_blank', 'noopener'); } catch { /* нажмут на ссылку */ }
      stop();
      const until = Date.now() + r.expiresInMin * 60e3;
      poll.current = window.setInterval(async () => {
        if (Date.now() > until) { stop(); setLink(null); return; }
        const n = await api<View>('/api/telegram').catch(() => null);
        if (n?.linked) { stop(); setLink(null); setV(n); toast('Telegram подключён — напоминания придут туда'); }
      }, 3000);
    } catch (e) { toast(e instanceof ApiError ? e.message : 'Не получилось', { err: true }); }
    finally { setBusy(false); }
  };
  const off = async () => {
    try { setV(await api<View>('/api/telegram/link', { method: 'DELETE' })); toast('Telegram отключён'); }
    catch { toast('Не получилось', { err: true }); }
  };
  const pick = async (channel: Channel) => {
    const was = v; setV({ ...v, channel });
    try { setV(await api<View>('/api/telegram/channel', { method: 'PUT', body: { channel } })); }
    catch { setV(was); toast('Не получилось', { err: true }); }
  };

  return <section className="panel tg-set" data-tour="set-telegram">
    <div className="panel-h"><h2>Telegram</h2>{v.linked && <span className="tg-on"><Icon name="check" />подключён</span>}</div>
    {!v.linked ? <div className="tg-body">
      <p className="card-note">Напоминания о воде, еде и задачах, совет на вечер и итог недели — прямо в Telegram. Приходят и там, где уведомления браузера молчат, например на iPhone. А любое сообщение боту станет задачей или заметкой.</p>
      {link ? <div className="tg-wait">
          <span className="spin" aria-hidden="true" /><span>Нажми «Запустить» в Telegram — подключение появится здесь само.</span>
          <a className="btn-accent" href={link} target="_blank" rel="noopener noreferrer">Открыть Telegram</a>
        </div>
        : <button className="primary tg-connect" disabled={busy} onClick={connect}>{busy ? <span className="spin" /> : 'Подключить Telegram'}</button>}
    </div> : <div className="tg-body">
      <p className="card-note">Бот {v.bot ? <b>@{v.bot}</b> : 'Lumi'}{v.username ? <> пишет тебе, <b>@{v.username}</b></> : null}. Напиши ему «купить молоко завтра» — появится задача.</p>
      <div className="tg-row"><span>Напоминания присылать</span>
        <div className="seg-tabs sm" role="radiogroup" aria-label="Куда присылать напоминания">{CHANNELS.map(([k, n]) =>
          <button key={k} type="button" role="radio" aria-checked={v.channel === k} className={v.channel === k ? 'on' : ''} onClick={() => pick(k)}>{n}</button>)}</div>
      </div>
      <button className="link-btn tg-off" onClick={off}>Отключить Telegram</button>
    </div>}
  </section>;
}
