/** Below this width the navigation overlays the dashboard, reserving no space. */
export const DRAWER_MOBILE_BREAKPOINT = 1264;

export function drawerWidth(viewportWidth: number): number {
  return viewportWidth < 1440 ? 240 : 270;
}
