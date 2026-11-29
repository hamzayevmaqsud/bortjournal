/** плашка тарифа («Пробный Pro · ещё 5 дн.») — отдельно от экрана тарифов: тот грузится, только когда его открыли */
import type { Subscription } from '../lib/api';

export function SubStatus({ sub }: { sub: Subscription }) {
  if (sub.features?.length && !sub.pro) return <span className="sub-pill pro">Свой набор · {sub.features.length}</span>;
  if (!sub.pro) return <span className="sub-pill off">Бесплатный тариф</span>;
  if (sub.beta) return <span className="sub-pill pro">Бета · всё открыто</span>;
  if (sub.source === 'trial') return <span className="sub-pill trial">Пробный Pro · ещё {sub.daysLeft} дн.</span>;
  if (sub.source === 'free') return <span className="sub-pill pro">Pro навсегда</span>;
  return <span className="sub-pill pro">Pro · {sub.plan === 'year' ? 'год' : 'месяц'}</span>;
}
