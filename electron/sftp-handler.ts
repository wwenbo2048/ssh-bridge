import { SFTPWrapper, Stats } from 'ssh2';
import { getSFTP, resetSFTP } from './ssh-manager';
import fs from 'fs';
import path from 'path';
import { BrowserWindow } from 'electron';

export interface FileInfo {
  filename: string;
  longname: string;
  attrs: Stats;
  isDirectory: boolean;
  size: number;
  modifyTime: number;
}

// ===== Global SFTP transfer concurrency pool =====
// Limits total simultaneous upload/download streams across ALL operations
// (individual files, folder-internal files, batch operations, etc.)
const MAX_GLOBAL_TRANSFER_CONCURRENCY = 5;
let activeTransferCount = 0;
const transferQueue: Array<() => void> = [];

function acquireTransferSlot(): Promise<void> {
  if (activeTransferCount < MAX_GLOBAL_TRANSFER_CONCURRENCY) {
    activeTransferCount++;
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    transferQueue.push(() => {
      activeTransferCount++;
      resolve();
    });
  });
}

function releaseTransferSlot(): void {
  activeTransferCount--;
  if (transferQueue.length > 0 && activeTransferCount < MAX_GLOBAL_TRANSFER_CONCURRENCY) {
    const next = transferQueue.shift()!;
    next();
  }
}

// ===== Active transfer streams for cancellation =====
interface ActiveTransfer {
  readStream: fs.ReadStream | NodeJS.ReadableStream;
  writeStream: NodeJS.WritableStream | fs.WriteStream;
}

const activeTransfers = new Map<string, ActiveTransfer>();

// Group-based cancellation for folder transfers.
// Maps groupId (folder transferId) → Set of child transferIds.
const groupTransfers = new Map<string, Set<string>>();
// Track cancelled folder transfer IDs so workers can stop picking up new files.
const cancelledFolders = new Set<string>();

export function registerGroupTransfer(groupId: string, childTransferId: string): void {
  if (!groupTransfers.has(groupId)) {
    groupTransfers.set(groupId, new Set());
  }
  groupTransfers.get(groupId)!.add(childTransferId);
}

export function unregisterGroupTransfer(groupId: string, childTransferId: string): void {
  const group = groupTransfers.get(groupId);
  if (group) {
    group.delete(childTransferId);
    if (group.size === 0) groupTransfers.delete(groupId);
  }
}

/** Check if a folder transfer has been cancelled (used by workers to stop early). */
export function isFolderCancelled(folderTransferId: string): boolean {
  return cancelledFolders.has(folderTransferId);
}

/** Clear the cancelled flag after folder transfer completes or fails. */
export function clearFolderCancelled(folderTransferId: string): void {
  cancelledFolders.delete(folderTransferId);
}

/**
 * Cancel all child transfers belonging to a group (folder transfer).
 * Destroys all active streams so in-flight uploads/downloads fail immediately.
 * Also marks the folder as cancelled so workers stop picking up new files.
 */
export function cancelGroupTransfers(groupId: string): boolean {
  cancelledFolders.add(groupId);
  const childIds = groupTransfers.get(groupId);
  let cancelled = false;
  if (childIds) {
    for (const childId of childIds) {
      if (cancelTransfer(childId)) cancelled = true;
    }
    groupTransfers.delete(groupId);
  }
  return cancelled;
}

export function cancelTransfer(transferId: string): boolean {
  const transfer = activeTransfers.get(transferId);
  if (transfer) {
    try { (transfer.readStream as any).destroy(); } catch { /* ignore */ }
    try { (transfer.writeStream as any).destroy(); } catch { /* ignore */ }
    activeTransfers.delete(transferId);
    return true;
  }
  return false;
}

