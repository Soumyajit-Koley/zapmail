import { Navigate, useLocation } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import type { ReactNode } from 'react';
import { useAuth } from '@/hooks/useAuth';

export interface ProtectedRouteProps {
  children: ReactNode;
}

export function ProtectedRoute({ children }: ProtectedRouteProps) {
  const { status, user } = useAuth();
  const location = useLocation();

  if (status === 'initializing') {
    return (
      <main className="flex min-h-screen items-center justify-center bg-[var(--zm-bg-page)] p-6">
        <div className="flex items-center gap-2.5 text-sm text-[var(--zm-text-secondary)]">
          <Loader2
            size={18}
            strokeWidth={1.75}
            className="animate-spin text-[var(--zm-color-primary)]"
            aria-hidden="true"
          />
          <span>Verifying session...</span>
        </div>
      </main>
    );
  }

  if (status !== 'authenticated' || !user) {
    return <Navigate to="/login" state={{ from: location.pathname }} replace />;
  }

  return <>{children}</>;
}
