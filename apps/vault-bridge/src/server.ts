import { createHash, timingSafeEqual } from 'node:crypto';
import cors from '@fastify/cors';
import Fastify from 'fastify';
import { allowedFolders, createVault, VaultLimitError } from './vault.ts';

export interface ServerConfig {
  vaultPath: string;
  folders: string[][];
  token: string;
  tokenExpiresAt: number;
  origins: string[];
}

export function readServerConfig(env: NodeJS.ProcessEnv): ServerConfig {
  const token = env.VAULT_API_TOKEN ?? '';
  const expiry = env.VAULT_API_TOKEN_EXPIRES_AT ?? '';
  const tokenExpiresAt = Date.parse(expiry);
  if (!env.VAULT_PATH) throw new Error('Укажите VAULT_PATH.');
  if (!/^[\w.-]{32,256}$/u.test(token)) throw new Error('Укажите VAULT_API_TOKEN (32–256 символов A–Z, a–z, 0–9, _, -, .).');
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/u.test(expiry) || !(tokenExpiresAt > Date.now())) {
    throw new Error('Укажите будущий срок VAULT_API_TOKEN_EXPIRES_AT в UTC ISO 8601.');
  }
  const origins = (env.BRIDGE_ALLOWED_ORIGINS ?? '').split(',').map((origin) => origin.trim()).filter(Boolean);
  for (const origin of origins) {
    const url = URL.parse(origin);
    if (!url || !['https:', 'http:'].includes(url.protocol) || url.origin !== origin) {
      throw new Error('BRIDGE_ALLOWED_ORIGINS должен содержать точные HTTP(S) origins.');
    }
  }
  return { vaultPath: env.VAULT_PATH, folders: allowedFolders(env.VAULT_ALLOWED_FOLDERS ?? ''), token, tokenExpiresAt, origins };
}

const digest = (secret: string) => createHash('sha256').update(secret).digest();

export async function createServer(config: ServerConfig) {
  const vault = await createVault(config.vaultPath, config.folders);
  const token = digest(config.token);
  const server = Fastify({ bodyLimit: 1024, routerOptions: { onBadUrl: (_path, _request, reply) => {
    reply.writeHead(400, { 'content-type': 'application/json' });
    reply.end(JSON.stringify({ code: 'BAD_REQUEST', message: 'Некорректный запрос.' }));
  } } });
  await server.register(cors, { origin: config.origins, methods: ['GET'], allowedHeaders: ['Authorization'] });
  server.addHook('onRequest', async (_request, reply) => { reply.header('Cache-Control', 'no-store'); });
  server.setNotFoundHandler((_request, reply) => {
    reply.code(404).send({ code: 'NOT_FOUND', message: 'Ресурс не найден.' });
  });
  server.setErrorHandler((error, _request, reply) => {
    if (error instanceof VaultLimitError) {
      return reply.code(503).send({ code: 'VAULT_LIMIT', message: 'Слишком много файлов в доступных папках.' });
    }
    if (error && typeof error === 'object' && 'statusCode' in error &&
      typeof error.statusCode === 'number' && error.statusCode >= 400 && error.statusCode < 500) {
      return reply.code(error.statusCode).send({ code: 'BAD_REQUEST', message: 'Некорректный запрос.' });
    }
    return reply.code(503).send({ code: 'VAULT_UNAVAILABLE', message: 'Не удалось прочитать Vault.' });
  });
  server.get('/health', async () => ({ status: 'ok' }));
  await server.register(async (api) => {
    api.addHook('onRequest', async (request, reply) => {
      const bearer = /^Bearer ([\w.-]{32,256})$/iu.exec(request.headers.authorization ?? '');
      if (!bearer || !timingSafeEqual(token, digest(bearer[1])) || Date.now() >= config.tokenExpiresAt) {
        return reply.header('WWW-Authenticate', 'Bearer').code(401)
          .send({ code: 'UNAUTHORIZED', message: 'Токен недействителен или просрочен.' });
      }
    });
    api.get('/pages', async () => ({ pages: await vault.list() }));
    api.get<{ Params: { id: string } }>('/pages/:id', async (request, reply) => {
      const { id } = request.params;
      const page = /^[\w-]{43}$/u.test(id) ? await vault.read(id) : null;
      return page ?? reply.code(404).send({ code: 'PAGE_NOT_FOUND', message: 'Страница недоступна.' });
    });
  });
  return server;
}
