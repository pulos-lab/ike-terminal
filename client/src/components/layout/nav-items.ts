import {
  ArrowLeftRight,
  Briefcase,
  Calculator,
  ChartPie,
  Coins,
  DollarSign,
  LayoutDashboard,
  Receipt,
  Star,
  Telescope,
  Wallet,
} from 'lucide-react';

export interface AppNavItem {
  to: string;
  /** Nazwa w menu bocznym. */
  label: string;
  /** Krótsza nazwa w dolnym pasku na telefonie (7 zakładek po ~53 px). */
  shortLabel?: string;
  icon: React.ComponentType<{ className?: string }>;
}

/**
 * JEDNA lista paneli dla menu bocznego i dolnego paska na telefonie. Wcześniej
 * każde menu miało własną kopię i rozjechały się: „Transakcje” vs „Trades”,
 * inna ikona kosztów w każdym.
 */
export const APP_NAV_ITEMS: readonly AppNavItem[] = [
  { to: '/app', label: 'Dashboard', icon: LayoutDashboard },
  { to: '/app/portfolio', label: 'Portfel', icon: Briefcase },
  { to: '/app/trades', label: 'Transakcje', icon: ArrowLeftRight },
  { to: '/app/dividends', label: 'Dywidendy', icon: Coins },
  { to: '/app/currency', label: 'Waluty', icon: DollarSign },
  { to: '/app/cash', label: 'Depozyty', icon: Wallet },
  {
    to: '/app/corrections-and-costs',
    label: 'Korekty i koszty',
    shortLabel: 'Koszty',
    icon: Receipt,
  },
];

export type AppModuleId = 'portfolio' | 'research';

export interface AppModule {
  id: AppModuleId;
  label: string;
  icon: AppNavItem['icon'];
  items: readonly AppNavItem[];
}

/** „Portfele”, bo „Portfel” to już nazwa zakładki wewnątrz tego modułu. */
export const APP_MODULES: readonly AppModule[] = [
  { id: 'portfolio', label: 'Portfele', icon: ChartPie, items: APP_NAV_ITEMS },
  {
    id: 'research',
    label: 'Research',
    icon: Telescope,
    items: [
      { to: '/app/research', label: 'Watchlista', icon: Star },
      { to: '/app/research/valuation', label: 'Wycena', icon: Calculator },
    ],
  },
];

/** Adres, od którego zaczynają się inne zakładki, podświetlamy tylko przy pełnej zgodności. */
export const isExactTab = (to: string): boolean => to === '/app' || to === '/app/research';

export function moduleOf(pathname: string): AppModule {
  return APP_MODULES[/^\/app\/research(\/|$)/.test(pathname) ? 1 : 0];
}
