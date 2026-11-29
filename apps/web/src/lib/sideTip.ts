/**
 * Свёрнутое меню слева: подпись пункта — своей подсказкой справа от иконки, при наведении и при фокусе с клавиатуры.
 * Меню прокручивается (overflow), поэтому подсказка живёт в body с position:fixed и не обрезается.
 * Родной title на время убираем, чтобы не было двух подсказок.
 */
let tip: HTMLDivElement | null = null, cur: HTMLElement | null = null;

const target = (e: Event) => {
  const el = (e.target as HTMLElement | null)?.closest?.<HTMLElement>('.side-mini .side button[aria-label]');
  return el && !el.closest('.side-brand') ? el : null;
};

function show(el: HTMLElement) {
  if (cur === el) return; hide();
  cur = el;
  if (el.title) { el.dataset.tip = el.title; el.removeAttribute('title'); }
  tip ??= Object.assign(document.createElement('div'), { className: 'side-tip', role: 'tooltip' });
  tip.textContent = el.getAttribute('aria-label');
  const r = el.getBoundingClientRect();
  tip.style.left = `${r.right + 10}px`; tip.style.top = `${r.top + r.height / 2}px`;
  document.body.appendChild(tip);
  requestAnimationFrame(() => tip?.classList.add('in'));
}
function hide() {
  if (cur?.dataset.tip) { cur.title = cur.dataset.tip; delete cur.dataset.tip; }
  cur = null; tip?.classList.remove('in'); tip?.remove();
}

export function startSideTips() {
  addEventListener('pointerover', e => { const el = target(e); if (el && (e as PointerEvent).pointerType !== 'touch') show(el); else if (cur && !cur.contains(e.target as Node)) hide(); });
  addEventListener('focusin', e => { const el = target(e); if (el && el.matches(':focus-visible')) show(el); else hide(); });
  addEventListener('focusout', () => hide());
  addEventListener('pointerdown', () => hide());
  addEventListener('scroll', () => hide(), true);
  addEventListener('keydown', e => { if (e.key === 'Escape') hide(); });
}
