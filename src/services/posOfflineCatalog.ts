import { solicitarApi } from './apiClient';
import { cargarCatalogoPos, openDatabase, type PosCatalogProduct, type PosCatalogCategory, type PosCatalogModifier } from './posLocalStore';

type Kind = 'products' | 'categories' | 'modifiers';
type Entity = PosCatalogProduct | PosCatalogCategory | PosCatalogModifier;
type Mutation = { sequence?: number; key: string; kind: Kind; id: number; method: 'POST' | 'PATCH' | 'DELETE'; body: Record<string, unknown>; image?: Blob; imageName?: string };
const mutations = 'pos_catalog_mutations';
const mappings = 'pos_catalog_id_map';
const readAll = async <T>(store: string): Promise<T[]> => {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const request = db.transaction(store).objectStore(store).getAll();
    request.onsuccess = () => resolve(request.result as T[]);
    request.onerror = () => reject(request.error);
  });
};
const write = async (store: string, value: unknown, remove?: IDBValidKey) => {
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(store, 'readwrite');
    if (remove !== undefined) tx.objectStore(store).delete(remove);
    else tx.objectStore(store).put(value);
    tx.oncomplete = () => resolve();
    tx.onerror = tx.onabort = () => reject(tx.error);
  });
};
export const cambiosCatalogoPendientes = () => readAll<Mutation>(mutations);
export const guardarCambioCatalogoOffline = async (kind: Kind, id: number | undefined, body: Record<string, unknown>, image?: File, method?: 'PATCH' | 'DELETE') => {
  const db = await openDatabase();
  const key = crypto.randomUUID();
  const localId = id ?? -Math.max(1, crypto.getRandomValues(new Uint32Array(1))[0]);
  const entry: Mutation = { key, kind, id: localId, method: method ?? (id === undefined ? 'POST' : 'PATCH'), body, image, imageName: image?.name };
  const stored = await cargarCatalogoPos();
  const catalog = structuredClone(stored.catalog);
  const list = catalog[kind] as Entity[];
  const previous = list.find(item => item.id === localId);
  const updated = { ...previous, ...body, id: localId, updated_at: new Date().toISOString() } as Entity;
  if (kind !== 'modifiers') (updated as PosCatalogCategory | PosCatalogProduct).slug ||= `local-${key}`;
  if (kind === 'products') {
    const product = updated as PosCatalogProduct;
    product.category_name = catalog.categories.find(c => c.id === product.category_id)?.name ?? '';
    if (image) product.image_url = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(image);
    });
  }
  if (entry.method === 'DELETE' && previous) list.splice(list.indexOf(previous), 1, { ...previous, is_active: false, is_available: false });
  else if (previous) list.splice(list.indexOf(previous), 1, updated);
  else list.push(updated);
  // Guardar la cola y su vista local en la misma transacción.
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction([mutations, 'pos_catalog'], 'readwrite');
    tx.objectStore(mutations).add(entry);
    tx.objectStore('pos_catalog').put({ ...stored, catalog, saved_at: new Date().toISOString(), server_synced: false });
    tx.oncomplete = () => resolve();
    tx.onerror = tx.onabort = () => reject(tx.error);
  });
  return catalog;
};

