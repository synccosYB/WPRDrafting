import { randomBytes, scrypt, timingSafeEqual, createHmac, createHash } from 'node:crypto';
import { promisify } from 'node:util';

const derive = promisify(scrypt);
const dummySalt = '00000000000000000000000000000000';

export async function hashPassword(password: string) {
  const salt = randomBytes(16).toString('hex');
  const key = (await derive(password, salt, 64)) as Buffer;
  return `${salt}:${key.toString('hex')}`;
}

export async function verifyPassword(password: string, stored: string | undefined) {
  const [salt = dummySalt, expected = ''] = stored?.split(':') ?? [];
  const actual = (await derive(password, salt, 64)) as Buffer;
  const key = Buffer.from(expected, 'hex');
  return key.length === actual.length && timingSafeEqual(key, actual);
}

export function digest(value: string | Buffer) {
  return createHash('sha256').update(value).digest('hex');
}

export function signValue(secret: string, purpose: string, ...fields: string[]) {
  return createHmac('sha256', secret).update(JSON.stringify([purpose, ...fields])).digest('base64url');
}

export function equalSecret(left: string, right: string) {
  return timingSafeEqual(Buffer.from(digest(left), 'hex'), Buffer.from(digest(right), 'hex'));
}
