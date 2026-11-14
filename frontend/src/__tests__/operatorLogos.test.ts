import { describe, expect, it } from 'vitest';
import { CATEGORY_THEMES } from '../config/theme';
import {
  resolveOperatorLogo,
  resolveRailServiceLabel,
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
  });
});
