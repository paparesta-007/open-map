import { describe, expect, it } from 'vitest';
import {
  getSnapHeights,
  resolveMobileSheetSnap,
  resolveSheetDragTarget,
} from '../components/ResponsiveSheet';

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

describe('ResponsiveSheet drag handle targeting', () => {
  const makeFakeEl = (matchesSelector: (sel: string) => boolean) =>
    ({
      closest: (sel: string) => (matchesSelector(sel) ? ({} as Element) : null),
    }) as unknown as EventTarget;

  it('allows dragging from grabber bar and non-interactive header badge/title', () => {
    expect(
      resolveSheetDragTarget(makeFakeEl((s) => s.includes('[data-sheet-grabber]'))),
    ).toEqual({ isHandle: true, isGrabber: true });

    expect(
      resolveSheetDragTarget(makeFakeEl((s) => s.includes('[data-sheet-header]'))),
    ).toEqual({ isHandle: true, isGrabber: false });
  });

  it('ignores buttons/inputs inside header and scrollable route body below header', () => {
    expect(
      resolveSheetDragTarget(
        makeFakeEl((s) => s.includes('[data-sheet-header]') || s.includes('button')),
      ),
    ).toEqual({ isHandle: false, isGrabber: false });

    expect(resolveSheetDragTarget(makeFakeEl(() => false))).toEqual({
      isHandle: false,
      isGrabber: false,
    });
  });
});
