import { getAuthDb } from '../auth.js';
import { config, isProduction } from '../config.js';
import { BROKER_LABELS, type BrokerLayoutReport } from 'shared';
import type { ImportProfileRow } from '../db/import-profiles-repo.js';
import type { PriceReview } from './price-review.js';
import type { SourceGuardAlert } from './source-guard.js';
import { escapeHtml, sendEmail } from './email.js';

/**
 * Powiadomienia mailowe dla admina: nowy profil importu „nieznanego" brokera do
 * kuracji oraz nowe zgłoszenie błędu. Fire-and-forget — funkcje NIGDY nie rzucają
 * (błąd jest tylko logowany), żeby nie wpływać na ścieżkę żądania/importu.
 *
 * Odbiorca = admin (pierwszy zarejestrowany użytkownik — ta sama konwencja co
 * require-admin). Akcje SAMEGO admina są pomijane (nie powiadamiamy go o sobie).
 * Wyłącznik: ADMIN_NOTIFICATIONS=off. Transport reużywa Resend (services/email.ts);
 * bez RESEND_API_KEY w dev zamiar wysyłki trafia do konsoli.
 */

/** Czy powiadomienia są włączone (mirror isLlmEnabled — flaga; dev-log gdy brak klucza). */
export function isAdminNotificationsEnabled(): boolean {
  return (process.env.ADMIN_NOTIFICATIONS ?? '').toLowerCase() !== 'off';
}

interface AdminRecipient {
  id: string;
  email: string;
}

/** Admin = pierwszy user w auth.db (id + email). null gdy brak użytkowników/emaila. */
function getAdminRecipient(): AdminRecipient | null {
  const row = getAuthDb()
    .prepare('SELECT id, email FROM "user" ORDER BY createdAt ASC LIMIT 1')
    .get() as { id: string; email: string } | undefined;
  return row && row.email ? { id: row.id, email: row.email } : null;
}

/** E-mail użytkownika po id (kto wgrał plik) — best-effort. */
function getUserEmailById(userId: string | null | undefined): string | null {
  if (!userId) return null;
  const row = getAuthDb().prepare('SELECT email FROM "user" WHERE id = ?').get(userId) as
    | { email: string }
    | undefined;
  return row?.email ?? null;
}

/** Bazowy URL aplikacji do linków w mailu. */
function appBaseUrl(): string {
  return isProduction ? config.corsOrigin : `http://localhost:${config.port}`;
}

/** Wspólny szablon HTML (spójny z mailem OTP). */
function emailShell(title: string, bodyHtml: string, linkPath: string, linkLabel: string): string {
  const url = `${appBaseUrl()}${linkPath}`;
  return `
    <div style="font-family: system-ui, sans-serif; max-width: 480px; margin: 0 auto; padding: 32px;">
      <h2 style="color: #16a34a; margin: 0 0 16px;">TIX Terminal</h2>
      <p style="color: #111; font-weight: 600; margin: 0 0 12px;">${title}</p>
      <div style="color: #333; font-size: 14px; line-height: 1.6;">${bodyHtml}</div>
      <p style="margin: 24px 0 0;"><a href="${url}" style="color: #16a34a;">${linkLabel}</a></p>
    </div>`;
}

/**
 * Powiadom admina o nowym profilu importu do kuracji (AI lub ręczne mapowanie).
 * Pomija edycje admina (generatedBy='admin') i akcje samego admina. Nigdy nie rzuca.
 */
export async function notifyNewImportProfile(row: ImportProfileRow): Promise<void> {
  try {
    if (!isAdminNotificationsEnabled()) return;
    if (row.generatedBy === 'admin') return; // edycja admina — nie powiadamiamy
    const admin = getAdminRecipient();
    if (!admin) return;
    if (row.createdByUserId && row.createdByUserId === admin.id) return; // skip-own

    const broker = row.brokerLabel?.trim() || `format ${row.fingerprint.slice(0, 8)}`;
    const source = row.generatedBy === 'llm' ? 'AI (wygenerowane)' : 'ręczne mapowanie';
    const uploader = getUserEmailById(row.createdByUserId);
    const body = `
      <p style="margin:0 0 8px;">Nowy profil importu czeka na przegląd:</p>
      <ul style="margin:0; padding-left:18px;">
        <li>Broker: <b>${escapeHtml(broker)}</b></li>
        <li>Źródło mapowania: ${source}</li>
        <li>Wersja: v${row.version}</li>
        ${uploader ? `<li>Wgrał: ${escapeHtml(uploader)}</li>` : ''}
      </ul>`;
    await sendEmail({
      to: admin.email,
      subject: `Nowy profil importu do przeglądu: ${broker}`,
      html: emailShell(
        'Nowy profil importu',
        body,
        '/app/admin/import-profiles',
        'Przejdź do kuracji profili',
      ),
    });
  } catch (err) {
    console.error('[admin-notifications] notifyNewImportProfile failed:', err);
  }
}

