import { createHmac, timingSafeEqual } from 'node:crypto';

export function verified(body: Buffer, key: string, id: string, time: string, signatures: string, now = Date.now()) {
  if (!id || !/^\d+$/.test(time) || Math.abs(now / 1000 - Number(time)) > 300) return false;
  const secret = Buffer.from(key.replace(/^whsec_/, ''), 'base64');
  if (secret.length < 16) return false;
  const expected = createHmac('sha256', secret).update(id + '.' + time + '.').update(body).digest();
  return signatures.split(' ').some(value => {
    if (!value.startsWith('v1,')) return false;
    const supplied = Buffer.from(value.slice(3), 'base64');
    return supplied.length === expected.length && timingSafeEqual(supplied, expected);
  });
}
