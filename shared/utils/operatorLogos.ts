import { CATEGORY_THEMES } from '../config/theme';
import type { VehicleType } from '../types';
import { resolveMetroLineVisual, type MetroLineVisual } from './metroVisuals';

export type OperatorLogoKey =
  | 'italo'
  | 'frecciarossa'
  | 'intercity'
  | 'trenord'
  | 'regionale'
  | 'trenitalia'
  | 'flixbus'
  | 'sbb'
  | 'db'
  | 'obb'
  | 'sncf'
  | 'tgv'
  | 'ouigo'
  | 'lyria'
  | 'rer'
  | 'eurostar'
  | 'renfe'
  | 'sncb'
  | 'vr'
  | 'gtt'
  | 'atm'
  | 'atac'
  | 'tper'
  | 'autolinee_toscane'
  | 'actv'
  | 'anm'
  | 'amt'
  | 'cotral'
  | 'trentino_trasporti'
  | 'amtab'
  | 'arriva'
  | 'tplfvg'
  | 'tep'
  | 'busitalia'
  | 'amts'
  | 'atm_messina'
  | 'seta'
  | 'start_romagna'
  | 'autoguidovie'
  | 'brescia_trasporti'
  | 'ctm'
  | 'atv'
  | 'asf'
  | 'apam'
  | 'sta'
  | 'contram'
  | 'grandabus'
  | 'bus_company'
  | 'gunetto'
  | 'giachino'
  | 'nuova_benese'
  | 'sac_cuneo'
  | 'saar_cuneo'
  | 'sav_autolinee'
  | 'giors'
  | 'actp'
  | 'valle_pesio'
  | 'miccolis'
  | 'calabria_tpl'
  | 'hsl'
  | 'mbta'
  | 'tfl'
  | 'metro_it';

export interface OperatorLogoInfo {
  key: OperatorLogoKey;
  label: string;
  shortCode: string;
  ringColor: string;
  mainColor: string;
  crownColor: string;
  roadmapColor: string;
  roadmapTextColor: string;
  iconUrl: string;
  isRailOrCoach: boolean;
}

