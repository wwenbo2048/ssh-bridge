import React, { useState } from 'react';
import { Modal, Form, Input, InputNumber, Radio, Button, AutoComplete, message } from 'antd';
import { FolderOpenOutlined, ApiOutlined, LoadingOutlined } from '@ant-design/icons';
import { ServerConfig } from '../types';

interface ServerFormProps {
  open: boolean;
  server: ServerConfig | null;
  onClose: () => void;
  onSave: (server: ServerConfig) => Promise<void>;
  /** Existing group names for autocomplete suggestions */
  existingGroups?: string[];
}

const ServerForm: React.FC<ServerFormProps> = ({ open, server, onClose, onSave, existingGroups = [] }) => {
  const [form] = Form.useForm();
  const [testing, setTesting] = useState(false);

  React.useEffect(() => {
    if (open) {
      if (server) {
        form.setFieldsValue(server);
      } else {
        form.resetFields();
        form.setFieldsValue({ port: 22, authType: 'password' });
      }
    }
  }, [open, server, form]);

  const handleSave = async () => {
    const values = await form.validateFields();
    const serverData: ServerConfig = {
      id: server?.id || `server_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
      ...values,
    };
    await onSave(serverData);
    onClose();
  };

  const handleSelectKey = async () => {
    const paths = await window.sshBridge.selectFile();
    if (paths && paths.length > 0) {
      form.setFieldValue('privateKeyPath', paths[0]);
    }
  };

  // P1-1: Test connection without saving
  const handleTestConnection = async () => {
    try {
      const values = await form.validateFields();
      const testServer: ServerConfig = {
        id: `__test_${Date.now()}`,
        ...values,
      };
      setTesting(true);
      const result = await window.sshBridge.testConnection(testServer);
      if (result.success) {
        message.success(result.message);
      } else {
        message.error(result.message);
      }
    } catch (err: any) {
      // Validation error — form will display field errors
      if (err?.errorFields) return;
      message.error('测试失败: ' + (err.message || '未知错误'));
    } finally {
      setTesting(false);
    }
  };

  const authType = Form.useWatch('authType', form);

  const groupOptions = existingGroups.map((g) => ({ value: g }));

  return (
    <Modal
      title={server ? '编辑服务器' : '添加服务器'}
      open={open}
      onCancel={onClose}
      onOk={handleSave}
      width={520}
      destroyOnHidden
      footer={(_, { OkBtn, CancelBtn }) => (
        <div style={{ display: 'flex', justifyContent: 'space-between' }}>
          <Button
            icon={testing ? <LoadingOutlined /> : <ApiOutlined />}
            onClick={handleTestConnection}
            disabled={testing}
          >
            {testing ? '测试中...' : '测试连接'}
          </Button>
          <div style={{ display: 'flex', gap: 8 }}>
            <CancelBtn />
            <OkBtn />
          </div>
        </div>
      )}
    >
      <Form form={form} layout="vertical" style={{ marginTop: 16 }}>
        <Form.Item name="name" label="服务器名称" rules={[{ required: true, message: '请输入服务器名称' }]}>
          <Input placeholder="例如：我的服务器" />
        </Form.Item>

        <Form.Item name="group" label="分组" tooltip="可选，用于在服务器列表中分组显示">
          <AutoComplete
            placeholder="例如：生产环境、测试环境（留空不分组）"
            options={groupOptions}
            filterOption={(input, option) =>
              (option?.value ?? '').toLowerCase().includes(input.toLowerCase())
            }
            allowClear
          />
        </Form.Item>

        <div style={{ display: 'flex', gap: 12 }}>
          <Form.Item
            name="host"
            label="主机地址"
            rules={[{ required: true, message: '请输入主机地址' }]}
            style={{ flex: 1 }}
          >
            <Input placeholder="例如：192.168.1.100" />
          </Form.Item>
          <Form.Item name="port" label="端口" rules={[{ required: true }]} style={{ width: 100 }}>
            <InputNumber min={1} max={65535} style={{ width: '100%' }} />
          </Form.Item>
        </div>

        <Form.Item
          name="username"
          label="用户名"
          rules={[{ required: true, message: '请输入用户名' }]}
        >
          <Input placeholder="例如：root" />
        </Form.Item>

        <Form.Item name="authType" label="认证方式">
          <Radio.Group>
            <Radio value="password">密码</Radio>
            <Radio value="key">密钥</Radio>
          </Radio.Group>
        </Form.Item>

        {authType === 'password' ? (
          <Form.Item name="password" label="密码" rules={[{ required: true, message: '请输入密码' }]}>
            <Input.Password placeholder="请输入密码" />
          </Form.Item>
        ) : (
          <>
            <Form.Item
              name="privateKeyPath"
              label="私钥文件路径"
              rules={[{ required: true, message: '请选择私钥文件' }]}
            >
              <Input
                placeholder="选择私钥文件路径"
                addonAfter={
                  <Button type="text" size="small" icon={<FolderOpenOutlined />} onClick={handleSelectKey} />
                }
              />
            </Form.Item>
            <Form.Item name="passphrase" label="密钥密码 (可选)">
              <Input.Password placeholder="如果密钥有密码请输入" />
            </Form.Item>
          </>
        )}

        <Form.Item name="defaultRemotePath" label="默认远程路径" tooltip="连接后默认进入的远程目录，留空则使用 /home">
          <Input placeholder="例如：/home/user 或 /var/www（默认 /home）" />
        </Form.Item>

        <Form.Item name="defaultLocalPath" label="默认本地路径" tooltip="打开文件传输时默认显示的本地目录，留空则使用用户主目录">
          <Input
            placeholder="例如：D:\\projects 或 /home/user（留空使用系统默认）"
            addonAfter={
              <Button type="text" size="small" icon={<FolderOpenOutlined />} onClick={async () => {
                const paths = await window.sshBridge.selectFile();
                if (paths && paths.length > 0) {
                  const p = paths[0];
                  const dir = p.substring(0, p.lastIndexOf(p.includes('\\') ? '\\' : '/'));
                  form.setFieldValue('defaultLocalPath', dir || p);
                }
              }} />
            }
          />
        </Form.Item>
      </Form>
    </Modal>
  );
};

export default ServerForm;
