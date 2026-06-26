import React from 'react';
import { Button, Space, Tag, Progress, Tooltip, Typography } from 'antd';
import { theme } from 'antd';
import {
  UploadOutlined,
  DownloadOutlined,
  DeleteOutlined,
  CheckCircleOutlined,
  CloseCircleOutlined,
  LoadingOutlined,
  PauseCircleOutlined,
  SyncOutlined,
  ReloadOutlined,
} from '@ant-design/icons';
import { TransferTask, formatSize } from './utils';

const { Text } = Typography;

export interface TransferQueueProps {
  tasks: TransferTask[];
  visible: boolean;
  onToggleVisible: () => void;
  onCancelTransfer: (taskId: string) => void;
  onCancelDelete: (taskId: string) => void;
  onRetry: (task: TransferTask) => void;
  onClearAll: () => void;
}

/**
 * Bottom transfer queue panel showing upload/download/delete task progress.
 */
const TransferQueue: React.FC<TransferQueueProps> = ({
  tasks,
  visible,
  onToggleVisible,
  onCancelTransfer,
  onCancelDelete,
  onRetry,
  onClearAll,
}) => {
  const { token } = theme.useToken();

  return (
    <div style={{ borderBottom: `2px solid ${token.colorPrimary}`, background: token.colorBgLayout }}>
      <div
        style={{
          padding: '4px 12px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          cursor: 'pointer',
          background: visible ? token.colorPrimaryBg : token.colorBgLayout,
        }}
        onClick={onToggleVisible}
      >
        <Space size={4} wrap>
          <SyncOutlined spin={tasks.some((t) => t.status === 'transferring')} />
          <Text strong style={{ fontSize: 13 }}>传输队列</Text>
          {tasks.some((t) => t.type !== 'delete' && t.status === 'transferring') && (
            <Tag color="blue">{tasks.filter((t) => t.type !== 'delete' && t.status === 'transferring').length} 传输中</Tag>
          )}
          {tasks.some((t) => t.type === 'delete' && t.status === 'transferring') && (
            <Tag color="orange">{tasks.filter((t) => t.type === 'delete' && t.status === 'transferring').length} 删除中</Tag>
          )}
          {tasks.some((t) => t.type === 'delete' && t.status === 'pending') && (
            <Tag color="default">{tasks.filter((t) => t.type === 'delete' && t.status === 'pending').length} 待删除</Tag>
          )}
          <Tag color="green">{tasks.filter((t) => t.status === 'completed').length} 完成</Tag>
          {tasks.some((t) => t.status === 'failed') && (
            <Tag color="red">{tasks.filter((t) => t.status === 'failed').length} 失败</Tag>
          )}
          {tasks.some((t) => t.status === 'skipped') && (
            <Tag color="default">{tasks.filter((t) => t.status === 'skipped').length} 跳过</Tag>
          )}
          {tasks.some((t) => t.status === 'cancelled') && (
            <Tag color="warning">{tasks.filter((t) => t.status === 'cancelled').length} 已取消</Tag>
          )}
        </Space>
        <Space size={4}>
          {tasks.some((t) => t.type !== 'delete' && t.status === 'transferring') && (
            <Button
              size="small"
              type="text"
              danger
              onClick={(e) => {
                e.stopPropagation();
                tasks.filter((t) => t.type !== 'delete' && t.status === 'transferring').forEach((t) => onCancelTransfer(t.id));
              }}
            >
              取消传输
            </Button>
          )}
          {tasks.some((t) => t.type === 'delete' && (t.status === 'transferring' || t.status === 'pending')) && (
            <Button
              size="small"
              type="text"
              danger
              onClick={(e) => {
                e.stopPropagation();
                tasks.filter((t) => t.type === 'delete' && (t.status === 'transferring' || t.status === 'pending')).forEach((t) => onCancelDelete(t.id));
              }}
            >
              取消删除
            </Button>
          )}
          <Button size="small" type="text" onClick={(e) => { e.stopPropagation(); onClearAll(); }} danger>清空</Button>
        </Space>
      </div>
      {visible && (
        <div style={{ maxHeight: 180, overflow: 'auto', padding: '4px 8px' }}>
          {tasks.map((task) => (
            <div
              key={task.id}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                padding: '3px 4px',
                borderBottom: `1px solid ${token.colorBorderSecondary}`,
                fontSize: 12,
              }}
            >
              {task.type === 'upload' && <UploadOutlined style={{ color: token.colorSuccess }} />}
              {task.type === 'download' && <DownloadOutlined style={{ color: token.colorPrimary }} />}
              {task.type === 'delete' && <DeleteOutlined style={{ color: token.colorError }} />}
              <Text style={{ fontSize: 12, flexShrink: 0, maxWidth: 200 }} ellipsis={{ tooltip: task.filename }}>
                {task.filename}
              </Text>
              <div style={{ flex: 1, minWidth: 80 }}>
                {task.status === 'transferring' && (
                  <Progress percent={task.progress} size="small" strokeColor={task.type === 'delete' ? token.colorError : token.colorPrimary} />
                )}
              </div>
              <Space size={4} style={{ flexShrink: 0 }}>
                {task.type !== 'delete' && task.transferred > 0 && task.totalSize > 0 && (
                  <Text type="secondary" style={{ fontSize: 11 }}>
                    {formatSize(task.transferred)}/{formatSize(task.totalSize)}
                  </Text>
                )}
                {task.type === 'delete' && task.status === 'transferring' && (
                  <Text type="secondary" style={{ fontSize: 11 }}>{task.isDirectory ? '文件夹' : '文件'}</Text>
                )}
                {task.status === 'pending' && <Tag icon={<PauseCircleOutlined />} color="default">等待</Tag>}
                {task.status === 'transferring' && (
                  <>
                    <Tag icon={<LoadingOutlined />} color={task.type === 'delete' ? 'warning' : 'processing'}>
                      {task.type === 'delete' ? '删除中' : '传输中'}
                    </Tag>
                    <Tooltip title={task.type === 'delete' ? '取消删除' : '取消传输'}>
                      <Button
                        size="small"
                        type="text"
                        danger
                        icon={<CloseCircleOutlined />}
                        onClick={() => (task.type === 'delete' ? onCancelDelete(task.id) : onCancelTransfer(task.id))}
                      />
                    </Tooltip>
                  </>
                )}
                {task.status === 'completed' && <Tag icon={<CheckCircleOutlined />} color="success">完成</Tag>}
                {task.status === 'failed' && (
                  <>
                    <Tooltip title={task.error}>
                      <Tag icon={<CloseCircleOutlined />} color="error">失败</Tag>
                    </Tooltip>
                    {task.type !== 'delete' && (
                      <Tooltip title="重试">
                        <Button size="small" type="text" icon={<ReloadOutlined />} onClick={() => onRetry(task)} />
                      </Tooltip>
                    )}
                  </>
                )}
                {task.status === 'skipped' && <Tag icon={<CloseCircleOutlined />} color="default">已跳过</Tag>}
                {task.status === 'cancelled' && (
                  <>
                    <Tag color="warning">已取消</Tag>
                    {task.type !== 'delete' && (
                      <Tooltip title="重试">
                        <Button size="small" type="text" icon={<ReloadOutlined />} onClick={() => onRetry(task)} />
                      </Tooltip>
                    )}
                  </>
                )}
              </Space>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

export default TransferQueue;
