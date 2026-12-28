const normalizeCategory = (value: string) =>
  value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLocaleLowerCase('es-CL');

const isPromotionCategory = (value: string) => normalizeCategory(value).startsWith('promo');

export function selectPromotions<T extends { category: string }>(
  categories: { id: string; name: string }[], items: T[],
) {
  const ids = new Set(categories.filter(c => isPromotionCategory(c.id) || isPromotionCategory(c.name)).map(c => c.id));
  return items.filter(item => ids.has(item.category));
}
