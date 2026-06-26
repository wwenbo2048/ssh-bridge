import React from 'react';
import { Modal, Typography, Button } from 'antd';
import { WarningOutlined } from '@ant-design/icons';

const { Text } = Typography;

export interface DuplicateFileModalState {
  visible: boolean;
  filename: string;
  onOverwrite: () => void;
  onSkip: () => void;
  onResume?: () => void;
  onCancel?: () => void;
}

interface DuplicateFileModalProps {
  state: DuplicateFileModalState;
  onClose: () => void;
}

/**
 * Modal dialog shown when uploading/downloading a file that already exists.
 * Offers: Overwrite, Resume (断点续传), Skip, or Cancel.
 */
const DuplicateFileModal: React.FC<DuplicateFileModalProps> = ({ state, onClose }) => {
  return (
    <Modal
      title={
        <span>
          <WarningOutlined style={{ color: '#faad14', marginRight: 8 }} />
          文件已存在
        </span>
      }
      open={state.visible}
      onCancel={() => {
        state.onCancel?.();
        onClose();
      }}
      footer={[
        <Button key="skip" onClick={() => { state.onSkip(); onClose(); }}>跳过</Button>,
        state.onResume ? (
          <Button key="resume" type="primary" onClick={() => { state.onResume?.(); onClose(); }}>断点续传</Button>
        ) : null,
        <Button key="overwrite" danger type="primary" onClick={() => { state.onOverwrite(); onClose(); }}>覆盖</Button>,
      ].filter(Boolean)}
      width={420}
      destroyOnHidden
    >
      <div>
        <p>目标位置已存在文件: <Text strong>{state.filename}</Text></p>
        <p>请选择操作:</p>
        <ul style={{ paddingLeft: 20 }}>
          <li><Text strong>跳过</Text> - 不传输此文件</li>
          {state.onResume && <li><Text strong>断点续传</Text> - 从已传输部分继续</li>}
          <li><Text strong>覆盖</Text> - 删除原文件重新传输</li>
        </ul>
      </div>
    </Modal>
  );
};

export default DuplicateFileModal;
