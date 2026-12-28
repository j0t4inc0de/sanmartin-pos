"""Ejecuta QA de navegador contra servidores y base SQLite efímeros."""
import os
import json
import sqlite3
import subprocess
import time
import urllib.request
import uuid
from pathlib import Path
from qa_cdp import connect

root = Path(__file__).resolve().parents[1]
runtime = root / '.qa-runtime' / uuid.uuid4().hex
runtime.mkdir(parents=True, exist_ok=True)
env = {**os.environ, 'SANMARTIN_QA_DB': str(runtime / 'qa.sqlite3'),
       'DJANGO_SETTINGS_MODULE': 'config.qa_local_settings', 'VITE_API_PROXY_TARGET': 'http://127.0.0.1:18080', 'DJANGO_COLORS': 'nocolor', 'NO_COLOR': '1', 'ANSICON': '1'}
contingency = os.environ.get('SANMARTIN_QA_CONTINGENCY') == '1'
if contingency:
    env.update(VITE_OFFLINE_CONTINGENCY_USERNAME='qa_contingencia', VITE_OFFLINE_CONTINGENCY_PASSWORD='Qa-contingencia-2026!')
pg = env.get('SANMARTIN_QA_EPHEMERAL_PG') == '1'
if pg:
    import psycopg
    from psycopg import sql
    env['POSTGRES_DB'] = 'qa_browser_' + runtime.name
    if env['POSTGRES_HOST'] != '127.0.0.1' or env['POSTGRES_USER'] != 'qa_browser':
        raise RuntimeError('Solo PostgreSQL temporal')
    def connect_qa(name):
        return psycopg.connect(dbname=name, user='qa_browser', password=env['POSTGRES_PASSWORD'],
                               host='127.0.0.1', port=env['POSTGRES_PORT'], autocommit=True)
    with connect_qa('postgres') as admin:
        admin.execute(sql.SQL('CREATE DATABASE {}').format(sql.Identifier(env['POSTGRES_DB'])))

def database():
    return connect_qa(env['POSTGRES_DB']) if pg else sqlite3.connect(runtime / 'qa.sqlite3')

flags = subprocess.CREATE_NO_WINDOW
processes = []


def launch(args, cwd=root):
    log = open(runtime / f'process-{len(processes)}.log', 'w', encoding='utf-8')
    proc = subprocess.Popen(args, cwd=cwd, env=env, stdout=log, stderr=log, creationflags=flags)
    processes.append(proc)


def wait(url):
    for _ in range(20):
        try:
            with urllib.request.urlopen(url, timeout=1):
                return
        except OSError:
            time.sleep(0.5)
    raise RuntimeError(f'No respondió {url}; procesos {[(p.pid, p.poll()) for p in processes]}. Revisar .qa-runtime/process-*.log')


