import { Client, ClientChannel, SFTPWrapper } from 'ssh2';
import fs from 'fs';
import crypto from 'crypto';
import { ServerConfig, getServer, getKnownHostKey, saveKnownHostKey } from './store';

interface SSHConnection {
  client: Client;
  config: ServerConfig;
  ready: boolean;
  sftp: SFTPWrapper | null;
  sftpReady: Promise<SFTPWrapper> | null;
  // Exec concurrency control: limit simultaneous open channels per connection
  execQueue: Array<() => void>;
  activeExecCount: number;
  // Reconnect state
  reconnectAttempts: number;
  reconnecting: boolean;
  userDisconnect: boolean; // true if user explicitly called disconnect()
}

const connections = new Map<string, SSHConnection>();

// Maximum number of concurrent exec channels allowed per SSH connection.
// SSH servers typically enforce MaxSessions=10; keeping this well below
// leaves headroom for shell and SFTP channels.
const MAX_CONCURRENT_EXEC = 3;

// Keepalive: send a packet every 10s, disconnect after 3 missed replies (30s tolerance)
const KEEPALIVE_INTERVAL = 10000;
const KEEPALIVE_COUNT_MAX = 3;

// Auto-reconnect: max 3 attempts with exponential backoff
const MAX_RECONNECT_ATTEMPTS = 3;
const RECONNECT_BASE_DELAY = 1000;

// Callback for notifying main.ts on unexpected disconnect
type DisconnectCallback = (serverId: string, reason: string) => void;
type ReconnectCallback = (serverId: string, status: 'reconnecting' | 'reconnected' | 'failed') => void;
let onDisconnectCb: DisconnectCallback | null = null;
let onReconnectCb: ReconnectCallback | null = null;

export function setDisconnectCallback(cb: DisconnectCallback): void {
  onDisconnectCb = cb;
}

export function setReconnectCallback(cb: ReconnectCallback): void {
  onReconnectCb = cb;
}

function buildConnectConfig(server: ServerConfig): any {
  const config: any = {
    host: server.host,
    port: server.port,
    username: server.username,
    readyTimeout: 10000,
    keepaliveInterval: KEEPALIVE_INTERVAL,
    keepaliveCountMax: KEEPALIVE_COUNT_MAX,
  };

  if (server.authType === 'password') {
    config.password = server.password;
  } else if (server.authType === 'key') {
    if (server.privateKeyPath) {
      config.privateKey = fs.readFileSync(server.privateKeyPath);
    }
    if (server.passphrase) {
      config.passphrase = server.passphrase;
    }
  }

  return config;
}

function createConnection(serverId: string, server: ServerConfig): Promise<void> {
  return new Promise((resolve, reject) => {
    const client = new Client();

    // Track host key verification result for descriptive error messages
    let hostKeyRejected = false;

    // Reuse existing conn object if reconnecting, otherwise create new
    let conn = connections.get(serverId);
    if (!conn) {
      conn = {
        client,
        config: server,
        ready: false,
        sftp: null,
        sftpReady: null,
        execQueue: [],
        activeExecCount: 0,
        reconnectAttempts: 0,
        reconnecting: false,
        userDisconnect: false,
      };
      connections.set(serverId, conn);
    } else {
      conn.client = client;
      conn.ready = false;
      conn.sftp = null;
      conn.sftpReady = null;
    }

    client.on('ready', () => {
      conn!.ready = true;
      conn!.reconnectAttempts = 0;
      conn!.reconnecting = false;
      resolve();
    });

    client.on('error', (err) => {
      conn!.ready = false;
      if (hostKeyRejected) {
        reject(new Error(
          `主机密钥验证失败：服务器 ${server.host}:${server.port} 的密钥与之前记录的不一致，` +
          `可能存在中间人攻击风险。如确认安全，请清除已知主机密钥后重试。`
        ));
      } else {
        reject(err);
      }
    });

    client.on('close', () => {
      const wasReady = conn!.ready;
      conn!.ready = false;
      conn!.sftp = null;
      conn!.sftpReady = null;
      // Reject any pending exec queue entries
      conn!.execQueue = [];
      conn!.activeExecCount = 0;

      // If user explicitly disconnected, do not reconnect
      if (conn!.userDisconnect) {
        connections.delete(serverId);
        return;
      }

      // Attempt auto-reconnect if the connection was previously ready
      // OR if we're in the middle of a reconnection sequence.
      // (When a reconnect attempt itself fails, wasReady is false but
      //  reconnecting is true — we must continue the retry loop.)
      const shouldReconnect = wasReady || conn!.reconnecting;

      if (shouldReconnect && conn!.reconnectAttempts < MAX_RECONNECT_ATTEMPTS) {
        conn!.reconnecting = true;
        const attempt = conn!.reconnectAttempts + 1;
        const delay = RECONNECT_BASE_DELAY * Math.pow(2, attempt - 1);
        console.log(`[SSH] Unexpected disconnect for ${serverId}, reconnecting (attempt ${attempt}/${MAX_RECONNECT_ATTEMPTS}) in ${delay}ms...`);
        if (onReconnectCb) onReconnectCb(serverId, 'reconnecting');

        setTimeout(() => {
          // Skip if connection was replaced (e.g. user reconnected manually)
          if (!conn!.userDisconnect) {
            attemptReconnect(serverId, conn!).catch(() => {
              // attemptReconnect handles failure internally
            });
          }
        }, delay);
      } else if (shouldReconnect) {
        // Max reconnect attempts reached
        console.log(`[SSH] Max reconnect attempts reached for ${serverId}, giving up.`);
        conn!.reconnecting = false;
        if (onReconnectCb) onReconnectCb(serverId, 'failed');
        if (onDisconnectCb) onDisconnectCb(serverId, 'Reconnect failed after max attempts');
        connections.delete(serverId);
      } else {
        // Initial connection failed (never connected, not reconnecting)
        connections.delete(serverId);
      }
    });

    try {
      const connectConfig = buildConnectConfig(server);
      // Host key verification using TOFU (Trust On First Use) model
      connectConfig.hostVerifier = (hostKey: Buffer) => {
        const fingerprint = crypto.createHash('sha256').update(hostKey).digest('base64');
        const hostPort = `${server.host}:${server.port}`;
        const known = getKnownHostKey(hostPort);
        if (!known) {
          // First connection to this host — save the key
          console.log(`[SSH] First connection to ${hostPort}, saving host key fingerprint.`);
          saveKnownHostKey(hostPort, fingerprint);
          return true;
        }
        if (known === fingerprint) {
          return true; // Key matches
        }
        // Key mismatch — potential MITM
        console.warn(`[SSH] Host key mismatch for ${hostPort}! Expected ${known}, got ${fingerprint}`);
        hostKeyRejected = true;
        return false;
      };
      client.connect(connectConfig);
    } catch (err) {
      reject(err);
    }
  });
}