export interface UnknownTypeReportNotification {
  broker: string;
  rawType: string;
  kind: 'classified' | 'unsupported';
  reporterUserId: string;
}

/**
 * Powiadom admina o NOWYM agregacie zgłoszenia nieznanego typu operacji
 * (skrzynka "Do wyjaśnienia"). Wołane tylko gdy upsert utworzył wiersz —
 * kolejne zgłoszenia tego samego (broker, typ) inkrementują licznik bez maila.
 */
export async function notifyNewUnknownTypeReport(
  report: UnknownTypeReportNotification,
): Promise<void> {
  try {
    if (!isAdminNotificationsEnabled()) return;
    const admin = getAdminRecipient();
    if (!admin) return;
    if (report.reporterUserId === admin.id) return; // skip-own

    const isGap = report.kind === 'unsupported';
    const reporter = getUserEmailById(report.reporterUserId);
    const body = `
      <p style="margin:0 0 8px;">${
        isGap
          ? 'Użytkownik zgłosił wiersz importu, którego aplikacja prawdopodobnie nie obsługuje:'
          : 'Użytkownik sklasyfikował nierozpoznany typ operacji — kandydat na alias/obsługę w parserze:'
      }</p>
      <ul style="margin:0; padding-left:18px;">
        <li>Broker: <b>${escapeHtml(report.broker)}</b></li>
        <li>Typ operacji: <b>${escapeHtml(report.rawType)}</b></li>
        ${reporter ? `<li>Zgłosił: ${escapeHtml(reporter)}</li>` : ''}
      </ul>`;
    await sendEmail({
      to: admin.email,
      subject: isGap
        ? `Nieobsługiwana funkcjonalność: ${report.broker} / „${report.rawType}"`
        : `Nieznany typ operacji: ${report.broker} / „${report.rawType}"`,
      html: emailShell(
        isGap ? 'Zgłoszenie nieobsługiwanej funkcjonalności' : 'Nieznany typ operacji',
        body,
        '/app/admin/type-aliases',
        'Otwórz panel typów operacji',
      ),
    });
  } catch (err) {
    console.error('[admin-notifications] notifyNewUnknownTypeReport failed:', err);
  }
}

const LAYOUT_SUBJECTS: Record<BrokerLayoutReport['kind'], string> = {
  critical: 'Zmiana formatu pliku',
  data_loss: 'Nieodczytane wiersze w pliku',
  // Bywa, że ktoś wgrał po prostu nie ten plik.
  unrecognized: 'Nierozpoznany plik',
  extra: 'Nowe kolumny w eksporcie',
};

const LAYOUT_KIND_LABELS: Record<BrokerLayoutReport['kind'], string> = {
  critical: 'import zatrzymany, zmienił się układ pliku',
  data_loss: 'import zatrzymany, nie udało się odczytać wielu wierszy',
  unrecognized: 'pliku nie rozpoznano',
  extra: 'import przeszedł, w pliku są nowe kolumny lub nazwy',
};

/**
 * Nowy układ eksportu u znanego brokera. Wołane przy pierwszym wystąpieniu zmiany albo gdy
 * wraca po oznaczeniu jako załatwiona — kolejne importy tylko podbijają licznik.
 */
