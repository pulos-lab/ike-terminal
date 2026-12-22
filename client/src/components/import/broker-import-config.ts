import type { BrokerType } from 'shared';

/**
 * Konfiguracja okna importu per broker — napędza dwuekranowy przepływ
 * (wybór kafelka → instrukcja + pola uploadu). Trzyma się z dala od logiki
 * parsowania: opisuje wyłącznie CO i JAK użytkownik ma wgrać.
 *
 * Nazwy plików (hisPW.csv, Account.csv, account_*.xlsx) są pewne — pochodzą
 * z parserów (server/src/parsers/*). Ścieżki w panelach brokerów to best-effort
 * i mogą wymagać dopracowania.
 */

/** Brokerzy ze znanym schematem importu (osobno od ścieżki „Inny broker”). */
export type KnownBroker =
  | 'bossa'
  | 'mbank'
  | 'ing'
  | 'pko'
  | 'degiro'
  | 'xtb'
  | 'ibkr'
  | 'trading212';

export type FileRole = 'transactions' | 'operations';

export interface FileSlot {
  role: FileRole;
  /** Etykieta pola (PL). */
  label: string;
  /** Filtr `accept` dla <input type=file>. */
  accept: string;
  /** Czy pole przyjmuje wiele plików (Bossa: eksport per waluta). */
  multiple: boolean;
  /** Czy plik jest wymagany do uruchomienia importu. */
  required: boolean;
  /** Podpowiedź pod polem — jaki dokładnie plik tu wgrać. */
  hint: string;
}

export interface BrokerImportConfig {
  /** Numerowane kroki eksportu z panelu brokera. */
  exportSteps: string[];
  files: FileSlot[];
  /** Krótka nota o formacie (kodowanie/separator) — drobnym drukiem. */
  formatNote?: string;
}

/** Kolejność i podpis kafelków na ekranie wyboru. */
export const BROKER_TILES: Array<{ id: KnownBroker | 'generic'; tagline: string }> = [
  { id: 'bossa', tagline: '2 pliki CSV: transakcje i operacje' },
  { id: 'degiro', tagline: '2 pliki CSV: Transactions i Account' },
  { id: 'mbank', tagline: 'Plik CSV z transakcjami, operacje opcjonalnie' },
  { id: 'ing', tagline: 'Pliki CSV: transakcje i historia finansowa każdej waluty' },
  { id: 'pko', tagline: 'Pliki CSV „Raport transakcji”' },
  { id: 'xtb', tagline: 'Plik XLSX z raportem rachunku' },
  { id: 'ibkr', tagline: 'Pliki HTML Activity Statement, po jednym na rok' },
  { id: 'trading212', tagline: 'Plik CSV z transakcjami i operacjami gotówkowymi' },
  { id: 'generic', tagline: 'Plik CSV lub XLSX z dowolnego brokera' },
];