try:
    python = root / 'backend/.venv/Scripts/python.exe'
    subprocess.run([python, 'manage.py', 'migrate', '--noinput'], cwd=root / 'backend', env=env, check=True, stdout=subprocess.DEVNULL)
    subprocess.run([python, 'manage.py', 'shell', '-c', "exec(open('../scripts/qa_seed.py', encoding='utf-8').read())"], cwd=root / 'backend', env=env, check=True, stdout=subprocess.DEVNULL)
    launch([python, 'manage.py', 'runserver', '127.0.0.1:18080', '--noreload'], root / 'backend')
    if contingency:
        subprocess.run(['node', 'node_modules/vite/bin/vite.js', 'build', '--outDir', str(runtime / 'dist')], env=env, cwd=root, check=True, stdout=subprocess.DEVNULL)
        for asset in (runtime / 'dist').rglob('*.js'):
            if env['VITE_OFFLINE_CONTINGENCY_PASSWORD'].encode() in asset.read_bytes():
                raise AssertionError('Clave expuesta en bundle')
    launch(['node', 'node_modules/vite/bin/vite.js', 'preview', '--host', '127.0.0.1', '--port', '4183', '--strictPort', *(['--outDir', str(runtime / 'dist')] if contingency else [])])
    wait('http://127.0.0.1:4183/pos')
    launch([r'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe', '--headless=new', '--disable-gpu', '--no-first-run', '--disable-breakpad', '--disable-crash-reporter', '--disable-background-networking', '--disable-extensions', '--disable-component-update', '--mute-audio',
            '--remote-debugging-port=9223', f'--user-data-dir={runtime / "browser-profile"}', 'about:blank'])
    for url in ['http://127.0.0.1:18080/api/auth/csrf/', 'http://127.0.0.1:4183/pos', 'http://127.0.0.1:9223/json/list']:
        wait(url)
    cdp = connect()
    cdp.call('Page.enable')
    cdp.call('Page.addScriptToEvaluateOnNewDocument', {'source': '''
      const originalFetch = window.fetch.bind(window);
      window.fetch = (url, ...args) => String(url).startsWith('http://127.0.0.1:9191/')
        ? Promise.resolve(new Response(JSON.stringify({status:'ok', printer:'QA virtual'}), {status:200, headers:{'Content-Type':'application/json'}}))
        : originalFetch(url, ...args);
      window.AudioContext = undefined; window.webkitAudioContext = undefined;
    '''})
    rollback = os.environ.get('SANMARTIN_QA_ROLLBACK') == '1'
    if rollback:
        cdp.call('Page.navigate', {'url':'http://127.0.0.1:4183/manifest.webmanifest'})
        time.sleep(2)
        from qa_upgrade import seed_v8, verify_v9
        seed_v8(cdp)
    cdp.call('Page.navigate', {'url': 'http://127.0.0.1:4183/pos'})
    time.sleep(1)
    def wait_for(expression, label):
        global cdp
        for _ in range(60):
            try:
                if cdp.evaluate(f"document.body !== null && ({expression})"):
                    return
            except (OSError, EOFError):
                cdp = connect()
                cdp.call('Network.enable')
                cdp.call('Network.emulateNetworkConditions', {'offline': True, 'latency': 0, 'downloadThroughput': 0, 'uploadThroughput': 0})
            time.sleep(0.5)
        raise AssertionError(f'{label}: {cdp.evaluate("document.body.innerText.slice(0,2200)")}')

    def fill(selector, value):
        cdp.evaluate(f'''(() => {{ const el = document.querySelector({selector!r});
          if (!el) throw Error('campo no encontrado');
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, {value!r});
          el.dispatchEvent(new Event('input', {{bubbles:true}})); el.dispatchEvent(new Event('change', {{bubbles:true}})); }})()''')

    def click(label):
        cdp.evaluate(f'''(() => {{const el = [...document.querySelectorAll('button')].find(x => x.innerText.trim() === {label!r});
          if (!el) throw Error('botón no encontrado'); el.click(); }})()''')

    def fill_label(label, value):
        cdp.evaluate(f'''(() => {{ const el = [...document.querySelectorAll('input,textarea')].find(x=>x.closest('label')?.innerText.trim().startsWith({label!r}));
          if (!el) throw Error('campo no encontrado'); const proto = el.tagName==='TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
          Object.getOwnPropertyDescriptor(proto,'value').set.call(el,{value!r});
          el.dispatchEvent(new Event('input',{{bubbles:true}})); el.dispatchEvent(new Event('change',{{bubbles:true}})); }})()''')

    cdp.call('Network.enable')
    cdp.call('Network.setBlockedURLs', {'urls': ['http://127.0.0.1:9191/*', 'https://fonts.googleapis.com/*', 'https://fonts.gstatic.com/*']})
    if rollback:
        wait_for("!!document.querySelector('input[type=password]')", 'login actualizado')
        cdp.evaluate('navigator.serviceWorker.ready.then(()=>true)')
        verify_v9(cdp)
        preview = processes[1]
        preview.terminate()
        preview.wait(timeout=10)
        folder = Path((root / '.qa-runtime/rollback-path.txt').read_text(encoding='utf8'))
        assert folder.resolve().parent == (root / '.qa-runtime').resolve()
        launch(['node', 'node_modules/vite/bin/vite.js', 'preview', '--host', '127.0.0.1',
                '--port', '4183', '--strictPort', '--outDir', str(folder / 'dist')])
        wait('http://127.0.0.1:4183/pos')
        cdp.call('Page.reload')
        wait_for("document.body.innerText.includes('Caja protegida')", 'protección con datos pendientes')
        verify_v9(cdp)
        cdp.evaluate('''new Promise((resolve,reject)=>{const r=indexedDB.open('san-martin-pos');r.onsuccess=()=>{
          const db=r.result, names=['pos_pending_payments','pos_sale_drafts','pos_offline_orders','pos_offline_cancellations'];
          const tx=db.transaction(names,'readwrite');
          for (const name of names) tx.objectStore(name).delete('test-v8');
          tx.oncomplete=()=>{db.close();resolve(true)};tx.onabort=()=>reject(tx.error);
        }})''')
        cdp.evaluate('navigator.serviceWorker.getRegistration().then(r=>r.update()).then(()=>true)')
        cdp.call('Page.reload')
    wait_for("!!document.querySelector('input[type=password]')", 'login visible')
    print('Inputs', cdp.evaluate("[...document.querySelectorAll('input')].map(x=>({type:x.type,placeholder:x.placeholder,name:x.name}))"))
    fill('input:not([type=password])', 'qa_caja')
    fill('input[type=password]', 'Qa-local-2026!')
    click('Entrar al POS')
    wait_for("document.body.innerText.includes('Abrir turno')", 'inicio de sesión')
    if rollback:
        assert cdp.evaluate("indexedDB.databases().then(d=>d.find(x=>x.name==='san-martin-pos').version)") == 9
        wait_for("[...document.querySelectorAll('button')].some(x=>x.innerText.trim()==='Abrir turno' && !x.disabled)", 'apertura habilitada')
        click('Abrir turno')
        wait_for("[...document.querySelectorAll('button')].some(x=>x.innerText.includes('Churrasco QA'))", 'producto en retorno')
        cdp.evaluate("[...document.querySelectorAll('button')].find(x=>x.innerText.includes('Churrasco QA')).click()")
        cdp.evaluate("""(() => {const el=[...document.querySelectorAll('select')].find(x=>x.closest('label')?.innerText.includes('Proteína'));if(el){el.selectedIndex=1;el.dispatchEvent(new Event('change',{bubbles:true}))}})()""")
        fill_label('NOMBRE DEL CLIENTE', 'Retorno QA')
        wait_for("[...document.querySelectorAll('button')].some(x=>x.innerText.trim()==='Cotizar' && !x.disabled)", 'cotizar retorno')
        click('Cotizar')
        wait_for("document.body.innerText.includes('Cotización activa')", 'cotización retorno')
        fill_label('Efectivo recibido','10000')
        wait_for("[...document.querySelectorAll('button')].some(x=>x.innerText.trim()==='Confirmar recepción del pago' && !x.disabled)", 'pago retorno')
        click('Confirmar recepción del pago')
        wait_for("!document.body.innerText.includes('Cotización activa') && document.body.innerText.includes('Agrega productos a la venta')", 'venta retorno')
        with database() as db:
            assert db.execute('select total_amount,change_given from orders').fetchall()==[(5000,5000)]
        print('Retorno con la misma URL, sesión y venta de prueba OK')
        raise SystemExit(0)
    def test_contingency():
        wait_for("!!document.querySelector('button.pos-navbar-logout:not(:disabled)')", 'salida habilitada')
        cdp.evaluate("document.querySelector('button.pos-navbar-logout').click()")
        wait_for("!!document.querySelector('[role=alertdialog] .pos-dialog-primary')", 'confirmar salida')
        cdp.evaluate("document.querySelector('[role=alertdialog] .pos-dialog-primary').click()")
        wait_for("!!document.querySelector('input[type=password]')", 'login contingencia')
        cdp.call('Network.emulateNetworkConditions', {'offline': True, 'latency': 0, 'downloadThroughput': 0, 'uploadThroughput': 0})
        fill('input:not([type=password])', 'qa_contingencia')
        fill('input[type=password]', 'incorrecta')
        click('Entrar al POS')
        wait_for("document.body.innerText.includes('Verifica tu usuario')", 'rechazo de clave incorrecta')
        fill('input[type=password]', 'Qa-contingencia-2026!')
        click('Entrar al POS')
        wait_for("document.body.innerText.includes('Abrir turno')", 'acceso contingencia')
        click('Abrir turno')
        wait_for("document.body.innerText.includes('TURNO ABIERTO')", 'turno contingencia')
        cdp.call('Network.emulateNetworkConditions', {'offline': False, 'latency': 0, 'downloadThroughput': -1, 'uploadThroughput': -1})
        wait_for("!!document.querySelector('button[title*=reconectar]')", 'control reconectar')
        cdp.evaluate("[...document.querySelectorAll('button')].find(x=>x.title.toLowerCase().includes('reconectar')).click()")
        wait_for("!!document.querySelector('form[aria-label=\"Reconectar caja\"]')", 'modal reconexión')
        assert not cdp.evaluate("!!document.querySelector('input[autocomplete=username]')"), 'Debe pedir únicamente la contraseña'
        fill('input[type=password]', 'Qa-local-2026!')
        click('Reconectar')
        wait_for("!document.querySelector('form[aria-label=\"Reconectar caja\"]')", 'reconexión contingencia')
        with database() as db:
            assert db.execute('select count(*) from cash_shifts where closed_at is null').fetchone()[0] == 1
        print('Contingencia y reconexión autenticada OK')
    if contingency:
        cdp.evaluate('navigator.serviceWorker.ready.then(()=>true)')
        test_contingency()
        raise SystemExit(0)
    print('Login OK', cdp.evaluate('document.body.innerText.slice(0,1400)'))
    cdp.evaluate("navigator.serviceWorker.ready.then(()=>true)")
    print('PWA', cdp.evaluate("Promise.all([navigator.serviceWorker.getRegistration().then(Boolean), caches.keys(), navigator.storage.persisted()])"))
    print('Botones', cdp.evaluate("[...document.querySelectorAll('button')].map(x=>x.innerText.trim()).filter(Boolean).slice(0,35)"))
    wait_for("[...document.querySelectorAll('button')].some(x=>x.innerText.trim()==='Abrir turno' && !x.disabled)", 'apertura habilitada')
    click('Abrir turno')
    time.sleep(2)
    print('Estado segunda apertura', cdp.evaluate("({text:document.body.innerText.slice(-1200), fields:[...document.querySelectorAll('input')].map(x=>({id:x.id,value:x.value,valid:x.validity.valid})), buttons:[...document.querySelectorAll('button')].filter(x=>x.innerText.includes('Abrir turno')).map(x=>({disabled:x.disabled,text:x.innerText}))})"))
    wait_for("document.body.innerText.includes('Cotizar')", 'caja abierta')
    print('Caja', cdp.evaluate('document.body.innerText.slice(0,2200)'))
    print('Botones caja', cdp.evaluate("[...document.querySelectorAll('button')].map(x=>x.innerText.trim()).filter(Boolean).slice(0,50)"))
    cdp.call('Network.emulateNetworkConditions', {'offline': True, 'latency': 0, 'downloadThroughput': 0, 'uploadThroughput': 0})
    time.sleep(5)
    click('Catálogo')
    time.sleep(0.5)
    print('Catálogo offline', cdp.evaluate('document.body.innerText.slice(0,2400)'))
    print('Botones catálogo', cdp.evaluate("[...document.querySelectorAll('button')].map(x=>x.innerText.trim()).filter(Boolean).slice(0,50)"))
    click('Nuevo')
    print('Campos nuevo', cdp.evaluate("[...document.querySelectorAll('input,textarea,select')].map(x=>({tag:x.tagName,type:x.type,value:x.value, label:x.closest('label')?.innerText.slice(0,70)}))"))
    fill_label('Nombre del producto', 'Producto offline QA')
    fill_label('Precio (CLP)', '6500')
    fill_label('Descripción', 'Descripción QA')
    fill_label('Ingredientes', 'Pan')
    cdp.call('DOM.enable')
    doc = cdp.call('DOM.getDocument')
    file_node = cdp.call('DOM.querySelector', {'nodeId': doc['root']['nodeId'], 'selector': 'input[type=file]'})
    cdp.call('DOM.setFileInputFiles', {'nodeId': file_node['nodeId'], 'files': [str(root / 'public/logo-sanmartin.png')]})
    click('Guardar producto')
    wait_for("document.body.innerText.includes('Producto offline QA')", 'producto local')
    print('Producto offline OK')
    cdp.evaluate("[...document.querySelectorAll('button')].find(x=>x.innerText.trim().startsWith('Modificadores (')).click()")
    click('Nuevo')
    print('Formulario modificador', cdp.evaluate("[...document.querySelectorAll('input,select')].map(x=>({type:x.type,label:x.closest('label')?.innerText.trim().slice(0,45)}))"))
    fill_label('Nombre', 'Extra offline QA')
    fill_label('Precio (CLP)', '700')
    click('Guardar modificador')
    wait_for("document.body.innerText.includes('Extra offline QA')", 'modificador offline')
    print('Modificador offline OK')
    click('VOLVER A CAJA')
    cdp.call('Browser.setDownloadBehavior', {'behavior': 'allow', 'downloadPath': str(runtime)})
    click('Descargar respaldo')
    for _ in range(20):
        backups = list(runtime.glob('*.json'))
        if backups:
            break
        time.sleep(0.5)
    assert backups, 'No se descargó el respaldo'
    backup = json.loads(backups[0].read_text(encoding='utf-8'))
    assert backup['catalog'] and backup['catalog'][0].get('image'), 'Falta imagen en respaldo'
    print('Respaldo JSON con imagen OK')
    cdp.call('Page.reload')
    wait_for("document.body.innerText.includes('VENTA')", 'recarga offline')
    wait_for("[...document.querySelectorAll('button')].some(x=>x.innerText.includes('Producto offline QA'))", 'producto tras recarga')
    print('Recarga PWA y catálogo local OK')
    wait_for("[...document.querySelectorAll('button')].some(x=>x.innerText.includes('Producto offline QA') && !x.disabled)", 'producto disponible en caja')
    cdp.evaluate("[...document.querySelectorAll('button')].find(x=>x.innerText.includes('Producto offline QA')).click()")
    cdp.evaluate("[...document.querySelectorAll('summary')].find(x=>x.innerText.includes('Agregados y exclusiones')).click()")
    wait_for("[...document.querySelectorAll('label')].some(x=>x.innerText.includes('Extra offline QA'))", 'extra local visible')
    cdp.evaluate("[...document.querySelectorAll('label')].find(x=>x.innerText.includes('Extra offline QA')).querySelector('input').click()")
    print('Campos venta', cdp.evaluate("[...document.querySelectorAll('input,textarea')].map(x=>({type:x.type,placeholder:x.placeholder,label:x.closest('label')?.innerText.slice(0,50)}))"))
    fill_label('NOMBRE DEL CLIENTE', 'Cliente QA')
    wait_for("[...document.querySelectorAll('button')].some(x=>x.innerText.trim()==='Cotizar' && !x.disabled)", 'cotizar habilitado')
    print('Estado antes de cotizar', cdp.evaluate("({buttons:[...document.querySelectorAll('button')].filter(x=>x.innerText.trim()==='Cotizar').map(x=>({disabled:x.disabled})), inputs:[...document.querySelectorAll('input')].filter(x=>x.value==='Cliente QA').length})"))
    click('Cotizar')
    time.sleep(2)
    print('Estado cotización', cdp.evaluate("({alerts:[...document.querySelectorAll('[role=alert],[role=status]')].map(x=>x.innerText), buttons:[...document.querySelectorAll('button')].filter(x=>x.innerText.trim().includes('Cotiz')).map(x=>({text:x.innerText,disabled:x.disabled})), inputs:[...document.querySelectorAll('input')].filter(x=>x.placeholder.includes('Nombre')).map(x=>x.value)})"))
    print('Cotización offline', cdp.evaluate('document.body.innerText.slice(0,2400)'))
    print('Botones pago', cdp.evaluate("[...document.querySelectorAll('button')].map(x=>x.innerText.trim()).filter(Boolean).slice(-25)"))
    wait_for("document.body.innerText.includes('Cotización activa')", 'cotización local')
    fill_label('Efectivo recibido', '10000')
    wait_for("[...document.querySelectorAll('button')].some(x=>x.innerText.trim()==='Confirmar recepción del pago' && !x.disabled)", 'pago habilitado')
    click('Confirmar recepción del pago')
    wait_for("document.body.innerText.includes('1 registro') || document.body.innerText.includes('Venta #')", 'venta offline')
    print('Venta offline OK', cdp.evaluate('document.body.innerText.slice(-1200)'))
    click('Cerrar turno')
    time.sleep(1)
    print('Cierre offline', cdp.evaluate('document.body.innerText.slice(-1500)'))
    wait_for("[...document.querySelectorAll('button')].filter(x=>x.innerText.trim()==='Cerrar turno').length > 1", 'confirmación cierre')
    cdp.evaluate("[...document.querySelectorAll('button')].filter(x=>x.innerText.trim()==='Cerrar turno').at(-1).click()")
    wait_for("document.body.innerText.includes('Abrir turno')", 'turno cerrado offline')
    wait_for("[...document.querySelectorAll('button')].some(x=>x.innerText.trim()==='Abrir turno' && !x.disabled)", 'segunda apertura habilitada')
    click('Abrir turno')
    wait_for("document.body.innerText.includes('TURNO ABIERTO') && document.body.innerText.includes('VENTA')", 'segundo turno')
    print('Segundo turno offline OK')
    continuous = os.environ.get('SANMARTIN_QA_CONTINUOUS') == '1'
    if not continuous:
        # Recuperar la red también verifica la sincronización del OPEN pendiente.
        cdp.call('Network.emulateNetworkConditions', {'offline': False, 'latency': 0, 'downloadThroughput': -1, 'uploadThroughput': -1})
        time.sleep(15)
        print('Reconexión inicial', cdp.evaluate('document.body.innerText.slice(-900)'))
        cdp.call('Network.emulateNetworkConditions', {'offline': True, 'latency': 0, 'downloadThroughput': 0, 'uploadThroughput': 0})
        time.sleep(6)
    wait_for("[...document.querySelectorAll('button')].some(x=>x.innerText.includes('Producto offline QA') && !x.disabled)", 'producto disponible en caja')
    cdp.evaluate("[...document.querySelectorAll('button')].find(x=>x.innerText.includes('Producto offline QA')).click()")
    fill_label('NOMBRE DEL CLIENTE', 'Segundo cliente QA')
    cdp.evaluate("[...document.querySelectorAll('label')].find(x=>x.innerText.includes('Este pedido es delivery')).querySelector('input').click()")
    fill_label('Valor delivery', '1000')
    fill_label('Dirección de entrega', 'Calle QA 123')
    wait_for("[...document.querySelectorAll('button')].some(x=>x.innerText.trim()==='Cotizar' && !x.disabled)", 'segunda cotización')
    click('Cotizar')
    wait_for("document.body.innerText.includes('Cotización activa')", 'segunda cotización activa')
    print('Segunda cotización activa', cdp.evaluate('document.body.innerText.slice(0,1800)'))
    fill_label('Efectivo recibido', '10000')
    wait_for("[...document.querySelectorAll('button')].some(x=>x.innerText.trim()==='Confirmar recepción del pago' && !x.disabled)", 'segundo pago')
    click('Confirmar recepción del pago')
    time.sleep(1)
    print('Segundo pago estado', cdp.evaluate('document.body.innerText.slice(0,2000)'))
    wait_for("!document.body.innerText.includes('Cotización activa') && document.body.innerText.includes('Venta #1 guardada') && document.body.innerText.includes('Agrega productos a la venta')", 'segunda venta')
    wait_for("[...document.querySelectorAll('button')].some(x=>x.innerText.trim()==='Cerrar turno' && !x.disabled)", 'cierre habilitado')
    fill_label('Efectivo contado físicamente', '6500')
    click('Cerrar turno')
    wait_for("[...document.querySelectorAll('button')].filter(x=>x.innerText.trim()==='Cerrar turno').length > 1", 'segundo cierre')
    cdp.evaluate("[...document.querySelectorAll('button')].filter(x=>x.innerText.trim()==='Cerrar turno').at(-1).click()")
    wait_for("document.body.innerText.includes('Abrir turno')", 'segundo turno cerrado')
    print('Segunda venta y cierre offline OK')
    if continuous:
        cdp.call('Page.reload')
        time.sleep(3)
        wait_for("document.body.innerText.includes('Abrir turno')", 'cierre tras recarga')
        cdp.evaluate('''window.failures=0;window.realFetch=window.fetch;window.fetch=(url,...args)=>String(url).includes('/api/orders/sync/') && ++window.failures ? Promise.resolve(new Response('{"detail":"QA indisponible"}',{status:503,headers:{'Content-Type':'application/json'}})) : window.realFetch(url,...args)''')
        cdp.call('Network.emulateNetworkConditions', {'offline':False,'latency':0,'downloadThroughput':-1,'uploadThroughput':-1})
        time.sleep(10)
        def counts():
            return cdp.evaluate('''new Promise(resolve=>{const r=indexedDB.open('san-martin-pos');r.onsuccess=async()=>{const db=r.result;const values=await Promise.all(['pos_offline_orders','pos_offline_shift_events','pos_catalog_mutations'].map(k=>new Promise(done=>{const req=db.transaction(k).objectStore(k).count();req.onsuccess=()=>done(req.result)})));db.close();resolve(values)}})''')
        print('Pendientes tras 503',counts())
        assert cdp.evaluate('window.failures') > 0
        assert counts()[:2]==[2,3],counts()
        cdp.evaluate('''window.savedCodes=[];window.fetch=async (url,...args)=>{
          const reply=await window.realFetch(url,...args);
          if(String(url).includes('/api/orders/sync/')){
            window.savedCodes.push(reply.status);
            throw new TypeError('Respuesta perdida tras persistir');
          }
          return reply;
        };window.dispatchEvent(new Event("online"));true''')
        wait_for("window.savedCodes.includes(201)", 'venta confirmada en servidor')
        with database() as db:
            assert db.execute('select count(*) from orders').fetchone()[0] == 1
        assert counts()[:2] == [2,3]
        print('Respuesta perdida tras 201, una venta persistida y dos en cola')
        cdp.evaluate('window.fetch=window.realFetch;window.dispatchEvent(new Event("online"));true')
        for i in range(45):
            if counts()==[0,0,0]:break
            time.sleep(1)
        print('Colas tras reintento',counts())
        assert counts()==[0,0,0],counts()
    else:
        cdp.call('Network.emulateNetworkConditions', {'offline': False, 'latency': 0, 'downloadThroughput': -1, 'uploadThroughput': -1})
        wait_for("!document.body.innerText.includes('Los cambios se guardan en este equipo')", 'reconexión')
        time.sleep(8)
        print('Tras reconexión', cdp.evaluate('document.body.innerText.slice(-1600)'))
    with database() as db:
        shifts = db.execute('select count(*) from cash_shifts where closed_at is not null').fetchone()[0]
        orders = db.execute('select total_amount,change_given from orders order by total_amount').fetchall()
        assert db.execute('select count(distinct uuid) from orders').fetchone()[0] == 2
        assert db.execute('select count(distinct cash_shift_id) from orders').fetchone()[0] == 2
        products = db.execute("select price,image_url from products where name='Producto offline QA'").fetchall()
    assert shifts == 2 and orders == [(7200, 2800), (7500, 2500)], (shifts, orders)
    assert len(products) == 1 and products[0][0] == 6500 and products[0][1], products
    print('Conciliación de base verificada: 2 turnos, 2 ventas, producto e imagen')
    wait_for("!!document.querySelector('.pos-wifi-online') || !document.querySelector('.pos-wifi-offline')", 'reconexión completa')
    cdp.call('Network.emulateNetworkConditions', {'offline':True,'latency':0,'downloadThroughput':0,'uploadThroughput':0})
    wait_for("!!document.querySelector('.pos-wifi-offline')", 'desconexión para salida')
    click('Cerrar sesión')
    wait_for("!!document.querySelector('[role=alertdialog] .pos-dialog-primary')", 'confirmar salida offline')
    cdp.evaluate("document.querySelector('[role=alertdialog] .pos-dialog-primary').click()")
    wait_for("!!document.querySelector('input[type=password]')", 'sesión local cerrada')
    cdp.call('Network.emulateNetworkConditions', {'offline':False,'latency':0,'downloadThroughput':-1,'uploadThroughput':-1})
    cdp.call('Page.reload')
    time.sleep(3)
    wait_for("!!document.querySelector('input[type=password]')", 'sesión cerrada tras recarga')
    assert cdp.evaluate("fetch('/api/auth/session/').then(r=>r.status)") == 403
    print('Logout offline y sesión invalidada al reconectar OK')

finally:
    for proc in reversed(processes):
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()
