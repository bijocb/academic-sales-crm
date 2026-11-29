'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';

const TABS = [
  { href: '/reports', label: 'Overview' },
  { href: '/reports/mql', label: 'MQL' },
  { href: '/reports/call-quality', label: 'Call quality' },
];

/** Switches between the report pages. */
export function ReportTabs() {
  const path = usePathname();
  return (
    <nav aria-label="Report pages" className="mb-4 flex gap-1 border-b border-slate-200">
      {TABS.map((t) => {
        const on = path === t.href;
        return (
          <Link
            key={t.href}
            href={t.href}
            aria-current={on ? 'page' : undefined}
            className={`-mb-px border-b-2 px-3 py-2 text-sm font-medium ${
              on
                ? 'border-brand-600 text-brand-700'
                : 'border-transparent text-slate-600 hover:text-slate-900'
            }`}
          >
            {t.label}
          </Link>
        );
      })}
    </nav>
  );
}
