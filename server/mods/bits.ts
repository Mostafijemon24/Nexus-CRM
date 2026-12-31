import { register } from '../registry.ts';
import { paperRoutes, pdfs } from '../bits/papers.ts';

register({ pdfs }, async app => { for (const f of [paperRoutes]) await f(app) });
