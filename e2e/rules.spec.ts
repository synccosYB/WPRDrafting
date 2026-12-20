import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { openDatabase } from '../apps/api/src/db.ts';
import { digest,hashPassword } from '../apps/api/src/password.ts';
import { sessions, users } from '../apps/api/src/schema.ts';

test('browse, filter and inspect versioned WPR rules',async({page})=>{
  const url=process.env.DATABASE_URL;
  if(!url)throw Error('Missing isolated database');
  const {db,pool}=openDatabase(url);
  const admin=randomUUID(),token=randomUUID()+randomUUID();
  try{
    const passwordHash=await hashPassword(randomUUID());
    await db.insert(users).values({id:admin,name:'Rules Admin',email:admin+'@example.invalid',role:'admin',passwordHash});
    await db.insert(sessions).values({userId:admin,tokenHash:digest(token),expiresAt:new Date(Date.now()+900000)});
  }finally{await pool.end()}
  await page.goto('/sign-in');
  await page.context().addCookies([{name:'wpr_session',value:token,url:new URL(page.url()).origin,httpOnly:true,sameSite:'Lax'}]);
  await page.goto('/settings/rules');
  await expect(page.getByRole('button',{name:'New rule',exact:true})).toBeEnabled();
  await page.getByRole('button',{name:'New rule',exact:true}).click();
  await expect(page.getByLabel('Rule name')).toBeVisible();
  await expect(page.getByRole('button',{name:'Save draft version'})).toBeDisabled();
  await page.keyboard.press('Escape');
  await page.getByRole('button',{name:'Validation cases'}).click();
  await page.getByRole('button',{name:'New case'}).click();
  await expect(page.getByLabel('Case name')).toBeVisible();
  await page.keyboard.press('Escape');
  const rules=Array.from({length:23},(_,i)=>({id:'r'+i,title:'Rule '+i,discipline:i%2?'Electrical':'Plumbing',
    versions:[2,1].map(v=>({id:i+'-'+v,version:v,active:v===1,instruction:'Check fixture '+i+' revision '+v,createdAt:new Date().toISOString(),source:{label:'Source '+i,projectId:'p',planSetId:'s',page:i+1}}))}));
  await page.route('**/api/rules',route=>route.fulfill({json:{rules,available:false}}));
  await page.reload();
  const rows=page.locator('#records button.rule-row');
  await expect(rows).toHaveCount(20);
  await page.getByLabel('Next page').click();
  await expect(rows).toHaveCount(3);
  await page.getByLabel('Previous page').click();
  await page.getByLabel('Discipline',{exact:true}).selectOption('Plumbing');
  await expect(rows).toHaveCount(12);
  await page.getByRole('searchbox').fill('fixture 20');
  await expect(rows).toHaveCount(1);
  await expect(page.getByRole('region',{name:'Latest rule details'})).toContainText('Check fixture 20 revision 2');
  await rows.first().click();
  const dialog=page.getByRole('dialog');
  await expect(dialog).toContainText('2 mm');
  await dialog.getByLabel('Version',{exact:true}).selectOption({index:1});
  await expect(dialog).toContainText('Check fixture 20 revision 1');
  await dialog.getByRole('button',{name:'New version'}).click();
  await expect(dialog.getByLabel('Drafting instruction')).toHaveValue('Check fixture 20 revision 1');
  await page.keyboard.press('Escape');
  await page.getByLabel('Status',{exact:true}).selectOption('Active');
  await page.getByText('Clear filters').click();
  await expect(rows).toHaveCount(20);
  expect(await page.evaluate(()=>Math.max(document.documentElement.scrollWidth-innerWidth,document.documentElement.scrollHeight-innerHeight,...Array.from(document.querySelectorAll('#scroll,.rule-row,.settings-tabs,#filters'),n=>n.scrollWidth-n.clientWidth)))).toBe(0);
});
