# Monitoreo de la API

El Worker consulta el endpoint CSRF cada cinco minutos. Para habilitar avisos,
publicar `wrangler.uptime.toml` en la cuenta de Cloudflare y configurar el secreto
`ALERT_WEBHOOK_URL` con un receptor que acepte JSON con el campo `text`.
El despliegue y el receptor se configuran en la cuenta del responsable de infraestructura.

## Publicación coordinada del POS

1. Antes del cambio, sincronizar y descargar los respaldos de las cajas con trabajo pendiente. Conservarlos en un lugar privado, pues contienen datos de los pedidos. Preparar respaldo de PostgreSQL y de los archivos de productos. Registrar la versión anterior.
2. En el servidor, preparar el backend del mismo commit que el frontend. Revisar `python manage.py migrate --plan`, ejecutar `python manage.py migrate` y verificar `python manage.py showmigrations catalog`. Debe aparecer aplicada `0005_catalog_client_uuid`. Reiniciar Django y comprobar sesión y catálogo antes de publicar la interfaz.
3. En Cloudflare Pages, reemplazar la contraseña anterior de contingencia por una clave aleatoria exclusiva de al menos 24 caracteres. Configurar juntas `VITE_OFFLINE_CONTINGENCY_USERNAME` y `VITE_OFFLINE_CONTINGENCY_PASSWORD`. Sin ambas variables la contingencia queda deshabilitada. Compilar con `npm run build`. El navegador recibe un verificador público derivado con PBKDF2, que permite comprobar claves localmente. Una clave corta sigue siendo insegura. Reservar los equipos de caja a personal autorizado.
4. Publicar el contenido de `dist`, incluido `sw.js`. En cada caja, cerrar las pestañas antiguas tras sincronizar y abrir el POS conectado. Confirmar que carga el catálogo y que la recarga sin red funciona. Evitar borrar datos del sitio. Si hay trabajo pendiente, conservar el mismo perfil hasta conciliarlo.
5. Verificar el monitor con una alerta controlada hacia el receptor autorizado. Confirmar impresión y corte de ambas comandas y cierre con la DINON. No registrar ventas ficticias en producción.
6. Si hay incidencias, detener la actualización del resto de cajas, conservar las colas y respaldos y revisar la compatibilidad antes de volver a una versión anterior. IndexedDB pasó a versión 9. Un frontend que solo abra versión 8 no podrá leerla. Evitar revertir las columnas de identificación mientras existan reintentos pendientes.