export const BROKER_IMPORT_CONFIG: Record<KnownBroker, BrokerImportConfig> = {
  bossa: {
    exportSteps: [
      'Zaloguj się do bossa.pl → zakładka Portfel → Historia.',
      'Pobierz historię transakcji papierów wartościowych w CSV (plik o nazwie zaczynającej się od „hisPW”). Jeśli masz rachunki w kilku walutach, pobierz osobny plik dla każdej waluty.',
      'Pobierz historię finansową (w typie operacji wybierz wszystkie) w CSV — plik z „operacje_bez_transakcji” w nazwie.',
      'Wgraj oba poniżej i kliknij Importuj.',
    ],
    files: [
      {
        role: 'transactions',
        label: 'Transakcje (hisPW.csv)',
        accept: '.csv',
        multiple: true,
        required: true,
        hint: 'Bossa eksportuje historię osobno dla każdej waluty — wgraj wszystkie pliki naraz (np. hisPW-PLN.csv, hisPW-USD.csv).',
      },
      {
        role: 'operations',
        label: 'Operacje gotówkowe',
        accept: '.csv',
        multiple: false,
        required: true,
        hint: 'Plik historii finansowej: „…historia_finansowa_operacje_bez_transakcji…csv” (dywidendy, wpłaty, wymiany walut).',
      },
    ],
    formatNote: 'Format Bossa: CSV ze średnikami, kodowanie Windows-1250.',
  },

  degiro: {
    exportSteps: [
      'Zaloguj się do DEGIRO → menu Aktywność.',
      'W zakładce Transakcje wyeksportuj historię do CSV (plik „Transactions.csv”).',
      'W zakładce Konto wyeksportuj historię konta do CSV (plik „Account.csv”) — zawiera dywidendy, wpłaty/wypłaty i wymiany walut.',
      'Wgraj oba pliki poniżej i kliknij Importuj.',
    ],
    files: [
      {
        role: 'transactions',
        label: 'Transakcje (Transactions.csv)',
        accept: '.csv',
        multiple: false,
        required: true,
        hint: 'Eksport z zakładki Transakcje — kolumny Data, Produkt, ISIN, Liczba, Kurs…',
      },
      {
        role: 'operations',
        label: 'Konto (Account.csv)',
        accept: '.csv',
        multiple: false,
        required: true,
        hint: 'Eksport z zakładki Konto — dywidendy, podatki, wpłaty/wypłaty, wymiany FX.',
      },
    ],
    formatNote: 'Format DEGIRO: CSV z przecinkami, kodowanie UTF-8.',
  },

  mbank: {
    exportSteps: [
      'Zaloguj się do serwisu mBank → eMakler → Historia.',
      'Pobierz historię transakcji do pliku CSV.',
      'Opcjonalnie pobierz historię finansową (dywidendy, wpłaty) — bez niej zaimportujemy same transakcje.',
      'Wgraj pliki poniżej i kliknij Importuj.',
    ],
    files: [
      {
        role: 'transactions',
        label: 'Transakcje (eMakler)',
        accept: '.csv',
        multiple: false,
        required: true,
        hint: 'Historia transakcji eMakler — kolumny Czas transakcji, Papier, K/S, Liczba, Kurs…',
      },
      {
        role: 'operations',
        label: 'Operacje gotówkowe (opcjonalnie)',
        accept: '.csv',
        multiple: false,
        required: false,
        hint: 'Historia finansowa eMakler (dywidendy, wpłaty). Możesz pominąć — wtedy zaimportujemy same transakcje.',
      },
    ],
    formatNote: 'Format mBank: CSV ze średnikami, kodowanie Windows-1250.',
  },

  pko: {
    exportSteps: [
      'Zaloguj się do iPKO → część maklerska (Supermakler) → Historia / Raporty.',
      'Wygeneruj „Raport transakcji” w formacie CSV (plik „Raport_transakcji_….csv”).',
      'Zakres dat ustaw od początku rachunku. Jeśli formularz ogranicza długość okresu, wygeneruj kilka raportów pod rząd — wgraj je wszystkie naraz, nakładające się transakcje zostaną wykryte jako duplikaty.',
      'Raport zawiera WYŁĄCZNIE transakcje. Dywidendy, wpłaty, wypłaty i podatek trzeba na razie dodać ręcznie — historii rachunku pieniężnego PKO jeszcze nie obsługujemy.',
    ],
    files: [
      {
        role: 'transactions',
        label: 'Raport transakcji (CSV)',
        accept: '.csv',
        multiple: true,
        required: true,
        hint: 'Pliki „Raport_transakcji_….csv”. Wiersz podsumowania na końcu i zlecenia „Unieważnione” pomijamy automatycznie.',
      },
    ],
    formatNote: 'Format PKO: CSV ze średnikami, kodowanie UTF-8.',
  },

  ing: {
    exportSteps: [
      'Zaloguj się do Mojego ING → Inwestycje (Biuro Maklerskie) → Historia.',
      'Pobierz „Historię transakcji” do pliku CSV (plik „historiaTransakcji_….csv”).',
      'Pobierz „Historię finansową” do CSV OSOBNO dla każdej waluty rachunku (pliki „historiaFinansowa_….csv”) — zawiera dywidendy, wpłaty/wypłaty i wykupy.',
      'Zakres dat ustaw od początku rachunku — starsze sprzedaże bez widocznych zakupów trafią do skrzynki „Sprzedaż bez kupna”.',
      'Wgraj wszystkie pliki naraz poniżej i kliknij Importuj.',
    ],
    files: [
      {
        role: 'transactions',
        label: 'Historia transakcji (CSV)',
        accept: '.csv',
        multiple: false,
        required: true,
        hint: 'Plik „historiaTransakcji_….csv” — 9 kolumn bez nagłówka (data, nr zlecenia, papier, kierunek…).',
      },
      {
        role: 'operations',
        label: 'Historia finansowa (CSV, każda waluta osobno)',
        accept: '.csv',
        multiple: true,
        required: true,
        hint: 'Pliki „historiaFinansowa_….csv” — po jednym na walutę. Plik PLN jest niezbędny: bez niego brakuje dywidend, wpłat i rozpoznania ISIN-ów.',
      },
    ],
    formatNote:
      'Format ING: CSV ze średnikami, kodowanie Windows-1250, pliki bez wiersza nagłówka.',
  },

  xtb: {
    exportSteps: [
      'Zaloguj się do xStation 5 → menu Historia konta.',
      'Wyeksportuj pełny raport rachunku do pliku XLSX (Eksport → nowy raport → zaznacz wszystkie konta, a przedział czasowy ustaw na „wszystko”).',
      'Jeden plik dla danej waluty zawiera transakcje, dywidendy, wpłaty i zamknięte pozycje CFD — wgraj go poniżej i kliknij Importuj.',
    ],
    files: [
      {
        role: 'transactions',
        label: 'Raport rachunku (XLSX)',
        accept: '.xlsx',
        multiple: false,
        required: true,
        hint: 'Jeden plik XLSX dla danej waluty — arkusze „Cash Operations” i (opcjonalnie) „Closed Positions”. Zawiera wszystko w jednym; przy kilku walutach zaimportuj każdy plik osobno.',
      },
    ],
    formatNote: 'Format XTB: skoroszyt XLSX (Excel).',
  },

  trading212: {
    exportSteps: [
      'Zaloguj się do Trading 212 → menu History (Historia).',
      'Kliknij ikonę eksportu i zaznacz WSZYSTKIE typy zdarzeń (Orders, Dividends, Transactions, Interest) — pominięcie któregoś zostawi luki w portfelu.',
      'Zakres dat ustaw na cały okres inwestowania; eksport przychodzi mailem albo do pobrania jako CSV.',
      'Wgraj ten jeden plik poniżej i kliknij Importuj.',
    ],
    files: [
      {
        role: 'transactions',
        label: 'Eksport historii (CSV)',
        accept: '.csv',
        multiple: false,
        required: true,
        hint: 'Jeden plik zawiera wszystko: kupna i sprzedaże, dywidendy, wpłaty, wypłaty, odsetki, wymiany walut i splity.',
      },
    ],
    formatNote:
      'Format Trading 212: CSV z przecinkami. Zestaw kolumn zmienia się zależnie od tego, co się w okresie wydarzyło — import radzi sobie z każdym wariantem.',
  },

  ibkr: {
    exportSteps: [
      'Zaloguj się do IBKR Client Portal → menu Performance & Reports → Statements.',
      'Przy „Activity Statement” wybierz okres roczny (Annual lub Custom Date Range obejmujący cały rok) i format HTML/Download.',
      'Pobierz osobny plik dla każdego roku. Jeśli konto było przenoszone (zmiana numeru, np. transfer rezydencji), pobierz wyciągi z obu kont.',
      'Wgraj wszystkie pliki naraz poniżej i kliknij Importuj — transfer pozycji między kontami zostanie rozpoznany automatycznie.',
    ],
    files: [
      {
        role: 'transactions',
        label: 'Activity Statement (HTML)',
        accept: '.htm,.html',
        multiple: true,
        required: true,
        hint: 'Roczne wyciągi Activity Statement — jeden plik na rok, z obu kont jeśli był transfer. Zawierają wszystko: akcje, opcje, obligacje, dywidendy, odsetki i opłaty.',
      },
    ],
    formatNote:
      'Format IBKR: HTML (Activity Statement). Obsługiwane: akcje/ETF, opcje, obligacje, forex, dywidendy z podatkiem u źródła, odsetki margin, splity i zmiany ISIN.',
  },
};

/** Etykiety kafelków — używamy BROKER_LABELS dla znanych + własna dla 'generic'. */
export const GENERIC_TILE_LABEL = 'Inny broker';

/** Czy dany id to znany broker z configiem. */
export function isKnownBroker(id: BrokerType | 'generic' | null): id is KnownBroker {
  // Wyprowadzone z BROKER_IMPORT_CONFIG, a nie wypisane ręcznie: lista pisana
  // z palca rozjechała się przy dodaniu Trading 212 i kreator odsyłał do okna
  // importu po kafelek, którego tam nie było — plik nie dawał się zaimportować
  // żadną drogą, mimo że parser działał.
  return id !== null && id !== 'generic' && id in BROKER_IMPORT_CONFIG;
}
