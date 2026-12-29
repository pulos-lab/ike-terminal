import { useState } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query';
import { enterDemo } from '@/lib/demo';
import { Toaster } from 'sonner';
import { TooltipProvider } from '@/components/ui/tooltip';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { PortfolioProvider } from '@/lib/portfolio-context';
import { useTheme } from '@/lib/use-theme';
import { AuthGuard } from '@/components/auth/AuthGuard';
import { LoginPage } from '@/components/auth/LoginPage';
import { VerifyOTPPage } from '@/components/auth/VerifyOTPPage';
import { ForgotPasswordPage } from '@/components/auth/ForgotPasswordPage';
import { LandingPage } from '@/components/landing/LandingPage';
import { SharePublicPage } from '@/components/share/SharePublicPage';
import { AppShell } from '@/components/layout/AppShell';
import { DashboardPage } from '@/components/dashboard/DashboardPage';
import { PortfolioPage } from '@/components/portfolio/PortfolioPage';
import { InstrumentPage } from '@/components/portfolio/InstrumentPage';
import { TradesPage } from '@/components/transactions/TradesPage';
import { DividendsPage } from '@/components/dividends/DividendsPage';
import { CurrencyExchangePage } from '@/components/currency/CurrencyExchangePage';
import { CashFlowPage } from '@/components/cash/CashFlowPage';
import { CorrectionsAndCostsPage } from '@/components/corrections-and-costs/CorrectionsAndCostsPage';
import { ValuationPage } from '@/components/research/valuation/ValuationPage';
import { WatchlistPage } from '@/components/research/WatchlistPage';
import { ImportHubPage } from '@/components/import/ImportHubPage';
import { BugReportsPage } from '@/components/admin/BugReportsPage';
import { ImportProfilesPage } from '@/components/admin/ImportProfilesPage';
import { TypeAliasesPage } from '@/components/admin/TypeAliasesPage';
import { LayoutReportsPage } from '@/components/admin/LayoutReportsPage';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 15 * 60 * 1000,
      // Globalnego `refetchInterval` tu NIE ma świadomie. Odpalał się co 15 min
      // dla KAŻDEGO query — także tych bez związku z cenami (transakcje,
      // prowizje, aliasy typów) — i to niezależnie od `staleTime`, więc
      // `staleTime: 1h` na dashboardzie faktycznie nic nie spowalniało.
      // Serwer trzymał ceny 1h, więc 3 z 4 odpytań zwracały to samo, płacąc
      // pełnym przeliczeniem. Polling jest teraz opt-in per widok i podąża za
      // `quotes.nextRefreshAt` z serwera (patrz PortfolioPage).
      refetchOnWindowFocus: true,
      retry: 2,
    },
  },
});

/**
 * Wejście do trybu demo: ustawia aktywny portfel na 'demo' i czyści cache
 * react-query ZANIM wyrenderuje się /app (lazy initializer useState działa
 * raz, przed pierwszym returnem — Navigate nie wyścignie się z enterDemo).
 */
function DemoEntry() {
  const queryClient = useQueryClient();
  useState(() => enterDemo(queryClient));
  return <Navigate to="/app" replace />;
}

function App() {
  // Toaster podąża za centralnym motywem aplikacji — theme="system" ignorował
  // toggle w AppShell (sonner czyta wtedy tylko prefers-color-scheme).
  const { theme } = useTheme();
  return (
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <Toaster richColors position="bottom-center" closeButton theme={theme} />
          <BrowserRouter>
            <Routes>
              {/* Public routes */}
              <Route path="/" element={<LandingPage />} />
              <Route path="/login" element={<LoginPage />} />
              <Route path="/verify-email" element={<VerifyOTPPage />} />
              <Route path="/forgot-password" element={<ForgotPasswordPage />} />
              {/* Publiczny widok udostępnionego portfela — bez AuthGuard */}
              <Route path="/share/:token" element={<SharePublicPage />} />
              {/* Wejście do trybu demo (landing → "Wypróbuj demo") */}
              <Route path="/demo" element={<DemoEntry />} />

              {/* Protected routes */}
              <Route
                path="/app/*"
                element={
                  <AuthGuard>
                    <PortfolioProvider>
                      <AppShell>
                        <Routes>
                          <Route path="/" element={<DashboardPage />} />
                          <Route path="/portfolio" element={<PortfolioPage />} />
                          {/* Prototyp: dedykowana strona instrumentu (wariant C) */}
                          <Route path="/instrument/:isin" element={<InstrumentPage />} />
                          <Route path="/trades" element={<TradesPage />} />
                          <Route path="/dividends" element={<DividendsPage />} />
                          <Route path="/currency" element={<CurrencyExchangePage />} />
                          <Route path="/cash" element={<CashFlowPage />} />
                          <Route
                            path="/corrections-and-costs"
                            element={<CorrectionsAndCostsPage />}
                          />
                          {/* Stare ścieżki — redirect do nowego panelu dla backward compat (bookmarks) */}
                          <Route
                            path="/corporate-actions"
                            element={<Navigate to="/app/corrections-and-costs" replace />}
                          />
                          <Route
                            path="/costs"
                            element={<Navigate to="/app/corrections-and-costs" replace />}
                          />
                          <Route path="/research" element={<WatchlistPage />} />
                          <Route path="/research/valuation" element={<ValuationPage />} />
                          <Route path="/research/valuation/:symbol" element={<ValuationPage />} />
                          <Route path="/import" element={<ImportHubPage />} />
                          {/* Stara ścieżka skrzynki — redirect na hub (bookmarki, stare CTA) */}
                          <Route
                            path="/import/inbox"
                            element={<Navigate to="/app/import" replace />}
                          />
                          <Route path="/admin/bugs" element={<BugReportsPage />} />
                          <Route path="/admin/import-profiles" element={<ImportProfilesPage />} />
                          <Route path="/admin/type-aliases" element={<TypeAliasesPage />} />
                          <Route path="/admin/layout-reports" element={<LayoutReportsPage />} />
                          <Route path="*" element={<Navigate to="/app" replace />} />
                        </Routes>
                      </AppShell>
                    </PortfolioProvider>
                  </AuthGuard>
                }
              />

              {/* Catch-all */}
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </BrowserRouter>
        </TooltipProvider>
      </QueryClientProvider>
    </ErrorBoundary>
  );
}

export default App;
