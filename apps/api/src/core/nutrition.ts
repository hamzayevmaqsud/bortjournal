/**
 * Правила оценки еды для ИИ — общие для распознавания еды (modules/food/ai.ts) и помощника ввода (core/assist.ts):
 * сказанное голосом «поел курицу с рисом» считается так же, как описание в «Еде».
 */
export const NUTRITION = {
  per: '- Для каждой позиции: вес порции в граммах и калории, белки, жиры, углеводы на ВСЮ порцию (не на 100 г). Округляй: граммы до 5, ккал до целых, БЖУ до 0,5.',
  extra: '- Также на всю порцию: fiber — пищевые волокна (клетчатка), г; sugar — сахара всего, г; salt — соль, г (натрий × 2,5). Округляй до 0,5.',
  hidden: '- Учитывай скрытые калории: масло при жарке, заправки, соусы. Если они вероятны, но не видны, добавь их отдельной позицией с confidence = "low".',
  dishes: '- Узнавай блюда азербайджанской, кавказской, среднеазиатской, турецкой и русской кухни и называй их привычно: плов, долма, кутабы, люля-кебаб, довга, гюрза, шах-плов, хинкали, манты, борщ, сырники и т. п. Калорийность бери по типичному домашнему рецепту.',
  check: '- Проверь себя: ккал позиции ≈ белки×4 + углеводы×4 + жиры×9 (у алкоголя ещё 7 ккал на грамм спирта).'
};
const clamp = (v: unknown, max: number) => Math.max(0, Math.min(max, Math.round((Number(v) || 0) * 2) / 2));
/** позиция еды от ИИ → числа в границах (те же, что у распознавания фото) */
export const cleanFoodItem = (it: any) => ({
  name: String(it?.name || 'Без названия').slice(0, 80), grams: clamp(it?.grams, 3000), kcal: Math.round(clamp(it?.kcal, 6000)),
  protein: clamp(it?.protein, 500), fat: clamp(it?.fat, 500), carbs: clamp(it?.carbs, 1000), fiber: clamp(it?.fiber, 200), sugar: clamp(it?.sugar, 500), salt: clamp(it?.salt, 50),
  confidence: (['high', 'medium', 'low'].includes(it?.confidence) ? it.confidence : 'medium') as 'high' | 'medium' | 'low',
  source: (['estimate', 'label', 'user'].includes(it?.source) ? it.source : 'estimate') as 'estimate' | 'label' | 'user'
});
