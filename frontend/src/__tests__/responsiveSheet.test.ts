import { describe, expect, it } from 'vitest';
import { getSnapHeights, resolveMobileSheetSnap } from '../components/ResponsiveSheet';

describe('ResponsiveSheet snap resolution', () => {
  const vh = 800;
  const heights = getSnapHeights(vh);

  it('flicking up from half expands to full screen sheet', () => {
    const next = resolveMobileSheetSnap({
      startSnap: 'half',
      currentHeight: heights.half + 30,
      velocityPxPerMs: -0.75,
      viewportH: vh,
      canDismiss: true,
    });
    expect(next).toBe('full');
  });

  it('flicking down from peek dismisses when dismissible', () => {
    const next = resolveMobileSheetSnap({
      startSnap: 'peek',
      currentHeight: heights.peek - 20,
      velocityPxPerMs: 0.65,
      viewportH: vh,
      canDismiss: true,
    });
    expect(next).toBe('dismiss');
  });

  it('slow drag snaps to nearest detent and dismisses below threshold', () => {
    expect(
      resolveMobileSheetSnap({
        startSnap: 'half',
        currentHeight: heights.half + 20,
        velocityPxPerMs: 0.05,
        viewportH: vh,
        canDismiss: true,
      }),
    ).toBe('half');

    expect(
      resolveMobileSheetSnap({
        startSnap: 'peek',
        currentHeight: Math.round(heights.peek * 0.5),
        velocityPxPerMs: 0.1,
        viewportH: vh,
        canDismiss: true,
      }),
    ).toBe('dismiss');
  });
});
