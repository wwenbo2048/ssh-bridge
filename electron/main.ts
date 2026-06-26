import { app, BrowserWindow, ipcMain, dialog, Menu } from 'electron';
import path from 'path';
import fs from 'fs';
import os from 'os';
import { ClientChannel } from 'ssh2';
import { getServers, getServersForList, saveServer, deleteServer, ServerConfig, getAllKnownHostKeys, deleteKnownHostKey } from './store';
import * as sshManager from './ssh-manager';
import * as sftpHandler from './sftp-handler';

let mainWindow: BrowserWindow | null = null;
// shell 按 tabId 存储，每个 tab 独立 shell（同一 server 可有多个 tab）
const shells = new Map<string, { serverId: string; shell: ClientChannel }>();

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 1000,
    minHeight: 600,
    title: 'SSH Bridge',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  if (process.env.NODE_ENV === 'development' || !app.isPackaged) {
    mainWindow.loadURL('http://localhost:5173');
  } else {
    mainWindow.loadFile(path.join(__dirname, '../dist/index.html'));
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function createMenu() {
  const isMac = process.platform === 'darwin';
  const template: Electron.MenuItemConstructorOptions[] = [
    ...(isMac ? [{
      label: 'SSH Bridge',
      submenu: [
        { role: 'about' as const },
        { type: 'separator' as const },
        { role: 'services' as const },
        { type: 'separator' as const },
        { role: 'hide' as const },
        { role: 'hideOthers' as const },
        { role: 'unhide' as const },
        { type: 'separator' as const },
        { role: 'quit' as const },
      ],
    }] : []),
    {
      label: '编辑',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
    {
      label: '帮助',
      submenu: [
        {
          label: `SSH Bridge v${app.getVersion()}`,
          enabled: false,
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

app.whenReady().then(() => {
  createMenu();
  createWindow();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow();
  }
});

// Clean up all SSH connections before quitting
app.on('before-quit', () => {
  console.log('[SSH] Cleaning up all connections before quit...');
  sshManager.disconnectAll();
});

// ========== App version IPC ==========
ipcMain.handle('get-app-version', () => {
  return app.getVersion();
});

// ========== Server Management IPC ==========
ipcMain.handle('get-servers', () => {
  // Return servers without decrypting secrets (avoids macOS Keychain prompt on app start)
  return getServersForList();
});

ipcMain.handle('save-server', (_event, server: ServerConfig) => {
  saveServer(server);
  return true;
});

ipcMain.handle('delete-server', (_event, id: string) => {
  deleteServer(id);
  sshManager.disconnect(id);
  return true;
});

// ========== Known Host Keys Management IPC ==========
ipcMain.handle('get-known-host-keys', () => {
  return getAllKnownHostKeys();
});

ipcMain.handle('delete-known-host-key', (_event, hostPort: string) => {
  deleteKnownHostKey(hostPort);
  return true;
});

// ========== SSH Connection IPC ==========

// Register disconnect / reconnect callbacks to notify the renderer process
sshManager.setDisconnectCallback((serverId: string, reason: string) => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('ssh-disconnected', { serverId, reason });
  }
});
sshManager.setReconnectCallback((serverId: string, status: 'reconnecting' | 'reconnected' | 'failed') => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('ssh-reconnect-status', { serverId, status });
  }
});

ipcMain.handle('ssh-connect', async (_event, serverId: string) => {
  await sshManager.connect(serverId);
  return true;
});

// Test connection: connect then immediately disconnect (does not persist connection)
ipcMain.handle('ssh-test-connection', async (_event, server: ServerConfig) => {
  const testId = `__test_${Date.now()}`;
  try {
    // Temporarily save server config so connect() can find it
    saveServer({ ...server, id: testId });
    await sshManager.connect(testId);
    return { success: true, message: '连接成功' };
  } catch (err: any) {
    return { success: false, message: err.message || '连接失败' };
  } finally {
    // Always clean up the test server + connection
    try { sshManager.disconnect(testId); } catch (e) { /* ignore */ }
    try { deleteServer(testId); } catch (e) { /* ignore */ }
  }
});

ipcMain.handle('ssh-is-reconnecting', (_event, serverId: string) => {
  return sshManager.isReconnecting(serverId);
});

ipcMain.handle('ssh-disconnect', (_event, serverId: string) => {
  sshManager.disconnect(serverId);
  // 关闭该服务器所有 shell（按 tabId 存储，需遍历）
  for (const [tabId, entry] of shells.entries()) {
    if (entry.serverId === serverId) {
      try { entry.shell.close(); } catch (e) { /* ignore */ }
      shells.delete(tabId);
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('ssh-shell-close', { tabId, serverId });
      }
    }
  }
  return true;
});

ipcMain.handle('ssh-is-connected', (_event, serverId: string) => {
  return sshManager.isConnected(serverId);
});

ipcMain.handle('ssh-exec', async (_event, serverId: string, command: string) => {
  const result = await sshManager.exec(serverId, command);
  return result;
});

// ========== Shell / Terminal IPC ==========
ipcMain.handle('ssh-open-shell', async (_event, tabId: string, serverId: string, cols: number, rows: number) => {
  if (!mainWindow) throw new Error('No main window');

  // Close existing shell for this tab if any (e.g. reconnect after disconnect)
  const existing = shells.get(tabId);
  if (existing) {
    try { existing.shell.close(); } catch (e) { /* shell may already be closed */ }
    shells.delete(tabId);
  }

  const shell = await sshManager.openShell(
    serverId,
    (data: Buffer) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('ssh-shell-data', {
          tabId,
          serverId,
          data: data.toString('utf-8'),
        });
      }
    },
    () => {
      shells.delete(tabId);
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('ssh-shell-close', { tabId, serverId });
      }
    },
    cols,
    rows
  );

  shells.set(tabId, { serverId, shell });
  return true;
});