export const OPERATOR_LOGOS: Record<OperatorLogoKey, OperatorLogoInfo> = {
  italo: {
    key: 'italo',
    label: 'Italo',
    shortCode: 'IT',
    ringColor: '#7F1D1D',
    mainColor: '#7F1D1D',
    crownColor: '#991B1B',
    roadmapColor: '#8B1538',
    roadmapTextColor: '#FFFFFF',
    iconUrl: '/icons/operators/italo.png',
    isRailOrCoach: true,
  },
  frecciarossa: {
    key: 'frecciarossa',
    label: 'Frecciarossa',
    shortCode: 'FR',
    ringColor: '#E30613',
    mainColor: '#E30613',
    crownColor: '#B91C1C',
    roadmapColor: '#E30613',
    roadmapTextColor: '#FFFFFF',
    iconUrl: '/icons/operators/frecciarossa.png',
    isRailOrCoach: true,
  },
  intercity: {
    key: 'intercity',
    label: 'Intercity',
    shortCode: 'IC',
    ringColor: '#18181B',
    mainColor: '#18181B',
    crownColor: '#3F3F46',
    roadmapColor: '#27272A',
    roadmapTextColor: '#FFFFFF',
    iconUrl: '/icons/operators/intercity.png',
    isRailOrCoach: true,
  },
  trenord: {
    key: 'trenord',
    label: 'Trenord',
    shortCode: 'TN',
    ringColor: '#15803D',
    mainColor: '#15803D',
    crownColor: '#166534',
    roadmapColor: '#15803D',
    roadmapTextColor: '#FFFFFF',
    iconUrl: '/icons/operators/trenord.png',
    isRailOrCoach: true,
  },
  regionale: {
    key: 'regionale',
    label: 'Regionale',
    shortCode: 'REG',
    ringColor: '#006B6B',
    mainColor: '#FFFFFF',
    crownColor: '#E30613',
    roadmapColor: '#006B6B',
    roadmapTextColor: '#FFFFFF',
    iconUrl: '/icons/operators/regionale.png',
    isRailOrCoach: true,
  },
  trenitalia: {
    key: 'trenitalia',
    label: 'Trenitalia',
    shortCode: 'TI',
    ringColor: '#006B6B',
    mainColor: '#FFFFFF',
    crownColor: '#E30613',
    roadmapColor: '#006B6B',
    roadmapTextColor: '#FFFFFF',
    iconUrl: '/icons/operators/trenitalia.png',
    isRailOrCoach: true,
  },
  flixbus: {
    key: 'flixbus',
    label: 'FlixBus',
    shortCode: 'FB',
    ringColor: '#73D700',
    mainColor: '#73D700',
    crownColor: '#84CC16',
    roadmapColor: '#68C700',
    roadmapTextColor: '#111827',
    iconUrl: '/icons/operators/flixbus.png',
    isRailOrCoach: true,
  },
  sbb: {
    key: 'sbb',
    label: 'SBB CFF FFS',
    shortCode: 'SBB',
    ringColor: '#DC2626',
    mainColor: '#DC2626',
    crownColor: '#EF4444',
    roadmapColor: '#EB0000',
    roadmapTextColor: '#FFFFFF',
    iconUrl: '/icons/operators/sbb.png',
    isRailOrCoach: true,
  },
  db: {
    key: 'db',
    label: 'Deutsche Bahn',
    shortCode: 'DB',
    ringColor: '#DC2626',
    mainColor: '#DC2626',
    crownColor: '#EF4444',
    roadmapColor: '#EC0016',
    roadmapTextColor: '#FFFFFF',
    iconUrl: '/icons/operators/db.png',
    isRailOrCoach: true,
  },
  obb: {
    key: 'obb',
    label: 'ÖBB',
    shortCode: 'ÖBB',
    ringColor: '#B91C1C',
    mainColor: '#B91C1C',
    crownColor: '#DC2626',
    roadmapColor: '#B91C1C',
    roadmapTextColor: '#FFFFFF',
    iconUrl: '/icons/operators/obb.png',
    isRailOrCoach: true,
  },
  tgv: {
    key: 'tgv',
    label: 'TGV INOUI',
    shortCode: 'TGV',
    ringColor: '#8B0042',
    mainColor: '#8B0042',
    crownColor: '#A61C58',
    roadmapColor: '#8B0042',
    roadmapTextColor: '#FFFFFF',
    iconUrl: '/icons/operators/tgv.png',
    isRailOrCoach: true,
  },
  ouigo: {
    key: 'ouigo',
    label: 'OUIGO',
    shortCode: 'OUIGO',
    ringColor: '#E5006D',
    mainColor: '#00A1DE',
    crownColor: '#E5006D',
    roadmapColor: '#009CDE',
    roadmapTextColor: '#FFFFFF',
    iconUrl: '/icons/operators/ouigo.png',
    isRailOrCoach: true,
  },
  lyria: {
    key: 'lyria',
    label: 'TGV Lyria',
    shortCode: 'LYRIA',
    ringColor: '#E30613',
    mainColor: '#E30613',
    crownColor: '#B91C1C',
    roadmapColor: '#C8102E',
    roadmapTextColor: '#FFFFFF',
    iconUrl: '/icons/operators/lyria.png',
    isRailOrCoach: true,
  },
  eurostar: {
    key: 'eurostar',
    label: 'Eurostar',
    shortCode: 'ES',
    ringColor: '#00286A',
    mainColor: '#00286A',
    crownColor: '#1D4ED8',
    roadmapColor: '#00286A',
    roadmapTextColor: '#FFFFFF',
    iconUrl: '/icons/operators/eurostar.png',
    isRailOrCoach: true,
  },
  sncf: {
    key: 'sncf',
    label: 'SNCF',
    shortCode: 'SNCF',
    ringColor: '#82005E',
    mainColor: '#C9003C',
    crownColor: '#82005E',
    roadmapColor: '#82005E',
    roadmapTextColor: '#FFFFFF',
    iconUrl: '/icons/operators/sncf.png',
    isRailOrCoach: true,
  },
  rer: {
    key: 'rer',
    label: 'RER / Transilien',
    shortCode: 'RER',
    ringColor: '#1B3C73',
    mainColor: '#1B3C73',
    crownColor: '#2563EB',
    roadmapColor: '#1B3C73',
    roadmapTextColor: '#FFFFFF',
    iconUrl: '/icons/operators/rer.png',
    isRailOrCoach: true,
  },
  renfe: {
    key: 'renfe',
    label: 'Renfe',
    shortCode: 'RENFE',
    ringColor: '#7E1B6E',
    mainColor: '#7E1B6E',
    crownColor: '#9D174D',
    roadmapColor: '#7E1B6E',
    roadmapTextColor: '#FFFFFF',
    iconUrl: '/icons/operators/renfe.png',
    isRailOrCoach: true,
  },
  sncb: {
    key: 'sncb',
    label: 'SNCB / NMBS',
    shortCode: 'NMBS',
    ringColor: '#005CA9',
    mainColor: '#005CA9',
    crownColor: '#0284C7',
    roadmapColor: '#005CA9',
    roadmapTextColor: '#FFFFFF',
    iconUrl: '/icons/operators/sncb.png',
    isRailOrCoach: true,
  },
  vr: {
    key: 'vr',
    label: 'VR Group',
    shortCode: 'VR',
    ringColor: '#46A518',
    mainColor: '#46A518',
    crownColor: '#16A34A',
    roadmapColor: '#46A518',
    roadmapTextColor: '#FFFFFF',
    iconUrl: '/icons/operators/vr.png',
    isRailOrCoach: true,
  },
  gtt: {
    key: 'gtt',
    label: 'GTT Torino',
    shortCode: 'GTT',
    ringColor: '#00529F',
    mainColor: '#00529F',
    crownColor: '#FFF608',
    roadmapColor: '#00529F',
    roadmapTextColor: '#FFFFFF',
    iconUrl: '/icons/operators/gtt.svg',
    isRailOrCoach: false,
  },
  atm: {
    key: 'atm',
    label: 'ATM Milano',
    shortCode: 'ATM',
    ringColor: '#EA580C',
    mainColor: '#EA580C',
    crownColor: '#F97316',
    roadmapColor: '#EA580C',
    roadmapTextColor: '#FFFFFF',
    iconUrl: '/icons/operators/atm.png',
    isRailOrCoach: false,
  },
  atac: {
    key: 'atac',
    label: 'ATAC Roma',
    shortCode: 'ATAC',
    ringColor: '#B91C1C',
    mainColor: '#B91C1C',
    crownColor: '#DC2626',
    roadmapColor: '#9B1C1C',
    roadmapTextColor: '#FFFFFF',
    iconUrl: '/icons/operators/atac.png',
    isRailOrCoach: false,
  },
  tper: {
    key: 'tper',
    label: 'TPER Bologna',
    shortCode: 'TPER',
    ringColor: '#ED192D',
    mainColor: '#ED192D',
    crownColor: '#B91C1C',
    roadmapColor: '#ED192D',
    roadmapTextColor: '#FFFFFF',
    iconUrl: '/icons/operators/tper.svg',
    isRailOrCoach: false,
  },
  autolinee_toscane: {
    key: 'autolinee_toscane',
    label: 'Autolinee Toscane',
    shortCode: 'AT',
    ringColor: '#149B7A',
    mainColor: '#24B492',
    crownColor: '#2745A1',
    roadmapColor: '#149B7A',
    roadmapTextColor: '#FFFFFF',
    iconUrl: '/icons/operators/autolinee-toscane.svg',
    isRailOrCoach: false,
  },
  actv: {
    key: 'actv',
    label: 'ACTV Venezia',
    shortCode: 'ACTV',
    ringColor: '#0058A5',
    mainColor: '#0058A5',
    crownColor: '#009B66',
    roadmapColor: '#0058A5',
    roadmapTextColor: '#FFFFFF',
    iconUrl: '/icons/operators/actv.svg',
    isRailOrCoach: false,
  },
  anm: {
    key: 'anm',
    label: 'ANM Napoli',
    shortCode: 'ANM',
    ringColor: '#292767',
    mainColor: '#292767',
    crownColor: '#F89A29',
    roadmapColor: '#292767',
    roadmapTextColor: '#FFFFFF',
    iconUrl: '/icons/operators/anm.svg',
    isRailOrCoach: false,
  },
  amt: {
    key: 'amt',
    label: 'AMT Genova',
    shortCode: 'AMT',
    ringColor: '#0079C2',
    mainColor: '#0079C2',
    crownColor: '#F78F1E',
    roadmapColor: '#0079C2',
    roadmapTextColor: '#FFFFFF',
    iconUrl: '/icons/operators/amt.svg',
    isRailOrCoach: false,
  },
  cotral: {
    key: 'cotral',
    label: 'Cotral Lazio',
    shortCode: 'COTRAL',
    ringColor: '#0077B3',
    mainColor: '#0077B3',
    crownColor: '#F28E00',
    roadmapColor: '#0077B3',
    roadmapTextColor: '#FFFFFF',
    iconUrl: '/icons/operators/cotral.svg',
    isRailOrCoach: false,
  },
  trentino_trasporti: {
    key: 'trentino_trasporti',
    label: 'Trentino Trasporti',
    shortCode: 'TT',
    ringColor: '#0072A8',
    mainColor: '#0092D0',
    crownColor: '#83B81A',
    roadmapColor: '#0072A8',
    roadmapTextColor: '#FFFFFF',
    iconUrl: '/icons/operators/trentino-trasporti.svg',
    isRailOrCoach: false,
  },
  amtab: {
    key: 'amtab',
    label: 'AMTAB Bari',
    shortCode: 'AMTAB',
    ringColor: '#203472',
    mainColor: '#203472',
    crownColor: '#1E40AF',
    roadmapColor: '#203472',
    roadmapTextColor: '#FFFFFF',
    iconUrl: '/icons/operators/amtab.svg',
    isRailOrCoach: false,
  },
  arriva: {
    key: 'arriva',
    label: 'Arriva Italia',
    shortCode: 'ARRIVA',
    ringColor: '#007A87',
    mainColor: '#007A87',
    crownColor: '#0F766E',
    roadmapColor: '#007A87',
    roadmapTextColor: '#FFFFFF',
    iconUrl: '/icons/operators/arriva.svg',
    isRailOrCoach: false,
  },
  tplfvg: {
    key: 'tplfvg',
    label: 'TPL FVG',
    shortCode: 'FVG',
    ringColor: '#008896',
    mainColor: '#008896',
    crownColor: '#0E7490',
    roadmapColor: '#008896',
    roadmapTextColor: '#FFFFFF',
    iconUrl: '/icons/operators/tplfvg.svg',
    isRailOrCoach: false,
  },
  tep: {
    key: 'tep',
    label: 'TEP Parma',
    shortCode: 'TEP',
    ringColor: '#1152BA',
    mainColor: '#1152BA',
    crownColor: '#1D4ED8',
    roadmapColor: '#1152BA',
    roadmapTextColor: '#FFFFFF',
    iconUrl: '/icons/operators/tep.svg',
    isRailOrCoach: false,
  },
  busitalia: {
    key: 'busitalia',
    label: 'Busitalia',
    shortCode: 'BUSIT',
    ringColor: '#006664',
    mainColor: '#006664',
    crownColor: '#DD052B',
    roadmapColor: '#006664',
    roadmapTextColor: '#FFFFFF',
    iconUrl: '/icons/operators/busitalia.svg',
    isRailOrCoach: false,
  },
  amts: {
    key: 'amts',
    label: 'AMTS Catania',
    shortCode: 'AMTS',
    ringColor: '#D42427',
    mainColor: '#D42427',
    crownColor: '#266295',
    roadmapColor: '#D42427',
    roadmapTextColor: '#FFFFFF',
    iconUrl: '/icons/operators/amts.svg',
    isRailOrCoach: false,
  },
  atm_messina: {
    key: 'atm_messina',
    label: 'ATM Messina',
    shortCode: 'ATM ME',
    ringColor: '#E54F43',
    mainColor: '#E54F43',
    crownColor: '#F0E830',
    roadmapColor: '#E54F43',
    roadmapTextColor: '#FFFFFF',
    iconUrl: '/icons/operators/atm-messina.svg',
    isRailOrCoach: false,
  },
  seta: {
    key: 'seta',
    label: 'SETA Emilia',
    shortCode: 'SETA',
    ringColor: '#005CA9',
    mainColor: '#005CA9',
    crownColor: '#0284C7',
    roadmapColor: '#005CA9',
    roadmapTextColor: '#FFFFFF',
    iconUrl: '',
    isRailOrCoach: false,
  },
  start_romagna: {
    key: 'start_romagna',
    label: 'Start Romagna',
    shortCode: 'START',
    ringColor: '#005CA9',
    mainColor: '#005CA9',
    crownColor: '#2563EB',
    roadmapColor: '#005CA9',
    roadmapTextColor: '#FFFFFF',
    iconUrl: '',
    isRailOrCoach: false,
  },
  autoguidovie: {
    key: 'autoguidovie',
    label: 'Autoguidovie',
    shortCode: 'AGI',
    ringColor: '#005CA9',
    mainColor: '#005CA9',
    crownColor: '#1D4ED8',
    roadmapColor: '#005CA9',
    roadmapTextColor: '#FFFFFF',
    iconUrl: '',
    isRailOrCoach: false,
  },
  brescia_trasporti: {
    key: 'brescia_trasporti',
    label: 'Brescia Trasporti',
    shortCode: 'BS',
    ringColor: '#0072CE',
    mainColor: '#0072CE',
    crownColor: '#0284C7',
    roadmapColor: '#0072CE',
    roadmapTextColor: '#FFFFFF',
    iconUrl: '',
    isRailOrCoach: false,
  },
  ctm: {
    key: 'ctm',
    label: 'CTM Cagliari',
    shortCode: 'CTM',
    ringColor: '#0072CE',
    mainColor: '#0072CE',
    crownColor: '#F59E0B',
    roadmapColor: '#0072CE',
    roadmapTextColor: '#FFFFFF',
    iconUrl: '',
    isRailOrCoach: false,
  },
  atv: {
    key: 'atv',
    label: 'ATV Verona',
    shortCode: 'ATV',
    ringColor: '#006847',
    mainColor: '#006847',
    crownColor: '#15803D',
    roadmapColor: '#006847',
    roadmapTextColor: '#FFFFFF',
    iconUrl: '',
    isRailOrCoach: false,
  },
  asf: {
    key: 'asf',
    label: 'ASF Como',
    shortCode: 'ASF',
    ringColor: '#0066B3',
    mainColor: '#0066B3',
    crownColor: '#0284C7',
    roadmapColor: '#0066B3',
    roadmapTextColor: '#FFFFFF',
    iconUrl: '',
    isRailOrCoach: false,
  },
  apam: {
    key: 'apam',
    label: 'APAM Mantova',
    shortCode: 'APAM',
    ringColor: '#D92027',
    mainColor: '#D92027',
    crownColor: '#B91C1C',
    roadmapColor: '#D92027',
    roadmapTextColor: '#FFFFFF',
    iconUrl: '',
    isRailOrCoach: false,
  },
  sta: {
    key: 'sta',
    label: 'Südtirolmobil',
    shortCode: 'STA',
    ringColor: '#1D3557',
    mainColor: '#1D3557',
    crownColor: '#D52B1E',
    roadmapColor: '#1D3557',
    roadmapTextColor: '#FFFFFF',
    iconUrl: '',
    isRailOrCoach: false,
  },
  contram: {
    key: 'contram',
    label: 'Contram Marche',
    shortCode: 'CONTRAM',
    ringColor: '#005B9A',
    mainColor: '#005B9A',
    crownColor: '#0284C7',
    roadmapColor: '#005B9A',
    roadmapTextColor: '#FFFFFF',
    iconUrl: '',
    isRailOrCoach: false,
  },
  grandabus: {
    key: 'grandabus',
    label: 'GrandaBus',
    shortCode: 'GB',
    ringColor: '#005CA9',
    mainColor: '#005CA9',
    crownColor: '#E30613',
    roadmapColor: '#005CA9',
    roadmapTextColor: '#FFFFFF',
    iconUrl: '/icons/operators/grandabus.png',
    isRailOrCoach: false,
  },
  bus_company: {
    key: 'bus_company',
    label: 'Bus Company',
    shortCode: 'BC',
    ringColor: '#005CA9',
    mainColor: '#005CA9',
    crownColor: '#E30613',
    roadmapColor: '#005CA9',
    roadmapTextColor: '#FFFFFF',
    iconUrl: '',
    isRailOrCoach: false,
  },
  gunetto: {
    key: 'gunetto',
    label: 'Gunetto Autolinee',
    shortCode: 'GUN',
    ringColor: '#0F4C81',
    mainColor: '#0F4C81',
    crownColor: '#F59E0B',
    roadmapColor: '#0F4C81',
    roadmapTextColor: '#FFFFFF',
    iconUrl: '/icons/operators/gunetto.png',
    isRailOrCoach: false,
  },
  giachino: {
    key: 'giachino',
    label: 'Autolinee Giachino',
    shortCode: 'GIA',
    ringColor: '#1E3A8A',
    mainColor: '#1E3A8A',
    crownColor: '#38BDF8',
    roadmapColor: '#1E3A8A',
    roadmapTextColor: '#FFFFFF',
    iconUrl: '/icons/operators/giachino.png',
    isRailOrCoach: false,
  },
  nuova_benese: {
    key: 'nuova_benese',
    label: 'Nuova Benese',
    shortCode: 'BEN',
    ringColor: '#047857',
    mainColor: '#047857',
    crownColor: '#10B981',
    roadmapColor: '#047857',
    roadmapTextColor: '#FFFFFF',
    iconUrl: '/icons/operators/nuova_benese.png',
    isRailOrCoach: false,
  },
  sac_cuneo: {
    key: 'sac_cuneo',
    label: 'S.A.C.',
    shortCode: 'SAC',
    ringColor: '#005A9C',
    mainColor: '#005A9C',
    crownColor: '#38BDF8',
    roadmapColor: '#005A9C',
    roadmapTextColor: '#FFFFFF',
    iconUrl: '/icons/operators/sac_cuneo.jpg',
    isRailOrCoach: false,
  },
  saar_cuneo: {
    key: 'saar_cuneo',
    label: 'Nuova S.A.A.R.',
    shortCode: 'SAAR',
    ringColor: '#0369A1',
    mainColor: '#0369A1',
    crownColor: '#7DD3FC',
    roadmapColor: '#0369A1',
    roadmapTextColor: '#FFFFFF',
    iconUrl: '',
    isRailOrCoach: false,
  },
  sav_autolinee: {
    key: 'sav_autolinee',
    label: 'SAV Autolinee',
    shortCode: 'SAV',
    ringColor: '#1D4ED8',
    mainColor: '#1D4ED8',
    crownColor: '#60A5FA',
    roadmapColor: '#1D4ED8',
    roadmapTextColor: '#FFFFFF',
    iconUrl: '',
    isRailOrCoach: false,
  },
  giors: {
    key: 'giors',
    label: 'Giors',
    shortCode: 'GIO',
    ringColor: '#334155',
    mainColor: '#334155',
    crownColor: '#94A3B8',
    roadmapColor: '#334155',
    roadmapTextColor: '#FFFFFF',
    iconUrl: '',
    isRailOrCoach: false,
  },
  actp: {
    key: 'actp',
    label: 'ACTP',
    shortCode: 'ACTP',
    ringColor: '#0E7490',
    mainColor: '#0E7490',
    crownColor: '#22D3EE',
    roadmapColor: '#0E7490',
    roadmapTextColor: '#FFFFFF',
    iconUrl: '',
    isRailOrCoach: false,
  },
  valle_pesio: {
    key: 'valle_pesio',
    label: 'Valle Pesio',
    shortCode: 'VP',
    ringColor: '#15803D',
    mainColor: '#15803D',
    crownColor: '#4ADE80',
    roadmapColor: '#15803D',
    roadmapTextColor: '#FFFFFF',
    iconUrl: '',
    isRailOrCoach: false,
  },
  miccolis: {
    key: 'miccolis',
    label: 'Miccolis',
    shortCode: 'MIC',
    ringColor: '#005A9C',
    mainColor: '#005A9C',
    crownColor: '#0284C7',
    roadmapColor: '#005A9C',
    roadmapTextColor: '#FFFFFF',
    iconUrl: '',
    isRailOrCoach: false,
  },
  calabria_tpl: {
    key: 'calabria_tpl',
    label: 'Calabria TPL',
    shortCode: 'CAL',
    ringColor: '#006B6B',
    mainColor: '#006B6B',
    crownColor: '#0F766E',
    roadmapColor: '#006B6B',
    roadmapTextColor: '#FFFFFF',
    iconUrl: '',
    isRailOrCoach: false,
  },
  hsl: {
    key: 'hsl',
    label: 'HSL Helsinki',
    shortCode: 'HSL',
    ringColor: '#007AC9',
    mainColor: '#007AC9',
    crownColor: '#00985F',
    roadmapColor: '#007AC9',
    roadmapTextColor: '#FFFFFF',
    iconUrl: '',
    isRailOrCoach: false,
  },
  mbta: {
    key: 'mbta',
    label: 'MBTA Boston',
    shortCode: 'MBTA',
    ringColor: '#18181B',
    mainColor: '#18181B',
    crownColor: '#3F3F46',
    roadmapColor: '#18181B',
    roadmapTextColor: '#FFFFFF',
    iconUrl: '/icons/operators/mbta.svg',
    isRailOrCoach: false,
  },
  tfl: {
    key: 'tfl',
    label: 'TfL London',
    shortCode: 'TfL',
    ringColor: '#000F9F',
    mainColor: '#000F9F',
    crownColor: '#E32017',
    roadmapColor: '#000F9F',
    roadmapTextColor: '#FFFFFF',
    iconUrl: '/icons/operators/tfl.svg',
    isRailOrCoach: false,
  },
  metro_it: {
    key: 'metro_it',
    label: 'Metropolitana',
    shortCode: 'M',
    ringColor: '#E31E24',
    mainColor: '#E31E24',
    crownColor: '#B91C1C',
    roadmapColor: '#E31E24',
    roadmapTextColor: '#FFFFFF',
    iconUrl: '/icons/operators/metro_it.png',
    isRailOrCoach: false,
  },
};

