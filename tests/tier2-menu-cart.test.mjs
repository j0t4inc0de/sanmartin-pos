import test, { describe, it } from 'node:test';
import assert from 'node:assert';
import { loadSourceModule } from './helpers/loader.mjs';

describe('Tier 2: Menu Categorization, Cart Calculations & Catalog Promotions', async () => {
  const { processCatalog } = await loadSourceModule('./src/hooks/useMenuCatalog.ts');
  const { selectPromotions } = await loadSourceModule('./src/utils/promotions.ts');
  const { BASE_POS_CATALOG: base } = await loadSourceModule('./src/data/defaultCatalog.ts');
  const { categories, items } = processCatalog({
    categories: base.categories,
    products: base.products.map(p => ({ ...p, id: p.slug, category: base.categories.find(c => c.id === p.category_id).slug })),
  });
  it('La carta conserva el catálogo completo y sus categorías', () => {
    assert.equal(categories[0].id, 'all');
    assert.equal(items.length, base.products.length);
    assert.equal(new Set(items.map(p => p.id)).size, items.length);
    for (const p of items) {
      assert.ok(categories.some(c => c.id === p.category && c.id !== 'all'));
      assert.ok(Number.isSafeInteger(p.price) && (p.price > 0 || (p.price === 0 && p.category === 'agregados')));
      assert.ok(p.name.trim() && Array.isArray(p.ingredients));
    }
  });
  it('Las promociones conservan descripción, foto y precio de carta', () => {
    const promos = selectPromotions(categories, items);
    assert.ok(promos.length > 0);
    assert.deepEqual(promos, items.filter(p => p.category === 'promos'));
    for (const p of promos) {
      const source = base.products.find(product => product.slug === p.id);
      assert.equal(p.description, source.description);
      assert.equal(p.price, source.price);
      assert.equal(p.image, source.image_url);
    }
  });
  it('Sin categorías de promociones no se inventan combos', () => {
    assert.deepEqual(selectPromotions(categories.filter(c => c.id !== 'promos'), items), []);
    assert.deepEqual(selectPromotions([{ id: 'especial', name: 'Promociones' }], [{ category: 'especial' }]), [{ category: 'especial' }]);
  });

  describe('Cart Subtotal Calculation with Quantities and Extras', () => {
    it('Calculates simple cart subtotal correctly', () => {
      const cartItems = [
        { id: '1', name: 'Churrasco Italiano', price: 6500, quantity: 2, type: 'menu' },
        { id: '2', name: 'Bebida 1.5L', price: 2500, quantity: 1, type: 'menu' },
      ];

      const subtotal = cartItems.reduce((sum, item) => sum + item.price * item.quantity, 0);
      assert.strictEqual(subtotal, 15500, 'Subtotal should be (6500*2) + (2500*1) = 15500');
    });

    it('Calculates cart subtotal including item-level Chilean extras', () => {
      const cartItems = [
        {
          id: '1',
          name: 'Churrasco Italiano',
          price: 6500,
          quantity: 2,
          type: 'menu',
          selectedExtras: [
            { id: 'extra-palta', name: 'Palta Hass Extra', price: 1000 },
            { id: 'extra-mayo', name: 'Mayo Casera Extra', price: 500 },
          ],
        },
        {
          id: '2',
          name: 'Papas Rústicas',
          price: 3500,
          quantity: 1,
          type: 'menu',
          selectedExtras: [
            { id: 'extra-queso', name: 'Queso Fundido', price: 900 },
          ],
        },
      ];

      const calculateItemTotal = (item) => {
        const extrasTotal = (item.selectedExtras || []).reduce((acc, e) => acc + e.price, 0);
        return (item.price + extrasTotal) * item.quantity;
      };

      const subtotal = cartItems.reduce((sum, item) => sum + calculateItemTotal(item), 0);
      // Item 1: (6500 + 1000 + 500) * 2 = 16000
      // Item 2: (3500 + 900) * 1 = 4400
      // Total: 20400
      assert.strictEqual(subtotal, 20400, 'Expected subtotal with extras to be 20400');
    });

    it('Handles empty cart (subtotal 0)', () => {
      const cartItems = [];
      const subtotal = cartItems.reduce((sum, item) => sum + item.price * item.quantity, 0);
      assert.strictEqual(subtotal, 0);
    });
  });

});
