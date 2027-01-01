import type { ValuationSheet } from 'shared';
import { formatDate } from './formatters';
import { formatMultiple, formatShare } from './research-metrics';
import { yearLabel } from './valuation-format';

const lastYears = (years: number) =>
  years === 1 ? 'w ostatnim roku' : `średnio w ostatnich ${years} latach`;

/** Skąd wzięła się każda propozycja — z liczbami tej spółki, nazwami z arkusza. */
export function explainProposals(sheet: ValuationSheet): { what: string; how: string }[] {
  const { suggested, hints, forecasts, firstYearEnd: end } = sheet;
  const [y1, y2, y3] = [0, 1, 2].map((add) => yearLabel(end, add));
  const out: { what: string; how: string }[] = [];

  const years = forecasts.revenue.length;
  if (years > 0) {
    out.push({
      what: years > 1 ? `Wzrost ${y1} i ${y2}` : `Wzrost ${y1}`,
      how: forecasts.broker?.only
        ? `Prognoza z jednego raportu: ${forecasts.broker.name}, ${formatDate(forecasts.broker.date)}. Dlatego jest taka sama w każdym wariancie.`
        : 'Prognozy analityków: najniższa, średnia i najwyższa.',
    });
  }

  const third = forecasts.revenueThirdYear;
  if (third && forecasts.broker) {
    out.push({
      what: `Wzrost ${y3}`,
      how: `${formatShare(suggested.growth3[1])} według raportu ${forecasts.broker.name} z ${formatDate(forecasts.broker.date)}. Wariant pesymistyczny to 5 punktów mniej, a optymistyczny 5 więcej.`,
    });
  }

  const trend = suggested.laterGrowth[1];
  if (trend != null) {
    const past = hints.salesGrowth;
    const expected = forecasts.revenue[1]?.growth[1];
    const known = [past?.value, expected].filter((x) => x != null);
    const average = known.reduce((sum, x) => sum + x, 0) / known.length;
    const parts = [
      past &&
        `przychody ${past.value < 0 ? 'spadały' : 'rosły'} ${lastYears(past.years)} o ${formatShare(Math.abs(past.value))} rocznie`,
      expected != null && `analitycy spodziewają się ${formatShare(expected)} w ${y2}`,
    ].filter(Boolean);
    const both = known.length > 1;
    const choice =
      average > trend + 0.006
        ? `${both ? 'Średnia tych liczb jest wyższa' : 'To więcej'}, ale na lata nie zakładamy ponad 15%.`
        : average < trend - 0.006
          ? `${both ? 'Średnia tych liczb wychodzi na minusie' : 'To spadek'}, a spadku na lata nie zakładamy.`
          : both
            ? 'Bierzemy średnią tych liczb.'
            : 'Zakładamy, że tak zostanie.';
    out.push({
      what: third ? 'Wzrost w dalszych latach' : `Wzrost ${y3} i później`,
      how: `${formatShare(trend)} rocznie. Punkt odniesienia: ${parts.join(', a ')}. ${choice} Wariant pesymistyczny to 5 punktów mniej, a optymistyczny 5 więcej.`,
    });
  }

  if (hints.replacedTaxRate != null) {
    out.push({
      what: 'Podatek',
      how: `${formatShare(sheet.known.taxRate)}, czyli zwykła stawka CIT. Z ostatnich lat wychodzi tylko ${formatShare(hints.replacedTaxRate)}, ale to za mało porównywalnych lat, żeby zakładać tak niski podatek na przyszłość.`,
    });
  }

  if (hints.openEnded) {
    out.push({
      what: 'Marża i P/E na koniec',
      how: 'Zostawiliśmy puste. Zyski tej spółki są ujemne albo za bardzo się wahają, żeby coś z nich zakładać. Wpisz własne, a pojawi się wynik.',
    });
  } else {
    if (suggested.margin[1] != null) {
      out.push({
        what: 'Marża operacyjna',
        how: `${formatShare(suggested.margin[1])}. Przy takiej marży zysk na akcję w ${y1} wychodzi tyle, ile prognozują analitycy. Tę samą wstawiamy w następnych latach; możesz ją zmienić osobno dla każdego roku.`,
      });
    }
    const pe = suggested.exitPe[1];
    if (pe != null) {
      out.push({
        what: 'P/E na koniec',
        how: `${formatMultiple(pe)}, czyli ${
          pe >= 25 ? 'mniej niż dziś, bo wyższego nie zakładamy na lata' : 'tyle, co dziś'
        }. Wariant pesymistyczny to o jedną czwartą mniej, a optymistyczny o jedną czwartą więcej.`,
      });
    }
  }

  if (suggested.cashYield[1] != null) {
    out.push({
      what: hints.isFinancial ? 'Dywidenda' : 'Wolna gotówka',
      how: hints.openEnded
        ? 'Tyle, co w ostatnim roku, w stosunku do dzisiejszej kapitalizacji.'
        : hints.isFinancial
          ? 'Zakładamy, że spółka wypłaci w dywidendzie taką samą część zysku jak ostatnio.'
          : 'To gotówka, która zostaje spółce po inwestycjach (FCF). Zakładamy, że zamieni się w nią taka sama część zysku jak w ostatnich latach. Liczymy całą, bez względu na to, czy spółka ją wypłaci, skupi za nią akcje, czy zatrzyma.',
    });
  }
  return out;
}