ipcMain.handle('ssh-shell-input', (_event, tabId: string, data: string) => {
  const entry = shells.get(tabId);
  if (entry) {
    entry.shell.write(data);
  }
  return true;
});

ipcMain.handle('ssh-shell-resize', (_event, tabId: string, cols: number, rows: number) => {
  const entry = shells.get(tabId);
  if (entry) {
    entry.shell.setWindow(rows, cols, 0, 0);
  }
  return true;
});

ipcMain.handle('ssh-close-shell', (_event, tabId: string) => {
  const entry = shells.get(tabId);
  if (entry) {
    entry.shell.close();
    shells.delete(tabId);
  }
  return true;
});

// ========== SFTP IPC ==========
ipcMain.handle('sftp-list', async (_event, serverId: string, remotePath: string) => {
  return await sftpHandler.listDir(serverId, remotePath);
});

ipcMain.handle('sftp-mkdir', async (_event, serverId: string, remotePath: string) => {
  await sftpHandler.mkdir(serverId, remotePath);
  return true;
});

ipcMain.handle('sftp-remove', async (_event, serverId: string, remotePath: string) => {
  await sftpHandler.removeFile(serverId, remotePath);
  return true;
});

// Recursive remote directory delete — three-phase optimized
// Phase 1: Scan to collect all files and directories
// Phase 2: Concurrently delete all files (up to 5 at a time)
// Phase 3: Delete directories from deepest to shallowest
const DELETE_CONCURRENCY = 5;

async function removeDirRecursive(serverId: string, remotePath: string) {
  const files: string[] = [];
  const dirs: string[] = [];

  // Phase 1: Scan and collect
  async function scan(dir: string) {
    const entries = await sftpHandler.listDir(serverId, dir);
    for (const entry of entries) {
      if (entry.filename === '.' || entry.filename === '..') continue;
      const fullPath = dir.endsWith('/') ? dir + entry.filename : dir + '/' + entry.filename;
      if (entry.isDirectory) {
        dirs.push(fullPath);
        await scan(fullPath);
      } else {
        files.push(fullPath);
      }
    }
  }
  await scan(remotePath);

  // Phase 2: Concurrent file deletion
  let idx = 0;
  const deleteFileWorker = async () => {
    while (idx < files.length) {
      const i = idx++;
      await sftpHandler.removeFile(serverId, files[i]);
    }
  };
  const workers: Promise<void>[] = [];
  for (let w = 0; w < Math.min(DELETE_CONCURRENCY, files.length); w++) {
    workers.push(deleteFileWorker());
  }
  await Promise.all(workers);

  // Phase 3: Delete directories from deepest to shallowest (by path length descending)
  dirs.sort((a, b) => b.length - a.length);
  for (const dir of dirs) {
    await sftpHandler.removeDir(serverId, dir);
  }

  // Finally, remove the root directory itself
  await sftpHandler.removeDir(serverId, remotePath);
}

