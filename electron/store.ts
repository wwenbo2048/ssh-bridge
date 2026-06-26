import Store from 'electron-store';
import { safeStorage, app } from 'electron';

export interface ServerConfig {
  id: string;
  name: string;
  host: string;
  port: number;
  username: string;
  authType: 'password' | 'key';
  password?: string;
  privateKeyPath?: string;
  passphrase?: string;
  defaultRemotePath?: string;
  defaultLocalPath?: string;
  group?: string;
}

interface StoreSchema {
  servers: ServerConfig[];
  knownHostKeys: Record<string, string>;
}

const store = new Store<StoreSchema>({
  defaults: {
    servers: [],
    knownHostKeys: {},
  },
});

// ===== Secret encryption helpers (safeStorage) =====
// Encrypted values are prefixed with 'enc:' so we can distinguish
// them from legacy plaintext values for backward compatibility.
// In development mode, encryption is skipped to avoid macOS Keychain issues
// (dev builds have different code signatures, causing decryption failures).

const ENC_PREFIX = 'enc:';
const isDev = !app.isPackaged;

/** Check if safeStorage encryption should be used. */
function canUseEncryption(): boolean {
  return !isDev && safeStorage.isEncryptionAvailable();
}

/** Encrypt a secret string using Electron safeStorage. */
function encryptSecret(plain: string): string {
  if (!plain) return plain;
  if (!canUseEncryption()) {
    // Dev mode or encryption unavailable: store as-is
    return plain;
  }
  const encrypted = safeStorage.encryptString(plain);
  return ENC_PREFIX + encrypted.toString('base64');
}

/** Decrypt a secret string. Handles both encrypted and legacy plaintext values. */
function decryptSecret(stored: string): string {
  if (!stored) return stored;
  if (!stored.startsWith(ENC_PREFIX)) {
    // Legacy plaintext value (from older app version or dev mode) — return as-is
    return stored;
  }
  // Encrypted value found
  if (!safeStorage.isEncryptionAvailable()) {
    console.warn('[store] Encrypted value found but safeStorage unavailable');
    return '';
  }
  try {
    const encryptedPart = stored.slice(ENC_PREFIX.length);
    return safeStorage.decryptString(Buffer.from(encryptedPart, 'base64'));
  } catch (err) {
    console.error('[store] Decryption failed, password may be corrupted:', err);
    return '';
  }
}

// ===== One-time migration: strip enc: prefix in dev mode =====
// If passwords were encrypted while packaged, they can't be decrypted in dev.
// This attempts decryption; if it fails, the user will need to re-enter the password.
if (isDev) {
  const rawServers = store.get('servers', []);
  let dirty = false;
  const migrated = rawServers.map((s) => {
    const out = { ...s };
    for (const key of ['password', 'passphrase'] as const) {
      const val = out[key];
      if (val && val.startsWith(ENC_PREFIX)) {
        try {
          out[key] = safeStorage.isEncryptionAvailable()
            ? safeStorage.decryptString(Buffer.from(val.slice(ENC_PREFIX.length), 'base64'))
            : '';
        } catch {
          out[key] = '';
        }
        dirty = true;
      }
    }
    return out;
  });
  if (dirty) {
    console.log('[store] Dev mode: migrated encrypted passwords to plaintext');
    store.set('servers', migrated);
  }
}

// ===== Internal raw access (encrypted on disk) =====

function getRawServers(): ServerConfig[] {
  return store.get('servers', []);
}

// ===== Public Server CRUD API =====

/** Return all servers WITHOUT decrypting secrets (for list display). */
export function getServersForList(): ServerConfig[] {
  return getRawServers().map((s) => ({
    ...s,
    password: s.password ? '••••••' : undefined,
    passphrase: s.passphrase ? '••••••' : undefined,
  }));
}

/** Return all servers with sensitive fields decrypted. */
export function getServers(): ServerConfig[] {
  return getRawServers().map((s) => ({
    ...s,
    password: s.password ? decryptSecret(s.password) : undefined,
    passphrase: s.passphrase ? decryptSecret(s.passphrase) : undefined,
  }));
}

/** Save a server, encrypting sensitive fields before persistence. */
export function saveServer(server: ServerConfig): void {
  const raw = getRawServers();
  const toStore: ServerConfig = {
    ...server,
    password: server.password ? encryptSecret(server.password) : undefined,
    passphrase: server.passphrase ? encryptSecret(server.passphrase) : undefined,
  };
  const index = raw.findIndex((s) => s.id === server.id);
  if (index >= 0) {
    raw[index] = toStore;
  } else {
    raw.push(toStore);
  }
  store.set('servers', raw);
}

export function deleteServer(id: string): void {
  const servers = getRawServers().filter((s) => s.id !== id);
  store.set('servers', servers);
}

export function getServer(id: string): ServerConfig | undefined {
  return getServers().find((s) => s.id === id);
}

// ===== Known Host Key management (TOFU) =====

/** Get the stored fingerprint for a host:port. Returns undefined if not yet seen. */
export function getKnownHostKey(hostPort: string): string | undefined {
  const keys = store.get('knownHostKeys', {});
  return keys[hostPort];
}

/** Save or update the fingerprint for a host:port. */
export function saveKnownHostKey(hostPort: string, fingerprint: string): void {
  const keys = store.get('knownHostKeys', {});
  keys[hostPort] = fingerprint;
  store.set('knownHostKeys', keys);
}

/** Remove the stored fingerprint for a host:port (e.g. when user accepts a new key). */
export function deleteKnownHostKey(hostPort: string): void {
  const keys = store.get('knownHostKeys', {});
  delete keys[hostPort];
  store.set('knownHostKeys', keys);
}

/** Return all known host keys as { hostPort: fingerprint }. */
export function getAllKnownHostKeys(): Record<string, string> {
  return store.get('knownHostKeys', {});
}
