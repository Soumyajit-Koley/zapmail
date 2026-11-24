import { Routes, Route } from 'react-router-dom';

export function App() {
  return (
    <Routes>
      <Route
        path="*"
        element={
          <main className="flex min-h-screen items-center justify-center bg-[var(--zm-bg-page)] p-6">
            <p className="text-sm text-[var(--zm-text-secondary)]">
              Zapmail design system initialized. Ready for Phase 2 feature implementation.
            </p>
          </main>
        }
      />
    </Routes>
  );
}