export interface ResolveOperatorQuery {
  vehicleType?: VehicleType;
  operator?: string;
  callsign?: string;
  line?: string;
  routeId?: string;
  source?: string;
  feedId?: string;
}

function matchOperatorInText(
  text: string,
  lineCandidates: string[],
  vehicleType?: string,
): OperatorLogoInfo | null {
  if (!text && lineCandidates.length === 0) return null;
  const isRailLike =
    vehicleType === 'train' ||
    (vehicleType !== 'bus' && vehicleType !== 'tram' && vehicleType !== 'metro');

  if (/\bitalo\b|\bntv\b|italia-italo/i.test(text)) {
    return OPERATOR_LOGOS.italo;
  }
  if (/ouigo/i.test(text)) {
    return OPERATOR_LOGOS.ouigo;
  }
  if (/lyria/i.test(text)) {
    return OPERATOR_LOGOS.lyria;
  }
  if (/\btgv\b|inoui|inoüi/i.test(text)) {
    return OPERATOR_LOGOS.tgv;
  }
  if (/eurostar|thalys|eu-eurostar/i.test(text)) {
    return OPERATOR_LOGOS.eurostar;
  }
  if (
    /frecciarossa|frecciargento|frecciabianca|fr-trenitalia/i.test(text) ||
    (isRailLike &&
      (/\b(fr|fa|fb)\s+\d/i.test(text) ||
        lineCandidates.some((c) => /^(FR|FA|FB)(?:\s+\d|$)/i.test(c))))
  ) {
    return OPERATOR_LOGOS.frecciarossa;
  }
  if (/transilien|fr-transilien|\brer\b/i.test(text)) {
    return OPERATOR_LOGOS.rer;
  }
  if (/\brenfe\b|es-renfe|cercan[ií]as|\b(ave|avlo|avant|alvia)\b/i.test(text)) {
    return OPERATOR_LOGOS.renfe;
  }
  if (/\b(sncb|nmbs)\b|be-sncb/i.test(text)) {
    return OPERATOR_LOGOS.sncb;
  }
  if (/\bvr\s*group\b|fi-vr|\bvr\s+(?:ic|s|pendolino|intercity)\b/i.test(text)) {
    return OPERATOR_LOGOS.vr;
  }
  if (/\bsncf\b|fr-sncf|\bter\b|intercit[eé]s/i.test(text)) {
    return OPERATOR_LOGOS.sncf;
  }
  if (/trenord|malpensa\s*express/i.test(text) || (vehicleType === 'train' && /\b(mxp|mpx)\b/i.test(text))) {
    return OPERATOR_LOGOS.trenord;
  }
  if (/flixbus|europa-flixbus/i.test(text)) {
    return OPERATOR_LOGOS.flixbus;
  }
  if (/\b(sbb|cff|ffs)\b/i.test(text)) {
    return OPERATOR_LOGOS.sbb;
  }
  if (/deutsche\s*bahn|\bdb\b|\b(ice|ece)\b|de-db-fv/i.test(text)) {
    return OPERATOR_LOGOS.db;
  }
  if (/\b(obb|oebb|öbb|railjet|rjx?)\b/i.test(text)) {
    return OPERATOR_LOGOS.obb;
  }
  if (
    /intercity|eurocity|euronight/i.test(text) ||
    (isRailLike && /\b(ic|icn|ec|en)\s*\d|\b(ic|icn|ec)\b/i.test(text))
  ) {
    return OPERATOR_LOGOS.intercity;
  }
  if (
    vehicleType === 'train' &&
    (/regionale/i.test(text) ||
      lineCandidates.some((c) => /^(REG|RV|SFM\d*[A-Z]?|MET|RE|R)(?:\s*\d|$)/i.test(c)) ||
      /\b(REG|RV|SFM\d*[A-Z]?)\b/i.test(lineCandidates.join(' ')))
  ) {
    return OPERATOR_LOGOS.regionale;
  }
  if (/trenitalia|italia-trenitalia|ferrovie|\brfi\b/i.test(text)) {
    return OPERATOR_LOGOS.trenitalia;
  }
  if (/\bgtt\b|torino-gtt|torino-metro/i.test(text)) {
    return OPERATOR_LOGOS.gtt;
  }
  if (/messina-atm|atm\s*messina/i.test(text)) {
    return OPERATOR_LOGOS.atm_messina;
  }
  if (/autoguidovie|milano-autoguidovie/i.test(text)) {
    return OPERATOR_LOGOS.autoguidovie;
  }
  if (/\batm\b|milano-atm/i.test(text)) {
    return OPERATOR_LOGOS.atm;
  }
  if (/\batac\b|roma-atac|roma-metro/i.test(text)) {
    return OPERATOR_LOGOS.atac;
  }
  if (/\btper\b|bologna-tper/i.test(text)) {
    return OPERATOR_LOGOS.tper;
  }
  if (/autolinee\s*toscane|firenze-toscana|firenze-at|toscana-at|at-bus/i.test(text)) {
    return OPERATOR_LOGOS.autolinee_toscane;
  }
  if (/\bactv\b|venezia-actv|venezia-vaporetti/i.test(text)) {
    return OPERATOR_LOGOS.actv;
  }
  if (/\banm\b|napoli-anm/i.test(text)) {
    return OPERATOR_LOGOS.anm;
  }
  if (/\bamt\b|genova-amt/i.test(text)) {
    return OPERATOR_LOGOS.amt;
  }
  if (/cotral|lazio-cotral/i.test(text)) {
    return OPERATOR_LOGOS.cotral;
  }
  if (/trentino[\s-]*trasporti/i.test(text)) {
    return OPERATOR_LOGOS.trentino_trasporti;
  }
  if (/amtab|bari-amtab/i.test(text)) {
    return OPERATOR_LOGOS.amtab;
  }
  if (/arriva|valledaosta-aosta/i.test(text)) {
    return OPERATOR_LOGOS.arriva;
  }
  if (/tpl\s*fvg|fvg-tplfvg/i.test(text)) {
    return OPERATOR_LOGOS.tplfvg;
  }
  if (/\btep\b|parma-tep/i.test(text)) {
    return OPERATOR_LOGOS.tep;
  }
  if (/busitalia|veneto-busitalia/i.test(text)) {
    return OPERATOR_LOGOS.busitalia;
  }
  if (/amts|catania-amts/i.test(text)) {
    return OPERATOR_LOGOS.amts;
  }
  if (/\bseta\b|(?:modena|piacenza|reggio)-seta/i.test(text)) {
    return OPERATOR_LOGOS.seta;
  }
  if (/start\s*romagna|romagna-start/i.test(text)) {
    return OPERATOR_LOGOS.start_romagna;
  }
  if (/brescia[\s-]*(?:trasporti|mobilit)/i.test(text)) {
    return OPERATOR_LOGOS.brescia_trasporti;
  }
  if (/\bctm\b|cagliari-ctm/i.test(text)) {
    return OPERATOR_LOGOS.ctm;
  }
  if (/\batv\b|verona-atv/i.test(text)) {
    return OPERATOR_LOGOS.atv;
  }
  if (/\basf\b|como-asf/i.test(text)) {
    return OPERATOR_LOGOS.asf;
  }
  if (/apam|mantova-apam/i.test(text)) {
    return OPERATOR_LOGOS.apam;
  }
  if (/s[uü]dtirol|altoadige-sta/i.test(text)) {
    return OPERATOR_LOGOS.sta;
  }
  if (/contram|marche-contram/i.test(text)) {
    return OPERATOR_LOGOS.contram;
  }
  if (/gunetto/i.test(text)) {
    return OPERATOR_LOGOS.gunetto;
  }
  if (/bus\s*company/i.test(text)) {
    return OPERATOR_LOGOS.bus_company;
  }
  if (/giachino|piemonte-giachino/i.test(text)) {
    return OPERATOR_LOGOS.giachino;
  }
  if (/nuova\s*benese/i.test(text)) {
    return OPERATOR_LOGOS.nuova_benese;
  }
  if (/nuova\s*s\.?a\.?a\.?r\.?/i.test(text)) {
    return OPERATOR_LOGOS.saar_cuneo;
  }
  if (/\bs\.?a\.?c\.?\b.*(?:autolinee|cuneo|bus)|^s\.a\.c\.$/i.test(text)) {
    return OPERATOR_LOGOS.sac_cuneo;
  }
  if (/sav\s*autolinee/i.test(text)) {
    return OPERATOR_LOGOS.sav_autolinee;
  }
  if (/\bgiors\b/i.test(text)) {
    return OPERATOR_LOGOS.giors;
  }
  if (/\bactp\b/i.test(text)) {
    return OPERATOR_LOGOS.actp;
  }
  if (/valle\s*pesio/i.test(text)) {
    return OPERATOR_LOGOS.valle_pesio;
  }
  if (/grandabus|granda\s*bus|cuneo-grandabus/i.test(text)) {
    return OPERATOR_LOGOS.grandabus;
  }
  if (/miccolis|puglia-miccolis/i.test(text)) {
    return OPERATOR_LOGOS.miccolis;
  }
  if (/calabria-tpl|tpl\s*calabria/i.test(text)) {
    return OPERATOR_LOGOS.calabria_tpl;
  }
  if (/\bhsl\b|helsinki-hsl/i.test(text)) {
    return OPERATOR_LOGOS.hsl;
  }
  if (/mbta|boston-mbta/i.test(text)) {
    return OPERATOR_LOGOS.mbta;
  }
  if (/\btfl\b|london-tfl/i.test(text)) {
    return OPERATOR_LOGOS.tfl;
  }

  return null;
}

