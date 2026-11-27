export type DashboardTabKey = 'scheduled' | 'sent' | 'archive' | 'settings';

export interface DashboardNavItemConfig {
  key: DashboardTabKey;
  label: string;
  to: string;
  count?: number;
}

export interface DashboardCounts {
  scheduled?: number;
  sent?: number;
  archive?: number;
  settings?: number;
}

export interface DashboardFilterState {
  starredOnly: boolean;
}

export interface DashboardOutletContext {
  searchQuery: string;
  filters: DashboardFilterState;
  refreshTrigger: number;
  isPreviewMode: boolean;
  setCounts: (counts: DashboardCounts) => void;
}
