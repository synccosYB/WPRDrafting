import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Database } from './db.ts';
import { verified } from './mail-signature.ts';

const states = new Map([
  ['email.sent','Sent'], ['email.delivered','Delivered'], ['email.delivery_delayed','Delayed'],
  ['email.bounced','Bounced'], ['email.failed','Failed'], ['email.complained','Complaint'],
  ['email.suppressed','Suppressed'],
]);
const event = z.object({
  type: z.string(), created_at: z.string().datetime({ offset: true }),
  data: z.object({ email_id: z.string().uuid(), from: z.string() }),
});

export function registerMailEvents(app: FastifyInstance, db: Database, key: string, sender: string) {
  app.register(async scope => {
    scope.removeContentTypeParser('application/json');
    scope.addContentTypeParser('application/json', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));
    scope.post<{Body: Buffer}>('/api/webhooks/resend', { bodyLimit: 131072 }, async (req, reply) => {
      const header = (name: string) => String(req.headers['svix-' + name] ?? '');
      const id = header('id');
      if (!Buffer.isBuffer(req.body) || !verified(req.body, key, id, header('timestamp'), header('signature'))) {
        return reply.code(401).send();
      }
      let raw: unknown;
      try { raw = JSON.parse(req.body.toString()); } catch { return reply.code(400).send(); }
      const parsed = event.safeParse(raw);
      if (!parsed.success) return reply.code(204).send();
      const { type, data, created_at } = parsed.data;
      const address = (s: string) => (s.match(/<([^>]+)>/)?.[1] ?? s).trim().toLowerCase();
      const state = states.get(type);
      if (state && address(data.from) === address(sender)) {
        await db.execute(sql`insert into mail_receipts(event_id,provider_id,state,occurred_at)
          values (${id},${data.email_id},${state},${created_at}) on conflict do nothing`);
      }
      return reply.code(204).send();
    });
  });
}
