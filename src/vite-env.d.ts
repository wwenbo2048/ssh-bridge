/// <reference types="vite/client" />

// Electron extends File with a `path` property containing the real filesystem path
interface File {
  path?: string;
}

// DataTransferItem.webkitGetAsEntry() for detecting file vs folder on external drops
interface DataTransferItem {
  webkitGetAsEntry?: () => { isFile: boolean; isDirectory: boolean; name: string } | null;
}
/// <reference types="vite/client" />