ipcMain.handle('sftp-rmdir', async (_event, serverId: string, remotePath: string) => {
  await removeDirRecursive(serverId, remotePath);
  return true;
});

ipcMain.handle('sftp-rename', async (_event, serverId: string, oldPath: string, newPath: string) => {
  await sftpHandler.rename(serverId, oldPath, newPath);
  return true;
});

ipcMain.handle('sftp-upload', async (_event, serverId: string, localPath: string, remotePath: string, resume: boolean = false, transferId?: string) => {
  if (!mainWindow) throw new Error('No main window');
  await sftpHandler.uploadFile(serverId, localPath, remotePath, mainWindow, resume, transferId);
  return true;
});

ipcMain.handle('sftp-download', async (_event, serverId: string, remotePath: string, localPath: string, resume: boolean = false, transferId?: string) => {
  if (!mainWindow) throw new Error('No main window');
  await sftpHandler.downloadFile(serverId, remotePath, localPath, mainWindow, resume, transferId);
  return true;
});

ipcMain.handle('sftp-check-file', async (_event, serverId: string, remotePath: string) => {
  return await sftpHandler.checkRemoteFile(serverId, remotePath);
});

ipcMain.handle('sftp-cancel-transfer', async (_event, transferId: string) => {
  // Try single file cancel first, then group cancel (for folder transfers)
  const single = sftpHandler.cancelTransfer(transferId);
  const group = sftpHandler.cancelGroupTransfers(transferId);
  // Also clean up folder progress tracking
  folderTransfers.delete(transferId);
  return single || group;
});

ipcMain.handle('sftp-stat', async (_event, serverId: string, remotePath: string) => {
  const stat = await sftpHandler.statFile(serverId, remotePath);
  return {
    size: stat.size,
    isDirectory: stat.isDirectory(),
    mtime: stat.mtime * 1000,
    mode: stat.mode,
    uid: stat.uid,
    gid: stat.gid,
    permissions: '0' + (stat.mode & 0o777).toString(8),
  };
});

ipcMain.handle('sftp-chmod', async (_event, serverId: string, remotePath: string, mode: number) => {
  await sftpHandler.chmod(serverId, remotePath, mode);
  return true;
});

ipcMain.handle('sftp-chown', async (_event, serverId: string, remotePath: string, uid: number, gid: number) => {
  await sftpHandler.chown(serverId, remotePath, uid, gid);
  return true;
});

ipcMain.handle('sftp-read-file', async (_event, serverId: string, remotePath: string) => {
  return await sftpHandler.readFileContent(serverId, remotePath);
});

ipcMain.handle('sftp-write-file', async (_event, serverId: string, remotePath: string, content: string) => {
  await sftpHandler.writeFileContent(serverId, remotePath, content);
  return true;
});

// ========== Dialog IPC ==========
ipcMain.handle('dialog-select-file', async () => {
  if (!mainWindow) return null;
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openFile', 'multiSelections'],
  });
  return result.canceled ? null : result.filePaths;
});

ipcMain.handle('dialog-select-save-path', async (_event, defaultPath: string) => {
  if (!mainWindow) return null;
  const result = await dialog.showSaveDialog(mainWindow, { defaultPath });
  return result.canceled ? null : result.filePath;
});

