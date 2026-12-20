export function SettingsTabs({ active,superAdmin=false }: { active: 'users' | 'rules' | 'usage' | 'agents' | 'private-usage';superAdmin?:boolean }) {
  return <nav aria-label="Settings tabs" className="actions settings-tabs">
    <a href="/settings" aria-current={active === 'users' ? 'page' : undefined}>Users</a>
    <a href="/settings/rules" aria-current={active === 'rules' ? 'page' : undefined}>WPR Rules</a>
    {active!=='users'&&<a href="/settings/ai-usage"  aria-current={active === 'usage' ? 'page' : undefined}>AI Usage</a>}
    {superAdmin&&<><a href="/settings/synccos-agents" aria-current={active==='agents'?'page':undefined}>SyncCOS Agents</a>
      {active!=='rules'&&active!=='users'&&<a href="/settings/synccos-agents/usage"  aria-current={active==='private-usage'?'page':undefined}>Internal AI Costs</a>}</>}
  </nav>;
}