// Helper: get SFTP with auto-retry on channel failure.
// getSFTP now auto-reconnects the SSH connection if it's dead.
// This retry handles SFTP channel-level errors (e.g. stale SFTP session).
async function getSFTPWithRetry(serverId: string): Promise<SFTPWrapper> {
  try {
    return await getSFTP(serverId);
  } catch (err: any) {
    // If the error is a connection-level failure, getSFTP already tried
    // to reconnect and failed — re-throwing is appropriate.
    // For SFTP session errors, reset and retry once.
    resetSFTP(serverId);
    return await getSFTP(serverId);
  }
}

export function listDir(serverId: string, remotePath: string): Promise<FileInfo[]> {
  return new Promise(async (resolve, reject) => {
    try {
      const sftp = await getSFTPWithRetry(serverId);
      sftp.readdir(remotePath, (err: any, list: any) => {
        if (err) { reject(err); return; }
        const files: FileInfo[] = list.map((item: any) => ({
          filename: item.filename,
          longname: item.longname,
          attrs: item.attrs,
          isDirectory: item.attrs.isDirectory(),
          size: item.attrs.size,
          modifyTime: item.attrs.mtime * 1000,
        }));
        resolve(files);
      });
    } catch (err) { reject(err); }
  });
}

export function mkdir(serverId: string, remotePath: string): Promise<void> {
  return new Promise(async (resolve, reject) => {
    try {
      const sftp = await getSFTPWithRetry(serverId);
      sftp.mkdir(remotePath, (err: any) => {
        if (err) reject(err); else resolve();
      });
    } catch (err) { reject(err); }
  });
}

export function removeFile(serverId: string, remotePath: string): Promise<void> {
  return new Promise(async (resolve, reject) => {
    try {
      const sftp = await getSFTPWithRetry(serverId);
      sftp.unlink(remotePath, (err: any) => { if (err) reject(err); else resolve(); });
    } catch (err) { reject(err); }
  });
}

export function removeDir(serverId: string, remotePath: string): Promise<void> {
  return new Promise(async (resolve, reject) => {
    try {
      const sftp = await getSFTPWithRetry(serverId);
      sftp.rmdir(remotePath, (err: any) => { if (err) reject(err); else resolve(); });
    } catch (err) { reject(err); }
  });
}

export function rename(serverId: string, oldPath: string, newPath: string): Promise<void> {
  return new Promise(async (resolve, reject) => {
    try {
      const sftp = await getSFTPWithRetry(serverId);
      sftp.rename(oldPath, newPath, (err: any) => { if (err) reject(err); else resolve(); });
    } catch (err) { reject(err); }
  });
}

// Check if remote file exists, returns { exists, size }
export function checkRemoteFile(serverId: string, remotePath: string): Promise<{ exists: boolean; size: number }> {
  return new Promise(async (resolve, reject) => {
    try {
      const sftp = await getSFTPWithRetry(serverId);
      sftp.stat(remotePath, (err: any, stat: any) => {
        if (err) {
          resolve({ exists: false, size: 0 });
        } else {
          resolve({ exists: true, size: stat.size });
        }
      });
    } catch (err) { reject(err); }
  });
}

// Upload with resume support (global concurrency controlled)
export async function uploadFile(
  serverId: string,
  localPath: string,
  remotePath: string,
  win: BrowserWindow,
  resume: boolean = false,
  transferId?: string
): Promise<void> {
  await acquireTransferSlot();
  try {
    await doUploadFile(serverId, localPath, remotePath, win, resume, transferId);
  } finally {
    releaseTransferSlot();
  }
}

