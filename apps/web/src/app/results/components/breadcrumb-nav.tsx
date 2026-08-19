interface BreadcrumbNavProps {
  filters: Record<string, string>;
}

interface Crumb {
  key: string;
  label: string;
}

export function BreadcrumbNav({ filters }: Readonly<BreadcrumbNavProps>) {
  const crumbs: Crumb[] = [];

  // Keys derived from the filter field names so breadcrumbs stay unique even
  // when two geographic levels share a name (AGENTS.md: no index keys).
  const crumbFields = [
    'region',
    'province',
    'municipality',
    'barangay',
    'votingCenter',
  ] as const;

  for (const field of crumbFields) {
    const value = filters[field];
    if (value) crumbs.push({ key: field, label: value });
  }

  if (crumbs.length === 0) crumbs.push({ key: 'national', label: 'National' });

  return (
    <nav className="mb-4 text-sm text-body">
      {crumbs.map((crumb, i) => (
        <span key={crumb.key}>
          {i > 0 && <span className="mx-2">›</span>}
          <span className={i === crumbs.length - 1 ? 'font-semibold text-title' : ''}>
            {crumb.label}
          </span>
        </span>
      ))}
    </nav>
  );
}
