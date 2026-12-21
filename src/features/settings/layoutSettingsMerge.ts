import type {
  FooterLayoutSettings,
  SidebarSettings,
  TopBarLayoutSettings,
} from '../../types';
import {
  definedOr,
  withFallback,
  type OptionalFields,
} from './settingsPrimitives';
import { normalizeSidebarOrder } from './sidebarItems';
import { normalizeFooterLayout } from './footerItems';
import { normalizeTopBarLayout } from './topBarItems';

export type SidebarSettingsPatch = OptionalFields<SidebarSettings>;
export type FooterLayoutSettingsPatch = OptionalFields<FooterLayoutSettings>;
export type TopBarLayoutSettingsPatch = OptionalFields<TopBarLayoutSettings>;

export const mergeSidebarSettings = (base: SidebarSettings, patch: SidebarSettingsPatch): SidebarSettings => {
  const orderSource = patch.order === undefined || patch.order === null ? base.order : patch.order;
  return { ...base, ...patch, order: normalizeSidebarOrder(orderSource) };
};

export const mergeFooterLayoutSettings = (base: FooterLayoutSettings, patch: FooterLayoutSettingsPatch): FooterLayoutSettings => {
  const combined: FooterLayoutSettings = {
    ...base,
    left: withFallback(patch.left, base.left),
    middleLeft: definedOr(patch.middleLeft, base.middleLeft),
    middleRight: definedOr(patch.middleRight, base.middleRight),
    right: withFallback(patch.right, base.right),
    hidden: withFallback(patch.hidden, base.hidden),
    collapsed: withFallback(patch.collapsed, base.collapsed),
  };
  return normalizeFooterLayout(combined);
};

export const mergeTopBarLayoutSettings = (base: TopBarLayoutSettings, patch: TopBarLayoutSettingsPatch): TopBarLayoutSettings => normalizeTopBarLayout({
  ...base,
  left: withFallback(patch.left, base.left),
  right: withFallback(patch.right, base.right),
  hidden: withFallback(patch.hidden, base.hidden),
});
