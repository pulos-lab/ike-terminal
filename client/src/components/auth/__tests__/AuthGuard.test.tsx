import { describe, it, expect, vi, beforeEach } from 'vitest';
import { useState } from 'react';
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { AuthGuard } from '../AuthGuard';
import { getActivePortfolioId, setActivePortfolioId } from '@/lib/api-client';
import { enterDemo, isDemoMode } from '@/lib/demo';
import { consumePostLoginPath } from '@/lib/post-login-redirect';

const authGuardLoadingDataTestId = 'client__auth__auth-guard-loading';
const landingPageDataTestId = 'client__auth__landing-page';
const verifyEmailPageDataTestId = 'client__auth__verify-email-page';
const protectedContentDataTestId = 'client__auth__protected-content';
const loginPageDataTestId = 'client__auth__login-page';

const useSessionMock = vi.fn();

vi.mock('@/lib/auth-client', () => ({
  useSession: () => useSessionMock(),
}));

function VerifyEmailRoute() {
  const { search } = useLocation();
  return <div data-test-id={verifyEmailPageDataTestId} data-search={search} />;
}

/** Portfel, z którym treść się ZAMONTOWAŁA — tak jak useState w PortfolioProvider. */
function ProtectedContent() {
  const [mountedWith] = useState(getActivePortfolioId);
  return <div data-test-id={protectedContentDataTestId} data-portfolio={mountedWith} />;
}

let queryClient: QueryClient;

