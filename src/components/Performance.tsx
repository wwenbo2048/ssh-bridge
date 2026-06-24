import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Card, Row, Col, Statistic, Progress, Typography, Select, Spin, Descriptions, Table, Tag, Switch, InputNumber, message, Tooltip as AntTooltip, Badge } from 'antd';
import {
  DashboardOutlined,
  DesktopOutlined,
  HddOutlined,
  CloudServerOutlined,
  WifiOutlined,
  ThunderboltOutlined,
  AlertOutlined,
  SettingOutlined,
  CheckCircleOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import {
  LineChart, Line, AreaChart, Area,
  XAxis, YAxis, CartesianGrid, Tooltip as ReTooltip, ResponsiveContainer, Legend,
  RadialBarChart, RadialBar, PolarAngleAxis,
} from 'recharts';
import { PerformanceData, DiskPartition, AlertRule } from '../types';

const { Text, Title } = Typography;

interface PerformanceProps {
  serverId: string;
}

// Delimiter used to separate sections in the combined script output
const DELIM = '===SSH_BRIDGE_SECTION===';

// Static script: runs once to get unchanging system info
const STATIC_SCRIPT = [
  'uname -a',
  'nproc 2>/dev/null || grep -c processor /proc/cpuinfo 2>/dev/null || echo 1',
].map((cmd, i) => `echo "${DELIM}${i}"; ${cmd}`).join('\n');

// Dynamic script: runs every refresh for live metrics
const DYNAMIC_SCRIPT = [
  "top -bn1 | grep 'Cpu(s)' | head -1",
  'free -m',
  'df -h -T -x tmpfs -x devtmpfs -x squashfs 2>/dev/null | tail -n +2',
  'uptime -p 2>/dev/null || uptime',
  'cat /proc/loadavg 2>/dev/null || uptime',
  'ls /proc | grep -c "^[0-9]" 2>/dev/null || echo 0',
  // Network: sum rx/tx bytes across all non-lo interfaces
  "awk '{rx+=$2; tx+=$10} END {print rx, tx}' /proc/net/dev 2>/dev/null | awk '{print $1 - 0, $2 - 0}'",
  // Disk I/O: sum read/write bytes from /proc/diskstats (major devices)
  "awk '$3 ~ /^(sd|vd|nvme|xvd)/ {r+=$6*512; w+=$10*512} END {print r+0, w+0}' /proc/diskstats 2>/dev/null",
].map((cmd, i) => `echo "${DELIM}${i}"; ${cmd}`).join('\n');

function parseSections(output: string): string[] {
  const sections: string[] = [];
  const parts = output.split(new RegExp(`${DELIM}\\d+\\n?`));
  for (let i = 1; i < parts.length; i++) {
    sections.push(parts[i].trim());
  }
  return sections;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatBytesPerSec(bytes: number): string {
  if (bytes <= 0) return '0 B/s';
  if (bytes < 1024) return `${Math.round(bytes)} B/s`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB/s`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB/s`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB/s`;
}

const DEFAULT_ALERT_RULES: AlertRule[] = [
  { metric: 'cpu', threshold: 90, enabled: false },
  { metric: 'memory', threshold: 90, enabled: false },
  { metric: 'disk', threshold: 90, enabled: false },
  { metric: 'swap', threshold: 80, enabled: false },
  { metric: 'load', threshold: 0, enabled: false }, // 0 = auto: cores * 2
];

const ALERT_STORAGE_KEY = (serverId: string) => `server_alerts_${serverId}`;

function loadAlertRules(serverId: string): AlertRule[] {
  try {
    const raw = localStorage.getItem(ALERT_STORAGE_KEY(serverId));
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    }
  } catch { /* ignore */ }
  return DEFAULT_ALERT_RULES;
}

function saveAlertRules(serverId: string, rules: AlertRule[]): void {
  localStorage.setItem(ALERT_STORAGE_KEY(serverId), JSON.stringify(rules));
}

// Custom gauge component
const GaugeChart: React.FC<{
  value: number;
  label: string;
  color?: string;
  size?: number;
}> = ({ value, label, color, size = 120 }) => {
  const getColor = (v: number) => {
    if (v > 80) return '#cf1322';
    if (v > 50) return '#faad14';
    return color || '#3f8600';
  };
  const c = getColor(value);
  const data = [{ name: label, value: Math.min(value, 100), fill: c }];
  return (
    <div style={{ textAlign: 'center' }}>
      <ResponsiveContainer width={size} height={size * 0.7} style={{ margin: '0 auto' }}>
        <RadialBarChart
          cx="50%" cy="80%" innerRadius="60%" outerRadius="100%"
          barSize={10} data={data} startAngle={180} endAngle={0}
        >
          <PolarAngleAxis type="number" domain={[0, 100]} tick={false} />
          <RadialBar background dataKey="value" cornerRadius={10} />
        </RadialBarChart>
      </ResponsiveContainer>
      <div style={{ marginTop: -10, fontWeight: 'bold', fontSize: 18, color: c }}>{value.toFixed(1)}%</div>
      <Text type="secondary" style={{ fontSize: 12 }}>{label}</Text>
    </div>
  );
};

const Performance: React.FC<PerformanceProps> = ({ serverId }) => {
  const [data, setData] = useState<PerformanceData | null>(null);
  const [history, setHistory] = useState<PerformanceData[]>([]);
  const [loading, setLoading] = useState(false);
  const [refreshInterval, setRefreshInterval] = useState(5);
  const [showAlertSettings, setShowAlertSettings] = useState(false);
  const [alertRules, setAlertRules] = useState<AlertRule[]>(() => loadAlertRules(serverId));

  // Persist alert rules to localStorage whenever they change
  useEffect(() => {
    saveAlertRules(serverId, alertRules);
  }, [serverId, alertRules]);

  // Reload alert rules when switching to a different server
  useEffect(() => {
    setAlertRules(loadAlertRules(serverId));
  }, [serverId]);
  const timerRef = useRef<NodeJS.Timeout | null>(null);
  // Static info cache (osInfo, cpuCores) - only fetched once per server
  const staticInfoRef = useRef<{ osInfo: string; cpuCores: number } | null>(null);
  // Previous snapshot for rate calculation (network, disk IO)
  const prevSnapshotRef = useRef<{ timestamp: number; netRxBytes: number; netTxBytes: number; diskReadBytes: number; diskWriteBytes: number } | null>(null);
  // Alert cooldown to avoid spamming notifications
  const alertCooldownRef = useRef<Map<string, number>>(new Map());

  const fetchStaticInfo = async () => {
    try {
      const output = await window.sshBridge.exec(serverId, STATIC_SCRIPT);
      const sections = parseSections(output);
      const [osRaw = '', coresRaw = ''] = sections;
      staticInfoRef.current = {
        osInfo: osRaw.trim() || '-',
        cpuCores: parseInt(coresRaw) || 1,
      };
    } catch {
      staticInfoRef.current = { osInfo: '-', cpuCores: 1 };
    }
  };

  const fetchDynamicData = useCallback(async () => {
    setLoading(true);
    try {
      // Ensure static info is loaded
      if (!staticInfoRef.current) {
        await fetchStaticInfo();
      }

      const output = await window.sshBridge.exec(serverId, DYNAMIC_SCRIPT);
      const sections = parseSections(output);
      const [
        cpuRaw = '', memRaw = '', diskRaw = '', uptimeRaw = '',
        loadRaw = '', procRaw = '', netRaw = '', diskIORaw = ''
      ] = sections;

      // Parse CPU
      let cpuUsage = 0;
      {
        const idleMatch = cpuRaw.match(/(\d+\.?\d*)\s*id/);
        if (idleMatch) {
          cpuUsage = 100 - parseFloat(idleMatch[1]);
        } else {
          const match = cpuRaw.match(/(\d+\.?\d*)\s*(us|user)/);
          if (match) cpuUsage = parseFloat(match[1]);
        }
      }

      // Parse Memory + Swap
      let memoryTotal = 0, memoryUsed = 0, memoryUsage = 0;
      let swapTotal = 0, swapUsed = 0, swapUsage = 0;
      {
        const lines = memRaw.split('\n');
        for (const line of lines) {
          if (line.startsWith('Mem:')) {
            const parts = line.split(/\s+/);
            memoryTotal = parseInt(parts[1]) || 0;
            memoryUsed = parseInt(parts[2]) || 0;
            memoryUsage = memoryTotal > 0 ? Math.round((memoryUsed / memoryTotal) * 100) : 0;
          }
          if (line.startsWith('Swap:')) {
            const parts = line.split(/\s+/);
            swapTotal = parseInt(parts[1]) || 0;
            swapUsed = parseInt(parts[2]) || 0;
            swapUsage = swapTotal > 0 ? Math.round((swapUsed / swapTotal) * 100) : 0;
          }
        }
      }

      // Parse Disk Partitions
      const partitions: DiskPartition[] = [];
      let rootDisk = { total: 0, used: 0, usage: 0 };
      {
        const lines = diskRaw.split('\n');
        for (const line of lines) {
          const parts = line.trim().split(/\s+/);
          if (parts.length >= 7) {
            const parseSize = (s: string) => {
              const num = parseFloat(s);
              if (isNaN(num)) return 0;
              if (s.includes('T')) return num * 1024;
              if (s.includes('G')) return num;
              if (s.includes('M')) return num / 1024;
              return num / (1024 * 1024 * 1024);
            };
            const total = parseSize(parts[2]);
            const used = parseSize(parts[3]);
            const avail = parseSize(parts[4]);
            const usageMatch = parts[5].match(/(\d+)/);
            const usage = usageMatch ? parseInt(usageMatch[1]) : 0;
            partitions.push({
              filesystem: parts[0],
              mount: parts[6],
              total: Math.round(total * 10) / 10,
              used: Math.round(used * 10) / 10,
              avail: Math.round(avail * 10) / 10,
              usage,
            });
            if (parts[6] === '/') {
              rootDisk = { total, used, usage };
            }
          }
        }
      }

      // Parse Network bytes
      let netRxBytes = 0, netTxBytes = 0;
      {
        const parts = netRaw.trim().split(/\s+/);
        netRxBytes = parseInt(parts[0]) || 0;
        netTxBytes = parseInt(parts[1]) || 0;
      }

      // Parse Disk I/O bytes
      let diskReadBytes = 0, diskWriteBytes = 0;
      {
        const parts = diskIORaw.trim().split(/\s+/);
        diskReadBytes = parseInt(parts[0]) || 0;
        diskWriteBytes = parseInt(parts[1]) || 0;
      }

      // Calculate rates
      const now = Date.now();
      let netRxRate = 0, netTxRate = 0, diskReadRate = 0, diskWriteRate = 0;
      if (prevSnapshotRef.current) {
        const dt = (now - prevSnapshotRef.current.timestamp) / 1000; // seconds
        if (dt > 0) {
          netRxRate = Math.max(0, (netRxBytes - prevSnapshotRef.current.netRxBytes) / dt);
          netTxRate = Math.max(0, (netTxBytes - prevSnapshotRef.current.netTxBytes) / dt);
          diskReadRate = Math.max(0, (diskReadBytes - prevSnapshotRef.current.diskReadBytes) / dt);
          diskWriteRate = Math.max(0, (diskWriteBytes - prevSnapshotRef.current.diskWriteBytes) / dt);
        }
      }
      prevSnapshotRef.current = { timestamp: now, netRxBytes, netTxBytes, diskReadBytes, diskWriteBytes };

      // Parse load
      const loadParts = loadRaw.split(/\s+/);
      const load1 = parseFloat(loadParts[0]) || 0;
      const loadAvg = loadRaw.trim() || '-';

      const staticInfo = staticInfoRef.current || { osInfo: '-', cpuCores: 1 };

      const perfData: PerformanceData = {
        cpuUsage: Math.round(cpuUsage * 10) / 10,
        cpuCores: staticInfo.cpuCores,
        memoryTotal, memoryUsed, memoryUsage,
        swapTotal, swapUsed, swapUsage,
        diskTotal: Math.round(rootDisk.total),
        diskUsed: Math.round(rootDisk.used),
        diskUsage: rootDisk.usage,
        partitions,
        diskReadBytes, diskWriteBytes, diskReadRate, diskWriteRate,
        netRxBytes, netTxBytes, netRxRate, netTxRate,
        processCount: parseInt(procRaw) || 0,
        loadAvg, load1,
        uptime: uptimeRaw.trim() || '-',
        osInfo: staticInfo.osInfo,
        timestamp: now,
      };

      // Check alerts
      checkAlerts(perfData);

      setData(perfData);
      setHistory((prev) => [...prev, perfData].slice(-60));
    } catch (err) {
      console.error('Failed to fetch performance data:', err);
    }
    setLoading(false);
  }, [serverId]);

  const checkAlerts = (d: PerformanceData) => {
    const now = Date.now();
    const cooldown = 60000; // 1 minute cooldown per alert
    for (const rule of alertRules) {
      if (!rule.enabled) continue;
      let value = 0;
      let label = '';
      switch (rule.metric) {
        case 'cpu': value = d.cpuUsage; label = `CPU 使用率`; break;
        case 'memory': value = d.memoryUsage; label = `内存使用率`; break;
        case 'disk': value = d.diskUsage; label = `磁盘使用率`; break;
        case 'swap': value = d.swapUsage; label = `Swap 使用率`; break;
        case 'load': {
          const threshold = rule.threshold > 0 ? rule.threshold : d.cpuCores * 2;
          value = d.load1;
          label = `系统负载`;
          if (value > threshold && (now - (alertCooldownRef.current.get(rule.metric) || 0)) > cooldown) {
            alertCooldownRef.current.set(rule.metric, now);
            message.warning(`${label} 过高: ${value.toFixed(1)} (阈值: ${threshold})`, 5);
          }
          continue;
        }
      }
      if (value > rule.threshold && (now - (alertCooldownRef.current.get(rule.metric) || 0)) > cooldown) {
        alertCooldownRef.current.set(rule.metric, now);
        message.warning(`${label} 超过阈值: ${value.toFixed(1)}% > ${rule.threshold}%`, 5);
      }
    }
  };

  // Reset cache when server changes
  useEffect(() => {
    staticInfoRef.current = null;
    prevSnapshotRef.current = null;
    setHistory([]);
    setData(null);
  }, [serverId]);

  useEffect(() => {
    fetchDynamicData();
    timerRef.current = setInterval(fetchDynamicData, refreshInterval * 1000);
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
    };
  }, [serverId, refreshInterval, fetchDynamicData]);

  const chartData = history.map((d) => ({
    time: new Date(d.timestamp).toLocaleTimeString('zh-CN'),
    CPU: d.cpuUsage,
    内存: d.memoryUsage,
    磁盘: d.diskUsage,
    Swap: d.swapUsage,
  }));

  const netChartData = history.map((d) => ({
    time: new Date(d.timestamp).toLocaleTimeString('zh-CN'),
    下载: Math.round(d.netRxRate / 1024),
    上传: Math.round(d.netTxRate / 1024),
  }));

  const diskIOData = history.map((d) => ({
    time: new Date(d.timestamp).toLocaleTimeString('zh-CN'),
    读取: Math.round(d.diskReadRate / 1024),
    写入: Math.round(d.diskWriteRate / 1024),
  }));

  const loadHealth = data ? data.load1 / (data.cpuCores || 1) : 0;
  const loadColor = loadHealth > 2 ? '#cf1322' : loadHealth > 1 ? '#faad14' : '#3f8600';
  const loadLabel = loadHealth > 2 ? '过载' : loadHealth > 1 ? '偏高' : '正常';

  const partitionColumns = [
    { title: '挂载点', dataIndex: 'mount', key: 'mount', render: (v: string) => <Tag color="blue">{v}</Tag> },
    { title: '文件系统', dataIndex: 'filesystem', key: 'filesystem', ellipsis: true },
    {
      title: '使用率', dataIndex: 'usage', key: 'usage', width: 200,
      render: (v: number) => (
        <Progress
          percent={v}
          size="small"
          strokeColor={v > 80 ? '#cf1322' : v > 50 ? '#faad14' : '#1677ff'}
          format={(p) => `${p}%`}
        />
      ),
    },
    {
      title: '已用/总量', key: 'size', width: 140,
      render: (_: any, r: DiskPartition) => (
        <Text type="secondary" style={{ fontSize: 12 }}>
          {r.used}GB / {r.total}GB
        </Text>
      ),
    },
  ];

  const alertMetricLabels: Record<string, string> = {
    cpu: 'CPU', memory: '内存', disk: '磁盘', swap: 'Swap', load: '负载',
  };

  return (
    <div style={{ height: '100%', overflow: 'auto', padding: 16 }}>
      {/* Header */}
      <div style={{ marginBottom: 16, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <Text strong style={{ fontSize: 16 }}>
          <DashboardOutlined /> 服务器性能监控
        </Text>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <Select
            value={refreshInterval}
            onChange={(v) => setRefreshInterval(v)}
            style={{ width: 120 }}
            options={[
              { value: 3, label: '3秒刷新' },
              { value: 5, label: '5秒刷新' },
              { value: 10, label: '10秒刷新' },
              { value: 30, label: '30秒刷新' },
            ]}
          />
          <AntTooltip title="告警设置">
            <SettingOutlined
              style={{ fontSize: 16, cursor: 'pointer' }}
              onClick={() => setShowAlertSettings(!showAlertSettings)}
            />
          </AntTooltip>
        </div>
      </div>

      {/* Alert Settings */}
      {showAlertSettings && (
        <Card size="small" style={{ marginBottom: 16 }} title={<><AlertOutlined /> 告警阈值设置</>}>
          <Row gutter={[16, 8]}>
            {alertRules.map((rule, idx) => (
              <Col span={24} key={rule.metric}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                  <Switch
                    size="small"
                    checked={rule.enabled}
                    onChange={(v) => {
                      const next = [...alertRules];
                      next[idx] = { ...rule, enabled: v };
                      setAlertRules(next);
                    }}
                  />
                  <Text style={{ width: 50 }}>{alertMetricLabels[rule.metric]}</Text>
                  {rule.metric !== 'load' ? (
                    <>
                      <Text type="secondary">超过</Text>
                      <InputNumber
                        size="small" min={10} max={100} value={rule.threshold}
                        onChange={(v) => {
                          const next = [...alertRules];
                          next[idx] = { ...rule, threshold: v || 90 };
                          setAlertRules(next);
                        }}
                        style={{ width: 60 }}
                      />
                      <Text type="secondary">%</Text>
                    </>
                  ) : (
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      超过 {rule.threshold > 0 ? rule.threshold : `CPU核心×2`} 时告警
                    </Text>
                  )}
                </div>
              </Col>
            ))}
          </Row>
        </Card>
      )}

      <Spin spinning={loading && !data}>
        {data && (
          <>
            {/* Row 1: Gauges for CPU, Memory, Swap, Network/IO */}
            <Row gutter={[16, 16]}>
              <Col span={6}>
                <Card style={{ height: '100%' }}>
                  <GaugeChart value={data.cpuUsage} label="CPU 使用率" />
                </Card>
              </Col>
              <Col span={6}>
                <Card style={{ height: '100%' }}>
                  <GaugeChart value={data.memoryUsage} label="内存使用率" />
                  <Text type="secondary" style={{ fontSize: 12, display: 'block', textAlign: 'center' }}>
                    {data.memoryUsed}MB / {data.memoryTotal}MB
                  </Text>
                </Card>
              </Col>
              <Col span={6}>
                <Card style={{ height: '100%' }}>
                  {data.swapTotal > 0 ? (
                    <>
                      <GaugeChart value={data.swapUsage} label="Swap 使用率" />
                      <Text type="secondary" style={{ fontSize: 12, display: 'block', textAlign: 'center' }}>
                        {data.swapUsed}MB / {data.swapTotal}MB
                      </Text>
                    </>
                  ) : (
                    <div style={{ textAlign: 'center', padding: '20px 0' }}>
                      <div style={{ fontSize: 36, color: '#d9d9d9', marginBottom: 8 }}>—</div>
                      <Text type="secondary">Swap 未配置</Text>
                    </div>
                  )}
                </Card>
              </Col>
              <Col span={6}>
                <Card style={{ height: '100%' }}>
                  <Row gutter={8}>
                    <Col span={12} style={{ textAlign: 'center' }}>
                      <Statistic
                        title={<><WifiOutlined /> 网络</>}
                        value={data.netRxRate}
                        formatter={(v) => <Text style={{ fontSize: 14 }}>{formatBytesPerSec(Number(v))}</Text>}
                        prefix={<Text type="success" style={{ fontSize: 12 }}>↓</Text>}
                      />
                      <Statistic
                        value={data.netTxRate}
                        formatter={(v) => <Text style={{ fontSize: 14 }}>{formatBytesPerSec(Number(v))}</Text>}
                        prefix={<Text type="danger" style={{ fontSize: 12 }}>↑</Text>}
                      />
                    </Col>
                    <Col span={12} style={{ textAlign: 'center' }}>
                      <Statistic
                        title={<><ThunderboltOutlined /> 磁盘IO</>}
                        value={data.diskReadRate}
                        formatter={(v) => <Text style={{ fontSize: 14 }}>{formatBytesPerSec(Number(v))}</Text>}
                        prefix={<Text type="success" style={{ fontSize: 12 }}>R</Text>}
                      />
                      <Statistic
                        value={data.diskWriteRate}
                        formatter={(v) => <Text style={{ fontSize: 14 }}>{formatBytesPerSec(Number(v))}</Text>}
                        prefix={<Text type="danger" style={{ fontSize: 12 }}>W</Text>}
                      />
                    </Col>
                  </Row>
                </Card>
              </Col>
            </Row>

            {/* Row 2: System info + Load + Process */}
            <Row gutter={[16, 16]} style={{ marginTop: 16 }}>
              <Col span={6}>
                <Card style={{ height: '100%' }}>
                  <Statistic
                    title={<><CloudServerOutlined /> 系统负载</>}
                    value={data.load1}
                    precision={2}
                    valueStyle={{ color: loadColor }}
                    suffix={
                      <Tag color={loadHealth > 2 ? 'red' : loadHealth > 1 ? 'orange' : 'green'}>
                        {loadLabel} ({data.cpuCores}核)
                      </Tag>
                    }
                  />
                  <Text type="secondary" style={{ fontSize: 12 }}>{data.loadAvg}</Text>
                </Card>
              </Col>
              <Col span={6}>
                <Card style={{ height: '100%' }}>
                  <Statistic
                    title={<><DesktopOutlined /> 进程数</>}
                    value={data.processCount}
                    valueStyle={{ color: data.processCount > 500 ? '#faad14' : '#3f8600' }}
                  />
                </Card>
              </Col>
              <Col span={12}>
                <Card style={{ height: '100%' }}>
                  <Descriptions size="small" column={1}>
                    <Descriptions.Item label="操作系统">
                      <Text style={{ fontSize: 12 }} ellipsis={{ tooltip: data.osInfo }}>{data.osInfo}</Text>
                    </Descriptions.Item>
                    <Descriptions.Item label="运行时间">{data.uptime}</Descriptions.Item>
                    <Descriptions.Item label="CPU 核心">{data.cpuCores} 核</Descriptions.Item>
                  </Descriptions>
                </Card>
              </Col>
            </Row>

            {/* Row 3: CPU + Memory trend chart */}
            <Card title="CPU / 内存 / Swap 趋势" style={{ marginTop: 16 }}>
              <ResponsiveContainer width="100%" height={220}>
                <AreaChart data={chartData}>
                  <CartesianGrid strokeDasharray="3 3" />
                  <XAxis dataKey="time" tick={{ fontSize: 10 }} />
                  <YAxis domain={[0, 100]} unit="%" tick={{ fontSize: 10 }} />
                  <ReTooltip />
                  <Legend />
                  <Area type="monotone" dataKey="CPU" stroke="#1677ff" fill="#1677ff" fillOpacity={0.1} strokeWidth={2} isAnimationActive={false} />
                  <Area type="monotone" dataKey="内存" stroke="#52c41a" fill="#52c41a" fillOpacity={0.1} strokeWidth={2} isAnimationActive={false} />
                  <Area type="monotone" dataKey="Swap" stroke="#faad14" fill="#faad14" fillOpacity={0.1} strokeWidth={2} isAnimationActive={false} />
                </AreaChart>
              </ResponsiveContainer>
            </Card>

            {/* Row 4: Network + Disk IO charts */}
            <Row gutter={16} style={{ marginTop: 16 }}>
              <Col span={12}>
                <Card title={<><WifiOutlined /> 网络流量 (KB/s)</>} style={{ height: '100%' }}>
                  <ResponsiveContainer width="100%" height={180}>
                    <LineChart data={netChartData}>
                      <CartesianGrid strokeDasharray="3 3" />
                      <XAxis dataKey="time" tick={{ fontSize: 10 }} />
                      <YAxis tick={{ fontSize: 10 }} />
                      <ReTooltip formatter={(v: number) => `${v} KB/s`} />
                      <Legend />
                      <Line type="monotone" dataKey="下载" stroke="#52c41a" strokeWidth={2} dot={false} isAnimationActive={false} />
                      <Line type="monotone" dataKey="上传" stroke="#1677ff" strokeWidth={2} dot={false} isAnimationActive={false} />
                    </LineChart>
                  </ResponsiveContainer>
                </Card>
              </Col>
              <Col span={12}>
                <Card title={<><HddOutlined /> 磁盘 I/O (KB/s)</>} style={{ height: '100%' }}>
                  <ResponsiveContainer width="100%" height={180}>
                    <LineChart data={diskIOData}>
                      <CartesianGrid strokeDasharray="3 3" />
                      <XAxis dataKey="time" tick={{ fontSize: 10 }} />
                      <YAxis tick={{ fontSize: 10 }} />
                      <ReTooltip formatter={(v: number) => `${v} KB/s`} />
                      <Legend />
                      <Line type="monotone" dataKey="读取" stroke="#722ed1" strokeWidth={2} dot={false} isAnimationActive={false} />
                      <Line type="monotone" dataKey="写入" stroke="#eb2f96" strokeWidth={2} dot={false} isAnimationActive={false} />
                    </LineChart>
                  </ResponsiveContainer>
                </Card>
              </Col>
            </Row>

            {/* Row 5: Disk partitions table */}
            {data.partitions.length > 0 && (
              <Card title={<><HddOutlined /> 磁盘分区详情</>} style={{ marginTop: 16 }}>
                <Table
                  dataSource={data.partitions}
                  columns={partitionColumns}
                  rowKey="mount"
                  size="small"
                  pagination={false}
                />
              </Card>
            )}
          </>
        )}
      </Spin>
    </div>
  );
};

export default Performance;
