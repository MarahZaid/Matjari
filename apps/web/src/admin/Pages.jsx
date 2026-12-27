import { lazy } from 'react';
import { apiMode } from '../services/api';
import ApiManagement from './ApiManagement';
import ApiAnalytics from './ApiAnalytics';
import { Overview, Users, AuditLogs } from './ApiAdmin';
import Monitoring from './Monitoring';
const DemoPages = lazy(() => import('./DemoPages'));
const pages = { dashboard: Overview, users: Users, 'audit-logs': AuditLogs, analytics: ApiAnalytics, monitoring: Monitoring };
export default function AdminPage({ page }) {
  if (!apiMode) return <DemoPages page={page} />;
  if (page === 'tenants' || page === 'stores') return <ApiManagement key={page} kind={page} />;
  const Page = pages[page];
  return <Page />;
}
