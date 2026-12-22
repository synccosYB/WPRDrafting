import { sql } from 'drizzle-orm';
import type { Database } from './db.ts';
export type SendLink = (message: {
  userId: string;
  to: string;
  kind: 'invite' | 'reset';
  token: string;
  requestId: string;
  signal?: AbortSignal;
}) => Promise<void>;

export function resendMailer(options: { db: Database; apiKey: string; from: string; origin: string }): SendLink {
  return async ({ userId, to, kind, token, requestId, signal }) => {
    const link = new URL('/reset', options.origin);
    link.hash = new URLSearchParams({ token, kind }).toString();
    const subject = kind === 'invite' ? 'Join WPR Drafting' : 'Reset your WPR Drafting password';
    const { db } = options;
    const attempt = await db.execute(sql`insert into mail_attempts(kind,request_id,user_id)
      values (${kind},${requestId},${userId}) on conflict(kind,request_id) do update set kind=excluded.kind
      where mail_attempts.user_id=excluded.user_id returning provider_id`);
    if (!attempt.rows.length) throw new Error('Mail request conflict');
    if (attempt.rows[0]?.provider_id) return;
    let state = 'Unconfirmed';
    try {
      const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${options.apiKey}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': `wpr-drafting-${kind}-${requestId}`,
      },
      body: JSON.stringify({ from: options.from, to: [to], subject, text: `${subject}\n\n${link.href}\n\nUse the latest email. This one-time link expires in ${kind==='invite'?'24 hours':'30 minutes'}.\n\n${kind==='invite'?'Set your password, then sign in with this email address.':'If you did not request a password reset, you can ignore this email.'}` }),
      signal: signal ?? AbortSignal.timeout(8000),
    });
      if (!response.ok) {
        state = 'Failed';
        throw new Error('Mail delivery failed with status ' + response.status);
      }
      const receipt = await response.json() as {id?: string};
      if (!receipt.id) throw new Error('Missing mail receipt');
      await db.execute(sql`update mail_attempts set provider_id=${receipt.id},state='Submitted'
        where kind=${kind} and request_id=${requestId} and provider_id is null`);
    } catch (error) {
      await db.execute(sql`update mail_attempts set state=${state}
        where kind=${kind} and request_id=${requestId} and provider_id is null`);
      throw error;
    }
  };
}
