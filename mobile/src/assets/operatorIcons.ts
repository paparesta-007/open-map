import type { ImageSourcePropType } from 'react-native';
import type { OperatorLogoKey } from '@livetracking/shared';

const BUNDLED_OPERATOR_ICONS: Partial<Record<OperatorLogoKey, ImageSourcePropType>> = {
  atac: require('../../assets/operators/atac.png'),
  atm: require('../../assets/operators/atm.png'),
  db: require('../../assets/operators/db.png'),
  eurostar: require('../../assets/operators/eurostar.png'),
  flixbus: require('../../assets/operators/flixbus.png'),
  frecciarossa: require('../../assets/operators/frecciarossa.png'),
  gtt: require('../../assets/operators/gtt.png'),
  intercity: require('../../assets/operators/intercity.png'),
  italo: require('../../assets/operators/italo.png'),
  lyria: require('../../assets/operators/lyria.png'),
  metro_it: require('../../assets/operators/metro_it.png'),
  obb: require('../../assets/operators/obb.png'),
  ouigo: require('../../assets/operators/ouigo.png'),
  regionale: require('../../assets/operators/regionale.png'),
  renfe: require('../../assets/operators/renfe.png'),
  rer: require('../../assets/operators/rer.png'),
  sbb: require('../../assets/operators/sbb.png'),
  sncb: require('../../assets/operators/sncb.png'),
  sncf: require('../../assets/operators/sncf.png'),
  tgv: require('../../assets/operators/tgv.png'),
  trenitalia: require('../../assets/operators/trenitalia.png'),
  trenord: require('../../assets/operators/trenord.png'),
  vr: require('../../assets/operators/vr.png'),
};

export function getBundledOperatorIcon(
  key?: OperatorLogoKey | null,
): ImageSourcePropType | null {
  if (!key) return null;
  return BUNDLED_OPERATOR_ICONS[key] ?? null;
}
