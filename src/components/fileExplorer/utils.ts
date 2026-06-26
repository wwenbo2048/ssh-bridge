/**
 * Shared utility functions for FileExplorer components.
 */

/** Format bytes to human-readable string */
export const formatSize = (bytes: number): string => {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
};

/** Format timestamp to locale string */
export const formatDate = (timestamp: number): string => {
  if (!timestamp) return '-';
  return new Date(timestamp).toLocaleString('zh-CN');
};

/**
 * Run async tasks with a concurrency limit.
 * Similar to Promise.all but caps the number of in-flight tasks.
 */
export async function runConcurrent<T>(
  tasks: (() => Promise<T>)[],
  limit: number
): Promise<PromiseSettledResult<T>[]> {
  const results: PromiseSettledResult<T>[] = new Array(tasks.length);
  let idx = 0;
  const worker = async () => {
    while (idx < tasks.length) {
      const i = idx++;
      try {
        const value = await tasks[i]();
        results[i] = { status: 'fulfilled', value };
      } catch (reason) {
        results[i] = { status: 'rejected', reason };
      }
    }
  };
  const workers: Promise<void>[] = [];
  for (let w = 0; w < Math.min(limit, tasks.length); w++) {
    workers.push(worker());
  }
  await Promise.all(workers);
  return results;
}

/** Maximum number of concurrent file transfers */
export const MAX_CONCURRENT_TRANSFERS = 5;

/** Generate a unique task ID */
let taskIdCounter = 0;
export const generateTaskId = () => `task-${++taskIdCounter}-${Date.now()}`;

/** Transfer task type */
export interface TransferTask {
  id: string;
  type: 'upload' | 'download' | 'delete';
  filename: string;
  sourcePath: string;
  targetPath: string;
  status: 'pending' | 'transferring' | 'completed' | 'failed' | 'skipped' | 'cancelled';
  progress: number;
  transferred: number;
  totalSize: number;
  error?: string;
  isRemote?: boolean;
  isDirectory?: boolean;
  batchId?: string;
}
