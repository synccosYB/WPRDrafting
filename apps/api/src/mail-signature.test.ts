import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { verified } from './mail-signature.ts';

test('mail signatures bind raw bytes, event ID and timestamp and support key rotation', () => {
  const key = Buffer.alloc(32, 42);
  const body = Buffer.from('{"type": "email.delivered"}');
  const signature = 'v1,old v1,' + createHmac('sha256', key).update('evt.1000.').update(body).digest('base64');
  const check = (bytes = body, id = 'evt', now = 1000000) =>
    verified(bytes, 'whsec_' + key.toString('base64'), id, '1000', signature, now);
  assert.ok(check());
  assert.ok(!check(Buffer.from('{}')));
  assert.ok(!check(body, 'other'));
  assert.ok(!check(body, 'evt', 1301000));
  assert.ok(!check(body, 'evt', 699000));
});
