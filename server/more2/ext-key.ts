// Which requests come with the key of the browser extension, and what such a key opens. Everything else stays closed for it.
import type { FastifyRequest } from 'fastify';

const IN = '/api/accounts/:acc', OPEN = new Set(['GET /api/ext/start', 'POST /api/ext/out', `GET ${IN}/ext/find`, `GET ${IN}/ext/news`, `GET ${IN}/contacts/:id`, `POST ${IN}/contacts`, `POST ${IN}/contacts/:id/notes`, `POST ${IN}/tasks`, `POST ${IN}/tasks/:id/done`]);
export const bearer = (r: FastifyRequest) => /^Bearer (nxe_[\w-]{43})$/.exec(String(r.headers.authorization || ''))?.[1] || '';
export const opens = (r: FastifyRequest) => OPEN.has(`${r.method} ${r.routeOptions?.url || ''}`);
/** A request with this key, or one that wants a key for a code. Neither looks at cookies, so another website cannot send it in somebody's name. */
export const byKey = (r: FastifyRequest) => !!bearer(r) || r.method === 'POST' && r.url === '/api/ext/connect';