export function resolveOperatorLogo(q: ResolveOperatorQuery): OperatorLogoInfo | null {
  // 1. Resolve vehicle/service own identity FIRST (without source/feedId) so a shared
  //    station feedId or source (e.g. italia-italo or fr-sncf at Torino Porta Nuova /
  //    Milano Centrale) can NEVER hijack Regional / Intercity / Frecciarossa trains.
  const ownIdentityText = [q.operator, q.callsign, q.line, q.routeId]
    .filter(Boolean)
    .join(' ')
    .trim();
  const lineCandidates = [q.line, q.routeId, q.callsign]
    .map((v) => v?.trim() || '')
    .filter(Boolean);
  const sourceText = (q.source || '').trim();
  const fallbackFeedText = (q.feedId || '').trim();

  if (!ownIdentityText && !sourceText && !fallbackFeedText && q.vehicleType !== 'train' && q.vehicleType !== 'metro') {
    return null;
  }

  if (ownIdentityText || lineCandidates.length > 0) {
    const ownMatch = matchOperatorInText(ownIdentityText, lineCandidates, q.vehicleType);
    if (ownMatch) return ownMatch;
  }

  if (sourceText) {
    const sourceMatch = matchOperatorInText(sourceText, [], q.vehicleType);
    if (sourceMatch) return sourceMatch;
  }

  if (fallbackFeedText) {
    const feedMatch = matchOperatorInText(fallbackFeedText, [], q.vehicleType);
    if (feedMatch) return feedMatch;
  }

  if (q.vehicleType === 'metro') {
    return OPERATOR_LOGOS.metro_it;
  }

  if (q.vehicleType === 'train') {
    return OPERATOR_LOGOS.trenitalia;
  }

  return null;
}

