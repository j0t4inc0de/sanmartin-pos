# Validación local de mejoras offline

**No desplegar b583d5f.** En esa versión el cierre pendiente de un turno impide cerrar el siguiente sin red. La corrección local comprueba el UUID del turno actual y mantiene los bloqueos de pago y envío. Este informe corresponde al árbol de trabajo local posterior a ese commit.

[Plan original renombrado](../ECHO-2026-12-28_00-01_MEJORAS_OFFLINE_2026-12-26.md). Se usa ECHO por solicitud del responsable del proyecto. Sigue pendiente la aprobación integral.

## Cinco bloques de prueba

1. **Retorno de versión.** Edge migró IndexedDB de 8 a 9 y conservó cuatro registros sintéticos en 11 almacenes. Volver directamente a la versión 8 produce VersionError. Se compiló una variante de 4c7f269 compatible con 9. En la misma URL y perfil bloqueó la caja con pendientes y conservó los cuatro registros. Tras retirar exclusivamente las muestras del ensayo permitió iniciar sesión y vender con Django y SQLite. En caja real conciliar antes de volver, conservar el perfil y usar el retorno solo conectado. Nunca borrar pendientes ni limpiar datos del sitio.
2. **Carga concurrente.** PostgreSQL 16.15 y cliente de prueba Django con seis trabajadores. De 600 solicitudes, 300 devolvieron 201 y los 300 reintentos devolvieron 200. Se verificaron 300 folios consecutivos de $5.000. Duración de 27,30 s, p95 de 364,5 ms y máximo de 616,7 ms. El ensayo mide la API local, sin latencia de internet ni carga sostenida.
3. **Corte y conciliación.** Edge con el frontend compilado y PostgreSQL. Primer turno abierto con red, dos cierres sin reconectar, producto con foto y modificador offline y recarga desconectada. Tras un 503 quedaron dos ventas y tres eventos. Se descartó la respuesta de una venta ya guardada con 201. El reintento vació las tres colas sin duplicarla. Dos turnos cerrados, dos ventas por $7.200 y $7.500, vueltos de $2.800 y $2.500.
4. **Sesiones y permisos.** Se corrigió el cierre de sesión offline para invalidar la cookie al reconectar. En Edge se verificó el rechazo posterior de la sesión. Se probó una clave de contingencia incorrecta y reconexión autenticada con una cuenta ficticia. Django comprobó aislamiento de pedidos y turnos de otro usuario y denegación por permisos revocados. Esto no cubre una auditoría de seguridad completa.
5. **Migración y recuperación.** PostgreSQL temporal aislado en Windows. Se restauraron 10.000 productos, 21 modificadores y una categoría. Migración de catálogo 0004 a 0005 en 4,54 s incluyendo Django, segunda ejecución sin cambios en campos previos. Después del flujo de Edge se restauró otro volcado y se compararon recuentos y contenido de siete tablas de ventas, turnos y catálogo. Se ejecutaron 59 pruebas de catálogo y ventas sin omisiones. La fase de navegador se repitió por separado tras corregir una espera de la prueba.

## Repetición local en PowerShell

Desde la raíz con Node 24, dependencias del proyecto, Edge y PostgreSQL 16 en su ruta estándar. Usar una consola sin variables de QA anteriores. Detenerse si falla un comando.

~~~powershell
npm run build
$tests = (Get-ChildItem tests -Filter *.test.mjs).FullName
node --test --test-concurrency=3 @tests
$python = '.\backend\.venv\Scripts\python.exe'
& $python scripts/qa_release_pg.py
& $python scripts/qa_rollback.py
$env:SANMARTIN_QA_ROLLBACK='1'
try { & $python scripts/qa_browser.py } finally { Remove-Item Env:SANMARTIN_QA_ROLLBACK }
$env:SANMARTIN_QA_CONTINGENCY='1'
try { & $python scripts/qa_browser.py } finally { Remove-Item Env:SANMARTIN_QA_CONTINGENCY }
~~~

## Alcance y pendientes

En Node 24 pasaron las 126 pruebas de JavaScript de 33 suites, sin omisiones. La compilación pasó con advertencia por tamaño del bundle principal. El navegador de prueba descargó el JSON offline y verificó el catálogo e imagen. Se comprobó el service worker y la recarga sin conexión. Edge no concedió almacenamiento persistente. Instalar y verificar la PWA en la caja real, conservar respaldos y comprobar espacio libre.

Antes de liberar, ensayar Docker, proxy y configuración de destino en un entorno aislado, comprobar restauración de archivos multimedia, probar corte e impresión con DINON física y verificar que el monitor externo entrega una alerta. El puente se simuló y el Worker se probó localmente. No se simuló pérdida física de energía. El catálogo de respaldo proviene de la carta pública y conviene cotejarlo con el catálogo vigente.

El verificador de contingencia se distribuye en el frontend. Rotar claves de versiones anteriores, emplear una clave larga aleatoria exclusiva y nunca reutilizar credenciales de Django. No se modificó producción.
