const USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36';
const FETCH_TIMEOUT = 10_000;
const CRUMB_TTL = 6 * 3600 * 1000;

let cachedCrumb: string | null = null;
let cachedCookies: string | null = null;
let crumbExpiresAt = 0;

/**
 * Crumb to krótki token bez białych znaków (np. `4rRSDBSpuMv`, bywa z `/`).
 * Strona zgody, challenge albo pusta odpowiedź NIM NIE JEST — a zapisana jako
 * crumb zatruwa wszystkie ścieżki z autoryzacją na 6 h.
 */
export function isPlausibleCrumb(value: string): boolean {
  const token = value.trim();
  return token.length > 0 && token.length <= 64 && !/[\s<>]/.test(token);
}

/** Trwające odnowienie — równoległe żądania czekają na nie zamiast robić własne. */
let inFlightRefresh: Promise<void> | null = null;

/**
 * Odnowienie pary cookie+crumb. Para zapisuje się RAZEM i dopiero po sukcesie:
 * dawniej ciasteczko trafiało do stanu od razu, a crumb po drugim zapytaniu, więc
 * przy kilku równoległych odnowieniach (zimny start: ~15 naraz) cookie z jednego
 * mieszało się z crumbem z drugiego i v7 odpowiadało Unauthorized.
 */
async function doRefreshYahooCrumb(): Promise<void> {
  try {
    const resp1 = await fetch('https://fc.yahoo.com/', {
      headers: { 'User-Agent': USER_AGENT },
      redirect: 'manual',
      signal: AbortSignal.timeout(FETCH_TIMEOUT),
    });
    const setCookieHeaders = resp1.headers.getSetCookie?.() || [];
    const cookies = setCookieHeaders.map((c) => c.split(';')[0]).join('; ');

    if (!cookies) {
      console.warn('[yahoo-auth] No cookies received from fc.yahoo.com');
      return;
    }

    const resp2 = await fetch('https://query2.finance.yahoo.com/v1/test/getcrumb', {
      headers: { 'User-Agent': USER_AGENT, Cookie: cookies },
      signal: AbortSignal.timeout(FETCH_TIMEOUT),
    });
    if (!resp2.ok) {
      console.warn(`[yahoo-auth] Crumb fetch failed: HTTP ${resp2.status}`);
      return;
    }
    const body = (await resp2.text()).trim();
    if (!isPlausibleCrumb(body)) {
      // Yahoo bywa oddaje 200 ze stroną zgody/challenge zamiast tokenu. Zapisany
      // „crumb" w postaci HTML-a żyłby 6 h, a v7 odpowiadałby przez ten czas
      // kopertą Unauthorized przy HTTP 200 — czyli cichą pustką w cenach.
      console.warn(
        `[yahoo-auth] Crumb endpoint zwrócił 200, ale treść nie wygląda na token (${body.length} znaków)`,
      );
      return;
    }
    cachedCookies = cookies;
    cachedCrumb = body;
    crumbExpiresAt = Date.now() + CRUMB_TTL;
    console.log('[yahoo-auth] Crumb refreshed successfully');
  } catch (error) {
    console.error('[yahoo-auth] Failed to refresh crumb:', error);
  }
}

function refreshYahooCrumb(): Promise<void> {
  inFlightRefresh ??= doRefreshYahooCrumb().finally(() => {
    inFlightRefresh = null;
  });
  return inFlightRefresh;
}

export async function getYahooAuth(): Promise<{ crumb: string; cookies: string } | null> {
  if (!cachedCrumb || !cachedCookies || Date.now() > crumbExpiresAt) {
    await refreshYahooCrumb();
  }
  if (!cachedCrumb || !cachedCookies) return null;
  return { crumb: cachedCrumb, cookies: cachedCookies };
}

/**
 * Unieważnia crumb po odmowie autoryzacji. Z `failedCrumb` czyści stan tylko,
 * gdy to wciąż TEN SAM crumb — kilka równoległych żądań z odmową na starym
 * kluczu nie wyrzuca świeżego, który jedno z nich już zdążyło pobrać (inaczej
 * każde spóźnione 401 wymuszało kolejne odnowienie).
 */
export function invalidateYahooAuth(failedCrumb?: string): void {
  if (failedCrumb !== undefined && failedCrumb !== cachedCrumb) return;
  cachedCrumb = null;
}

/** Tylko do testów: czysty stan modułu. */
export function resetYahooAuthForTests(): void {
  cachedCrumb = null;
  cachedCookies = null;
  crumbExpiresAt = 0;
  inFlightRefresh = null;
}
