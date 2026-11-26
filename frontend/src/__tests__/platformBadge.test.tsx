import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { formatPlatformTooltip, PlatformBadge } from '../components/PlatformBadge';

describe('PlatformBadge & formatPlatformTooltip', () => {
  it('formats scheduled platform with clock icon and pending tooltip', () => {
    const info = formatPlatformTooltip({
      platformLabel: 'Bin. 3',
      scheduledPlatform: 'Bin. 3',
      isPlatformConfirmed: false,
    });
    expect(info).not.toBeNull();
    expect(info?.isConfirmed).toBe(false);
    expect(info?.displayLabel).toBe('Bin. 3');
    expect(info?.tooltip).toContain('Binario programmato: Bin. 3');
    expect(info?.tooltip).toContain('(In attesa di conferma)');

    const html = renderToString(
      <PlatformBadge
        platformLabel="Bin. 3"
        scheduledPlatform="Bin. 3"
        isPlatformConfirmed={false}
      />,
    );
    expect(html).toContain('Bin. 3');
    expect(html).toContain('lucide-clock');
    expect(html).toContain('Binario programmato: Bin. 3');
  });

  it('renders confirmed platform with check icon and dual hover tooltip when different from scheduled', () => {
    const info = formatPlatformTooltip({
      platformLabel: 'Bin. 4',
      confirmedPlatform: 'Bin. 4',
      scheduledPlatform: 'Bin. 2',
      isPlatformConfirmed: true,
    });
    expect(info).not.toBeNull();
    expect(info?.isConfirmed).toBe(true);
    expect(info?.displayLabel).toBe('Bin. 4');
    expect(info?.tooltip).toContain('Binario confermato: Bin. 4');
    expect(info?.tooltip).toContain('Binario programmato: Bin. 2');

    const html = renderToString(
      <PlatformBadge
        platformLabel="Bin. 4"
        confirmedPlatform="Bin. 4"
        scheduledPlatform="Bin. 2"
        isPlatformConfirmed={true}
      />,
    );
    expect(html).toContain('Bin. 4');
    expect(html).toContain('lucide-check');
    expect(html).toContain('Binario confermato: Bin. 4');
    expect(html).toContain('Binario programmato: Bin. 2');
  });

  it('returns null when no platform is provided', () => {
    expect(formatPlatformTooltip({})).toBeNull();
    const html = renderToString(<PlatformBadge />);
    expect(html).toBe('');
  });
});
