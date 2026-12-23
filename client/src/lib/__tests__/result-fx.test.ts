import { describe, it, expect } from 'vitest';
import { summarizeResultFx } from '../result-fx';

const usdInUsd = { currency: 'USD', resultFx: 'excluded' as const };
const usdInPln = { currency: 'USD', resultFx: 'included' as const };
const pln = { currency: 'PLN' };

describe('summarizeResultFx', () => {
  it('sam portfel złotowy — nie ma czego tłumaczyć', () => {
    expect(summarizeResultFx([pln, pln])).toBeNull();
    expect(summarizeResultFx([])).toBeNull();
  });

  it('papiery złotowe nie zmieniają opisu zagranicznych', () => {
    expect(summarizeResultFx([pln, usdInUsd])).toBe('excluded');
    expect(summarizeResultFx([pln, usdInPln])).toBe('included');
  });

  it('różne waluty zakupu w portfelu → mixed', () => {
    expect(summarizeResultFx([usdInUsd, usdInPln])).toBe('mixed');
  });

  it('konto w USD: papiery w USD nie potrzebują wyjaśnienia, w EUR — tak', () => {
    expect(summarizeResultFx([usdInUsd], 'USD')).toBeNull();
    expect(summarizeResultFx([{ currency: 'EUR', resultFx: 'excluded' }], 'USD')).toBe('excluded');
  });
});