function guardTree(initialPath: string) {
  return (
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[initialPath]}>
        <Routes>
          <Route path="/" element={<div data-test-id={landingPageDataTestId} />} />
          <Route path="/verify-email" element={<VerifyEmailRoute />} />
          <Route path="/login" element={<div data-test-id={loginPageDataTestId} />} />
          <Route
            path="/app/*"
            element={
              <AuthGuard>
                <ProtectedContent />
              </AuthGuard>
            }
          />
          <Route
            path="/protected"
            element={
              <AuthGuard>
                <ProtectedContent />
              </AuthGuard>
            }
          />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

function renderWithRouter(initialPath = '/protected') {
  return render(guardTree(initialPath));
}

describe('AuthGuard', () => {
  beforeEach(() => {
    useSessionMock.mockReset();
    window.sessionStorage.clear();
    queryClient = new QueryClient();
    setActivePortfolioId('default');
  });

  describe('tryb demo', () => {
    const verifiedSession = {
      data: { user: { email: 'user@example.com', emailVerified: true } },
      isPending: false,
    };

    it('gość bez sesji ogląda demo', () => {
      enterDemo(queryClient);
      useSessionMock.mockReturnValue({ data: null, isPending: false });

      renderWithRouter('/app');

      expect(screen.getByTestId(protectedContentDataTestId)).toHaveAttribute(
        'data-portfolio',
        'demo',
      );
    });

    it('po zalogowaniu demo się zamyka, zanim zamontuje się aplikacja', () => {
      enterDemo(queryClient);
      queryClient.setQueryData(['portfolios'], [{ id: 'demo' }]);
      useSessionMock.mockReturnValue(verifiedSession);

      renderWithRouter('/app');

      expect(screen.getByTestId(protectedContentDataTestId)).toHaveAttribute(
        'data-portfolio',
        'default',
      );
      expect(isDemoMode()).toBe(false);
      expect(queryClient.getQueryData(['portfolios'])).toBeUndefined();
    });

    it('sesja pojawia się w trakcie oglądania demo — aplikacja montuje się od nowa', () => {
      enterDemo(queryClient);
      useSessionMock.mockReturnValue({ data: null, isPending: false });
      const { rerender } = renderWithRouter('/app');

      useSessionMock.mockReturnValue(verifiedSession);
      rerender(guardTree('/app'));

      expect(screen.getByTestId(protectedContentDataTestId)).toHaveAttribute(
        'data-portfolio',
        'default',
      );
    });

    it('zalogowany poza demo zachowuje wybrany portfel i cache', () => {
      setActivePortfolioId('moj-portfel');
      queryClient.setQueryData(['portfolios'], [{ id: 'moj-portfel' }]);
      useSessionMock.mockReturnValue(verifiedSession);

      renderWithRouter('/app');

      expect(screen.getByTestId(protectedContentDataTestId)).toHaveAttribute(
        'data-portfolio',
        'moj-portfel',
      );
      expect(queryClient.getQueryData(['portfolios'])).toEqual([{ id: 'moj-portfel' }]);
    });
  });

  it('gość z linkiem do podstrony trafia na logowanie, a cel jest zapamiętany', () => {
    useSessionMock.mockReturnValue({ data: null, isPending: false });

    renderWithRouter('/app/dividends?year=2025');

    expect(screen.getByTestId(loginPageDataTestId)).toBeInTheDocument();
    expect(screen.queryByTestId(protectedContentDataTestId)).not.toBeInTheDocument();
    expect(consumePostLoginPath()).toBe('/app/dividends?year=2025');
  });

  it('gość wchodzący na sam /app trafia na stronę główną — nic nie zapamiętujemy', () => {
    useSessionMock.mockReturnValue({ data: null, isPending: false });

    renderWithRouter('/app');

    expect(screen.getByTestId(landingPageDataTestId)).toBeInTheDocument();
    expect(consumePostLoginPath()).toBeNull();
  });

  it('niezweryfikowany e-mail: cel przeżywa przejście przez weryfikację', () => {
    useSessionMock.mockReturnValue({
      data: { user: { email: 'user@example.com', emailVerified: false } },
      isPending: false,
    });

    renderWithRouter('/app/cash');

    expect(screen.getByTestId(verifyEmailPageDataTestId)).toBeInTheDocument();
    expect(consumePostLoginPath()).toBe('/app/cash');
  });

  it('renders loading state while session is pending', () => {
    useSessionMock.mockReturnValue({ data: null, isPending: true });

    renderWithRouter();

    expect(screen.getByTestId(authGuardLoadingDataTestId)).toBeInTheDocument();
    expect(screen.queryByTestId(protectedContentDataTestId)).not.toBeInTheDocument();
    expect(screen.queryByTestId(landingPageDataTestId)).not.toBeInTheDocument();
    expect(screen.queryByTestId(verifyEmailPageDataTestId)).not.toBeInTheDocument();
  });

  it('redirects to "/" when there is no session user', () => {
    useSessionMock.mockReturnValue({ data: null, isPending: false });

    renderWithRouter();

    expect(screen.getByTestId(landingPageDataTestId)).toBeInTheDocument();
    expect(screen.queryByTestId(protectedContentDataTestId)).not.toBeInTheDocument();
  });

  it('redirects to "/" when session has no user object', () => {
    useSessionMock.mockReturnValue({ data: {}, isPending: false });

    renderWithRouter();

    expect(screen.getByTestId(landingPageDataTestId)).toBeInTheDocument();
    expect(screen.queryByTestId(protectedContentDataTestId)).not.toBeInTheDocument();
  });

  it('redirects to /verify-email when user email is not verified', () => {
    useSessionMock.mockReturnValue({
      data: {
        user: { email: 'user@example.com', emailVerified: false },
      },
      isPending: false,
    });

    renderWithRouter();

    const verifyPage = screen.getByTestId(verifyEmailPageDataTestId);
    expect(verifyPage).toBeInTheDocument();
    expect(verifyPage).toHaveAttribute('data-search', '?email=user%40example.com');
    expect(screen.queryByTestId(protectedContentDataTestId)).not.toBeInTheDocument();
  });

  it('encodes special characters in email when redirecting', () => {
    useSessionMock.mockReturnValue({
      data: {
        user: { email: 'a+b@example.com', emailVerified: false },
      },
      isPending: false,
    });

    renderWithRouter();

    expect(screen.getByTestId(verifyEmailPageDataTestId)).toHaveAttribute(
      'data-search',
      '?email=a%2Bb%40example.com',
    );
  });

  it('renders children when user is authenticated and verified', () => {
    useSessionMock.mockReturnValue({
      data: {
        user: { email: 'user@example.com', emailVerified: true },
      },
      isPending: false,
    });

    renderWithRouter();

    expect(screen.getByTestId(protectedContentDataTestId)).toBeInTheDocument();
    expect(screen.queryByTestId(authGuardLoadingDataTestId)).not.toBeInTheDocument();
    expect(screen.queryByTestId(landingPageDataTestId)).not.toBeInTheDocument();
    expect(screen.queryByTestId(verifyEmailPageDataTestId)).not.toBeInTheDocument();
  });

  it('gość demo nie traci stanu strony, gdy sesja sprawdza się ponownie', () => {
    enterDemo(queryClient);
    useSessionMock.mockReturnValue({ data: null, isPending: false });
    const { rerender } = renderWithRouter();
    const before = screen.getByTestId(protectedContentDataTestId);
    useSessionMock.mockReturnValue({ data: null, isPending: true });
    rerender(guardTree('/protected'));
    expect(screen.getByTestId(protectedContentDataTestId)).toBe(before);
  });
});
