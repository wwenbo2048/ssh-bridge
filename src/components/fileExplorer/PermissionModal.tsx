import React, { useState, useEffect } from 'react';
import { Modal, Input, Typography, message, Spin } from 'antd';

const { Text } = Typography;

export interface PermissionModalState {
  visible: boolean;
  filename: string;
  remotePath: string;
}

interface PermissionModalProps {
  state: PermissionModalState;
  serverId: string;
  onClose: () => void;
  onUpdated: () => void;
}

// Permission bits: owner rwx, group rwx, other rwx
const PERM_BITS = [
  { label: '所有者', bits: ['r', 'w', 'x'], shift: 6 },
  { label: '组', bits: ['r', 'w', 'x'], shift: 3 },
  { label: '其他', bits: ['r', 'w', 'x'], shift: 0 },
];

const BIT_VALUES: Record<string, number> = { r: 4, w: 2, x: 1 };

/**
 * Modal for viewing and modifying remote file permissions (chmod) and ownership (chown).
 * Owner and group are edited by name (e.g. "root"), not numeric UID/GID.
 */
const PermissionModal: React.FC<PermissionModalProps> = ({ state, serverId, onClose, onUpdated }) => {
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [perms, setPerms] = useState<boolean[][]>([[false, false, false], [false, false, false], [false, false, false]]);
  const [ownerName, setOwnerName] = useState<string>('');
  const [groupName, setGroupName] = useState<string>('');

  useEffect(() => {
    if (!state.visible) return;
    setLoading(true);
    (async () => {
      try {
        const stat = await window.sshBridge.sftpStat(serverId, state.remotePath);
        const mode = stat.mode & 0o777;
        const newPerms: boolean[][] = [[false, false, false], [false, false, false], [false, false, false]];
        for (let group = 0; group < 3; group++) {
          const groupMode = (mode >> PERM_BITS[group].shift) & 0o7;
          newPerms[group][0] = !!(groupMode & 4); // r
          newPerms[group][1] = !!(groupMode & 2); // w
          newPerms[group][2] = !!(groupMode & 1); // x
        }
        setPerms(newPerms);

        // Resolve owner/group names via remote stat command
        const escaped = state.remotePath.replace(/'/g, "'\\''");
        try {
          const statOutput = await window.sshBridge.exec(serverId, `stat -c '%U %G' '${escaped}' 2>/dev/null`);
          const parts = statOutput.trim().split(/\s+/);
          if (parts.length >= 2) {
            setOwnerName(parts[0] || '');
            setGroupName(parts[1] || '');
          }
        } catch {
          // stat -c may not be available, fall back to ls -l
          try {
            const lsOutput = await window.sshBridge.exec(serverId, `ls -ld '${escaped}'`);
            const cols = lsOutput.trim().split(/\s+/);
            if (cols.length >= 4) {
              setOwnerName(cols[2] || '');
              setGroupName(cols[3] || '');
            }
          } catch {
            // Cannot resolve names, leave empty
          }
        }
      } catch (err: any) {
        message.error('获取权限信息失败: ' + err.message);
      } finally {
        setLoading(false);
      }
    })();
  }, [state.visible, serverId, state.remotePath]);

  // Calculate octal from checkbox state
  const octalMode = React.useMemo(() => {
    let mode = 0;
    for (let group = 0; group < 3; group++) {
      let groupMode = 0;
      for (let bit = 0; bit < 3; bit++) {
        if (perms[group][bit]) groupMode |= BIT_VALUES[PERM_BITS[group].bits[bit]];
      }
      mode |= groupMode << PERM_BITS[group].shift;
    }
    return mode;
  }, [perms]);

  const octalString = '0' + octalMode.toString(8).padStart(3, '0');

  const togglePerm = (group: number, bit: number) => {
    setPerms((prev) => {
      const next = prev.map((g) => [...g]);
      next[group][bit] = !next[group][bit];
      return next;
    });
  };

  const handleOctalChange = (value: string) => {
    const parsed = parseInt(value, 8);
    if (isNaN(parsed) || parsed < 0 || parsed > 0o777) return;
    const newPerms: boolean[][] = [[false, false, false], [false, false, false], [false, false, false]];
    for (let group = 0; group < 3; group++) {
      const groupMode = (parsed >> PERM_BITS[group].shift) & 0o7;
      newPerms[group][0] = !!(groupMode & 4);
      newPerms[group][1] = !!(groupMode & 2);
      newPerms[group][2] = !!(groupMode & 1);
    }
    setPerms(newPerms);
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      // Apply chmod
      await window.sshBridge.sftpChmod(serverId, state.remotePath, octalMode);

      // Apply chown via exec (supports names like "root" or numeric IDs)
      if (ownerName || groupName) {
        const owner = ownerName.trim() || '0';
        const group = groupName.trim() || '0';
        const escaped = state.remotePath.replace(/'/g, "'\\''");
        const result = await window.sshBridge.exec(
          serverId,
          `chown '${owner}':'${group}' '${escaped}' 2>&1`
        );
        if (result && result.toLowerCase().includes('error')) {
          throw new Error(result.trim());
        }
      }

      message.success('权限修改成功');
      onUpdated();
      onClose();
    } catch (err: any) {
      message.error('权限修改失败: ' + err.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      title={`权限设置: ${state.filename}`}
      open={state.visible}
      onCancel={onClose}
      onOk={handleSave}
      okText="保存"
      cancelText="取消"
      confirmLoading={saving}
      width={460}
      destroyOnHidden
    >
      {loading ? (
        <div style={{ textAlign: 'center', padding: 24 }}>
          <Spin />
        </div>
      ) : (
        <div>
          {/* Permission checkboxes */}
          <div style={{ display: 'flex', gap: 24, justifyContent: 'center', marginBottom: 16 }}>
            {PERM_BITS.map((group, gi) => (
              <div key={gi} style={{ textAlign: 'center' }}>
                <Text strong style={{ display: 'block', marginBottom: 8 }}>{group.label}</Text>
                <div style={{ display: 'flex', gap: 8, justifyContent: 'center' }}>
                  {group.bits.map((bit, bi) => (
                    <label key={bit} style={{ cursor: 'pointer', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2 }}>
                      <input
                        type="checkbox"
                        checked={perms[gi][bi]}
                        onChange={() => togglePerm(gi, bi)}
                        style={{ width: 18, height: 18, cursor: 'pointer' }}
                      />
                      <Text style={{ fontSize: 11, textTransform: 'uppercase' }}>{bit}</Text>
                    </label>
                  ))}
                </div>
              </div>
            ))}
          </div>

          {/* Octal display & manual input */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 16, justifyContent: 'center' }}>
            <Text>数字表示:</Text>
            <Input
              style={{ width: 80, textAlign: 'center', fontFamily: 'monospace', fontSize: 16 }}
              value={octalString}
              onChange={(e) => handleOctalChange(e.target.value)}
            />
          </div>

          {/* Owner / Group — text input */}
          <div style={{ display: 'flex', gap: 16, borderTop: '1px solid #f0f0f0', paddingTop: 16 }}>
            <div style={{ flex: 1 }}>
              <Text strong>所有者:</Text>
              <Input
                style={{ width: '100%', marginTop: 4 }}
                value={ownerName}
                onChange={(e) => setOwnerName(e.target.value)}
                placeholder="例如: root"
              />
            </div>
            <div style={{ flex: 1 }}>
              <Text strong>所属组:</Text>
              <Input
                style={{ width: '100%', marginTop: 4 }}
                value={groupName}
                onChange={(e) => setGroupName(e.target.value)}
                placeholder="例如: root"
              />
            </div>
          </div>
        </div>
      )}
    </Modal>
  );
};

export default PermissionModal;
