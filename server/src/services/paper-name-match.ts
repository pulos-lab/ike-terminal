import { GPW_SECTOR_MAP } from 'shared';
import { nameMatches, tokenizeCompanyName } from './ticker-match.js';

/**
 * Dopasowanie skrótu papieru z pliku brokera do nazwy z `ticker_map` (czyste, bez DB).
 *
 * GENEZA (2026-12-22): `LIKE '%XYZ%'` oddawał dla akcji `XYZ` wpis prawa poboru
 * `XYZ-PP`, a ponieważ `isin` wchodzi do klucza dedup, ponowny import dublował
 * transakcje. Ta sama furtka wpuszczała cudze spółki: „COMP" → „Comperia.pl",
 * „ENTER" → „Forever Entertainment".
 */

/** Prawo poboru („XYZ-PP", „XYZ-JPP") i prawo do akcji („XYZ-PDA"), także z sufiksem giełdy. */
const RIGHTS_SUFFIX = /[-_ ](J?PP|PDA)\d?(?:\.[A-Z]{1,3})?$/i;

/** Rodzaj prawa zapisany w nazwie, `null` dla zwykłego papieru. */
export function rightsKind(value: string | null | undefined): 'PP' | 'PDA' | null {
  const suffix = value?.trim().match(RIGHTS_SUFFIX)?.[1].toUpperCase();
  if (!suffix) return null;
  return suffix === 'PDA' ? 'PDA' : 'PP';
}

/** Yahoo oddaje polskie nazwy bez ogonków („Polska Miedz"), stockwatch z ogonkami. */
function fold(value: string): string {
  return value.toUpperCase().replace(/Ł/g, 'L').normalize('NFD').replace(/\p{M}/gu, '');
}

/** Formy prawne i dopiski ze stockwatch, których nie ma w nazwach z Yahoo („Pepco Group BV" → „Pepco Group N.V."). */
const REGISTER_SUFFIX = /\s+(?:BV|ASI|AD|ADSIC|W LIKWIDACJI|W UPADLOSCI|W RESTRUKTURYZACJI)$/;

const tokens = (value: string): string[] => tokenizeCompanyName(fold(value));

const FUND_TOKENS = new Set(['ETF', 'ETC', 'ETN', 'UCITS']);

/**
 * Fundusz ma w nazwie dostawcę indeksu albo surowiec („MSCI", „GOLD"), a to także
 * osobne papiery. Nazwa wielowyrazowa („Vanguard FTSE All-World") wskazuje fundusz
 * dostatecznie, nawet gdy broker pominął „ETF".
 */
function isOtherFund(paper: string, own: string[], candidate: string[]): boolean {
  return (
    own.length === 1 &&
    candidate.some((t) => FUND_TOKENS.has(t)) &&
    ![...FUND_TOKENS].some((t) => paper.includes(t))
  );
}

let gpwNames: Array<{ code: string; tokens: string[] }> | null = null;

/** Czy nazwa należy do INNEJ znanej spółki, której nazwa rozwija szukaną („ENERGY" → „Columbus Energy"). */
function belongsToLongerName(paper: string, own: string[], candidate: string[]): boolean {
  gpwNames ??= Object.entries(GPW_SECTOR_MAP).map(([code, e]) => ({
    code,
    tokens: tokens(e.name),
  }));
  return gpwNames.some(
    (g) =>
      g.code !== paper &&
      g.tokens.length > own.length &&
      own.every((t) => g.tokens.includes(t)) &&
      g.tokens.every((t) => candidate.includes(t)),
  );
}

/**
 * Wpis, którego nazwa zawiera skrót `paper` (wielkie litery) i jest TĄ spółką.
 *
 * Sam fragment nie wystarcza: skrót znany z GPW porównujemy jego pełną nazwą
 * („STALPROFI" → „Stalprofil", „CAPITAL" → „Capital Partners", nie „MCI Capital"),
 * nieznany — całymi słowami. Jedno słowo nie wskazuje funduszu (`isOtherFund`). Kilka różnych papierów naraz = `null`: osobna pozycja
 * pod skrótem brokera jest lepsza niż transakcje dopisane do cudzego papieru.
 */
export function pickByPaperName<T extends { name: string | null; ticker: string }>(
  paper: string,
  entries: T[],
): T | null {
  const own = fold(GPW_SECTOR_MAP[paper]?.name ?? paper).replace(REGISTER_SUFFIX, '');
  const ownTokens = tokens(own);
  const hits = entries.filter((e) => {
    if (!e.name?.toUpperCase().includes(paper)) return false;
    const name = fold(e.name);
    const nameTokens = tokens(name);
    return (
      (nameMatches(own, name) || nameMatches(name, own)) &&
      !isOtherFund(paper, ownTokens, nameTokens) &&
      !belongsToLongerName(paper, ownTokens, nameTokens)
    );
  });
  return new Set(hits.map((e) => e.ticker)).size === 1 ? hits[0] : null;
}
