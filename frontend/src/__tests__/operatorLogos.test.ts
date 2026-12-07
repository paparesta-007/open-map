import { describe, expect, it } from 'vitest';
import { CATEGORY_THEMES } from '../config/theme';
import { resolveMetroLineVisual } from '../utils/metroIcons';
import {
  resolveOperatorLogo,
  resolveRailServiceLabel,
  resolveRoadmapColor,
  resolveTripLegVisual,
} from '../utils/operatorLogos';
import {
  getFuelBrandLogoPath,
  matchFuelBrandKey,
  resolveFuelBrandSpriteId,
} from '../utils/vehicleIcons';

describe('theme & operator logo resolution', () => {
  it('uses red theme palette for rail instead of violet', () => {
    expect(CATEGORY_THEMES.train.hex).toBe('#DC2626');
  });

  it('matches major Italian and European rail & long-distance coach operators accurately', () => {
    expect(resolveOperatorLogo({ vehicleType: 'train', operator: 'Italo NTV', callsign: 'Italo 8111' })?.key).toBe('italo');
    expect(resolveOperatorLogo({ vehicleType: 'train', operator: 'Trenitalia', callsign: 'FR 9624' })?.key).toBe('frecciarossa');
    expect(resolveOperatorLogo({ vehicleType: 'train', operator: 'Trenitalia France', source: 'fr-trenitalia', callsign: 'Frecciarossa 9292' })?.key).toBe('frecciarossa');
    expect(resolveOperatorLogo({ vehicleType: 'train', operator: 'Trenitalia', callsign: 'IC 510' })?.key).toBe('intercity');
    expect(resolveOperatorLogo({ vehicleType: 'train', operator: 'Trenord', callsign: 'R 2415' })?.key).toBe('trenord');
    expect(resolveOperatorLogo({ vehicleType: 'train', operator: 'Trenitalia', line: 'REG', callsign: 'REG 2024' })?.key).toBe('regionale');
    expect(resolveOperatorLogo({ vehicleType: 'bus', operator: 'FlixBus', source: 'europa-flixbus' })?.key).toBe('flixbus');
    expect(resolveOperatorLogo({ vehicleType: 'train', operator: 'SBB CFF FFS', callsign: 'EC 37' })?.key).toBe('sbb');
    expect(resolveOperatorLogo({ vehicleType: 'train', operator: 'Deutsche Bahn', source: 'de-db-fv', callsign: 'ICE 70' })?.key).toBe('db');
    expect(resolveOperatorLogo({ vehicleType: 'train', operator: 'ÖBB', callsign: 'RJ 84' })?.key).toBe('obb');
    expect(resolveOperatorLogo({ vehicleType: 'train', operator: 'SNCF', source: 'fr-sncf', line: 'TGV', callsign: 'TGV INOUI 6205' })?.key).toBe('tgv');
    expect(resolveOperatorLogo({ vehicleType: 'train', operator: 'SNCF', source: 'fr-sncf', line: 'OUIGO', callsign: 'OUIGO 7812' })?.key).toBe('ouigo');
    expect(resolveOperatorLogo({ vehicleType: 'train', operator: 'SNCF', source: 'fr-sncf', line: 'Lyria', callsign: 'TGV Lyria 9211' })?.key).toBe('lyria');
    expect(resolveOperatorLogo({ vehicleType: 'train', operator: 'SNCF', source: 'fr-sncf', line: 'TER', callsign: 'TER 873105' })?.key).toBe('sncf');
    expect(resolveOperatorLogo({ vehicleType: 'train', operator: 'Transilien / RER', source: 'fr-transilien', line: 'C', callsign: 'RER C' })?.key).toBe('rer');
    expect(resolveOperatorLogo({ vehicleType: 'train', operator: 'Eurostar', source: 'eu-eurostar', line: 'ES 9002', callsign: 'Eurostar 9002' })?.key).toBe('eurostar');
    expect(resolveOperatorLogo({ vehicleType: 'train', operator: 'Renfe', source: 'es-renfe', line: 'C5', callsign: 'Renfe C5' })?.key).toBe('renfe');
    expect(resolveOperatorLogo({ vehicleType: 'train', operator: 'NMBS/SNCB', source: 'be-sncb', line: 'IC', callsign: 'IC 12764' })?.key).toBe('sncb');
    expect(resolveOperatorLogo({ vehicleType: 'train', operator: 'VR Group', source: 'fi-vr', line: 'IC 23', callsign: 'VR IC 23' })?.key).toBe('vr');

    expect(resolveRailServiceLabel({ vehicleType: 'train', source: 'fr-sncf', callsign: 'TGV INOUI 6205' })).toBe('TGV INOUI');
    expect(resolveRailServiceLabel({ vehicleType: 'train', source: 'eu-eurostar', callsign: 'Eurostar 9002' })).toBe('Eurostar');
    expect(resolveRailServiceLabel({ vehicleType: 'train', source: 'de-db-fv', callsign: 'ICE 70' })).toBe('ICE');
  });

  it('does not leak cross-border station feedId (e.g. Torino Porta Nuova fr-sncf) onto Italian trains', () => {
    expect(
      resolveOperatorLogo({
        vehicleType: 'train',
        operator: 'Trenitalia',
        source: 'italia-trenitalia',
        feedId: 'fr-sncf',
        line: 'RV',
      })?.key,
    ).toBe('regionale');
    expect(
      resolveOperatorLogo({
        vehicleType: 'train',
        feedId: 'fr-sncf',
        line: 'SFM',
      })?.key,
    ).toBe('regionale');
    expect(
      resolveOperatorLogo({
        vehicleType: 'train',
        feedId: 'fr-sncf',
        line: 'SFM3',
      })?.key,
    ).toBe('regionale');
    expect(
      resolveOperatorLogo({
        vehicleType: 'train',
        feedId: 'fr-sncf',
        line: 'ICN',
      })?.key,
    ).toBe('intercity');
    expect(
      resolveOperatorLogo({
        vehicleType: 'train',
        feedId: 'fr-sncf',
        line: 'FR',
      })?.key,
    ).toBe('frecciarossa');
    expect(
      resolveOperatorLogo({
        vehicleType: 'train',
        operator: 'Trenitalia',
        source: 'italia-trenitalia',
        feedId: 'fr-sncf',
        line: '9999',
      })?.key,
    ).toBe('trenitalia');
    expect(
      resolveOperatorLogo({
        vehicleType: 'train',
        operator: 'SNCF',
        source: 'fr-sncf',
        feedId: 'fr-sncf',
        line: 'TGV',
      })?.key,
    ).toBe('tgv');
    expect(
      resolveOperatorLogo({
        vehicleType: 'train',
        feedId: 'fr-sncf',
        line: '9240',
      })?.key,
    ).toBe('sncf');
  });

  it('never leaks Italo or foreign rail logos onto Italian regional trains', () => {
    expect(
      resolveOperatorLogo({
        vehicleType: 'train',
        line: 'REG 2024',
        source: 'italia-italo',
        feedId: 'italia-italo',
      })?.key,
    ).toBe('regionale');
    expect(
      resolveOperatorLogo({
        vehicleType: 'train',
        line: 'RV 2012',
        source: 'italia-italo',
        feedId: 'italia-italo',
      })?.key,
    ).toBe('regionale');
    expect(
      resolveOperatorLogo({
        vehicleType: 'train',
        line: 'R 10432',
        source: 'italia-italo',
        feedId: 'italia-italo',
      })?.key,
    ).toBe('regionale');
    expect(
      resolveOperatorLogo({
        vehicleType: 'train',
        operator: 'Trenitalia',
        callsign: 'R 4120 VR',
        line: 'R 4120',
      })?.key,
    ).toBe('regionale');
    expect(
      resolveOperatorLogo({
        vehicleType: 'train',
        operator: 'Trenitalia',
        callsign: 'REG 1234',
        routeId: 'ventv_01',
      })?.key,
    ).toBe('regionale');
    expect(
      resolveRailServiceLabel({
        vehicleType: 'train',
        line: 'RV 2012',
        feedId: 'italia-italo',
      }),
    ).toBe('Regionale Veloce');
  });

  it('resolves official fuel brand logo paths for uploaded PNG badges', () => {
    expect(matchFuelBrandKey('Agip Eni')).toBe('eni');
    expect(matchFuelBrandKey('Agip')).toBe('agip');
    expect(matchFuelBrandKey('Q8 Easy')).toBe('q8');
    expect(matchFuelBrandKey('Api-Ip')).toBe('ip');
    expect(matchFuelBrandKey('Esso')).toBe('esso');
    expect(matchFuelBrandKey('Tamoil')).toBe('tamoil');

    expect(resolveFuelBrandSpriteId('Agip')).toBe('fuel:brand:agip');
    expect(resolveFuelBrandSpriteId('Tamoil')).toBe('fuel:brand:tamoil');

    for (const key of ['eni', 'agip', 'q8', 'ip', 'esso', 'tamoil'] as const) {
      expect(getFuelBrandLogoPath(key)).toBe(`/fuel-brands/${key}.png`);
    }
    expect(getFuelBrandLogoPath('shell')).toBeNull();
  });

  it('resolves A->B leg operator logos, metro line colors, and sharing brands', () => {
    const fr = resolveTripLegVisual({
      mode: 'transit',
      vehicleType: 'train',
      operator: 'Trenitalia',
      line: 'Frecciarossa',
      source: 'italia-trenitalia',
    });
    expect(fr.logo?.key).toBe('frecciarossa');
    expect(fr.lineCode).toBe('Frecciarossa');

    const atmM1 = resolveTripLegVisual({
      mode: 'transit',
      vehicleType: 'metro',
      operator: 'ATM Milano',
      line: '1',
      source: 'milano-atm',
    });
    expect(atmM1.logo?.key).toBe('atm');
    expect(atmM1.lineCode).toBe('M1');
    expect(atmM1.lineBg).toBe('#E11D48');

    const flix = resolveTripLegVisual({
      mode: 'transit',
      vehicleType: 'bus',
      operator: 'FlixBus',
      line: 'FlixBus 7410',
      source: 'europa-flixbus',
    });
    expect(flix.logo?.key).toBe('flixbus');
    expect(flix.lineCode).toBe('7410');

    const lime = resolveTripLegVisual({
      mode: 'micromobility',
      operator: 'Lime',
      line: 'E-Bike Lime',
    });
    expect(lime.sharingBrand?.name).toBe('Lime');
    expect(lime.lineCode).toBe('Lime');
    expect(flix.lineBg).toBe('#68C700');
  });

  it('resolves country/city metro SVG icons and company-branded roadmap colors', () => {
    expect(resolveMetroLineVisual({ line: 'M2', feedId: 'milano-atm' })?.iconUrl).toBe(
      '/metroIcons/it/milano-m2.svg',
    );
    expect(resolveMetroLineVisual({ line: 'MEA', feedId: 'roma-metro' })?.iconUrl).toBe(
      '/metroIcons/it/roma-a.svg',
    );
    expect(resolveMetroLineVisual({ line: 'MEB1', feedId: 'roma-metro' })?.iconUrl).toBe(
      '/metroIcons/it/roma-b1.svg',
    );
    expect(resolveMetroLineVisual({ line: 'M1', feedId: 'torino-metro' })?.iconUrl).toBe(
      '/metroIcons/it/torino-m1.svg',
    );
    expect(
      resolveMetroLineVisual({ line: 'L6', vehicleType: 'metro', feedId: 'napoli-anm' })?.iconUrl,
    ).toBe('/metroIcons/it/napoli-l6.svg');
    expect(
      resolveMetroLineVisual({ line: 'MM', vehicleType: 'metro', feedId: 'genova-amt' })?.iconUrl,
    ).toBe('/metroIcons/it/genova-m.svg');

    // Operator roadmap branding: SNCF purple, FlixBus green, Regionale teal, M3 yellow with dark text
    expect(
      resolveRoadmapColor({
        vehicleType: 'train',
        operator: 'SNCF',
        source: 'fr-sncf',
        callsign: 'TER 86019',
      }),
    ).toEqual({ hex: '#82005E', fgHex: '#FFFFFF' });

    expect(
      resolveRoadmapColor({
        vehicleType: 'bus',
        operator: 'FlixBus',
        source: 'europa-flixbus',
      }),
    ).toEqual({ hex: '#68C700', fgHex: '#111827' });

    expect(
      resolveRoadmapColor({
        vehicleType: 'metro',
        line: 'M3',
        feedId: 'milano-atm',
      }),
    ).toEqual({ hex: '#F5B301', fgHex: '#111827' });

    // Torino has only Line 1 -> always red (#D92027) whether tagged 1, M1, METRO or 1U
    expect(
      resolveRoadmapColor({
        vehicleType: 'metro',
        line: 'METRO',
        feedId: 'torino-metro',
      }),
    ).toEqual({ hex: '#D92027', fgHex: '#FFFFFF' });
    expect(
      resolveRoadmapColor({
        vehicleType: 'metro',
        line: '1U',
        feedId: 'torino-metro',
      }),
    ).toEqual({ hex: '#D92027', fgHex: '#FFFFFF' });
  });

  it('resolves Italian & European city bus/tram operator logos and brand roadmap colors', () => {
    const gtt = resolveOperatorLogo({
      vehicleType: 'bus',
      feedId: 'torino-gtt',
      line: '63',
    });
    expect(gtt?.key).toBe('gtt');
    expect(gtt?.iconUrl).toBe('/icons/operators/gtt.svg');
    expect(
      resolveRoadmapColor({ vehicleType: 'bus', feedId: 'torino-gtt', line: '63' }),
    ).toEqual({ hex: '#00529F', fgHex: '#FFFFFF' });

    const tper = resolveOperatorLogo({
      vehicleType: 'bus',
      feedId: 'bologna-tper',
      line: '20',
    });
    expect(tper?.key).toBe('tper');
    expect(tper?.iconUrl).toBe('/icons/operators/tper.svg');
    expect(
      resolveRoadmapColor({ vehicleType: 'tram', feedId: 'bologna-tper', line: '20' }),
    ).toEqual({ hex: '#ED192D', fgHex: '#FFFFFF' });

    const toscana = resolveOperatorLogo({
      vehicleType: 'bus',
      feedId: 'firenze-toscana',
      line: '17',
    });
    expect(toscana?.key).toBe('autolinee_toscane');
    expect(toscana?.iconUrl).toBe('/icons/operators/autolinee-toscane.svg');
    expect(
      resolveRoadmapColor({ vehicleType: 'bus', feedId: 'firenze-toscana', line: '17' }),
    ).toEqual({ hex: '#149B7A', fgHex: '#FFFFFF' });

    expect(
      resolveRoadmapColor({ vehicleType: 'tram', feedId: 'venezia-actv-terra', line: 'T1' }),
    ).toEqual({ hex: '#0058A5', fgHex: '#FFFFFF' });

    expect(
      resolveRoadmapColor({ vehicleType: 'tram', feedId: 'helsinki-hsl', line: '4' }),
    ).toEqual({ hex: '#00985F', fgHex: '#FFFFFF' });

    const seta = resolveOperatorLogo({
      vehicleType: 'bus',
      feedId: 'modena-seta',
      line: '7',
    });
    expect(seta?.key).toBe('seta');
    expect(seta?.iconUrl).toBe('');
    expect(
      resolveRoadmapColor({ vehicleType: 'bus', feedId: 'modena-seta', line: '7' }),
    ).toEqual({ hex: '#005CA9', fgHex: '#FFFFFF' });
  });
});