async function attemptReconnect(serverId: string, conn: SSHConnection): Promise<void> {
  conn.reconnectAttempts++;
  try {
    await createConnection(serverId, conn.config);
    console.log(`[SSH] Reconnected to ${serverId} successfully.`);
    if (onReconnectCb) onReconnectCb(serverId, 'reconnected');
  } catch (err: any) {
    console.log(`[SSH] Reconnect attempt ${conn.reconnectAttempts} for ${serverId} failed: ${err.message}`);
    if (conn.reconnectAttempts >= MAX_RECONNECT_ATTEMPTS) {
      if (onReconnectCb) onReconnectCb(serverId, 'failed');
      if (onDisconnectCb) onDisconnectCb(serverId, 'Connection lost: ' + err.message);
      connections.delete(serverId);
    }
    // If more attempts remain, the 'close' event will trigger the next reconnect
  }
}

export function connect(serverId: string): Promise<void> {
  const server = getServer(serverId);
  if (!server) {
    return Promise.reject(new Error('Server not found'));
  }

  // Disconnect existing connection
  if (connections.has(serverId)) {
    disconnect(serverId);
  }

  return createConnection(serverId, server);
}

export function disconnect(serverId: string): void {
  const conn = connections.get(serverId);
  if (conn) {
    conn.userDisconnect = true;
    if (conn.sftp) {
      try { conn.sftp.end(); } catch (e) { /* ignore */ }
    }
    conn.client.end();
    connections.delete(serverId);
  }
}

export function isConnected(serverId: string): boolean {
  const conn = connections.get(serverId);
  return conn ? conn.ready : false;
}

export function isReconnecting(serverId: string): boolean {
  const conn = connections.get(serverId);
  return conn ? conn.reconnecting : false;
}

// ===== Lazy reconnection lock =====
// Prevents multiple concurrent reconnection attempts for the same server.
const reconnectLocks = new Map<string, Promise<void>>();

/**
 * Ensure that an SSH connection is established for the given server.
 * If already connected, returns immediately.
 * If not connected, attempts to (re)connect automatically.
 * Uses a per-server lock to prevent concurrent reconnection attempts.
 */
export async function ensureConnected(serverId: string): Promise<void> {
  const conn = connections.get(serverId);
  if (conn && conn.ready) {
    return; // Already connected
  }

  // If a reconnection is already in progress, wait for it
  const existingLock = reconnectLocks.get(serverId);
  if (existingLock) {
    await existingLock;
    // Check again after waiting
    const conn2 = connections.get(serverId);
    if (conn2 && conn2.ready) return;
    // If still not ready, fall through to try again
  }

  const server = getServer(serverId);
  if (!server) {
    throw new Error('Server not found');
  }

  // Clean up any stale connection entry
  const staleConn = connections.get(serverId);
  if (staleConn) {
    staleConn.userDisconnect = true; // prevent pending reconnect timers from firing
    try { staleConn.client.end(); } catch (e) { /* ignore */ }
    connections.delete(serverId);
  }

  // Notify frontend that a lazy reconnection is starting
  console.log(`[SSH] Lazy reconnect to ${serverId} starting...`);
  if (onReconnectCb) onReconnectCb(serverId, 'reconnecting');

  // Start new connection attempt with lock
  const connectPromise = createConnection(serverId, server);
  reconnectLocks.set(serverId, connectPromise);
  try {
    await connectPromise;
    console.log(`[SSH] Lazy reconnect to ${serverId} succeeded.`);
    // Notify frontend that connection is back
    if (onReconnectCb) onReconnectCb(serverId, 'reconnected');
  } catch (err: any) {
    console.log(`[SSH] Lazy reconnect to ${serverId} failed: ${err.message}`);
    if (onReconnectCb) onReconnectCb(serverId, 'failed');
    throw err;
  } finally {
    reconnectLocks.delete(serverId);
  }
}

