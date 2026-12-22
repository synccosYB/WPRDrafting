import { readFileSync } from 'node:fs';
import { sql } from 'drizzle-orm';
import type { Database } from './db.ts';
export type SendLink = (message: {
  userId: string;
  to: string;
  kind: 'invite' | 'reset';
  token: string;
  requestId: string;
  emailChanged?: boolean;
  signal?: AbortSignal;
}) => Promise<void>;

// Use the same transparent PNG embedded in the application's white wordmark.
function loadWordmark() {
  for (const root of ['dist/web','apps/web/public']) {
    try {
      const svg = readFileSync(root + '/brand/wpr-clear.svg', 'utf8');
      const png = svg.match(/data:image\/png;base64,([A-Za-z0-9+/=]+)/)?.[1];
      if (png) return png;
    } catch { continue; }
  }
  return undefined;
}
const wordmark = loadWordmark();

const accountEmail = (mode:'change'|'invite'|'reset',url:string)=>{const reset=mode==='reset',change=mode==='change';
const heading=reset?'Reset your password':change?'Confirm your new email':'Welcome to WPR Drafting';
const detail=reset?'We received a request to reset your WPR Drafting password. Choose a new password to sign back in.':change?'Your administrator updated your sign-in email. Set a new password to activate this address. Your projects stay with your account.':'You’ve been invited to the WPR Drafting workspace. Set your password to open your account and access your assigned projects.';
const action=reset?'Reset password':change?'Activate new email':'Activate account';
return `<table role="presentation" width="100%" bgcolor="#edf3f6" style="font-family:Arial,sans-serif;border-collapse:collapse"><tr><td align="center" style="padding:30px 12px"><table role="presentation" cellspacing="0" cellpadding="0" width="100%" style="max-width:552px;background:#fff;border-radius:14px;overflow:hidden;border:1px solid #d7e3e9;color:#122f44"><tr><td style="padding:24px 7%;background:#103448;color:white;border-bottom:4px solid #22bbb4">${wordmark?'<img src="cid:wpr-drafting-logo" alt="WPR Drafting" width="180" style="display:block;width:180px;max-width:100%;height:auto;border:0">':'<b style="font-size:22px;color:#ffffff">WPR Drafting</b>'}</td></tr><tr><td style="padding:36px 7% 26px"><div style="font-size:11px;letter-spacing:1.7px;font-weight:bold;color:#00766f">${reset?'PASSWORD RECOVERY':change?'EMAIL CHANGE':'WORKSPACE INVITATION'}</div><h1 style="margin:12px 0 16px;font-size:28px;line-height:1.18;letter-spacing:-.7px">${heading}</h1><p style="font-size:16px;line-height:1.6;color:#405b6c;margin:0 0 24px">${detail}</p><a href="${url}" style="background:#006b67;color:white;text-decoration:none;display:inline-block;border-radius:7px;padding:15px 23px;font-size:16px;font-weight:bold">${action} &nbsp; →</a><p style="font-size:14px;color:#486579;line-height:1.5;margin:17px 0 26px">This link works once and expires in <b>${reset?'30 minutes':'24 hours'}</b>.<br>Use the most recent email.</p><div style="border-top:1px solid #dce6eb;padding-top:20px;font-size:14px;line-height:1.55;color:#486579">${reset?'Didn’t request a reset? Ignore this email. Your password will stay the same.':change?'Didn’t expect this change? Leave the link unopened and contact your WPR administrator.':'If you weren’t expecting this invitation, you can ignore it.'}</div></td></tr><tr><td style="background:#f5f9fa;padding:17px 7%;font-size:12px;color:#506979"><b>WPR Drafting</b> &nbsp; / &nbsp; Powered by GQCentral</td></tr></table></td></tr></table>`};

export function resendMailer(options: { db: Database; apiKey: string; from: string; origin: string }): SendLink {
  return async ({ userId, to, kind, token, requestId, signal, emailChanged }) => {
    const link = new URL('/reset', options.origin);
    link.hash = new URLSearchParams({ token, kind }).toString();
    const html = accountEmail(emailChanged ? 'change' : kind,link.href.replaceAll('&','&amp;').replaceAll('"','&quot;'));
    const subject = emailChanged ? 'Confirm your new WPR Drafting email' : kind === 'invite' ? 'Join WPR Drafting' : 'Reset your WPR Drafting password';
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
      body: JSON.stringify({ from: options.from, to: [to], subject, html,
        attachments: wordmark ? [{filename:'wpr-drafting.png',content:wordmark,content_id:'wpr-drafting-logo',content_type:'image/png'}] : undefined,
        text: `${subject}\n\n${link.href}\n\nUse the latest email. This one-time link expires in ${kind==='invite'?'24 hours':'30 minutes'}.\n\n${kind==='invite'?'Set your password, then sign in with this email address.':'If you did not request a password reset, you can ignore this email.'}` }),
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