export async function notifyLayoutChange(
  report: BrokerLayoutReport,
  reporterUserId: string,
): Promise<void> {
  try {
    if (!isAdminNotificationsEnabled()) return;
    const admin = getAdminRecipient();
    if (!admin || reporterUserId === admin.id) return; // skip-own

    const broker = BROKER_LABELS[report.broker];
    const line = (label: string, values: string[]) =>
      values.length > 0 ? `<li>${label}: <b>${escapeHtml(values.join(', '))}</b></li>` : '';
    await sendEmail({
      to: admin.email,
      subject: `${LAYOUT_SUBJECTS[report.kind]}: ${broker}`,
      html: emailShell(
        'Zmiana w eksporcie brokera',
        `<ul style="margin:0; padding-left:18px;">
        <li>Broker: <b>${escapeHtml(broker)}</b></li>
        <li>Skutek: ${LAYOUT_KIND_LABELS[report.kind]}</li>
        ${line('Brakuje', report.missing)}
        ${line('Nowe w pliku', report.extra)}
        ${line(
          'Zmienione nazwy',
          report.renamed.map((r) => `${r.from} → ${r.to}`),
        )}
        ${line('Szczegóły', report.details)}
      </ul>`,
        '/app/admin/layout-reports',
        'Otwórz listę zmian formatów',
      ),
    });
  } catch (err) {
    console.error('[admin-notifications] notifyLayoutChange failed:', err);
  }
}

export interface BugReportNotification {
  category: string;
  description: string;
  reporterEmail: string | null;
  reporterUserId: string;
}

/**
 * Powiadom admina o przejściu stanu guarda źródła danych (odcięcie anti-bot /
 * podejrzenie zmiany markupu). Dedup (max 1 mail / stan / 24 h, persystentny)
 * robi WOŁAJĄCY — source-guard; ta funkcja tylko wysyła. Nigdy nie rzuca.
 */
export async function notifySourceGuardAlert(alert: SourceGuardAlert): Promise<void> {
  try {
    if (!isAdminNotificationsEnabled()) return;
    const admin = getAdminRecipient();
    if (!admin) return;

    const isBlock = alert.kind === 'blocked';
    const source = escapeHtml(alert.source);
    const details = [
      isBlock && alert.blockedUntil
        ? `<li>Bezpiecznik otwarty do: <b>${escapeHtml(alert.blockedUntil)}</b></li>`
        : '',
      isBlock && alert.consecutiveBlocks
        ? `<li>Blokad pod rząd: <b>${alert.consecutiveBlocks}</b></li>`
        : '',
      isBlock && alert.blockEpisodes && alert.blockEpisodes > 1
        ? `<li>Otwarć bezpiecznika bez sukcesu pomiędzy: <b>${alert.blockEpisodes}</b> (blokada przetrwała backoff)</li>`
        : '',
      !isBlock && alert.missKeys?.length
        ? `<li>Puste parse'y (klucze): <b>${escapeHtml(alert.missKeys.join(', '))}</b></li>`
        : '',
      `<li>Ostatni udany parse: ${alert.lastSuccessAt ? escapeHtml(alert.lastSuccessAt) : 'brak danych'}</li>`,
    ]
      .filter(Boolean)
      .join('');
    const body = `
      <p style="margin:0 0 8px;">${
        isBlock
          ? `Źródło <b>${source}</b> odcina nasz ruch (429/403/challenge anti-bot). Fetch-e są wstrzymane na czas backoffu i wznowią się same — jeśli blokada nie ustąpi, przyjdzie kolejny mail (max 1/24 h).`
          : `Źródło <b>${source}</b> odpowiada 200 OK, ale parsery nic nie wyciągają — prawdopodobnie zmienił się markup stron i parser wymaga naprawy.`
      }</p>
      <ul style="margin:0 0 8px; padding-left:18px;">${details}</ul>
      <p style="margin:0;">Diagnoza: <code>npm run check:${source} -w server</code> (żywy smoke wszystkich endpointów źródła).</p>`;
    await sendEmail({
      to: admin.email,
      subject: isBlock
        ? `Źródło danych ${alert.source}: wykryto blokadę anti-bot`
        : `Źródło danych ${alert.source}: podejrzenie zmiany markupu`,
      html: emailShell(
        isBlock ? 'Blokada źródła danych' : 'Podejrzenie zmiany markupu źródła',
        body,
        '/api/health',
        'Stan źródeł na żywo (/api/health)',
      ),
    });
  } catch (err) {
    console.error('[admin-notifications] notifySourceGuardAlert failed:', err);
  }
}

