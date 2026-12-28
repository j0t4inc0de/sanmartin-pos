import { listarEventosTurnoOfflinePos, listarVentasOfflineEnColaPos, listarAnulacionesOfflinePos, cargarTurnoDesdeCachePos } from './posLocalStore';
import { cambiosCatalogoPendientes } from './posOfflineCatalog';

export const descargarRespaldoOffline = async (userId: number) => {
  const mutations = await cambiosCatalogoPendientes();
  const catalog = await Promise.all(mutations.map(async entry => {
    const image = entry.image;
    if (!image) return entry;
    const data = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(image);
    });
    return { ...entry, image: data };
  }));
  const shift = await cargarTurnoDesdeCachePos<{ uuid: string }>(userId);
  const events = await listarEventosTurnoOfflinePos(userId);
  const owned = new Set(events.map(event => event.shift_uuid));
  if (shift?.shift) owned.add(shift.shift.uuid);
  const backup = {
    version: 1, exported_at: new Date().toISOString(), user_id: userId,
    shift, events,
    sales: (await listarVentasOfflineEnColaPos()).filter(sale => owned.has(sale.shift_uuid)),
    cancellations: (await listarAnulacionesOfflinePos()).filter(item => owned.has(item.shift_uuid)), catalog,
  };
  const url = URL.createObjectURL(new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `sanmartin-respaldo-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
};