// ========== Local FS IPC ==========
ipcMain.handle('list-local-dir', (_event, dirPath: string) => {
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  return entries.map((entry) => {
    const fullPath = path.join(dirPath, entry.name);
    try {
      const stat = fs.statSync(fullPath);
      return {
        filename: entry.name,
        isDirectory: entry.isDirectory(),
        fullPath,
        size: stat.size,
        modifyTime: stat.mtimeMs,
      };
    } catch {
      return {
        filename: entry.name,
        isDirectory: entry.isDirectory(),
        fullPath,
        size: 0,
        modifyTime: 0,
      };
    }
  });
});

ipcMain.handle('get-home-dir', () => {
  return os.homedir();
});

// ========== Local file operations IPC ==========
ipcMain.handle('local-rename', async (_event, oldPath: string, newPath: string) => {
  fs.renameSync(oldPath, newPath);
  return true;
});

ipcMain.handle('local-delete', async (_event, targetPath: string, isDirectory: boolean) => {
  if (isDirectory) {
    fs.rmSync(targetPath, { recursive: true, force: true });
  } else {
    fs.unlinkSync(targetPath);
  }
  return true;
});

ipcMain.handle('local-mkdir', async (_event, dirPath: string) => {
  console.log('[local-mkdir] Creating directory:', dirPath);
  fs.mkdirSync(dirPath, { recursive: true });
  return true;
});

ipcMain.handle('local-create-file', async (_event, filePath: string) => {
  console.log('[local-create-file] Creating file:', filePath);
  // Check if file already exists
  if (fs.existsSync(filePath)) {
    throw new Error('文件已存在: ' + filePath);
  }
  // Ensure parent directory exists
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    throw new Error('目标目录不存在: ' + dir);
  }
  // Create empty file
  const fd = fs.openSync(filePath, 'w');
  fs.closeSync(fd);
  return true;
});

// ========== Local drives IPC ==========
ipcMain.handle('get-local-drives', () => {
  if (process.platform === 'win32') {
    // Try to detect available drives on Windows
    const drives: string[] = [];
    const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    for (const letter of letters) {
      const drivePath = `${letter}:\\`;
      try {
        fs.accessSync(drivePath, fs.constants.F_OK);
        drives.push(`${letter}:\\`);
      } catch { /* drive not available */ }
    }
    return drives;
  } else {
    // Unix-like systems: return root
    return ['/'];
  }
});

// ========== Recursive folder transfer IPC ==========
interface FolderTransferProgress {
  transferred: number;
  totalSize: number;
  folderLocalPath: string;
  folderRemotePath: string;
}

const folderTransfers = new Map<string, FolderTransferProgress>();

function sendFolderProgress(
  win: BrowserWindow,
  channel: 'sftp-folder-upload-progress' | 'sftp-folder-download-progress',
  transferId: string,
  progress: FolderTransferProgress
) {
  if (win.isDestroyed()) return;
  const percent = progress.totalSize > 0
    ? Math.round((progress.transferred / progress.totalSize) * 100)
    : 0;
  win.webContents.send(channel, {
    transferId,
    progress: percent,
    transferred: progress.transferred,
    totalSize: progress.totalSize,
    folderLocalPath: progress.folderLocalPath,
    folderRemotePath: progress.folderRemotePath,
  });
}

/** Maximum number of concurrent file uploads/downloads within a folder transfer */
const MAX_FOLDER_CONCURRENCY = 5;

// --- Phase 1: Scan local directory tree, collect all dirs and files ---
interface FileEntry {
  localPath: string;
  remotePath: string;
  size: number;
}

function scanLocalFolder(localDir: string, remoteDir: string, dirs: string[], files: FileEntry[]) {
  const entries = fs.readdirSync(localDir, { withFileTypes: true });
  for (const entry of entries) {
    const localPath = path.join(localDir, entry.name);
    const remotePath = remoteDir + '/' + entry.name;
    if (entry.isDirectory()) {
      dirs.push(remotePath);
      scanLocalFolder(localPath, remotePath, dirs, files);
    } else {
      files.push({ localPath, remotePath, size: fs.statSync(localPath).size });
    }
  }
}