/**
 * Distinguishes Italian rail service categories (SFM Piemonte, Regionale Veloce,
 * Regionale, Intercity, Frecciarossa, Italo, EuroCity, etc.) from callsign/route metadata.
 */
export function resolveRailServiceLabel(q: ResolveOperatorQuery): string | null {
  if (q.vehicleType && q.vehicleType !== 'train') return null;
  const text = [q.callsign, q.line, q.routeId].filter(Boolean).join(' ').trim();
  const opAndText = [text, q.operator].filter(Boolean).join(' ').trim();
  if (!opAndText && !q.source && !q.feedId) return null;

  const opLower = [q.operator, q.source, q.feedId].filter(Boolean).join(' ').toLowerCase();
  const isSncf = opLower.includes('sncf') || /\bfr-sncf\b/i.test(text);

  if (/\bitalo\b|\bntv\b/i.test(opAndText)) {
    return 'Italo AV';
  }
  if (text) {
    // Remove feed prefixes like "fr-sncf:" or "fr-transilien:" before matching service codes
    // so the "fr" country code never masquerades as Frecciarossa.
    const cleanText = text.replace(/\bfr-[a-z0-9_-]+[:/]?/gi, ' ').trim();
    const sfmMatch = /\bSFM\s*([1-9A-Z])?\b/i.exec(cleanText);
    if (sfmMatch) {
      return sfmMatch[1] ? `SFM ${sfmMatch[1].toUpperCase()}` : 'SFM Piemonte';
    }
    if (/\bouigo\b/i.test(cleanText)) return 'OUIGO';
    if (/\blyria\b/i.test(cleanText)) return 'TGV Lyria';
    if (/\btgv\b|inoui|inoüi/i.test(cleanText)) return 'TGV INOUI';
    if (/eurostar|thalys/i.test(cleanText)) return 'Eurostar';
    if (/\bICE\b/i.test(cleanText)) return 'ICE';
    if (/\bECE\b/i.test(cleanText)) return 'EuroCity-Express';
    if (/\bRJX?\b|railjet/i.test(cleanText)) return 'Railjet';
    if (/\bAVE\b/i.test(cleanText)) return 'AVE';
    if (/\bRER\b/i.test(cleanText)) return 'RER / Transilien';
    if (/\bTER\b/i.test(cleanText)) return 'TER SNCF';
    if (/\bRV\b|regionale\s*veloce/i.test(cleanText)) return 'Regionale Veloce';
    if (/\b(REG|R)\s*\d|\b(REG|R)\b|\bregionale\b/i.test(cleanText)) return 'Regionale';
    if (/frecciarossa/i.test(cleanText) || (!isSncf && /\bFR\b(?!-)/i.test(cleanText))) return 'Frecciarossa';
    if (/\bFA\b|frecciargento/i.test(cleanText)) return 'Frecciargento';
    if (/\bFB\b|frecciabianca/i.test(cleanText)) return 'Frecciabianca';
    if (/\bICN\b|intercity\s*notte/i.test(cleanText)) return 'Intercity Notte';
    if (/\bIC\b|intercity/i.test(cleanText)) return 'Intercity';
    if (/\bEC\b|eurocity/i.test(cleanText)) return 'EuroCity';
    if (/\bEN\b|euronight/i.test(cleanText)) return 'EuroNight';
    if (/\b(MXP|MPX)\b|malpensa/i.test(cleanText)) return 'Malpensa Express';
  }
  if (q.source === 'italia-italo' || q.feedId === 'italia-italo') return 'Italo AV';
  if (q.source === 'eu-eurostar') return 'Eurostar';
  if (q.source === 'es-renfe' || q.feedId === 'es-renfe') return 'Cercanías';
  if (q.source === 'fr-transilien' || q.feedId === 'fr-transilien') return 'RER / Transilien';
  if (isSncf) return 'TGV / SNCF';
  return null;
}

