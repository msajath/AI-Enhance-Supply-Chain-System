import { useState } from 'react';
import { ManagedRoute } from './Management';
import type { Context } from '../services/management';

const tabs = [
  { path: 'admin/settings', label: 'Company' },
  { path: 'admin/departments', label: 'Departments' },
];

export function AdminOrganizationPage(props: {
  context: Context;
  onChanged: () => void;
}) {
  const [path, setPath] = useState(tabs[0].path);
  return (
    <section aria-label="Company and department administration">
      <div className="manage-toolbar" style={{ padding: '0 0 16px', marginBottom: '24px' }}>
        {tabs.map((tab) => (
          <button
            key={tab.path}
            type="button"
            aria-pressed={path === tab.path}
            className={`button ${path === tab.path ? 'button-primary' : 'button-outline'}`}
            onClick={() => setPath(tab.path)}
          >
            {tab.label}
          </button>
        ))}
      </div>
      <ManagedRoute path={path} scope="" {...props} />
    </section>
  );
}