// --- Phase 1: Scan remote directory tree, collect all dirs and files ---
async function scanRemoteFolder(serverId: string, remoteDir: string, localDir: string, dirs: { remote: string; local: string }[], files: FileEntry[]) {
  const entries = await sftpHandler.listDir(serverId, remoteDir);
  for (const entry of entries) {
    const remotePath = remoteDir + '/' + entry.filename;
    const localPath = path.join(localDir, entry.filename);
    if (entry.isDirectory) {
      dirs.push({ remote: remotePath, local: localPath });
      await scanRemoteFolder(serverId, remotePath, localPath, dirs, files);
    } else {
      files.push({ localPath, remotePath, size: entry.size || 0 });
    }
  }
}

// --- Phase 3: Concurrent file transfer with progress ---
async function concurrentTransfer(
  tasks: (() => Promise<{ bytes: number }>)[],
  limit: number,
  onProgress: (bytes: number) => void,
  shouldStop?: () => boolean
): Promise<void> {
  let idx = 0;
  const worker = async () => {
    while (idx < tasks.length) {
      // Check if folder transfer was cancelled before picking up next file
      if (shouldStop && shouldStop()) return;
      const i = idx++;
      try {
        const result = await tasks[i]();
        if (!shouldStop || !shouldStop()) {
          onProgress(result.bytes);
        }
      } catch {
        // Stream destroyed by cancellation — silently ignore and let worker exit
        if (shouldStop && shouldStop()) return;
        // Re-throw non-cancellation errors
        throw new Error('Transfer failed');
      }
    }
  };
  const workers: Promise<void>[] = [];
  for (let w = 0; w < Math.min(limit, tasks.length); w++) {
    workers.push(worker());
  }
  await Promise.all(workers);
}

async function uploadFolderRecursive(
  serverId: string,
  localDir: string,
  remoteDir: string,
  win: BrowserWindow,
  transferId?: string
) {
  // Phase 1: Scan and collect all dirs + files
  const dirs: string[] = [];
  const files: FileEntry[] = [];
  scanLocalFolder(localDir, remoteDir, dirs, files);

  // Phase 2: Create all directories (must be done before file uploads)
  // Ensure root target directory exists first (it's not included by scanLocalFolder)
  try { await sftpHandler.mkdir(serverId, remoteDir); } catch (e) { /* may exist */ }
  for (const dir of dirs) {
    try { await sftpHandler.mkdir(serverId, dir); } catch (e) { /* may exist */ }
  }

  // Phase 3: Concurrent file upload
  let childCounter = 0;
  const uploadTasks = files.map((f) => async () => {
    // Register child stream with folder group for cancellation
    const childId = transferId ? `${transferId}-child-${childCounter++}` : undefined;
    if (transferId && childId) {
      sftpHandler.registerGroupTransfer(transferId, childId);
    }
    try {
      await sftpHandler.uploadFile(serverId, f.localPath, f.remotePath, win, false, childId);
      return { bytes: f.size };
    } finally {
      if (transferId && childId) {
        sftpHandler.unregisterGroupTransfer(transferId, childId);
      }
    }
  });

  await concurrentTransfer(
    uploadTasks,
    MAX_FOLDER_CONCURRENCY,
    (bytes) => {
      if (transferId) {
        const prog = folderTransfers.get(transferId);
        if (prog) {
          prog.transferred += bytes;
          sendFolderProgress(win, 'sftp-folder-upload-progress', transferId, prog);
        }
      }
    },
    transferId ? () => sftpHandler.isFolderCancelled(transferId) : undefined
  );
}

