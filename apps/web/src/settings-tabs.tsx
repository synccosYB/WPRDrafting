export function SettingsTabs({ active }: { active: 'users' | 'rules' | 'usage' }) {
  return <nav aria-label="Settings tabs" className="actions settings-tabs">
    <a href="/settings" aria-current={active === 'users' ? 'page' : undefined}>Users</a>
    <a href="/settings/rules" aria-current={active === 'rules' ? 'page' : undefined}>WPR Rules</a>
    <a href="/settings/ai-usage" aria-current={active === 'usage' ? 'page' : undefined}>AI Usage</a>
  </nav>;
}