const METRO_LINE_COLORS: Record<string, string> = {
  M1: '#E11D48',
  '1': '#E11D48',
  M2: '#15803D',
  '2': '#15803D',
  M3: '#CA8A04',
  '3': '#CA8A04',
  M4: '#1D4ED8',
  '4': '#1D4ED8',
  M5: '#7E22CE',
  '5': '#7E22CE',
  MEA: '#EA580C',
  MEB: '#1D4ED8',
  MEC: '#15803D',
};

const SHARING_BRAND_PILLS: Array<{ match: RegExp; name: string; short: string; bg: string; fg: string }> = [
  { match: /\blime\b/i, name: 'Lime', short: 'LIME', bg: '#65A30D', fg: '#FFFFFF' },
  { match: /\bdott\b/i, name: 'Dott', short: 'DOTT', bg: '#0EA5E9', fg: '#FFFFFF' },
  { match: /\bbird\b/i, name: 'Bird', short: 'BIRD', bg: '#0F172A', fg: '#FFFFFF' },
  { match: /\bcooltra\b/i, name: 'Cooltra', short: 'COOL', bg: '#059669', fg: '#FFFFFF' },
  { match: /\bbikemi\b/i, name: 'BikeMi', short: 'BMi', bg: '#E11D48', fg: '#FFFFFF' },
  { match: /\bvoi\b/i, name: 'Voi', short: 'VOI', bg: '#EA580C', fg: '#FFFFFF' },
  { match: /\btier\b/i, name: 'TIER', short: 'TIER', bg: '#0F766E', fg: '#FFFFFF' },
  { match: /\bhelbiz\b/i, name: 'Helbiz', short: 'HLB', bg: '#111827', fg: '#FFFFFF' },
  { match: /\bridemovi\b/i, name: 'RideMovi', short: 'RMV', bg: '#EA580C', fg: '#FFFFFF' },
];

