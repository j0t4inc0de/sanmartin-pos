import { readFile, writeFile } from 'node:fs/promises';

// La carta pública aporta nombres y precios vigentes. Los IDs locales existentes
// se conservan y los nuevos se identifican por slug hasta la conciliación.
const response = await fetch('https://sangucheriasanmartin.cl/api/menu/');
if (!response.ok) throw new Error(`Carta pública: HTTP ${response.status}`);
const menu = await response.json();
if (!Array.isArray(menu.categories) || !menu.categories.length || !Array.isArray(menu.products) || !menu.products.length) throw new Error('Carta vacía');
const file = new URL('../src/data/defaultCatalog.ts', import.meta.url);
const source = await readFile(file, 'utf8');
const old = JSON.parse(source.slice(source.indexOf('{', source.indexOf('BASE_POS_CATALOG')), source.lastIndexOf('}') + 1));
const localId = value => {
  let hash = 2166136261;
  for (const character of value) hash = Math.imul(hash ^ character.charCodeAt(0), 16777619) >>> 0;
  return -(hash || 1);
};
const categories = menu.categories.map(c => ({
  ...c, id: localId(`category:${c.slug}`),
  is_active: true, updated_at: menu.generated_at,
}));
const products = menu.products.map(p => {
  const category = categories.find(c => c.slug === p.category);
  if (!category) throw new Error(`Categoría desconocida: ${p.category}`);
  return {
    id: localId(`product:${p.id}`),
    slug: p.id, category_id: category.id, category_name: category.name,
    name: p.name, description: p.description, ingredients: p.ingredients,
    price: p.price, original_price: p.original_price, image_url: p.image_url,
    badge: p.badge, is_available: p.is_available, is_active: true, updated_at: p.updated_at,
  };
});
const catalog = { generated_at: 'offline-fallback', categories, products, modifiers: old.modifiers.map(m => ({ ...m, id: localId(`modifier:${m.name.toLowerCase()}`) })) };
await writeFile(file, `import type { PosCatalog } from '../services/posLocalStore';\n\nexport const BASE_POS_CATALOG: PosCatalog = ${JSON.stringify(catalog, null, 2)};\n`);
console.log(`Respaldo actualizado: ${categories.length} categorías, ${products.length} productos. Modificadores conservados.`);
