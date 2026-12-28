# Ensayo previo a producción

Usar el SHA completo recibido en ambos equipos. Detenerse ante cualquier error. Ejecutar en un host de pruebas con Docker Compose v2 y recursos suficientes, fuera del servidor que atiende ventas. La configuración de producción usa nombres fijos y una red externa. No ejecutar ese Compose ni copiar sus secretos. Este procedimiento aún necesita ejecución en Docker.

## 1. Linux, desde un clon de pruebas en Bash

El siguiente bloque genera un proyecto nuevo con el Dockerfile, entrypoint y Gunicorn del repositorio, PostgreSQL 16, volúmenes de ensayo y un puerto exclusivo de loopback. No usar una sesión con variables de producción.

```bash
set -euo pipefail
read -rp 'SHA completo recibido: ' sha
[[ "$sha" =~ ^[0-9a-f]{40}$ ]]
git fetch origin feature/pos-online
test "$(git rev-parse FETCH_HEAD)" = "$sha"
docker compose version
umask 077
qa=$(mktemp -d)
echo "Carpeta de ensayo $qa"
git archive "$sha" backend | tar -x -C "$qa"
cd "$qa"
test ! -e backend/.env
export QA_PASSWORD=$(openssl rand -hex 24)
export QA_KEY=$(openssl rand -hex 48)
cat > qa.yml <<'YAML'
services:
  db:
    image: postgres:16-alpine
    environment:
      POSTGRES_DB: qa
      POSTGRES_USER: qa
      POSTGRES_PASSWORD: ${QA_PASSWORD:?}
    volumes:
      - data:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U qa -d qa"]
      interval: 3s
      timeout: 5s
      retries: 20
  api:
    build: ./backend
    depends_on:
      db:
        condition: service_healthy
    environment:
      POSTGRES_HOST: db
      POSTGRES_PORT: "5432"
      POSTGRES_DB: qa
      POSTGRES_USER: qa
      POSTGRES_PASSWORD: ${QA_PASSWORD:?}
      DJANGO_SECRET_KEY: ${QA_KEY:?}
      DJANGO_DEBUG: "false"
      DJANGO_CSRF_TRUSTED_ORIGINS: http://127.0.0.1:4173
      DJANGO_SESSION_COOKIE_SECURE: "false"
      DJANGO_CSRF_COOKIE_SECURE: "false"
    ports: ["127.0.0.1:18081:8000"]
    volumes:
      - media:/app/media
volumes:
  media:
  data:
YAML
project="smqa$(openssl rand -hex 6)"
echo "Proyecto de ensayo $project"
dc() { docker compose -p "$project" -f "$qa/qa.yml" "$@"; }
dc up -d --build
curl -fsS --retry 20 --retry-all-errors --retry-delay 3 http://127.0.0.1:18081/api/auth/csrf/ | grep -q csrfToken
dc exec -T api python manage.py check
dc exec -T api python manage.py collectstatic --noinput
dc exec -T api python manage.py migrate --check
dc exec -T api python manage.py showmigrations catalog | grep -F '[X] 0005_catalog_client_uuid'
dc exec -T -e SANMARTIN_QA_LOAD=1 api python manage.py test apps.catalog apps.sales --noinput
dc exec api python manage.py createsuperuser --username qa_caja --email qa@example.invalid
dc exec -T api python manage.py shell -c "from apps.catalog.models import Category,Product; c,_=Category.objects.get_or_create(slug='sandwiches',defaults={'name':'Sándwiches'}); Product.objects.create(category=c,slug='qa-pos',name='Sándwich QA',price=5000,description='Proteína a elección',ingredients=['Pan','Tomate'])"
```

Esperar 59 pruebas OK sin omisiones y 300 respuestas 201 más 300 respuestas 200. Crear una contraseña exclusiva de ensayo. Mantener abierta esta sesión. Las cookies sin Secure son solo para este túnel local. Validar aparte la configuración real de HTTPS y proxy en staging con cookies seguras, CSRF, login, catálogo, fotos y cierre de sesión.

## 2. PC con Edge, Node 24 y la DINON

En PowerShell abrir el túnel con el usuario y host del laboratorio. Dejarlo abierto.

```powershell
$destino = Read-Host 'usuario@host de ensayo'
ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:18081:127.0.0.1:18081 $destino
```

En otra consola desde un clon del proyecto, usar un directorio nuevo sin archivos de entorno. Usar credenciales ficticias. Esta compilación se descarta después del ensayo.