export interface TripLegVisual {
  logo: OperatorLogoInfo | null;
  metroVisual?: MetroLineVisual | null;
  lineCode: string;
  lineBg: string;
  lineFg: string;
  sharingBrand?: { name: string; short: string; bg: string; fg: string };
}

function resolveOperatorVehicleColor(
  logo: OperatorLogoInfo | null,
  vehicleType?: VehicleType,
): { hex: string; fgHex: string } | null {
  if (!logo || logo.key === 'metro_it') return null;
  if (logo.key === 'hsl') {
    if (vehicleType === 'tram') return { hex: '#00985F', fgHex: '#FFFFFF' };
    if (vehicleType === 'train') return { hex: '#8C4799', fgHex: '#FFFFFF' };
    if (vehicleType === 'ship') return { hex: '#00B9E4', fgHex: '#111827' };
    if (vehicleType === 'bus') return { hex: '#007AC9', fgHex: '#FFFFFF' };
  }
  return { hex: logo.roadmapColor, fgHex: logo.roadmapTextColor };
}

export function resolveRoadmapColor(
  q: ResolveOperatorQuery & { lat?: number; lon?: number; city?: string },
): { hex: string; fgHex: string } {
  const metro = resolveMetroLineVisual({
    line: q.line || q.callsign,
    vehicleType: q.vehicleType,
    operator: q.operator,
    source: q.source,
    feedId: q.feedId,
    city: q.city,
    lat: q.lat,
    lon: q.lon,
  });
  if (metro) {
    return { hex: metro.hex, fgHex: metro.fgHex };
  }

  const logo = resolveOperatorLogo(q);
  const opColor = resolveOperatorVehicleColor(logo, q.vehicleType);
  if (opColor) {
    return opColor;
  }

  const fallbackHex =
    (q.vehicleType && CATEGORY_THEMES[q.vehicleType]?.hex) || '#2563EB';
  return { hex: fallbackHex, fgHex: '#FFFFFF' };
}

