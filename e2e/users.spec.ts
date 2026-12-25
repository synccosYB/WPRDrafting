import { randomUUID } from 'node:crypto';
import { expect as baseExpect, test } from '@playwright/test';
import { openDatabase } from '../apps/api/src/db.ts';
import { digest,hashPassword } from '../apps/api/src/password.ts';
import { sessions, users } from '../apps/api/src/schema.ts';

// The plan set test runs beside this one and keeps the shared test server busy for a second at a time.
// Each save waits behind several of those pauses, so allow more than the default five seconds.
const expect=baseExpect.configure({timeout:20_000});

test('manage directory permissions and access using the existing admin endpoints',async({page})=>{
  test.setTimeout(60_000);
  const url=process.env.DATABASE_URL;
  if(!url)throw Error('Missing isolated database');
  const {db,pool}=openDatabase(url);
  const admin=randomUUID(),token=randomUUID()+randomUUID(),prefix='User '+admin.slice(0,6);
  try{
    const passwordHash=await hashPassword(randomUUID());
    await db.insert(users).values({id:admin,name:prefix+' Admin',email:admin+'@example.invalid',role:'admin',passwordHash});
    await db.insert(sessions).values({userId:admin,tokenHash:digest(token),expiresAt:new Date(Date.now()+900000)});
    for(let i=0;i<15;i++)await db.insert(users).values({id:randomUUID(),name:prefix+' Member '+i,email:admin+'-'+i+'@example.invalid',role:'drafter',passwordHash});
  }finally{await pool.end()}
  await page.goto('/sign-in');
  await page.context().addCookies([{name:'wpr_session',value:token,url:new URL(page.url()).origin,httpOnly:true,sameSite:'Lax'}]);
  await page.goto('/settings');
  const search=page.getByRole('searchbox');
  expect(await search.evaluate(el=>el.clientWidth)).toBeGreaterThanOrEqual(170);
  await search.fill(prefix);
  await expect(page.locator('#count')).toHaveText('16');
  await expect(page.getByRole('link',{name:'SyncCOS Agents'})).toHaveCount(0);
  await page.getByLabel('Next page').click();
  await page.getByLabel('Previous page').click();
  await expect.poll(()=>page.evaluate(()=>Math.max(document.documentElement.scrollHeight-innerHeight,document.documentElement.scrollWidth-innerWidth,...Array.from(document.querySelectorAll('#people,#directory,.user'),el=>el.scrollWidth-el.clientWidth)))).toBe(0);
  await search.fill(prefix+' Admin');
  await expect(page.getByLabel('Role for '+prefix+' Admin')).toBeDisabled();
  await page.getByRole('button',{name:'Invite a drafter'}).click();
  await expect(page.getByRole('button',{name:'Send invitation'})).toBeVisible();
  await page.keyboard.press('Escape');
  const name=prefix+' Member 14';
  await search.fill(name);
  const role=page.getByLabel('Role for '+name);
  await role.selectOption('admin');
  await expect(role).toHaveValue('admin');
  const review=page.getByLabel('Review and approve drawings for '+name);
  await review.click();
  await expect(review).toBeChecked();
  const actions=page.getByLabel('Actions for '+name);
  await actions.click();
  await page.getByText('Change history',{exact:true}).click();
  await expect(page.getByRole('dialog')).toContainText('Review permission');
  await page.keyboard.press('Escape');
  await actions.click();
  await page.getByText('Deactivate account').click();
  await expect(page.locator('#people .chip')).toHaveText('Inactive');
  await actions.click();
  await page.getByText('Reactivate account').click();
  await expect(page.locator('#people .chip')).toHaveText('Active');
  await page.reload();
  await search.fill(name);
  await expect(review).toBeChecked();
  await expect(role).toHaveValue('admin');
});
