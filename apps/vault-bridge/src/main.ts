import { createServer, readServerConfig } from './server.ts';

async function main() {
  let config;
  let port: number;
  const host = process.env.BRIDGE_HOST ?? '127.0.0.1';
  try {
    config = readServerConfig(process.env);
    port = Number(process.env.BRIDGE_PORT ?? '8787');
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Укажите корректный BRIDGE_PORT.');
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 1;
    return;
  }

  try {
    const server = await createServer(config);
    await server.listen({ host, port });
    console.log(`Vault Bridge прослушивает ${host}:${port}`);
    process.once('SIGINT', () => { void server.close(); });
    process.once('SIGTERM', () => { void server.close(); });
  } catch {
    console.error('Vault Bridge не запустился. Проверьте VAULT_PATH, права доступа и порт.');
    process.exitCode = 1;
  }
}

void main();
