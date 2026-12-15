export type SendLink = (message: {
  to: string;
  kind: 'invite' | 'reset';
  token: string;
  requestId: string;
  signal?: AbortSignal;
}) => Promise<void>;

export function resendMailer(options: { apiKey: string; from: string; origin: string }): SendLink {
  return async ({ to, kind, token, requestId, signal }) => {
    const link = new URL('/reset', options.origin);
    link.hash = new URLSearchParams({ token }).toString();
    const subject = kind === 'invite' ? 'Join WPR Drafting' : 'Reset your WPR Drafting password';
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${options.apiKey}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': `wpr-drafting-${kind}-${requestId}`,
      },
      body: JSON.stringify({ from: options.from, to: [to], subject, text: `${subject}\n\n${link.href}\n\nThis link can be used once.` }),
      signal: signal ?? AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new Error(`Mail delivery failed with status ${response.status}`);
  };
}
