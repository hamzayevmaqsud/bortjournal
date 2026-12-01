/**
 * Внешний вид, который открывается с уровнем (уровень — из достижений: каждые 4 ступени, «Статистика → Достижения»).
 * Темы — палитры фона, карточек, текста и акцента (у каждой день и ночь, маяк по-прежнему переключает день ↔ ночь);
 * цвета разделов (еда, вода, зал…) общие для всех тем. Остальное — мелочи: праздник при закрытии задачи, значок серии, шрифт заголовков.
 */

/** swatch — день, night — ночь (фон, синий, акцент); dusk — тема задумана тёмной: днём она светлая, лучше смотрится ночью */
export interface LookTheme { id: string; name: string; level: number; hint: string; swatch: [string, string, string]; night: [string, string, string]; dusk?: boolean }
export const LOOK_THEMES: LookTheme[] = [
  { id: 'lumi', name: 'Маяк', level: 1, hint: 'свет маяка над ночным морем', swatch: ['#EEF1F5', '#172A4A', '#C24E16'], night: ['#0B1220', '#173A64', '#FF8A3D'] },
  { id: 'sea', name: 'Море', level: 2, hint: 'бирюза и глубокий синий', swatch: ['#E3EEF0', '#1F3F57', '#127A8A'], night: ['#10191D', '#1A2E3B', '#3FB6C4'] },
  { id: 'garden', name: 'Сад', level: 3, hint: 'шалфей и мягкая зелень', swatch: ['#E8EDDD', '#2F4A35', '#4F7D3A'], night: ['#141A13', '#24331F', '#8BBF6A'] },
  { id: 'sunset', name: 'Закат', level: 4, hint: 'персик, коралл и золото', swatch: ['#F6E3DA', '#4A2E3B', '#D2553F'], night: ['#1E1517', '#3A2430', '#F08A6E'] },
  { id: 'baku', name: 'Ночь в Баку', level: 5, hint: 'тёмный синий с золотом · лучше ночью', swatch: ['#E6E3EE', '#23284A', '#8F6A12'], night: ['#0F1224', '#23284A', '#E2B544'], dusk: true },
  { id: 'paper', name: 'Бумага', level: 7, hint: 'сепия, как старый блокнот', swatch: ['#EDE4D3', '#4A3B2A', '#8A5A2B'], night: ['#1C1814', '#33291F', '#D2A574'] },
  { id: 'neon', name: 'Неон', level: 8, hint: 'фиолетовый свет · лучше ночью', swatch: ['#ECEAF6', '#1E1A3A', '#6A2FE0'], night: ['#0C0B14', '#1E1A3A', '#B488FF'], dusk: true }
];

/** free — вариант открыт всем с первого уровня (как первый) */
export interface LookOption { id: string; name: string; free?: boolean }
export interface LookExtra { key: 'celebrate' | 'streak' | 'font'; name: string; hint: string; level: number; options: LookOption[] }
export const LOOK_EXTRAS: LookExtra[] = [
  // луч — сразу, с первого уровня: закрыл задачу — видно; звёзды — за уровень
  { key: 'celebrate', name: 'Праздник за задачу', hint: 'луч маяка или звёзды, когда закрываешь задачу', level: 2, options: [{ id: 'off', name: 'Без праздника' }, { id: 'beam', name: 'Луч маяка', free: true }, { id: 'stars', name: 'Звёзды' }] },
  // снежинки нет: это значок заморозки серии, значки не должны путаться
  { key: 'streak', name: 'Значок серии', hint: 'чем отмечать дни подряд', level: 4, options: [{ id: 'flame', name: 'Пламя' }, { id: 'star', name: 'Звезда' }, { id: 'drop', name: 'Волна' }] },
  { key: 'font', name: 'Шрифт заголовков', hint: 'антиква, как на обложке книги', level: 7, options: [{ id: 'sans', name: 'Обычный' }, { id: 'serif', name: 'Антиква' }] }
];

export interface Look { theme: string; celebrate: string; streak: string; font: string }
export const DEFAULT_LOOK: Look = { theme: 'lumi', celebrate: 'beam', streak: 'flame', font: 'sans' };

/** уровень, с которого доступно: тема по id или вариант дополнения (первый вариант и free — всем) */
export function lookLevel(key: keyof Look, value: string): number | null {
  if (key === 'theme') return LOOK_THEMES.find(t => t.id === value)?.level ?? null;
  const x = LOOK_EXTRAS.find(e => e.key === key); if (!x) return null;
  const i = x.options.findIndex(o => o.id === value);
  return i < 0 ? null : i === 0 || x.options[i]!.free ? 1 : x.level;
}
/** всё, что открылось на уровнях после from и до to включительно — для поздравления «Новый уровень» */
export function unlockedBetween(from: number, to: number) {
  return [
    ...LOOK_THEMES.filter(t => t.level > from && t.level <= to).map(t => ({ kind: 'theme' as const, id: t.id, name: `Тема «${t.name}»`, level: t.level })),
    ...LOOK_EXTRAS.filter(e => e.level > from && e.level <= to).map(e => ({ kind: 'extra' as const, id: e.key, name: e.name, level: e.level }))
  ].sort((a, b) => a.level - b.level);
}
/** выбор из настроек — с проверкой: неизвестное или закрытое на этом уровне становится значением по умолчанию */
export function lookOf(raw: unknown, level: number): Look {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>, out = { ...DEFAULT_LOOK };
  for (const k of Object.keys(DEFAULT_LOOK) as Array<keyof Look>) {
    const v = typeof r[k] === 'string' ? r[k] as string : null, need = v ? lookLevel(k, v) : null;
    if (v && need !== null && need <= level) out[k] = v;
  }
  return out;
}
