import { useEffect, useReducer, useRef } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { isDeepAppPath, rememberPostLoginPath } from '@/lib/post-login-redirect';
import { useSession } from '@/lib/auth-client';
import { exitDemo, isDemoMode } from '@/lib/demo';

function GuardLoading() {
  return (
    <div
      data-test-id="client__auth__auth-guard-loading"
      className="min-h-screen bg-[#0a0a0a] flex items-center justify-center"
    >
      <div className="text-zinc-500 text-sm">Ładowanie...</div>
    </div>
  );
}

/**
 * Zamyka demo, ZANIM zamontuje się aplikacja: PortfolioProvider czyta aktywny
 * portfel raz, przy montowaniu, więc podmiana pod żywym drzewem zostawiłaby go
 * na portfelu demo.
 */
function LeaveDemo({ onDone }: { onDone: () => void }) {
  const queryClient = useQueryClient();
  useEffect(() => {
    exitDemo(queryClient);
    onDone();
  }, [queryClient, onDone]);
  return <GuardLoading />;
}

/**
 * Wraps protected routes — redirects to /login (deep link, cel zapamiętany) or
 * to the landing page if not authenticated,
 * or to /verify-email if email is not verified.
 * Shows a loading spinner while the session is being fetched.
 * Wyjątek: tryb demo (aktywny portfel = 'demo') wpuszcza gościa bez sesji —
 * serwer i tak ogranicza taki ruch do GET-ów na portfelu demo. Zalogowany
 * z demo zawsze wychodzi — inaczej gość, który z demo założył konto, dalej
 * widziałby cudze dane, a import odsyłałby go do zakładania konta.
 */
export function AuthGuard({ children }: { children: React.ReactNode }) {
  const { data: session, isPending } = useSession();
  const location = useLocation();
  const [, recheckDemo] = useReducer((n: number) => n + 1, 0);
  const requestedPath = `${location.pathname}${location.search}${location.hash}`;

  // Po powrocie do karty better-auth sprawdza sesję od nowa, a gość demo (bez sesji)
  // znów widzi `isPending`. Ekran ładowania odmontowałby wtedy całą aplikację
  // i skasował stan strony, więc wpuszczonego gościa nie wypraszamy.
  const demoGuestIn = useRef(false);
  const isDemoGuest = !isPending && !session?.user && isDemoMode();
  useEffect(() => {
    if (!isPending) demoGuestIn.current = isDemoGuest;
  }, [isPending, isDemoGuest]);

  if (isPending) {
    return demoGuestIn.current && isDemoMode() ? <>{children}</> : <GuardLoading />;
  }

  if (!session?.user) {
    if (isDemoMode()) return <>{children}</>;
    // Gość z linkiem do konkretnej podstrony chce się zalogować i tam trafić —
    // zapamiętujemy cel i prowadzimy prosto na logowanie. Wejście na sam `/app`
    // zostaje po staremu: strona główna.
    if (isDeepAppPath(requestedPath)) {
      rememberPostLoginPath(requestedPath);
      return <Navigate to="/login" replace />;
    }
    return <Navigate to="/" replace />;
  }

  // Redirect to email verification if not verified
  if (!session.user.emailVerified) {
    // Cel przeżywa też weryfikację e-maila (VerifyOTPPage go konsumuje).
    rememberPostLoginPath(requestedPath);
    return (
      <Navigate to={`/verify-email?email=${encodeURIComponent(session.user.email)}`} replace />
    );
  }

  if (isDemoMode()) return <LeaveDemo onDone={recheckDemo} />;

  return <>{children}</>;
}
