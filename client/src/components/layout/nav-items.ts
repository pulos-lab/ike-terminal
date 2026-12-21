import {
  ArrowLeftRight,
  Briefcase,
  Coins,
  DollarSign,
  LayoutDashboard,
  Receipt,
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
