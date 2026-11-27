import { Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider, ProtectedRoute } from '@/features/auth';
import { EmailMailboxProvider } from '@/features/email-mailbox/EmailMailboxContext';
import { DashboardLayout } from '@/layouts/DashboardLayout';
import { ArchivedEmailsPage } from '@/pages/ArchivedEmailsPage';
import { ComposeEmailPage } from '@/pages/ComposeEmailPage';
import { EmailDetailPage } from '@/pages/EmailDetailPage';
import { LoginPage } from '@/pages/LoginPage';
import { ScheduledEmailsPage } from '@/pages/ScheduledEmailsPage';
import { SentEmailsPage } from '@/pages/SentEmailsPage';
import { SlackIntegrationsPage } from '@/pages/SlackIntegrationsPage';

export function App() {
  return (
    <AuthProvider>
      <EmailMailboxProvider>
        <Routes>
          <Route path="/login" element={<LoginPage />} />

          {/* Protected dashboard shell (requires genuine backend session) */}
          <Route
            path="/dashboard"
            element={
              <ProtectedRoute>
                <DashboardLayout basePath="/dashboard" />
              </ProtectedRoute>
            }
          >
            <Route index element={<Navigate to="scheduled" replace />} />
            <Route path="scheduled" element={<ScheduledEmailsPage />} />
            <Route path="sent" element={<SentEmailsPage />} />
            <Route path="archive" element={<ArchivedEmailsPage />} />
            <Route path="settings/integrations" element={<SlackIntegrationsPage />} />
          </Route>

          <Route
            path="/dashboard/email/:emailId"
            element={
              <ProtectedRoute>
                <EmailDetailPage fallbackBackPath="/dashboard/scheduled" />
              </ProtectedRoute>
            }
          />

          <Route
            path="/dashboard/compose"
            element={
              <ProtectedRoute>
                <ComposeEmailPage
                  fallbackBackPath="/dashboard/scheduled"
                  sentPath="/dashboard/sent"
                />
              </ProtectedRoute>
            }
          />

          {/* Development-only visual preview routes (excluded from production builds) */}
          {import.meta.env.DEV ? (
            <>
              <Route
                path="/dev/dashboard-preview"
                element={
                  <DashboardLayout
                    basePath="/dev/dashboard-preview"
                    isPreviewMode
                  />
                }
              >
                <Route index element={<Navigate to="scheduled" replace />} />
                <Route path="scheduled" element={<ScheduledEmailsPage />} />
                <Route path="sent" element={<SentEmailsPage />} />
                <Route path="archive" element={<ArchivedEmailsPage />} />
                <Route path="settings/integrations" element={<SlackIntegrationsPage />} />
              </Route>

              <Route
                path="/dev/dashboard-preview/email/:emailId"
                element={
                  <EmailDetailPage
                    fallbackBackPath="/dev/dashboard-preview/scheduled"
                    isPreviewMode
                  />
                }
              />

              <Route
                path="/dev/dashboard-preview/compose"
                element={
                  <ComposeEmailPage
                    fallbackBackPath="/dev/dashboard-preview/scheduled"
                    sentPath="/dev/dashboard-preview/sent"
                    isPreviewMode
                  />
                }
              />
            </>
          ) : null}

          <Route path="/" element={<Navigate to="/login" replace />} />
          <Route path="*" element={<Navigate to="/login" replace />} />
        </Routes>
      </EmailMailboxProvider>
    </AuthProvider>
  );
}
