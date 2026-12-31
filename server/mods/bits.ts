import { register } from '../registry.ts';
import { loginClean, loginRoutes } from '../bits/login.ts';
import { paperRoutes, pdfs } from '../bits/papers.ts';

register({ pdfs, parts: { Conversations: ['wa_old', 'wa_book'] }, skip: ['portal_google'], hourly: { portal_google: loginClean } }, async app => { for (const f of [paperRoutes, loginRoutes]) await f(app) });