export function resolveTripLegVisual(leg: {
  mode: string;
  vehicleType?: VehicleType;
  operator?: string;
  line?: string;
  source?: string;
  fromLat?: number;
  fromLon?: number;
}): TripLegVisual {
  const rawLine = (leg.line || '').trim();
  const normalizedLine = rawLine.replace(/^(FlixBus|Italo|Frecciarossa|Intercity)\s+/i, '').trim() || rawLine;

  if (leg.mode === 'micromobility') {
    const hay = `${leg.operator || ''} ${leg.line || ''}`;
    const brand = SHARING_BRAND_PILLS.find((b) => b.match.test(hay));
    return {
      logo: null,
      lineCode: brand?.name || leg.operator || 'Sharing',
      lineBg: brand?.bg || '#15803D',
      lineFg: brand?.fg || '#FFFFFF',
      sharingBrand: brand,
    };
  }

  const logo =
    leg.mode === 'transit'
      ? resolveOperatorLogo({
          vehicleType: leg.vehicleType,
          operator: leg.operator,
          callsign: leg.line,
          line: leg.line,
          source: leg.source,
          feedId: leg.source,
        })
      : null;

  if (leg.vehicleType === 'metro') {
    const metroVisual = resolveMetroLineVisual({
      line: rawLine,
      vehicleType: 'metro',
      operator: leg.operator,
      source: leg.source,
      feedId: leg.source,
      lat: leg.fromLat,
      lon: leg.fromLon,
    });
    const code =
      metroVisual?.code ||
      (/^[1-5]$/.test(rawLine) ? `M${rawLine}` : rawLine.toUpperCase() || 'M');
    const metroBg =
      metroVisual?.hex ||
      METRO_LINE_COLORS[rawLine.toUpperCase()] ||
      METRO_LINE_COLORS[code] ||
      '#DB2777';
    return {
      logo,
      metroVisual,
      lineCode: code,
      lineBg: metroBg,
      lineFg: metroVisual?.fgHex || '#FFFFFF',
    };
  }

  const opColor = resolveOperatorVehicleColor(logo, leg.vehicleType);

  if (leg.vehicleType === 'tram') {
    return {
      logo,
      lineCode: normalizedLine || 'Tram',
      lineBg: opColor?.hex || '#15803D',
      lineFg: opColor?.fgHex || '#FFFFFF',
    };
  }

  if (leg.vehicleType === 'bus') {
    const isFlix = logo?.key === 'flixbus';
    return {
      logo,
      lineCode: isFlix ? (normalizedLine && !/flixbus/i.test(normalizedLine) ? normalizedLine : 'FlixBus') : normalizedLine || 'Bus',
      lineBg: opColor?.hex || '#EA580C',
      lineFg: opColor?.fgHex || '#FFFFFF',
    };
  }

  if (leg.vehicleType === 'train') {
    return {
      logo,
      lineCode: rawLine || logo?.shortCode || 'Treno',
      lineBg: opColor?.hex || '#14171C',
      lineFg: opColor?.fgHex || '#FFFFFF',
    };
  }

  if (leg.vehicleType === 'ship') {
    return {
      logo,
      lineCode: rawLine || 'Nave',
      lineBg: opColor?.hex || '#B45309',
      lineFg: opColor?.fgHex || '#FFFFFF',
    };
  }

  return {
    logo,
    lineCode: rawLine,
    lineBg: '#1D4ED8',
    lineFg: '#FFFFFF',
  };
}
