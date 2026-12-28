export class ApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

let csrfToken: string | null = null;

const notificarApiNoDisponible = () => {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event('pos:api-unavailable'));
  }
};

export const cargarTokenCsrf = async (actualizar = false): Promise<string> => {
  if (csrfToken && !actualizar) return csrfToken;

  let response: Response;
  try {
    response = await fetch('/api/auth/csrf/', {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { Accept: 'application/json' },
    });
  } catch (error) {
    notificarApiNoDisponible();
    throw error;
  }

  if (!response.ok) {
    if (response.status >= 500) notificarApiNoDisponible();
    throw new ApiError('No se pudo preparar la sesión segura.', response.status);
  }

  const payload = (await response.json()) as { csrfToken?: string };
  if (!payload.csrfToken) {
    throw new ApiError('El servidor no entregó el token CSRF.', response.status);
  }

  csrfToken = payload.csrfToken;
  return csrfToken;
};

interface ApiRequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  body?: unknown;
  idempotencyKey?: string;
}

export const solicitarApi = async <T>(
  path: string,
  options: ApiRequestOptions = {},
): Promise<T> => {
  const method = options.method ?? 'GET';
  const headers = new Headers({ Accept: 'application/json' });
  if (options.idempotencyKey) headers.set('Idempotency-Key', options.idempotencyKey);
  let body: BodyInit | undefined;

  if (options.body !== undefined) {
    if (options.body instanceof FormData) {
      body = options.body;
    } else {
      headers.set('Content-Type', 'application/json');
      body = JSON.stringify(options.body);
    }
  }

  if (method !== 'GET') {
    // Django rota el secreto CSRF al iniciar sesión. Obtén un token asociado
    // a la cookie actual en cada operación que modifica datos para no enviar
    // uno almacenado antes de esa rotación.
    headers.set('X-CSRFToken', await cargarTokenCsrf(true));
  }

  let response: Response;
  try {
    response = await fetch(path, {
      method,
      body,
      headers,
      credentials: 'same-origin',
      cache: 'no-store',
    });
  } catch (error) {
    notificarApiNoDisponible();
    throw error;
  }

  if (response.status >= 500) notificarApiNoDisponible();

  if (response.status === 204) return undefined as T;

  const payload = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    let errorMessage = '';
    if (typeof payload.detail === 'string') {
      errorMessage = payload.detail;
    } else if (typeof payload.error === 'string') {
      errorMessage = payload.error;
    } else {
      const errorParts: string[] = [];
      const extractErrors = (obj: unknown, prefix = '') => {
        if (!obj || typeof obj !== 'object') {
          if (obj !== undefined) {
            const cleanMessage = String(obj).trim();
            if (cleanMessage) {
              errorParts.push(prefix ? `${prefix}${cleanMessage}` : cleanMessage);
            }
          }
          return;
        }
        if (Array.isArray(obj)) {
          obj.forEach(item => extractErrors(item, prefix));
          return;
        }
        for (const [key, val] of Object.entries(obj)) {
          let nextPrefix = '';
          if (key === 'items') {
            nextPrefix = prefix;
          } else if (/^\d+$/.test(key)) {
            nextPrefix = prefix ? `${prefix}Línea #${Number(key) + 1}: ` : `Línea #${Number(key) + 1}: `;
          } else if (key === 'modifiers' || key === 'product_id') {
            nextPrefix = prefix ? `${prefix}` : '';
          } else {
            nextPrefix = prefix ? `${prefix}.${key}: ` : `${key}: `;
          }
          extractErrors(val, nextPrefix);
        }
      };
      extractErrors(payload);
      errorMessage = errorParts.length > 0
        ? errorParts.join(' | ')
        : 'La solicitud no pudo completarse.';
    }
    console.error(`[API Error ${response.status}] ${method} ${path}:`, payload);
    throw new ApiError(errorMessage, response.status);
  }

  return payload as T;
};
