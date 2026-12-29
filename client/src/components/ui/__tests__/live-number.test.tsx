import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { ChangeFlash, LiveNumber } from '../live-number';

const format = (v: number) => v.toFixed(2);

describe('LiveNumber', () => {
  let frames: FrameRequestCallback[] = [];
  const frame = (now: number) =>
    act(() => {
      const due = frames;
      frames = [];
      due.forEach((cb) => cb(now));
    });

  beforeEach(() => {
    frames = [];
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb));
    vi.stubGlobal('cancelAnimationFrame', () => {
      frames = [];
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('pierwszą wartość pokazuje od razu, bez liczenia od zera', () => {
    render(<LiveNumber value={100} format={format} />);
    expect(screen.getByText('100.00')).toBeTruthy();
    expect(frames).toHaveLength(0);
  });

  it('po zmianie dochodzi do nowej wartości i kończy dokładnie na niej', () => {
    const { rerender, container } = render(<LiveNumber value={100} format={format} />);
    rerender(<LiveNumber value={110} format={format} />);
    expect(container.textContent).toBe('100.00');
    frame(0);
    frame(250);
    const mid = Number(container.textContent);
    expect(mid).toBeGreaterThan(100);
    expect(mid).toBeLessThan(110);
    frame(500);
    expect(container.textContent).toBe('110.00');
    expect(frames).toHaveLength(0);
  });

  it('kolejna zmiana w trakcie rusza z miejsca, w którym liczba akurat jest', () => {
    const { rerender, container } = render(<LiveNumber value={100} format={format} />);
    rerender(<LiveNumber value={110} format={format} />);
    frame(0);
    frame(250);
    const mid = container.textContent;
    rerender(<LiveNumber value={90} format={format} />);
    expect(container.textContent).toBe(mid);
    frame(1000);
    frame(1500);
    expect(container.textContent).toBe('90.00');
  });

  it('przy ograniczonym ruchu zmienia się od razu', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    const { rerender, container } = render(<LiveNumber value={100} format={format} />);
    rerender(<LiveNumber value={110} format={format} />);
    expect(container.textContent).toBe('110.00');
    expect(frames).toHaveLength(0);
  });
});

describe('ChangeFlash', () => {
  it('rozświetla dopiero po zmianie, nie przy pierwszym pokazaniu ani tej samej cenie', () => {
    const { rerender } = render(<ChangeFlash value={10} />);
    rerender(<ChangeFlash value={10} />);
    expect(screen.queryByTestId('change-flash')).toBeNull();
    rerender(<ChangeFlash value={11} />);
    expect(screen.getByTestId('change-flash')).toBeTruthy();
  });
});