async function doUploadFile(
  serverId: string,
  localPath: string,
  remotePath: string,
  win: BrowserWindow,
  resume: boolean,
  transferId?: string
): Promise<void> {
  return new Promise(async (resolve, reject) => {
    try {
      const sftp = await getSFTPWithRetry(serverId);
      const stat = fs.statSync(localPath);
      const totalSize = stat.size;
      let offset = 0;

      if (resume) {
        const remoteCheck = await checkRemoteFile(serverId, remotePath);
        if (remoteCheck.exists && remoteCheck.size > 0 && remoteCheck.size < totalSize) {
          offset = remoteCheck.size;
        }
      }

      let transferred = offset;
      const readOpts: any = {};
      if (offset > 0) readOpts.start = offset;

      const readStream = fs.createReadStream(localPath, readOpts);
      const writeStream = offset > 0
        ? sftp.createWriteStream(remotePath, { flags: 'a' })
        : sftp.createWriteStream(remotePath);

      // Store streams for cancellation
      if (transferId) {
        activeTransfers.set(transferId, { readStream, writeStream });
      }

      readStream.on('data', (chunk: any) => {
        transferred += chunk.length;
        const progress = Math.round((transferred / totalSize) * 100);
        win.webContents.send('sftp-upload-progress', {
          localPath, remotePath, progress, transferred, totalSize,
        });
      });

      writeStream.on('close', () => {
        if (transferId) activeTransfers.delete(transferId);
        win.webContents.send('sftp-upload-progress', {
          localPath, remotePath, progress: 100, transferred: totalSize, totalSize,
        });
        resolve();
      });

      writeStream.on('error', (err: any) => {
        if (transferId) activeTransfers.delete(transferId);
        reject(err);
      });
      readStream.on('error', (err: any) => {
        if (transferId) activeTransfers.delete(transferId);
        reject(err);
      });
      readStream.pipe(writeStream);
    } catch (err) { reject(err); }
  });
}

// Download with resume support (global concurrency controlled)
export async function downloadFile(
  serverId: string,
  remotePath: string,
  localPath: string,
  win: BrowserWindow,
  resume: boolean = false,
  transferId?: string
): Promise<void> {
  await acquireTransferSlot();
  try {
    await doDownloadFile(serverId, remotePath, localPath, win, resume, transferId);
  } finally {
    releaseTransferSlot();
  }
}

async function doDownloadFile(
  serverId: string,
  remotePath: string,
  localPath: string,
  win: BrowserWindow,
  resume: boolean = false,
  transferId?: string
): Promise<void> {
  return new Promise(async (resolve, reject) => {
    try {
      const sftp = await getSFTPWithRetry(serverId);
      sftp.stat(remotePath, (err: any, stat: any) => {
        if (err) { reject(err); return; }

        const totalSize = stat.size;
        let offset = 0;

        if (resume && fs.existsSync(localPath)) {
          try {
            const localStat = fs.statSync(localPath);
            if (localStat.size > 0 && localStat.size < totalSize) {
              offset = localStat.size;
            }
          } catch { /* ignore */ }
        }

        let transferred = offset;
        const readOpts: any = {};
        if (offset > 0) {
          readOpts.start = offset;
          readOpts.end = totalSize;
        }

        const readStream = sftp.createReadStream(remotePath, readOpts);
        const writeOpts: any = {};
        if (offset > 0) {
          writeOpts.flags = 'a';
        }
        const writeStream = fs.createWriteStream(localPath, writeOpts);

        // Store streams for cancellation
        if (transferId) {
          activeTransfers.set(transferId, { readStream, writeStream });
        }

        readStream.on('data', (chunk: any) => {
          transferred += chunk.length;
          const progress = Math.round((transferred / totalSize) * 100);
          win.webContents.send('sftp-download-progress', {
            remotePath, localPath, progress, transferred, totalSize,
          });
        });

        writeStream.on('close', () => {
          if (transferId) activeTransfers.delete(transferId);
          win.webContents.send('sftp-download-progress', {
            remotePath, localPath, progress: 100, transferred: totalSize, totalSize,
          });
          resolve();
        });

        writeStream.on('error', (error: any) => {
          if (transferId) activeTransfers.delete(transferId);
          reject(error);
        });
        readStream.on('error', (error: any) => {
          if (transferId) activeTransfers.delete(transferId);
          reject(error);
        });
        readStream.pipe(writeStream);
      });
    } catch (err) { reject(err); }
  });
}

