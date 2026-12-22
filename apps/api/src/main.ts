import { reconcileKey } from './key-costs.ts';
import { registerMailEvents } from './mail-events.ts';
import { crossCheckFixtures, fixtureModels } from './ai-cross-check.ts';
import { openAiCoordination } from './coordination-advisor.ts';
import { openAiFixtures } from './ai-provider.ts';
import { userPermissions } from './schema.ts';
import { openDatabase } from './db.ts';
import { builtWebRoot, createServer } from './server.ts';
import { resendMailer } from './mailer.ts';
import { replitPlanStorage } from './plan-storage.ts';

const database = process.env.DATABASE_URL ? openDatabase(process.env.DATABASE_URL) : undefined;
const secret = process.env.SESSION_SECRET;
const setupToken = process.env.SETUP_TOKEN;
const mailKey = process.env.RESEND_API_KEY;
const mailFrom = process.env.MAIL_FROM;
const appOrigin = process.env.APP_ORIGIN;
const sendLink = database && mailKey && mailFrom && appOrigin ? resendMailer({ db: database.db, apiKey: mailKey, from: mailFrom, origin: appOrigin }) : undefined;
const bucketId = process.env.PLAN_STORAGE_BUCKET_ID;
const release = process.env.RELEASE_COMMIT ?? 'unknown';
const dedicatedKey = process.env.SYNCCOS_WPR_OPENAI_API_KEY?.trim();
const planAiKey = dedicatedKey || process.env.AI_API_KEY || process.env.OPENAI_API_KEY;
const configuredModel = process.env.AI_MODEL?.trim() || (dedicatedKey ? 'gpt-6.1-terra' : '');
const selectedProvider = process.env.AI_PROVIDER ?? 'openai';
const [primaryModel, ...reviewModels] = fixtureModels(configuredModel, process.env.AI_REVIEW_MODELS);
const app = createServer({
  commit: release,
  ai: selectedProvider === 'openai' && planAiKey && primaryModel ? {
    provider: crossCheckFixtures(openAiFixtures(planAiKey, primaryModel), reviewModels.map((model) => openAiFixtures(planAiKey, model))),
    release,
  } : undefined,
  coordinationAdvisor: selectedProvider === 'openai' && planAiKey && primaryModel
    ? openAiCoordination(planAiKey, primaryModel) : undefined,
  logger: true,
  webRoot: builtWebRoot,
  planStorage: bucketId ? replitPlanStorage(bucketId) : undefined,
  accounts: database && secret && secret.length >= 32 ? {
    db: database.db, secret, setupToken, sendLink, secureCookies: process.env.NODE_ENV !== 'test',
  } : undefined,
  async checkDatabase() {
    if (!database) throw new Error('DATABASE_URL is missing');
    if (!secret || secret.length < 32) throw new Error('SESSION_SECRET is missing or too short');
    await database.db.select({ id: userPermissions.id }).from(userPermissions).limit(1);
  },
});
if (database && mailFrom && process.env.RESEND_WEBHOOK_SECRET) {
  registerMailEvents(app, database.db, process.env.RESEND_WEBHOOK_SECRET, mailFrom);
}
if (database && process.env.OPENAI_ADMIN_KEY) {
  const refresh = () => void reconcileKey(database.db).catch(() => app.log.warn('WPR usage reconciliation unavailable'));
  app.addHook('onReady', async () => { refresh(); });
  const timer=setInterval(refresh, 5*60_000);
  timer.unref();
  app.addHook('onClose', async () => { clearInterval(timer); });
}
app.addHook('onClose', async () => database?.pool.end());

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    void app.close().catch((error) => {
      app.log.error(error);
      process.exitCode = 1;
    });
  });
}

try {
  await app.listen({ host: process.env.HOST ?? '0.0.0.0', port: Number(process.env.PORT ?? 3000) });
} catch (error) {
  app.log.error(error);
  await app.close();
  process.exitCode = 1;
}