```powershell
$ErrorActionPreference = 'Stop'
$sha = Read-Host 'SHA completo recibido'
if ($sha -notmatch '^[0-9a-f]{40}$') { throw 'SHA inválido' }
git fetch origin feature/pos-online
if ($LASTEXITCODE -ne 0 -or (git rev-parse FETCH_HEAD) -ne $sha) { throw 'Revisar versión' }
$dir = Join-Path $env:TEMP ("smqa-" + [guid]::NewGuid())
git worktree add --detach $dir $sha
if ($LASTEXITCODE -ne 0) { throw 'Falló el worktree' }
Set-Location $dir
$env:VITE_API_PROXY_TARGET = 'http://127.0.0.1:18081'
$env:VITE_OFFLINE_CONTINGENCY_USERNAME = 'qa_caja'
$env:VITE_OFFLINE_CONTINGENCY_PASSWORD = [guid]::NewGuid().ToString('N')
npm ci
if ($LASTEXITCODE -ne 0) { throw 'Falló npm ci' }
npm run build
if ($LASTEXITCODE -ne 0) { throw 'Falló build' }
Remove-Item Env:VITE_OFFLINE_CONTINGENCY_PASSWORD, Env:VITE_OFFLINE_CONTINGENCY_USERNAME
npx vite preview --host 127.0.0.1 --port 4173 --strictPort
```

## 3. Aceptación manual

1. En un perfil nuevo de Edge abrir http://127.0.0.1:4173/pos e iniciar sesión con qa_caja. Verificar Sándwich QA. Si aparecen datos de clientes reales, detenerse. Instalar la PWA y volver a abrirla. En la consola del mismo origen ejecutar `await navigator.storage.persisted()`. Registrar el resultado. Si es falso, revisar políticas, espacio y respaldo antes de aprobar. El permiso de localhost no garantiza el del dominio final.
2. Con autorización del local y la impresora libre, comprobar el puente en Impresora. Imprimir la muestra. Abrir turno, cobrar $5.000 más $1.500 de delivery con $10.000. Debe verse vuelto de $3.500 durante la impresión. Verificar dirección solo en cliente, delivery antes del total, logo centrado y sin nombre. Cocina sin logo, tipo destacado, nombre, proteína, extras y notas legibles. Revisar cortes, acentos y ausencia de duplicados. En el pedido siguiente comprobar delivery y dirección vacíos.
3. Pasar solo la pestaña de QA a Offline en DevTools. Recargar, crear un producto con foto, vender y cerrar con notas. Abrir otro turno, vender y cerrar sin reconectar. Guardar respaldo JSON. Verificar que las notas salen una vez en papel separado del detalle y que los totales cuadran. Volver a Online y verificar cero pendientes, tres ventas distintas entre los dos turnos, dos cierres y foto disponible. Cerrar sesión sin red y comprobar al reconectar que se exige autenticación. No borrar IndexedDB.
4. En la sesión Linux, comparar folios e importes con los papeles. Restaurar un respaldo en otra base del laboratorio y comprobar los archivos de imagen en una carpeta nueva.

```bash
dc exec -T db psql -U qa -d qa -c 'TABLE orders' -c 'TABLE cash_shifts'
dc exec -T db pg_dump -U qa -Fc qa > qa.dump
dc exec -T db createdb -U qa recuperada
dc exec -T db pg_restore -U qa -d recuperada --exit-on-error < qa.dump
for base in qa recuperada; do
  dc exec -T db psql -XAt -v ON_ERROR_STOP=1 -U qa -d "$base" -c 'SELECT * FROM orders ORDER BY id' -c 'SELECT * FROM cash_shifts ORDER BY id' -c 'SELECT * FROM products ORDER BY id' > "$base.txt"
done
diff -u qa.txt recuperada.txt
dc exec -T api tar -C /app/media -cf - . > media.tar
mkdir restaurado
tar -xf media.tar -C restaurado
find restaurado -type f
```

Abrir la foto restaurada y compararla con la original. No aceptar una carpeta vacía. Guardar resultados sin secretos. Tras terminar, comprobar el nombre del proyecto con `dc ps` y detener únicamente el laboratorio con `dc stop`.

5. En una cuenta de ensayo de Cloudflare usar una copia del Worker de `ops/` con nombre independiente, URL de staging y secreto ALERT_WEBHOOK_URL para un canal de prueba. Verificar una ejecución saludable sin aviso, cambiar solo el destino de la copia a una ruta de prueba que devuelva 503 y confirmar recepción del aviso en el siguiente ciclo de cinco minutos. Restablecer el destino sano y comprobar que cesan los avisos. Retirar el Worker de prueba. No interrumpir producción.
6. Antes de autorizar, confirmar respaldo privado de la base y medios, colas reales vacías, catálogo vigente y ventana de mantenimiento. Preparar clave nueva exclusiva de contingencia de al menos 24 caracteres. El retorno debe admitir IndexedDB 9. No volver directamente al cliente v8 ni revertir migraciones con operaciones pendientes. Ver docs/QA_MEJORAS_OFFLINE_2026-12-27.md.
