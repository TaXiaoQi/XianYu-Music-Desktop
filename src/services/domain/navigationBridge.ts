// 路由导航端口（依赖倒置）：
// features / composables 不得直接 import router（router 会 import 全部 views，
// 形成 feature → router → views → feature 的大循环）。由 router 在创建后
// 向本端口注册真实实现，业务层只调用端口函数。
import type { RouteLocationRaw, Router } from 'vue-router';

export interface NavigationBridge {
  push(to: RouteLocationRaw): unknown;
  replace(to: RouteLocationRaw): unknown;
  currentPath(): string;
  currentQuery(): Record<string, unknown>;
}

let bridge: NavigationBridge | null = null;

export function registerNavigationBridge(next: NavigationBridge): void {
  bridge = next;
}

export function navigatePush(to: RouteLocationRaw): void {
  void bridge?.push(to);
}

export function navigateReplace(to: RouteLocationRaw): void {
  void bridge?.replace(to);
}

export function currentRoutePath(): string {
  return bridge?.currentPath() ?? '';
}

export function currentRouteQuery(): Record<string, unknown> {
  return bridge?.currentQuery() ?? {};
}

/** 供 useHomeNavigation 等仅需 push/replace 的辅助函数使用。 */
export function getNavigationRouter(): Pick<Router, 'push' | 'replace'> {
  return {
    push: ((to: RouteLocationRaw) => bridge?.push(to)) as Router['push'],
    replace: ((to: RouteLocationRaw) => bridge?.replace(to)) as Router['replace'],
  };
}