/**
 * Acquire an exec slot for the given connection.
 * If MAX_CONCURRENT_EXEC channels are already open, the caller will wait
 * in a FIFO queue until a slot becomes available.
 */
function acquireExecSlot(conn: SSHConnection): Promise<void> {
  if (conn.activeExecCount < MAX_CONCURRENT_EXEC) {
    conn.activeExecCount++;
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    conn.execQueue.push(() => {
      conn.activeExecCount++;
      resolve();
    });
  });
}

/**
 * Release an exec slot and wake the next queued caller (if any).
 */
function releaseExecSlot(conn: SSHConnection): void {
  conn.activeExecCount--;
  if (conn.execQueue.length > 0 && conn.activeExecCount < MAX_CONCURRENT_EXEC) {
    const next = conn.execQueue.shift()!;
    next();
  }
}

export async function exec(serverId: string, command: string): Promise<string> {
  let conn = connections.get(serverId);
  if (!conn || !conn.ready) {
    // Auto-reconnect if connection is dead
    await ensureConnected(serverId);
    conn = connections.get(serverId);
    if (!conn) throw new Error('Not connected');
  }

  await acquireExecSlot(conn);

  return new Promise<string>((resolve, reject) => {
    conn!.client.exec(command, (err: Error | undefined, stream: ClientChannel) => {
        if (err) {
          releaseExecSlot(conn!);
          reject(err);
          return;
        }

        let stdout = '';
        let stderr = '';

        stream.on('data', (data: Buffer) => {
          stdout += data.toString();
        });

        stream.stderr.on('data', (data: Buffer) => {
          stderr += data.toString();
        });

        stream.on('close', () => {
          releaseExecSlot(conn!);
          if (stderr && !stdout) {
            reject(new Error(stderr));
          } else {
            resolve(stdout);
          }
        });
      });
    });
}

export async function openShell(
  serverId: string,
  onData: (data: Buffer) => void,
  onClose: () => void,
  cols: number = 80,
  rows: number = 24
): Promise<ClientChannel> {
  let conn = connections.get(serverId);
  if (!conn || !conn.ready) {
    // Auto-reconnect if connection is dead
    await ensureConnected(serverId);
    conn = connections.get(serverId);
  }
  if (!conn || !conn.ready) {
    throw new Error('Not connected');
  }

  return new Promise((resolve, reject) => {
    conn!.client.shell({ cols, rows, term: 'xterm-256color' }, (err: Error | undefined, stream: ClientChannel) => {
      if (err) {
        reject(err);
        return;
      }

      stream.on('data', onData);
      stream.on('close', onClose);

      resolve(stream);
    });
  });
}


export async function getSFTP(serverId: string): Promise<SFTPWrapper> {
  let conn = connections.get(serverId);
  if (!conn || !conn.ready) {
    // Auto-reconnect if connection is dead
    await ensureConnected(serverId);
    conn = connections.get(serverId);
    if (!conn || !conn.ready) {
      throw new Error('Not connected');
    }
  }

  // Return cached SFTP session
  if (conn.sftp) {
    return Promise.resolve(conn.sftp);
  }

  // Avoid duplicate concurrent SFTP init
  if (conn.sftpReady) {
    return conn.sftpReady;
  }

  conn.sftpReady = new Promise((resolve, reject) => {
    conn.client.sftp((err: Error | undefined, sftp: SFTPWrapper) => {
      conn.sftpReady = null;
      if (err) {
        reject(err);
        return;
      }
      conn.sftp = sftp;

      // If the SFTP session errors or closes, clear cache
      sftp.on('error', () => {
        conn.sftp = null;
      });
      sftp.on('close', () => {
        conn.sftp = null;
      });

      resolve(sftp);
    });
  });

  return conn.sftpReady;
}

export function resetSFTP(serverId: string): void {
  const conn = connections.get(serverId);
  if (conn && conn.sftp) {
    try { conn.sftp.end(); } catch (e) { /* ignore */ }
    conn.sftp = null;
    conn.sftpReady = null;
  }
}

/**
 * Disconnect all active SSH connections.
 * Called during app shutdown to ensure clean resource cleanup.
 */
export function disconnectAll(): void {
  for (const [serverId, conn] of connections.entries()) {
    conn.userDisconnect = true; // prevent auto-reconnect
    if (conn.sftp) {
      try { conn.sftp.end(); } catch (e) { /* ignore */ }
    }
    try { conn.client.end(); } catch (e) { /* ignore */ }
    connections.delete(serverId);
    console.log(`[SSH] Disconnected ${serverId} during shutdown.`);
  }
}
