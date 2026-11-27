import { memo, useEffect, useId, useRef, useState, type ChangeEvent } from 'react';
import { Filter, Menu, RotateCw, Search } from 'lucide-react';
import { Input } from '@/components/ui';
import { cn } from '@/utils/cn';
import type { DashboardFilterState } from '@/types/dashboard';

export interface DashboardTopBarProps {
  searchQuery: string;
  filters: DashboardFilterState;
  isRefreshing: boolean;
  onSearchChange: (value: string) => void;
  onFiltersChange: (next: DashboardFilterState) => void;
  onRefresh: () => void;
  onOpenMobileMenu: () => void;
  showMailboxControls?: boolean;
}

export const DashboardTopBar = memo(function DashboardTopBar({
  searchQuery,
  filters,
  isRefreshing,
  onSearchChange,
  onFiltersChange,
  onRefresh,
  onOpenMobileMenu,
  showMailboxControls = true,
}: DashboardTopBarProps) {
  const [filterMenuOpen, setFilterMenuOpen] = useState(false);
  const filterWrapperRef = useRef<HTMLDivElement>(null);
  const filterMenuId = useId();

  useEffect(() => {
    if (!filterMenuOpen) return;

    const handlePointerDown = (event: MouseEvent) => {
      if (
        filterWrapperRef.current &&
        !filterWrapperRef.current.contains(event.target as Node)
      ) {
        setFilterMenuOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setFilterMenuOpen(false);
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [filterMenuOpen]);

  const handleInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    onSearchChange(event.target.value);
  };

  const hasActiveFilter = filters.starredOnly;

  return (
    <header className="flex h-[var(--zm-header-height)] shrink-0 items-center gap-3 px-4 pt-2 sm:px-7">
      <button
        type="button"
        onClick={onOpenMobileMenu}
        aria-label="Open navigation menu"
        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-[var(--zm-text-secondary)] hover:bg-[var(--zm-bg-surface-subtle)] md:hidden"
      >
        <Menu size={18} strokeWidth={1.75} />
      </button>

      {showMailboxControls ? (
        <>
          <div className="w-full max-w-[calc(100%-3.5rem)] md:max-w-[calc(100%-7.5rem)]">
            <Input
              variant="search"
              type="search"
              value={searchQuery}
              onChange={handleInputChange}
              placeholder="Search"
              aria-label="Search emails"
              leftAdornment={
                <Search size={16} strokeWidth={1.75} aria-hidden="true" />
              }
              className="text-[13.5px]"
            />
          </div>

          {/* Right-adjacent filter and refresh controls */}
          <div className="flex items-center gap-1.5">
            <div ref={filterWrapperRef} className="relative">
              <button
                type="button"
                onClick={() => setFilterMenuOpen((prev) => !prev)}
                aria-label="Filter emails"
                aria-expanded={filterMenuOpen}
                aria-controls={filterMenuId}
                className={cn(
                  'flex h-9 w-9 items-center justify-center rounded-full transition-colors',
                  hasActiveFilter || filterMenuOpen
                    ? 'bg-[var(--zm-bg-brand-soft)] text-[var(--zm-color-primary)]'
                    : 'text-[var(--zm-text-muted)] hover:bg-[var(--zm-bg-surface-subtle)] hover:text-[var(--zm-text-secondary)]'
                )}
              >
                <Filter size={16} strokeWidth={1.65} aria-hidden="true" />
              </button>

              {filterMenuOpen ? (
                <div
                  id={filterMenuId}
                  className="absolute right-0 top-[calc(100%+6px)] z-[var(--zm-z-popover)] w-52 rounded-[var(--zm-radius-md)] border border-[var(--zm-border-input)] bg-[var(--zm-bg-page)] p-3 shadow-[var(--zm-shadow-popover)]"
                >
                  <p className="mb-2 text-[12px] font-semibold text-[var(--zm-text-primary)]">
                    Filter
                  </p>

                  <label className="flex cursor-pointer items-center gap-2 text-[13px] text-[var(--zm-text-secondary)]">
                    <input
                      type="checkbox"
                      checked={filters.starredOnly}
                      onChange={(event) =>
                        onFiltersChange({ starredOnly: event.target.checked })
                      }
                      className="h-3.5 w-3.5 accent-[var(--zm-color-primary)]"
                    />
                    <span>Starred only</span>
                  </label>

                  {hasActiveFilter ? (
                    <button
                      type="button"
                      onClick={() => onFiltersChange({ starredOnly: false })}
                      className="mt-2.5 text-[12px] font-medium text-[var(--zm-color-primary)] hover:text-[var(--zm-color-primary-hover)]"
                    >
                      Clear filter
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>

            <button
              type="button"
              onClick={onRefresh}
              aria-label="Refresh email list"
              className="flex h-9 w-9 items-center justify-center rounded-full text-[var(--zm-text-muted)] transition-colors hover:bg-[var(--zm-bg-surface-subtle)] hover:text-[var(--zm-text-secondary)]"
            >
              <RotateCw
                size={16}
                strokeWidth={1.65}
                aria-hidden="true"
                className={cn(isRefreshing && 'animate-spin')}
              />
            </button>
          </div>
        </>
      ) : null}
    </header>
  );
});
