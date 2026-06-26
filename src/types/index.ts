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

export type ConnectionStatus = 'disconnected' | 'connecting' | 'connected';

export interface ServerState {
  id: string;
  status: ConnectionStatus;
}

export interface FileInfo {
  filename: string;
  longname: string;
  attrs: any;
  isDirectory: boolean;
  size: number;
  modifyTime: number;
}

export interface LocalFileInfo {
  filename: string;
  isDirectory: boolean;
  fullPath: string;
  size: number;
  modifyTime: number;
}

export interface TransferProgress {
  localPath: string;
  remotePath: string;
  progress: number;
  transferred: number;
  totalSize: number;
}

export interface FolderProgress {
  transferId: string;
  progress: number;
  transferred: number;
  totalSize: number;
  folderLocalPath: string;
  folderRemotePath: string;
}

export interface DiskPartition {
  mount: string;
  filesystem: string;
  total: number;   // GB
  used: number;    // GB
  usage: number;   // percentage
  avail: number;   // GB
}

export interface PerformanceData {
  // CPU
  cpuUsage: number;
  cpuCores: number;
  // Memory
  memoryTotal: number;
  memoryUsed: number;
  memoryUsage: number;
  swapTotal: number;
  swapUsed: number;
  swapUsage: number;
  // Disk (root partition, kept for backward compat + chart)
  diskTotal: number;
  diskUsed: number;
  diskUsage: number;
  // Multi-disk partitions
  partitions: DiskPartition[];
  // Disk I/O (cumulative bytes, rate calculated in frontend)
  diskReadBytes: number;
  diskWriteBytes: number;
  diskReadRate: number;   // bytes/sec (calculated)
  diskWriteRate: number;  // bytes/sec (calculated)
  // Network (cumulative bytes, rate calculated in frontend)
  netRxBytes: number;
  netTxBytes: number;
  netRxRate: number;  // bytes/sec (calculated)
  netTxRate: number;  // bytes/sec (calculated)
  // System
  processCount: number;
  loadAvg: string;
  load1: number;
  uptime: string;
  osInfo: string;
  timestamp: number;
}

export interface AlertRule {
  metric: 'cpu' | 'memory' | 'disk' | 'swap' | 'load';
  threshold: number;
  enabled: boolean;
}

export interface ShellData {
  tabId: string;
  serverId: string;
  data: string;
}

export interface ShellCloseData {
  tabId: string;
  serverId: string;
}

declare global {
  interface Window {
    sshBridge: {
      getAppVersion: () => Promise<string>;
      getPathForFile: (file: File) => string;
      getServers: () => Promise<ServerConfig[]>;
      saveServer: (server: ServerConfig) => Promise<boolean>;
      deleteServer: (id: string) => Promise<boolean>;
      // Known host key management (TOFU)
      getKnownHostKeys: () => Promise<Record<string, string>>;
      deleteKnownHostKey: (hostPort: string) => Promise<boolean>;
      connect: (serverId: string) => Promise<boolean>;
      testConnection: (server: ServerConfig) => Promise<{ success: boolean; message: string }>;
      disconnect: (serverId: string) => Promise<boolean>;
      isConnected: (serverId: string) => Promise<boolean>;
      isReconnecting: (serverId: string) => Promise<boolean>;
      exec: (serverId: string, command: string) => Promise<string>;
      onSshDisconnected: (callback: (data: { serverId: string; reason: string }) => void) => () => void;
      onSshReconnectStatus: (callback: (data: { serverId: string; status: 'reconnecting' | 'reconnected' | 'failed' }) => void) => () => void;
      openShell: (tabId: string, serverId: string, cols: number, rows: number) => Promise<boolean>;
      shellInput: (tabId: string, data: string) => Promise<boolean>;
      resizeShell: (tabId: string, cols: number, rows: number) => Promise<boolean>;
      closeShell: (tabId: string) => Promise<boolean>;
      onShellData: (callback: (data: ShellData) => void) => () => void;
      onShellClose: (callback: (data: ShellCloseData) => void) => () => void;
      sftpList: (serverId: string, remotePath: string) => Promise<FileInfo[]>;
      sftpMkdir: (serverId: string, remotePath: string) => Promise<boolean>;
      sftpRemove: (serverId: string, remotePath: string) => Promise<boolean>;
      sftpRemoveDir: (serverId: string, remotePath: string) => Promise<boolean>;
      sftpRename: (serverId: string, oldPath: string, newPath: string) => Promise<boolean>;
      sftpUpload: (serverId: string, localPath: string, remotePath: string, resume?: boolean, transferId?: string) => Promise<boolean>;
      sftpDownload: (serverId: string, remotePath: string, localPath: string, resume?: boolean, transferId?: string) => Promise<boolean>;
      sftpStat: (serverId: string, remotePath: string) => Promise<{ size: number; isDirectory: boolean; mtime: number; mode: number; uid: number; gid: number; permissions: string }>;
      sftpChmod: (serverId: string, remotePath: string, mode: number) => Promise<boolean>;
      sftpChown: (serverId: string, remotePath: string, uid: number, gid: number) => Promise<boolean>;
      sftpCheckFile: (serverId: string, remotePath: string) => Promise<{ exists: boolean; size: number }>;
      sftpCancelTransfer: (transferId: string) => Promise<boolean>;
      sftpReadFile: (serverId: string, remotePath: string) => Promise<string>;
      sftpWriteFile: (serverId: string, remotePath: string, content: string) => Promise<boolean>;
      sftpUploadFolder: (serverId: string, localDir: string, remoteDir: string, transferId?: string) => Promise<boolean>;
      sftpDownloadFolder: (serverId: string, remoteDir: string, localDir: string, transferId?: string) => Promise<boolean>;
      onUploadProgress: (callback: (data: TransferProgress) => void) => () => void;
      onDownloadProgress: (callback: (data: TransferProgress) => void) => () => void;
      onFolderUploadProgress: (callback: (data: FolderProgress) => void) => () => void;
      onFolderDownloadProgress: (callback: (data: FolderProgress) => void) => () => void;
      selectFile: () => Promise<string[] | null>;
      selectSavePath: (defaultPath: string) => Promise<string | null>;
      listLocalDir: (dirPath: string) => Promise<LocalFileInfo[]>;
      getHomeDir: () => Promise<string>;
      getLocalDrives: () => Promise<string[]>;
      localRename: (oldPath: string, newPath: string) => Promise<boolean>;
      localDelete: (targetPath: string, isDirectory: boolean) => Promise<boolean>;
      localMkdir: (dirPath: string) => Promise<boolean>;
      localCreateFile: (filePath: string) => Promise<boolean>;
    };
  }
}
