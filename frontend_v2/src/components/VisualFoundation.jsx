import { useLayoutEffect } from 'react';
import { useLocation } from 'react-router-dom';

const managerSurfaces = {
  'atelier-production': 'M01',
  'workshop-dispatch': 'M02',
  dashboard: 'M03',
  live: 'M04',
  workshop_supervisor: 'M05',
  orders: 'M06',
  analytics_atelier: 'M07',
  purchases: 'M08',
  sales: 'M09',
  accounting: 'M14',
  logistics: 'M15',
  config: 'M17',
  'sale-detail': 'A05',
  crm: 'A06',
  planning: 'A15',
};

const brandedStandaloneSurfaces = new Set([
  'A01', 'A02', 'A03', 'A04', 'A06', 'A07', 'A08', 'A09', 'A10',
  'A11', 'A12', 'A13', 'A14', 'A15', 'A16', 'A17',
]);

function resolveSurface(pathname, search) {
  if (pathname === '/manager') {
    return managerSurfaces[new URLSearchParams(search).get('view') || 'atelier-production'] || 'M01';
  }
  if (pathname === '/login') return 'A01';
  if (/^\/portal\/sign\/[^/]+\/?$/.test(pathname)) return 'A02';
  if (/^\/dashboard\/[^/]+\/?$/.test(pathname)) return 'A03';
  if (/^\/workshop\/tasks\/?$/.test(pathname) || /^\/atelier\/(?:pvc|pliage)\/mes-taches\/?$/.test(pathname)) return 'A04';
  if (/^\/atelier\/?$/.test(pathname)) return 'A17';
  if (/^\/sales\/[^/]+\/?$/.test(pathname)) return 'A05';
  if (pathname === '/crm') return 'A06';
  if (pathname === '/mmg') return 'A07';
  if (pathname === '/measure-missions/new') return 'A08';
  if (pathname === '/upload') return 'A09';
  if (/^\/measure-missions\/[^/]+\/?$/.test(pathname)) return 'A10';
  if (pathname === '/pos') return 'A11';
  if (pathname === '/stock') return 'A12';
  if (pathname === '/stock/dashboard') return 'A13';
  if (pathname === '/stock-mobile') return 'A14';
  if (pathname === '/planning') return 'A15';
  if (pathname === '/driver') return 'A16';
  return '';
}

function densityFor(surface) {
  if (['A03', 'A04'].includes(surface)) return 'workshop';
  if (['A08', 'A10', 'A14', 'A16'].includes(surface)) return 'field';
  if (surface === 'A11') return 'counter';
  return 'office';
}

export default function VisualFoundation() {
  const { pathname, search } = useLocation();

  useLayoutEffect(() => {
    const element = document.documentElement;
    const previous = {
      mmgTheme: element.dataset.mmgTheme,
      mmgSurface: element.dataset.mmgSurface,
      mmgDensity: element.dataset.mmgDensity,
      mmgBrandRoute: element.dataset.mmgBrandRoute,
    };
    const surface = resolveSurface(pathname, search);
    element.dataset.mmgTheme = 'industrial';
    element.dataset.mmgSurface = surface;
    element.dataset.mmgDensity = densityFor(surface);
    if (pathname !== '/manager' && brandedStandaloneSurfaces.has(surface)) {
      element.dataset.mmgBrandRoute = surface;
    } else {
      delete element.dataset.mmgBrandRoute;
    }

    return () => {
      Object.entries(previous).forEach(([key, value]) => {
        if (value === undefined) delete element.dataset[key];
        else element.dataset[key] = value;
      });
    };
  }, [pathname, search]);

  return null;
}