/** Mail ma być listą do przejrzenia, nie zrzutem — reszta trafia do licznika. */
const REVIEW_MAX_TICKERS = 40;
const REVIEW_MAX_DAYS = 3;

/**
 * Wynik cotygodniowego przeglądu zamknięć GPW (`price-review.ts`). Wołane tylko,
 * gdy są rozjazdy albo przegląd nie udaje się od doby. Nigdy nie rzuca.
 */
export async function notifyPriceReview(review: PriceReview): Promise<void> {
  try {
    if (!isAdminNotificationsEnabled()) return;
    const admin = getAdminRecipient();
    if (!admin) return;

    const price = (n: number) => n.toLocaleString('pl-PL', { maximumFractionDigits: 4 });
    const rows = review.issues.slice(0, REVIEW_MAX_TICKERS).map(({ ticker, days }) => {
      const shown = days
        .slice(-REVIEW_MAX_DAYS)
        .map(
          (d) =>
            `${d.date}: u nas ${d.ours === null ? 'brak' : price(d.ours)}, BiznesRadar ${price(d.biznesradar)}`,
        )
        .join('<br>');
      return `<li><b>${escapeHtml(ticker)}</b> — dni: ${days.length}<br>${shown}</li>`;
    });
    const hidden = review.issues.length - rows.length;
    const count = review.issues.length;
    const issues =
      count > 0
        ? `<p style="margin:0 0 8px;">Zapisane kursy różnią się od BiznesRadar o ponad 1% albo brakuje sesji (ostatnie dni każdej spółki):</p>
      <ul style="margin:0 0 8px; padding-left:18px;">${rows.join('')}</ul>
      ${hidden > 0 ? `<p style="margin:0 0 8px;">…i jeszcze ${hidden} spółek.</p>` : ''}
      <p style="margin:0 0 8px;">Nic nie zostało zmienione. Gdy kurs stał w miejscu, pomaga <code>npm run fix:yahoo-frozen-closes -w server</code> (najpierw podgląd).</p>`
        : '';
    const failure = review.completed
      ? ''
      : `<p style="margin:0 0 8px;">Przeglądu nie udało się dokończyć od doby, bo BiznesRadar nie odpowiada albo nie oddaje kursów. Ponawiamy co godzinę.</p>`;
    const unchecked =
      review.completed && review.unchecked.length > 0
        ? `<p style="margin:0 0 8px;">Niesprawdzone: ${escapeHtml(review.unchecked.join(', '))}</p>`
        : '';
    await sendEmail({
      to: admin.email,
      subject: review.completed
        ? `Kursy GPW do sprawdzenia: ${count}`
        : 'Przegląd kursów GPW się nie udaje',
      html: emailShell(
        'Cotygodniowy przegląd kursów GPW',
        `${failure}${issues}<p style="margin:0 0 8px;">Sprawdzone spółki: ${review.checked}.</p>${unchecked}`,
        '/api/health',
        'Stan źródeł na żywo (/api/health)',
      ),
    });
  } catch (err) {
    console.error('[admin-notifications] notifyPriceReview failed:', err);
  }
}

/** Powiadom admina o nowym zgłoszeniu błędu. Pomija własne zgłoszenia admina. Nigdy nie rzuca. */
export async function notifyNewBugReport(report: BugReportNotification): Promise<void> {
  try {
    if (!isAdminNotificationsEnabled()) return;
    const admin = getAdminRecipient();
    if (!admin) return;
    if (report.reporterUserId === admin.id) return; // skip-own

    const body = `
      <p style="margin:0 0 8px;">Nowe zgłoszenie błędu:</p>
      <ul style="margin:0 0 8px; padding-left:18px;">
        <li>Kategoria: <b>${escapeHtml(report.category)}</b></li>
        ${report.reporterEmail ? `<li>Zgłaszający: ${escapeHtml(report.reporterEmail)}</li>` : ''}
      </ul>
      <p style="margin:0; white-space:pre-wrap;">${escapeHtml(report.description)}</p>`;
    await sendEmail({
      to: admin.email,
      subject: `Nowe zgłoszenie błędu: ${report.category}`,
      html: emailShell('Zgłoszenie błędu', body, '/app/admin/bugs', 'Otwórz panel zgłoszeń'),
    });
  } catch (err) {
    console.error('[admin-notifications] notifyNewBugReport failed:', err);
  }
}