let syncing: Promise<void> | null = null;
export const sincronizarCatalogoOffline = (): Promise<void> => {
  if (syncing) return syncing;
  syncing = (async () => {
    const map = new Map((await readAll<{ key: string; id: number }>(mappings)).map(item => [item.key, item.id]));
    const local = (await cargarCatalogoPos()).catalog;
    const resolveExisting = async (kind: Kind, id: number): Promise<number> => {
      if (id >= 0) return id;
      const key = `${kind}:${id}`;
      if (map.has(key)) return map.get(key)!;
      const source = local[kind].find(item => item.id === id);
      if (!source) return id;
      const records = await solicitarApi<Array<{ id: number; name: string; slug?: string }>>(`/api/pos/catalog/manage/${kind}/`);
      const match = records.find(item => kind === 'modifiers'
        ? item.name.trim().toLowerCase() === source.name.trim().toLowerCase()
        : item.slug === (source as PosCatalogProduct | PosCatalogCategory).slug);
      if (!match) return id;
      await write(mappings, { key, id: match.id });
      map.set(key, match.id);
      return match.id;
    };
    for (const entry of await cambiosCatalogoPendientes()) {
      const id = entry.method === 'POST' ? entry.id : await resolveExisting(entry.kind, entry.id);
      const body = { ...entry.body };
      if (typeof body.image_url === 'string' && body.image_url.startsWith('data:') && !entry.image) delete body.image_url;
      if (typeof body.category_id === 'number') body.category_id = await resolveExisting('categories', body.category_id);
      if (typeof body.category_id === 'number' && body.category_id < 0) throw new Error('La categoría local sigue pendiente.');
      if (entry.image) {
        const form = new FormData();
        form.append('image', entry.image, entry.imageName ?? 'producto.jpg');
        const uploaded = await solicitarApi<{ image_url: string }>('/api/pos/catalog/manage/product-images/', { method: 'POST', body: form });
        body.image_url = uploaded.image_url;
      }
      const path = `/api/pos/catalog/manage/${entry.kind}/`;
      if (entry.method !== 'POST' && id < 0) throw new Error('El registro local sigue pendiente.');
      // Conservar el registro permite conciliar ventas anteriores a su retiro.
      if (entry.method === 'DELETE') { body.is_active = false; body.is_available = false; }
      const result = await solicitarApi<{ id: number }>(`${path}${entry.method === 'POST' ? '' : `${id}/`}`, {
        method: entry.method === 'DELETE' ? 'PATCH' : entry.method, body,
        ...(entry.method === 'POST' ? { idempotencyKey: entry.key } : {}),
      });
      if (entry.method === 'POST') {
        const key = `${entry.kind}:${entry.id}`;
        await write(mappings, { key, id: result.id });
        map.set(key, result.id);
      }
      await write(mutations, null, entry.sequence);
    }
  })().finally(() => { syncing = null; });
  return syncing;
};
export const remapearVentaOffline = async <T extends { items: { product_id: number; modifiers: { modifier_id: number }[] }[] }>(order: T): Promise<T> => {
  const map = new Map((await readAll<{ key: string; id: number }>(mappings)).map(item => [item.key, item.id]));
  let server: { products: { id: number; slug: string; name: string }[]; categories: { id: number; slug: string }[]; modifiers: { id: number; name: string }[] } | undefined;
  const local = (await cargarCatalogoPos()).catalog;
  const resolve = (kind: Kind, id: number, name: string) => {
    if (id >= 0) return id;
    const mapped = map.get(`${kind}:${id}`);
    if (mapped) return mapped;
    const source = local[kind].find(item => item.id === id);
    const found = kind === 'modifiers'
      ? server?.modifiers.find(item => item.name.trim().toLowerCase() === name.trim().toLowerCase())
      : server?.[kind].find(item => item.slug === (source as PosCatalogProduct | PosCatalogCategory | undefined)?.slug)
        ?? (kind === 'products' ? server?.products.find(item => item.name.trim().toLowerCase() === name.trim().toLowerCase()) : undefined);
    if (!found) throw new Error('Hay registros del catálogo pendientes de sincronización.');
    return found.id;
  };
  if (order.items.some(item => item.product_id < 0 || item.modifiers.some(mod => mod.modifier_id < 0))) {
    const [products, categories, modifiers] = await Promise.all([
      solicitarApi<{ id: number; slug: string; name: string }[]>('/api/pos/catalog/manage/products/'),
      solicitarApi<{ id: number; slug: string }[]>('/api/pos/catalog/manage/categories/'),
      solicitarApi<{ id: number; name: string }[]>('/api/pos/catalog/manage/modifiers/'),
    ]);
    server = { products, categories, modifiers };
  }
  return { ...order, items: order.items.map(item => ({ ...item, product_id: resolve('products', item.product_id, (item as { product_name?: string }).product_name ?? ''), modifiers: item.modifiers.map(mod => ({ ...mod, modifier_id: resolve('modifiers', mod.modifier_id, (mod as { modifier_name?: string }).modifier_name ?? '') })) })) };
};
