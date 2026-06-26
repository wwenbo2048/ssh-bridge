import { contextBridge, ipcRenderer, webUtils } from 'electron';

contextBridge.exposeInMainWorld('sshBridge', {
  // App info
  getAppVersion: () => ipcRenderer.invoke('get-app-version'),

  // Resolve real filesystem path for a File object dropped from outside the app (Electron 32+)
  getPathForFile: (file: File) => webUtils.getPathForFile(file),

  // Server management
  getServers: () => ipcRenderer.invoke('get-servers'),
  saveServer: (server: any) => ipcRenderer.invoke('save-server', server),
  deleteServer: (id: string) => ipcRenderer.invoke('delete-server', id),

  // Known host keys management
  getKnownHostKeys: () => ipcRenderer.invoke('get-known-host-keys'),
  deleteKnownHostKey: (hostPort: string) => ipcRenderer.invoke('delete-known-host-key', hostPort),

  // SSH connection
  connect: (serverId: string) => ipcRenderer.invoke('ssh-connect', serverId),
  testConnection: (server: any) => ipcRenderer.invoke('ssh-test-connection', server),
  disconnect: (serverId: string) => ipcRenderer.invoke('ssh-disconnect', serverId),
  isConnected: (serverId: string) => ipcRenderer.invoke('ssh-is-connected', serverId),
  isReconnecting: (serverId: string) => ipcRenderer.invoke('ssh-is-reconnecting', serverId),
  exec: (serverId: string, command: string) => ipcRenderer.invoke('ssh-exec', serverId, command),
  onSshDisconnected: (callback: (data: { serverId: string; reason: string }) => void) => {
    const listener = (_event: any, data: { serverId: string; reason: string }) => callback(data);
    ipcRenderer.on('ssh-disconnected', listener);
    return () => ipcRenderer.removeListener('ssh-disconnected', listener);
  },
  onSshReconnectStatus: (callback: (data: { serverId: string; status: 'reconnecting' | 'reconnected' | 'failed' }) => void) => {
    const listener = (_event: any, data: { serverId: string; status: 'reconnecting' | 'reconnected' | 'failed' }) => callback(data);
    ipcRenderer.on('ssh-reconnect-status', listener);
    return () => ipcRenderer.removeListener('ssh-reconnect-status', listener);
  },

  // Shell / Terminal
  openShell: (tabId: string, serverId: string, cols: number, rows: number) =>
    ipcRenderer.invoke('ssh-open-shell', tabId, serverId, cols, rows),
  shellInput: (tabId: string, data: string) =>
    ipcRenderer.invoke('ssh-shell-input', tabId, data),
  resizeShell: (tabId: string, cols: number, rows: number) =>
    ipcRenderer.invoke('ssh-shell-resize', tabId, cols, rows),
  closeShell: (tabId: string) => ipcRenderer.invoke('ssh-close-shell', tabId),
  onShellData: (callback: (data: { tabId: string; serverId: string; data: string }) => void) => {
    const listener = (_event: any, data: { tabId: string; serverId: string; data: string }) => callback(data);
    ipcRenderer.on('ssh-shell-data', listener);
    return () => ipcRenderer.removeListener('ssh-shell-data', listener);
  },
  onShellClose: (callback: (data: { tabId: string; serverId: string }) => void) => {
    const listener = (_event: any, data: { tabId: string; serverId: string }) => callback(data);
    ipcRenderer.on('ssh-shell-close', listener);
    return () => ipcRenderer.removeListener('ssh-shell-close', listener);
  },

  // SFTP
  sftpList: (serverId: string, remotePath: string) =>
    ipcRenderer.invoke('sftp-list', serverId, remotePath),
  sftpMkdir: (serverId: string, remotePath: string) =>
    ipcRenderer.invoke('sftp-mkdir', serverId, remotePath),
  sftpRemove: (serverId: string, remotePath: string) =>
    ipcRenderer.invoke('sftp-remove', serverId, remotePath),
  sftpRemoveDir: (serverId: string, remotePath: string) =>
    ipcRenderer.invoke('sftp-rmdir', serverId, remotePath),
  sftpRename: (serverId: string, oldPath: string, newPath: string) =>
    ipcRenderer.invoke('sftp-rename', serverId, oldPath, newPath),
  sftpUpload: (serverId: string, localPath: string, remotePath: string, resume: boolean = false, transferId?: string) =>
    ipcRenderer.invoke('sftp-upload', serverId, localPath, remotePath, resume, transferId),
  sftpDownload: (serverId: string, remotePath: string, localPath: string, resume: boolean = false, transferId?: string) =>
    ipcRenderer.invoke('sftp-download', serverId, remotePath, localPath, resume, transferId),
  sftpStat: (serverId: string, remotePath: string) =>
    ipcRenderer.invoke('sftp-stat', serverId, remotePath),
  sftpChmod: (serverId: string, remotePath: string, mode: number) =>
    ipcRenderer.invoke('sftp-chmod', serverId, remotePath, mode),
  sftpChown: (serverId: string, remotePath: string, uid: number, gid: number) =>
    ipcRenderer.invoke('sftp-chown', serverId, remotePath, uid, gid),
  sftpCheckFile: (serverId: string, remotePath: string) =>
    ipcRenderer.invoke('sftp-check-file', serverId, remotePath),
  sftpReadFile: (serverId: string, remotePath: string) =>
    ipcRenderer.invoke('sftp-read-file', serverId, remotePath),
  sftpWriteFile: (serverId: string, remotePath: string, content: string) =>
    ipcRenderer.invoke('sftp-write-file', serverId, remotePath, content),
  sftpCancelTransfer: (transferId: string) =>
    ipcRenderer.invoke('sftp-cancel-transfer', transferId),
  sftpUploadFolder: (serverId: string, localDir: string, remoteDir: string, transferId?: string) =>
    ipcRenderer.invoke('sftp-upload-folder', serverId, localDir, remoteDir, transferId),
  sftpDownloadFolder: (serverId: string, remoteDir: string, localDir: string, transferId?: string) =>
    ipcRenderer.invoke('sftp-download-folder', serverId, remoteDir, localDir, transferId),

  // SFTP progress listeners
  onUploadProgress: (callback: (data: any) => void) => {
    const listener = (_event: any, data: any) => callback(data);
    ipcRenderer.on('sftp-upload-progress', listener);
    return () => ipcRenderer.removeListener('sftp-upload-progress', listener);
  },
  onDownloadProgress: (callback: (data: any) => void) => {
    const listener = (_event: any, data: any) => callback(data);
    ipcRenderer.on('sftp-download-progress', listener);
    return () => ipcRenderer.removeListener('sftp-download-progress', listener);
  },
  // Folder transfer progress listeners
  onFolderUploadProgress: (callback: (data: any) => void) => {
    const listener = (_event: any, data: any) => callback(data);
    ipcRenderer.on('sftp-folder-upload-progress', listener);
    return () => ipcRenderer.removeListener('sftp-folder-upload-progress', listener);
  },
  onFolderDownloadProgress: (callback: (data: any) => void) => {
    const listener = (_event: any, data: any) => callback(data);
    ipcRenderer.on('sftp-folder-download-progress', listener);
    return () => ipcRenderer.removeListener('sftp-folder-download-progress', listener);
  },

  // Dialog
  selectFile: () => ipcRenderer.invoke('dialog-select-file'),
  selectSavePath: (defaultPath: string) => ipcRenderer.invoke('dialog-select-save-path', defaultPath),

  // Local file system
  listLocalDir: (dirPath: string) => ipcRenderer.invoke('list-local-dir', dirPath),
  getHomeDir: () => ipcRenderer.invoke('get-home-dir'),
  getLocalDrives: () => ipcRenderer.invoke('get-local-drives'),
  localRename: (oldPath: string, newPath: string) => ipcRenderer.invoke('local-rename', oldPath, newPath),
  localDelete: (targetPath: string, isDirectory: boolean) => ipcRenderer.invoke('local-delete', targetPath, isDirectory),
  localMkdir: (dirPath: string) => ipcRenderer.invoke('local-mkdir', dirPath),
  localCreateFile: (filePath: string) => ipcRenderer.invoke('local-create-file', filePath),
});
