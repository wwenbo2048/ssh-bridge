import Store from 'electron-store';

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
}

interface StoreSchema {
  servers: ServerConfig[];
}

const store = new Store<StoreSchema>({
  defaults: {
    servers: [],
  },
});

export function getServers(): ServerConfig[] {
  return store.get('servers', []);
}

export function saveServer(server: ServerConfig): void {
  const servers = getServers();
  const index = servers.findIndex((s) => s.id === server.id);
  if (index >= 0) {
    servers[index] = server;
  } else {
    servers.push(server);
  }
  store.set('servers', servers);
}

export function deleteServer(id: string): void {
  const servers = getServers().filter((s) => s.id !== id);
  store.set('servers', servers);
}

export function getServer(id: string): ServerConfig | undefined {
  return getServers().find((s) => s.id === id);
}
