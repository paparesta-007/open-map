import { describe, expect, it } from 'vitest';
import { computeScrollCompactState } from '../components/FloatingGlassToolbar';

describe('FloatingGlassToolbar scroll compaction', () => {
  it('stays expanded near the top of the sheet', () => {
    expect(
      computeScrollCompactState({ scrollTop: 0, lastScrollTop: 20, currentCompact: true }),
    ).toBe(false);
    expect(
      computeScrollCompactState({ scrollTop: 15, lastScrollTop: 0, currentCompact: false }),
    ).toBe(false);
  });

  it('compacts when scrolling down past threshold', () => {
    expect(
      computeScrollCompactState({ scrollTop: 64, lastScrollTop: 40, currentCompact: false }),
    ).toBe(true);
  });

  it('expands again when scrolling up meaningfully', () => {
    expect(
      computeScrollCompactState({ scrollTop: 60, lastScrollTop: 84, currentCompact: true }),
    ).toBe(false);
  });

  it('holds state on small jitter movements', () => {
    expect(
      computeScrollCompactState({ scrollTop: 72, lastScrollTop: 68, currentCompact: true }),
    ).toBe(true);
    expect(
      computeScrollCompactState({ scrollTop: 72, lastScrollTop: 68, currentCompact: false }),
    ).toBe(false);
  });
});
