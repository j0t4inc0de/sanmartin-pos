"""Genera en .qa-runtime una interfaz de retorno para cajas ya conciliadas."""
from pathlib import Path
import subprocess
import io
import zipfile
import os
import shutil
import uuid

root = Path(__file__).resolve().parents[1]
source = root / ".qa-runtime" / ("rollback-" + uuid.uuid4().hex)
source.mkdir(parents=True)
archive = subprocess.check_output(["git", "archive", "--format=zip", "4c7f269", "src", "functions",
                                   "index.html", "public", "package.json", "tsconfig.json"], cwd=root)
with zipfile.ZipFile(io.BytesIO(archive)) as files:
    files.extractall(source)
for item in ("vite.config.ts", "public/manifest.webmanifest", "src/main.tsx"):
    shutil.copyfile(root / item, source / item)

def edit(name, old, new):
    path = source / name
    content = path.read_text(encoding="utf8")
    if content.count(old) != 1:
        raise RuntimeError("Base de retorno inesperada en " + name)
    path.write_text(content.replace(old, new), encoding="utf8")

edit("src/services/posLocalStore.ts", "const DATABASE_VERSION = 8;", "const DATABASE_VERSION = 9;")
edit("src/services/posLocalStore.ts", "const database = request.result;\n        if (!database.objectStoreNames.contains(CATALOG_STORE))", """const database = request.result;
        database.createObjectStore('pos_catalog_mutations', {keyPath:'sequence', autoIncrement:true});
        database.createObjectStore('pos_catalog_id_map', {keyPath:'key'});
        if (!database.objectStoreNames.contains(CATALOG_STORE))""")
edit("src/main.tsx", "import App from './App'", "import { openDatabase } from './services/posLocalStore'")
edit("src/services/posLocalStore.ts", "const openDatabase =", "export const openDatabase =")
edit("src/main.tsx", "ReactDOM.createRoot", """async function start() {
  if (location.pathname.startsWith('/pos')) {
    const db = await openDatabase()
    const pending = await Promise.all(['pos_catalog_mutations','pos_offline_orders','pos_offline_shift_events',
      'pos_offline_cancellations','pos_pending_payments','pos_offline_access'].map(store =>
      new Promise<number>((resolve,reject) => {
        const request = db.transaction(store).objectStore(store).count(store === 'pos_offline_access' ? 'logout' : undefined)
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })))
    const drafts = await new Promise<any[]>((resolve,reject) => {
      const req = db.transaction('pos_sale_drafts').objectStore('pos_sale_drafts').getAll()
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })
    if (drafts.some(d => !Array.isArray(d.lines) || d.lines.length || d.amount_received || d.customer_name)) throw new Error('Borrador pendiente')
    if (pending.some(Boolean)) throw new Error('Pendientes')
    if (!navigator.onLine) throw new Error('Sin red')
  }
  const {default: App} = await import('./App')
  ReactDOM.createRoot""")
with (source / 'src/main.tsx').open('a', encoding='utf8') as out:
    out.write("""
}
void start().catch(() => {
  document.getElementById('root')!.textContent = 'Caja protegida. Vuelve a la versión de conciliación y revisa los pendientes con soporte. No borres datos.'
})
""")
edit('src/components/PosPage.tsx', "if (!offlineMode) await solicitarApi<void>('/api/auth/logout/', { method: 'POST' });",
     """if (offlineMode) throw new Error('Reconecta antes de cerrar sesión en modo de retorno.');
      await solicitarApi<void>('/api/auth/logout/', { method: 'POST' });
      const db = await (await import('../services/posLocalStore')).openDatabase();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('pos_offline_access','readwrite');
        tx.objectStore('pos_offline_access').delete('current');
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error);
      });""")
env = {**os.environ, 'VITE_OFFLINE_CONTINGENCY_PASSWORD':'', 'VITE_OFFLINE_CONTINGENCY_USERNAME':''}
subprocess.run(['node', root/'node_modules/vite/bin/vite.js', 'build'], cwd=source, env=env, check=True)
(root/'.qa-runtime/rollback-path.txt').write_text(str(source),encoding='utf8')
print(source)
