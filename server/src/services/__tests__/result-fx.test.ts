import { describe, it, expect } from 'vitest';
import { resolveResultFx } from '../portfolio-engine.js';

describe('resolveResultFx', () => {
  it('papier w PLN — bez rozróżnienia', () => {
    expect(resolveResultFx('PLN', [{ currency: 'PLN' }])).toBeUndefined();
  });

  it('waluta zapisu lotów decyduje, czy wynik zawiera kurs', () => {
    expect(resolveResultFx('USD', [{ currency: 'USD' }])).toBe('excluded');
    expect(resolveResultFx('USD', [{ currency: 'PLN' }])).toBe('included');
    expect(resolveResultFx('USD', [{ currency: 'USD' }, { currency: 'PLN' }])).toBe('mixed');
  });

  it('brak lotów — nic nie twierdzimy', () => {
    expect(resolveResultFx('USD', [])).toBeUndefined();
  });
});
