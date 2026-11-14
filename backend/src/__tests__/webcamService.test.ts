import { describe, expect, it } from 'vitest';
import { WebcamService } from '../services/webcamService.js';
import { classifyShipSize } from '../workers/shipWorker.js';

describe('WebcamService & ship size classification', () => {
  it('returns curated Italian baseline webcams inside a Torino bbox and resolves by id', async () => {
    const svc = new WebcamService();
    const webcams = await svc.getWebcamsInBounds({
      minLat: 44.95,
      maxLat: 45.15,
      minLon: 7.55,
      maxLon: 7.8,
    });

    expect(webcams.length).toBeGreaterThanOrEqual(2);
    expect(webcams.some((c) => c.id === 'it:torino-mole')).toBe(true);

    const single = await svc.getWebcamById('it:torino-mole');
    expect(single).not.toBeNull();
    expect(single?.city).toBe('Torino');
  });

  it('classifies small boats, yachts, and large ships accurately', () => {
    expect(classifyShipSize(30, 12)).toBe('small');
    expect(classifyShipSize(37, 36)).toBe('yacht');
    expect(classifyShipSize(60, 185)).toBe('large');
    expect(classifyShipSize(70, undefined)).toBe('large');
    expect(classifyShipSize(undefined, undefined, 'Motor Yacht Alba')).toBe('yacht');
  });
});
