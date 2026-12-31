// Passwords of forms: kept only as a hash, like those of pages.
import { checkPassword, hashPassword } from '../crypto.ts';
export const hashOk = (p: string, h: string) => p.length > 200 ? Promise.resolve(false) : checkPassword(p, h);
export const makeHash = (p: string) => hashPassword(p);