async function downloadFolderRecursive(
  serverId: string,
  remoteDir: string,
  localDir: string,
  win: BrowserWindow,
  transferId?: string
) {
  // Phase 1: Scan and collect all dirs + files
  const dirs: { remote: string; local: string }[] = [];
  const files: FileEntry[] = [];
  await scanRemoteFolder(serverId, remoteDir, localDir, dirs, files);

  // Phase 2: Create all local directories
  if (!fs.existsSync(localDir)) fs.mkdirSync(localDir, { recursive: true });
  for (const dir of dirs) {
    fs.mkdirSync(dir.local, { recursive: true });
  }

  // Phase 3: Concurrent file download
  let childCounter = 0;
  const downloadTasks = files.map((f) => async () => {
    const childId = transferId ? `${transferId}-child-${childCounter++}` : undefined;
    if (transferId && childId) {
      sftpHandler.registerGroupTransfer(transferId, childId);
    }
    try {
      await sftpHandler.downloadFile(serverId, f.remotePath, f.localPath, win, false, childId);
      return { bytes: f.size };
    } finally {
      if (transferId && childId) {
        sftpHandler.unregisterGroupTransfer(transferId, childId);
      }
    }
  });

  await concurrentTransfer(
    downloadTasks,
    MAX_FOLDER_CONCURRENCY,
    (bytes) => {
      if (transferId) {
        const prog = folderTransfers.get(transferId);
        if (prog) {
          prog.transferred += bytes;
          sendFolderProgress(win, 'sftp-folder-download-progress', transferId, prog);
        }
      }
    },
    transferId ? () => sftpHandler.isFolderCancelled(transferId) : undefined
  );
}

ipcMain.handle('sftp-upload-folder', async (_event, serverId: string, localDir: string, remoteDir: string, transferId?: string) => {
  if (!mainWindow) throw new Error('No main window');
  const folderName = path.basename(localDir);
  const targetDir = remoteDir.endsWith('/') ? remoteDir + folderName : remoteDir + '/' + folderName;
  try { await sftpHandler.mkdir(serverId, targetDir); } catch (e) { /* may exist */ }

  const totalSize = sftpHandler.calculateFolderSize(localDir);
  if (transferId) {
    folderTransfers.set(transferId, {
      transferred: 0,
      totalSize,
      folderLocalPath: localDir,
      folderRemotePath: targetDir,
    });
  }

  try {
    await uploadFolderRecursive(serverId, localDir, targetDir, mainWindow, transferId);
    // Check if transfer was cancelled
    if (transferId && sftpHandler.isFolderCancelled(transferId)) {
      folderTransfers.delete(transferId);
      sftpHandler.clearFolderCancelled(transferId);
      throw new Error('Transfer cancelled');
    }
    // Send final 100% event
    if (transferId) {
      const prog = folderTransfers.get(transferId);
      if (prog) {
        prog.transferred = prog.totalSize;
        sendFolderProgress(mainWindow, 'sftp-folder-upload-progress', transferId, prog);
      }
      folderTransfers.delete(transferId);
      sftpHandler.clearFolderCancelled(transferId);
    }
  } catch (err) {
    if (transferId) {
      folderTransfers.delete(transferId);
      sftpHandler.clearFolderCancelled(transferId);
    }
    throw err;
  }
  return true;
});

ipcMain.handle('sftp-download-folder', async (_event, serverId: string, remoteDir: string, localDir: string, transferId?: string) => {
  if (!mainWindow) throw new Error('No main window');

  // Pre-scan remote to get total size
  const totalSize = await sftpHandler.calculateRemoteFolderSize(serverId, remoteDir);
  if (transferId) {
    folderTransfers.set(transferId, {
      transferred: 0,
      totalSize,
      folderLocalPath: localDir,
      folderRemotePath: remoteDir,
    });
  }

  try {
    await downloadFolderRecursive(serverId, remoteDir, localDir, mainWindow, transferId);
    // Check if transfer was cancelled
    if (transferId && sftpHandler.isFolderCancelled(transferId)) {
      folderTransfers.delete(transferId);
      sftpHandler.clearFolderCancelled(transferId);
      throw new Error('Transfer cancelled');
    }
    // Send final 100% event
    if (transferId) {
      const prog = folderTransfers.get(transferId);
      if (prog) {
        prog.transferred = prog.totalSize;
        sendFolderProgress(mainWindow, 'sftp-folder-download-progress', transferId, prog);
      }
      folderTransfers.delete(transferId);
      sftpHandler.clearFolderCancelled(transferId);
    }
  } catch (err) {
    if (transferId) {
      folderTransfers.delete(transferId);
      sftpHandler.clearFolderCancelled(transferId);
    }
    throw err;
  }
  return true;
});
