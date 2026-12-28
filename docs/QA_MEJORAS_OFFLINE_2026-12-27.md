# Validación local de mejoras offline

## Alcance

Se contrastó `MEJORAS_OFFLINE_2026-12-26.md` con el código y se ejecutaron pruebas sobre datos sintéticos. No se modificó producción. El navegador de QA usa un perfil independiente, una API Django local y SQLite temporal. La desconexión se simula mediante Chrome DevTools Protocol.

| Función | Verificación | Resultado |
|---|---|---|
| Catálogo local | Crear producto con foto y modificador sin red, recargar y comprobar disponibilidad | Aprobado en navegador |
| Cola y conciliación | Abrir, vender, cerrar y abrir otro turno sin red; reconectar y consultar base | Aprobado en navegador y SQLite |
| Montos | Venta con extra, efectivo y vuelto; segunda venta con delivery | Totales y vueltos conciliados en SQLite |
| Respaldo | Descargar JSON offline y comprobar catálogo e imagen | Aprobado |
| PWA | Registro del service worker y recarga sin red | Aprobado en navegador aislado |
| Persistencia | Solicitud de almacenamiento persistente | Implementada; el navegador de QA no concedió persistencia |
| Contingencia | Acceder offline y reconectar con autenticación del servidor sin recargar | Aprobado con credenciales sintéticas |
| Monitoreo | Simular API saludable, caída y error del receptor | Prueba unitaria del Worker; publicación y receptor pendientes |
| PostgreSQL | Django, catálogo y ventas en PostgreSQL 16.15 temporal, incluido el bloque de concurrencia | 57 de 57 aprobadas, sin omisiones |
| Impresora DINON | Puente simulado durante QA | Validación física pendiente |

## Ejecución

Desde la raíz, con dependencias instaladas y Edge disponible en Windows:

```powershell
npm run build
.\backend\.venv\Scripts\python.exe scripts/qa_browser.py
$env:SANMARTIN_QA_CONTINGENCY='1'
.\backend\.venv\Scripts\python.exe scripts/qa_browser.py
Remove-Item Env:SANMARTIN_QA_CONTINGENCY
```

El primer recorrido usa el bundle de `dist`. El segundo compila un bundle aislado con una cuenta ficticia. Los servidores se cierran al terminar. Los registros y las bases sintéticas quedan en `.qa-runtime`, excluido de Git.

Las pruebas Django de catálogo y ventas con `config.qa_local_settings` ejecutaron 57 casos, con 3 omitidos. `makemigrations --check --dry-run` no detectó cambios pendientes.

Con Node 24.22.3 pasaron 126 de 126 pruebas sin omisiones. Se sustituyeron nueve casos de categorías y combos fijos por tres sobre categorías dinámicas, integridad y promociones reales. La suite anterior tenía 132 casos. Se ajustaron los contratos de favicon y actualización del folio, se aplicaron los estilos de estado de venta y se probó el generador de pedidos de WhatsApp utilizado por el carrito. La compilación pasó con advertencia de tamaño del bundle principal.

En Edge se rechazó una clave incorrecta, se comprobó el ingreso de contingencia y se reconectó usando solo la contraseña de la cuenta conocida. Se verificó un único turno abierto en SQLite y la ausencia de la clave ficticia en los JS de esa compilación. En el recorrido de caja se conciliaron dos ventas de $7.200 y $7.500 con vueltos de $2.800 y $2.500. Hubo una reconexión entre la apertura del segundo turno y su venta. Estos recorridos no cubren una caída física de energía, un navegador recién instalado sin caché ni todas las combinaciones de anulaciones y cambios de catálogo.

## Límites y entrega

El almacenamiento persistente depende del navegador. En esta ejecución Edge no lo concedió. El verificador local de contingencia es público y admite comprobaciones sin servidor. Usar una clave aleatoria larga y exclusiva. Rotar cualquier clave incluida en versiones anteriores y nunca reutilizar credenciales de Django.

La instancia habitual respondió pero denegó la creación de bases. Se utilizó otra instancia local efímera sin cambiar los permisos existentes. Django eliminó la base de prueba y se verificó que quedaban cero bases de QA antes de detener la instancia.

Quedan pendientes la aceptación física de impresión y la configuración efectiva del monitor externo. El catálogo de respaldo se actualizó desde la carta pública. El archivo original del plan conserva su nombre hasta completar la aprobación integral.
