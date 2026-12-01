/**
 * Еда по фото или описанию — Google Gemini, те же правила и схема ответа, что в старом журнале.
 * Ключ и адрес читаются при каждом вызове (GEMINI_API_KEY, GEMINI_BASE_URL, GEMINI_MODEL) — тесты подставляют свой сервер.
 * Мягкий дневной лимит на человека, чтобы один не выел общую квоту.
 */
import { AI, gemini } from '../../core/gemini.js';
import { cleanFoodItem, NUTRITION as N } from '../../core/nutrition.js';
export { aiEnabled } from '../../core/gemini.js';

const SCALES: Record<string, string> = {
  card: 'Рядом с едой лежит банковская или ID-карта: 85,6 × 54 мм. Используй её как эталон размера.',
  fork: 'Рядом с едой лежит обычная столовая вилка длиной около 19–20 см. Используй её как эталон размера.',
  spoon: 'Рядом с едой лежит столовая ложка длиной около 18–20 см. Используй её как эталон размера.',
  phone: 'Рядом с едой лежит смартфон около 15 × 7 см. Используй его как эталон размера.',
  hand: 'Рядом с едой ладонь взрослого человека: длина ладони без пальцев около 10 см. Используй её как эталон размера.'
};
const PROMPT = `Ты нутрициолог. По фото и/или текстовому описанию оцени, что съедено, и посчитай калории и БЖУ.
Правила:
- Разбей на отдельные позиции: каждый продукт, соус, масло, напиток — отдельной строкой. Названия по-русски, коротко.
${N.per}
${N.extra}
- Если фото нет, считай только по описанию. Если вес не указан, бери типичную порцию для этого блюда и confidence = "medium".
- Размер порции оценивай по эталону, если он указан, иначе по тарелке (обычно 24–27 см), приборам и упаковке.
- Если пользователь в подписи указал вес или состав, это главнее твоей оценки: бери его цифры, source = "user".
- Если на фото видна этикетка с пищевой ценностью, считай по ней, source = "label". Иначе source = "estimate".
${N.hidden}
- confidence: "high" — продукт и вес очевидны, "medium" — продукт ясен, вес примерный, "low" — догадка.
- questions: до 3 уточнений, только если ответ меняет итог больше чем на 15% (например, «на чём жарили?», «майонез обычный или лёгкий?»). У каждого 2–4 коротких варианта ответа. Если всё ясно — пустой массив.
${N.dishes}
- Если на фото общая посуда (казан, сковорода, противень, целая пицца, торт, общее блюдо на стол), считай одну стандартную порцию на человека и обязательно задай вопрос, сколько съедено (например, «1 тарелка / 2 тарелки / полтарелки»).
${N.check}
- Если на фото нет еды, is_food = false и пустой items.
- comment: одно короткое предложение по-русски — что учтено или в чём главная неопределённость.`;
const SCHEMA = {
  type: 'OBJECT',
  properties: {
    is_food: { type: 'BOOLEAN' },
    items: { type: 'ARRAY', items: { type: 'OBJECT', properties: {
      name: { type: 'STRING' }, grams: { type: 'NUMBER' }, kcal: { type: 'NUMBER' },
      protein: { type: 'NUMBER' }, fat: { type: 'NUMBER' }, carbs: { type: 'NUMBER' },
      fiber: { type: 'NUMBER' }, sugar: { type: 'NUMBER' }, salt: { type: 'NUMBER' },
      confidence: { type: 'STRING', enum: ['high', 'medium', 'low'] },
      source: { type: 'STRING', enum: ['estimate', 'label', 'user'] }
    }, required: ['name', 'grams', 'kcal', 'protein', 'fat', 'carbs', 'fiber', 'sugar', 'salt', 'confidence', 'source'] } },
    questions: { type: 'ARRAY', items: { type: 'OBJECT', properties: { text: { type: 'STRING' }, options: { type: 'ARRAY', items: { type: 'STRING' } } }, required: ['text', 'options'] } },
    comment: { type: 'STRING' }
  },
  required: ['is_food', 'items', 'questions', 'comment']
};

export interface AiItem { name: string; grams: number; kcal: number; protein: number; fat: number; carbs: number; fiber: number; sugar: number; salt: number; confidence: 'high' | 'medium' | 'low'; source: 'estimate' | 'label' | 'user' }
export interface AiResult { isFood: boolean; items: AiItem[]; questions: Array<{ text: string; options: string[] }>; comment: string }
export interface AiInput { image: string | null; mime: string; note: string; scale: string; answers: string[] }

export async function recognizeFood({ image, mime, note, scale, answers }: AiInput): Promise<AiResult> {
  const text = [PROMPT, SCALES[scale] ?? 'Эталона размера в кадре нет.', image ? '' : 'Фото нет — только текстовое описание.',
    note ? `${image ? 'Подпись пользователя' : 'Описание еды от пользователя'}: ${note}` : '',
    answers.length ? `Ответы пользователя на уточнения:\n${answers.map(a => `- ${a}`).join('\n')}` : ''].filter(Boolean).join('\n\n');
  // человек ждёт ответа на экране: быстрая модель с коротким обдумыванием (AI.food в core/gemini.ts)
  const out = await gemini(image ? [{ inline_data: { mime_type: mime, data: image } }, { text }] : [{ text }], SCHEMA, AI.food);
  const items: AiItem[] = (Array.isArray(out?.items) ? out.items : []).slice(0, 20).map(cleanFoodItem);
  const questions = (Array.isArray(out?.questions) ? out.questions : []).slice(0, 3)
    .map((q: any) => ({ text: String(q.text || '').slice(0, 160), options: (Array.isArray(q.options) ? q.options : []).slice(0, 4).map((o: unknown) => String(o).slice(0, 60)) }))
    .filter((q: { text: string; options: string[] }) => q.text && q.options.length);
  return { isFood: out?.is_food !== false && items.length > 0, items, questions, comment: String(out?.comment || '').slice(0, 300) };
}
