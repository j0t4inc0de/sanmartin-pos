const MAX_ATTEMPTS = 5;
const LOCK_MS = 15 * 60 * 1000;
const ACCESS_MS = 24 * 60 * 60 * 1000;
const PIN = /^\d{4}$/;
const hex = (bytes: Uint8Array) => Array.from(bytes, n => n.toString(16).padStart(2, '0')).join('');
const unhex = (value: string) => Uint8Array.from(value.match(/../g) ?? [], n => parseInt(n, 16));

async function derive(pin: string, salt: Uint8Array<ArrayBuffer>, cryptoProvider: Crypto) {
  const key = await cryptoProvider.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveBits']);
  return new Uint8Array(await cryptoProvider.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 210000 }, key, 256));
}

export async function crearVerificadorPinOffline(pin: string, cryptoProvider: Crypto = globalThis.crypto) {
  if (!PIN.test(pin)) throw new Error('El PIN debe tener cuatro dígitos.');
  const salt = cryptoProvider.getRandomValues(new Uint8Array(16));
  return { salt: hex(salt), verifier: hex(await derive(pin, salt, cryptoProvider)) };
}

export async function verificarPinOffline(pin: string, record: { salt: string; verifier: string }, cryptoProvider: Crypto = globalThis.crypto) {
  if (!PIN.test(pin) || !/^[0-9a-f]{32}$/i.test(record?.salt ?? '') || !/^[0-9a-f]{64}$/i.test(record?.verifier ?? '')) return false;
  const actual = await derive(pin, unhex(record.salt), cryptoProvider);
  const expected = unhex(record.verifier);
  let difference = 0;
  for (let i = 0; i < actual.length; i++) difference |= actual[i] ^ expected[i];
  return difference === 0;
}

type PinState = { failed_attempts: number; blocked_until: number | null };
export function revisarBloqueoPinOffline(state: PinState, now = Date.now()) {
  const locked = state.blocked_until !== null && state.blocked_until > now;
  const failed_attempts = !locked && state.blocked_until !== null ? 0 : state.failed_attempts;
  return { failed_attempts, blocked_until: locked ? state.blocked_until : null, locked,
    lockout_remaining_ms: locked ? state.blocked_until! - now : 0, attempts_remaining: Math.max(0, MAX_ATTEMPTS - failed_attempts) };
}
export function registrarFalloPinOffline(state: PinState, now = Date.now()) {
  const current = revisarBloqueoPinOffline(state, now);
  if (current.locked) return current;
  const failed_attempts = current.failed_attempts + 1;
  return revisarBloqueoPinOffline({ failed_attempts, blocked_until: failed_attempts >= MAX_ATTEMPTS ? now + LOCK_MS : null }, now);
}
export function accesoOfflineVigente(authenticatedAt: string, now = Date.now()) {
  const start = Date.parse(authenticatedAt);
  return Number.isFinite(start) && now >= start && now - start < ACCESS_MS;
}
