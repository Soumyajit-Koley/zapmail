import { useOutletContext } from 'react-router-dom';
import type { DashboardOutletContext } from '@/types/dashboard';

export function useDashboardOutlet(): DashboardOutletContext {
  return useOutletContext<DashboardOutletContext>();
}
