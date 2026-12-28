// Cloudflare Worker opcional. Configurar ALERT_WEBHOOK_URL como secreto y un cron cada 5 minutos.
export default {
  async scheduled(_event, env) {
    let healthy = false;
    try {
      const response = await fetch('https://sangucheriasanmartin.cl/api/auth/csrf/', {
        signal: AbortSignal.timeout(10000), cache: 'no-store',
      });
      healthy = response.ok && (await response.json()).csrfToken != null;
    } catch { /* El aviso se envía desde el monitor externo. */ }
    if (!healthy && env.ALERT_WEBHOOK_URL) {
      const alert = await fetch(env.ALERT_WEBHOOK_URL, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: 'San Martín POS: la API de caja no responde correctamente.' }),
      });
      if (!alert.ok) throw new Error(`Webhook: HTTP ${alert.status}`);
    }
  },
};