export function statFile(serverId: string, remotePath: string): Promise<Stats> {
  return new Promise(async (resolve, reject) => {
    try {
      const sftp = await getSFTPWithRetry(serverId);
      sftp.stat(remotePath, (err: any, stat: any) => {
        if (err) reject(err); else resolve(stat);
      });
    } catch (err) { reject(err); }
  });
}

// Change file permissions (chmod)
export function chmod(serverId: string, remotePath: string, mode: number): Promise<void> {
  return new Promise(async (resolve, reject) => {
    try {
      const sftp = await getSFTPWithRetry(serverId);
      sftp.chmod(remotePath, mode, (err: any) => {
        if (err) reject(err); else resolve();
      });
    } catch (err) { reject(err); }
  });
}

// Change file owner (chown)
export function chown(serverId: string, remotePath: string, uid: number, gid: number): Promise<void> {
  return new Promise(async (resolve, reject) => {
    try {
      const sftp = await getSFTPWithRetry(serverId);
      sftp.chown(remotePath, uid, gid, (err: any) => {
        if (err) reject(err); else resolve();
      });
    } catch (err) { reject(err); }
  });
}

// Maximum file size for in-editor reading (5 MB)
const MAX_READ_FILE_SIZE = 5 * 1024 * 1024;

// Read remote file content as string (with size guard and timeout)
export function readFileContent(serverId: string, remotePath: string): Promise<string> {
  return new Promise(async (resolve, reject) => {
    try {
      const sftp = await getSFTPWithRetry(serverId);

      // Pre-check file size to avoid memory exhaustion on large files
      sftp.stat(remotePath, (statErr: any, stat: any) => {
        if (statErr) { reject(statErr); return; }
        if (stat.size > MAX_READ_FILE_SIZE) {
          reject(new Error(`文件过大（${(stat.size / 1024 / 1024).toFixed(1)} MB），编辑器限制为 ${MAX_READ_FILE_SIZE / 1024 / 1024} MB。请下载后使用本地编辑器打开。`));
          return;
        }

        // Read with timeout to avoid hanging on slow connections
        const timeout = setTimeout(() => {
          readStream.destroy();
          reject(new Error('读取文件超时'));
        }, 30000);

        const chunks: Buffer[] = [];
        const readStream = sftp.createReadStream(remotePath);
        readStream.on('data', (chunk: any) => {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        });
        readStream.on('end', () => {
          clearTimeout(timeout);
          resolve(Buffer.concat(chunks).toString('utf-8'));
        });
        readStream.on('error', (err: any) => {
          clearTimeout(timeout);
          reject(err);
        });
      });
    } catch (err) { reject(err); }
  });
}

// Write string content to remote file
export function writeFileContent(serverId: string, remotePath: string, content: string): Promise<void> {
  return new Promise(async (resolve, reject) => {
    try {
      const sftp = await getSFTPWithRetry(serverId);
      const writeStream = sftp.createWriteStream(remotePath);
      writeStream.on('close', () => resolve());
      writeStream.on('error', (err: any) => reject(err));
      writeStream.end(content, 'utf-8');
    } catch (err) { reject(err); }
  });
}

// Calculate total size of a local directory recursively
export function calculateFolderSize(dirPath: string): number {
  let total = 0;
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      total += calculateFolderSize(fullPath);
    } else {
      total += fs.statSync(fullPath).size;
    }
  }
  return total;
}

// Calculate total size of a remote directory recursively via SFTP
export async function calculateRemoteFolderSize(serverId: string, remoteDir: string): Promise<number> {
  const files = await listDir(serverId, remoteDir);
  let total = 0;
  for (const file of files) {
    const fullPath = remoteDir + '/' + file.filename;
    if (file.isDirectory) {
      total += await calculateRemoteFolderSize(serverId, fullPath);
    } else {
      total += file.size;
    }
  }
  return total;
}
