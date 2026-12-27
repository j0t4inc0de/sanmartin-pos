# Plan de Mejoras — Modo Sin Conexión (`sanmartin-pos`)

Este documento detalla la checklist de mejoras a implementar en `sanmartin-pos` para que el sistema resista cortes de luz/internet en `jota-server` sin interrumpir la operación de caja, sin confundir al cajero y sin riesgo de perder datos.

> **Nota para quien implemente:** mantener las variables de contingencia (`VITE_OFFLINE_CONTINGENCY_USERNAME` y `VITE_OFFLINE_CONTINGENCY_PASSWORD`) configuradas en el build/deploy de Cloudflare Pages y **no** volver a agregar banners ni alertas intrusivas de modo offline (el único indicador visual de estado sin conexión debe seguir siendo el ícono de antena WiFi en el navbar).

---

## 1. Catálogo offline (lectura instantánea + edición)

- [ ] **Carga instantánea (IndexedDB-first)** en `src/components/PosSalesPanel.tsx` y `src/components/PosCatalogManager.tsx`
  - **Para qué es:** mostrar de inmediato los productos guardados en IndexedDB/`localStorage` y consultar al servidor en segundo plano en silencio.
  - **Por qué:** hoy ambos componentes activan `loadingCatalog = true` y ocultan toda la grilla mostrando `"Cargando productos…"` hasta que el servidor responde o da timeout, aunque el catálogo ya esté guardado localmente. Cuando `jota-server` se cae, esa espera hace creer al cajero que el sistema no cargó y lo lleva a refrescar o borrar caché.

- [ ] **Actualizar `src/data/defaultCatalog.ts`** con el catálogo real actual de `jota-server`
  - **Para qué es:** tener un respaldo de fábrica actualizado dentro del bundle de Cloudflare Pages.
  - **Por qué:** si el navegador borra IndexedDB o se abre el POS por primera vez en un equipo nuevo durante un corte, el sistema cae a `defaultCatalog.ts`. Actualmente ese archivo tiene una foto antigua (`2026-01-01`), por lo que pueden faltar productos nuevos o mostrar precios desactualizados.

- [ ] **Cola local de cambios de catálogo en IndexedDB** (crear, editar precio/ingredientes/disponibilidad, retirar productos, categorías, modificadores y fotos `Blob`)
  - **Para qué es:** permitir que el cajero siga administrando la carta (cambiar precios, marcar agotados, editar o crear productos/categorías/modificadores) incluso sin conexión, guardando cada mutación (`POST` / `PATCH` / `DELETE`) en una cola local y aplicándola al instante en el catálogo en memoria e IndexedDB.
  - **Por qué:** hoy `PosCatalogManager.tsx` queda en solo lectura cuando no hay servidor. Durante un corte prolongado, el local necesita poder marcar productos agotados o ajustar precios sin esperar a que vuelva la luz. Si se adjunta una imagen offline, se debe guardar el `Blob` en IndexedDB para subirlo al reconectar.

- [ ] **Sincronización ordenada al volver la luz** (catálogo → remapeo de IDs → ventas/anulaciones)
  - **Para qué es:** garantizar que, al recuperar conexión, primero se suban todos los cambios encolados del catálogo, se reemplacen los IDs temporales negativos (de productos/categorías/modificadores creados offline) por los IDs reales de PostgreSQL en las ventas pendientes, y recién después se sincronicen las ventas y anulaciones.
  - **Por qué:** si se intentan subir ventas offline que referencian un ID temporal inexistente en el backend, PostgreSQL rechazará esas ventas y se perderá la consistencia del turno.

---

## 2. Blindaje y continuidad del POS

- [ ] **PWA instalable** (`manifest.json` + Service Worker)
  - **Para qué es:** permitir instalar el POS como aplicación de escritorio con ícono propio en el PC de caja y cachear el shell estático (`index.html`, JS, CSS, imágenes base).
  - **Por qué:** una PWA corre en una ventana separada del navegador habitual (menos riesgo de que el personal borre historial/cookies por accidente) y permite abrir el POS y seguir vendiendo aunque también se corte el internet local.

- [ ] **Proteger datos con `navigator.storage.persist()`**
  - **Para qué es:** solicitar al navegador almacenamiento persistente para el origen del POS.
  - **Por qué:** Chrome puede desalojar automáticamente IndexedDB si el PC tiene poco espacio en disco o por políticas de limpieza de almacenamiento. Pedir persistencia reduce drásticamente el riesgo de perder la sesión offline, el catálogo o ventas pendientes de sincronizar.

- [ ] **Reconexión fluida desde cuenta de contingencia**
  - **Para qué es:** cuando el cajero haya iniciado sesión con la cuenta de contingencia (`OFFLINE_CONTINGENCY_USER_ID = -1`) y vuelva el servidor, mostrar un modal rápido (al tocar la antena WiFi o desde un control discreto) que pida únicamente la contraseña real, autentique en segundo plano y ejecute `migrarDatosOfflineContingenciaPos()` + sincronización automática sin recargar la página (`F5`).
  - **Por qué:** la cuenta de contingencia no tiene cookie de sesión real en Django. Cuando vuelve la luz, el servidor responde `403` a `/api/auth/session/`, por lo que hoy el POS no sincroniza solo hasta cerrar sesión e iniciar sesión online.

- [ ] **Múltiples turnos offline en cola** (`OPEN → ventas → CLOSE → siguiente OPEN`)
  - **Para qué es:** soportar varios turnos consecutivos en cola dentro de IndexedDB cuando el corte dure más de una jornada.
  - **Por qué:** hoy, si se cierra un turno estando sin conexión, el POS bloquea la apertura de uno nuevo hasta que el cierre anterior se sincronice con el servidor. En un corte de más de 24 horas eso dejaría al local sin poder abrir caja al día siguiente.

- [ ] **Respaldo descargable `.json`** del turno y colas offline
  - **Para qué es:** ofrecer un botón discreto (por ejemplo, en el cierre de turno offline o en la sección Impresora) que descargue un archivo `.json` con las ventas, anulaciones y cambios de catálogo pendientes.
  - **Por qué:** funciona como red de seguridad ante un apagón brusco del PC de caja, falla del disco o borrado accidental del navegador antes de sincronizar con `jota-server`.

---

## 3. Extra recomendado (fuera del código, ~5 min)

- [ ] **Monitoreo externo gratuito (UptimeRobot o Cloudflare Cron Worker)**
  - **Para qué es:** verificar cada 5 minutos `https://sangucheriasanmartin.cl/api/auth/csrf/` y enviar alerta inmediata (correo/Telegram/WhatsApp) si el servidor deja de responder.
  - **Por qué:** permite enterarse de cualquier caída de `jota-server` antes de que el cliente lo reporte.

---

## 4. Cierre y QA obligatorio

- [ ] **Revisar todos los puntos con un agente QA uno por uno** antes de dar por terminado el trabajo.
- [ ] **Renombrar este archivo** agregando el prefijo `ECHO-{FECHA:HORA}` (por ejemplo: `ECHO-2026-12-27_03-15_MEJORAS_OFFLINE.md`) una vez que todos los puntos hayan sido implementados y aprobados por QA.

