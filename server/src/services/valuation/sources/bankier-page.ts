/** Jedno żądanie do Bankiera: wspólna kolejka, bezpiecznik i rozróżnienie awarii od braku spółki. */
import { detectEarningsSourceBlock, getBankierGuard } from '../../earnings/earnings-guards.js';
import type { SourceGuard } from '../../source-guard.js';
import { createPacer } from '../pacer.js';
import { fetchPage, type FetchOptions } from './report-page.js';
import type { SourceResult } from './source-result.js';

const paced = createPacer(1000);

export const bankierPage = <T>(
  url: string,
  options: FetchOptions,
  read: (html: string, guard: SourceGuard) => SourceResult<T>,
): Promise<SourceResult<T>> =>
  fetchPage(
    {
      name: 'bankier',
      paced,
      guard: options.guard ?? getBankierGuard(),
      isBlock: detectEarningsSourceBlock,
      fetchFn: options.fetchFn,
    },
    url,
    read,
  );
