import { solicitarApi } from './apiClient';
import { sincronizarCatalogoOffline, remapearVentaOffline } from './posOfflineCatalog';
import { cargarCatalogoPos, cargarTurnoDesdeCachePos, guardarCatalogoPos, type PosCatalogCategory, type PosCatalogProduct, type PosCatalogModifier, listarEventosTurnoOfflinePos, listarVentasOfflineEnColaPos, listarAnulacionesOfflinePos, eliminarEventoTurnoOfflinePos, eliminarVentaOfflineDeColaPos, eliminarAnulacionOfflinePos, marcarErrorEventoTurnoOfflinePos, marcarErrorVentaOfflineEnColaPos, marcarErrorAnulacionOfflinePos } from './posLocalStore';
import { cambiosCatalogoPendientes } from './posOfflineCatalog';

let running: Promise<void> | null = null;
/** Reproduce cada turno completo antes de abrir el siguiente. Los errores conservan la cola. */
export const sincronizarOperacionesOffline = (userId: number): Promise<void> => {
  if (running) return running;
  running = (async () => {
    const hadCatalogChanges = (await cambiosCatalogoPendientes()).length > 0 || (await cargarCatalogoPos()).server_synced === false;
    await sincronizarCatalogoOffline();
    if (hadCatalogChanges) {
      const [categories, products, modifiers] = await Promise.all([
        solicitarApi<PosCatalogCategory[]>('/api/pos/catalog/manage/categories/'),
        solicitarApi<PosCatalogProduct[]>('/api/pos/catalog/manage/products/'),
        solicitarApi<PosCatalogModifier[]>('/api/pos/catalog/manage/modifiers/'),
      ]);
      if (!(await cambiosCatalogoPendientes()).length) {
        await guardarCatalogoPos({ generated_at: new Date().toISOString(), categories, products, modifiers });
      }
    }
    const events = await listarEventosTurnoOfflinePos(userId);
    const cached = await cargarTurnoDesdeCachePos<{ uuid: string }>(userId);
    const owned = new Set(events.map(event => event.shift_uuid));
    if (cached?.shift) owned.add(cached.shift.uuid);
    const sales = (await listarVentasOfflineEnColaPos()).filter(sale => owned.has(sale.shift_uuid));
    const cancellations = (await listarAnulacionesOfflinePos()).filter(item => owned.has(item.shift_uuid));
    const shifts = new Map<string, string>();
    for (const event of events) if (event.event_type === 'OPEN') shifts.set(event.shift_uuid, event.payload.opened_at ?? event.saved_at);
    for (const sale of sales) if (!shifts.has(sale.shift_uuid)) shifts.set(sale.shift_uuid, sale.created_at);
    for (const cancellation of cancellations) if (!shifts.has(cancellation.shift_uuid)) shifts.set(cancellation.shift_uuid, cancellation.requested_at);
    for (const event of events) if (!shifts.has(event.shift_uuid)) shifts.set(event.shift_uuid, event.saved_at);
    for (const [uuid] of [...shifts].sort((a, b) => a[1].localeCompare(b[1]))) {
      const open = events.find(e => e.shift_uuid === uuid && e.event_type === 'OPEN');
      const close = events.find(e => e.shift_uuid === uuid && e.event_type === 'CLOSE');
      const sendEvent = async (event: NonNullable<typeof open>) => {
        try {
          await solicitarApi(event.event_type === 'OPEN' ? '/api/shifts/open/' : `/api/shifts/${uuid}/close/`, {
            method: 'POST', body: event.event_type === 'OPEN' ? { uuid, ...event.payload } : event.payload,
          });
          await eliminarEventoTurnoOfflinePos(event);
        } catch (error) {
          await marcarErrorEventoTurnoOfflinePos(event, String(error));
          throw error;
        }
      };
      if (open) await sendEvent(open);
      for (const sale of sales.filter(s => s.shift_uuid === uuid)) {
        try {
          const { saved_at: _saved, sync_error: _error, ...payload } = await remapearVentaOffline(sale);
          await solicitarApi('/api/orders/sync/', { method: 'POST', body: payload });
          await eliminarVentaOfflineDeColaPos(sale.uuid);
        } catch (error) {
          await marcarErrorVentaOfflineEnColaPos(sale.uuid, String(error));
          throw error;
        }
      }
      for (const cancellation of cancellations.filter(c => c.shift_uuid === uuid)) {
        try {
          await solicitarApi(`/api/orders/${cancellation.order_uuid}/cancel/`, { method: 'POST', body: { reason: cancellation.reason } });
          await eliminarAnulacionOfflinePos(cancellation.order_uuid);
        } catch (error) {
          await marcarErrorAnulacionOfflinePos(cancellation.order_uuid, String(error));
          throw error;
        }
      }
      if (close) await sendEvent(close);
    }
  })().finally(() => { running = null; });
  return running;
};
