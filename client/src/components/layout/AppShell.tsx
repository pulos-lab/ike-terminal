import { useState } from 'react';
import { NavLink, useNavigate, useMatch, useLocation } from 'react-router-dom';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { useSession, signOut } from '@/lib/auth-client';
import {
  Upload,
  Moon,
  Sun,
  LogOut,
  MoreHorizontal,
  KeyRound,
  Bug,
  ChevronUp,
  PanelLeftClose,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Separator } from '@/components/ui/separator';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { useLocalStorage } from '@/lib/use-local-storage';
import { useImportBadgeCount, importIssuesLabel } from '@/lib/use-import-badge-count';
import { useTheme } from '@/lib/use-theme';
import { cn } from '@/lib/utils';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { MetricsBar } from '@/components/dashboard/MetricsBar';
import { BugReportDialog } from '@/components/shared/BugReportDialog';
import { ChangePasswordDialog } from '@/components/auth/ChangePasswordDialog';
import { PortfolioSelector } from './PortfolioSelector';
import { BottomTabBar } from './BottomTabBar';
import { ModuleSwitch } from './ModuleSwitch';
import { isExactTab, moduleOf } from './nav-items';
import { DemoBanner } from './DemoBanner';
import { Logo } from '@/components/ui/Logo';
import { isDemoMode } from '@/lib/demo';

function NavItem({
  to,
  label,
  Icon,
  collapsed,
  onNavigate,
  badgeCount,
}: {
  to: string;
  label: string;
  Icon: React.ComponentType<{ className?: string }>;
  collapsed: boolean;
  onNavigate?: () => void;
  badgeCount?: number;
}) {
  const match = useMatch({ path: to, end: isExactTab(to) });
  const isActive = !!match;
  const classes = cn(
    'relative flex items-center rounded-lg transition-colors',
    collapsed ? 'justify-center w-10 h-10' : 'gap-3 px-3 py-2 text-sm',
    isActive
      ? 'bg-primary/10 text-primary font-medium'
      : 'text-muted-foreground hover:bg-accent hover:text-foreground',
  );

  const link = (
    <NavLink to={to} end={isExactTab(to)} onClick={onNavigate} className={classes}>
      {isActive && !collapsed && (
        <span className="absolute left-0 top-1.5 bottom-1.5 w-[2px] rounded-r-full bg-primary" />
      )}
      <Icon className="h-4 w-4" />
      {!collapsed && label}
      {badgeCount !== undefined && badgeCount > 0 && (
        <span
          className={cn(
            'flex h-4 min-w-4 items-center justify-center rounded-full bg-warning px-1 text-[10px] font-semibold text-warning-foreground',
            collapsed ? 'absolute -top-0.5 -right-0.5' : 'ml-auto',
          )}
        >
          {badgeCount}
        </span>
      )}
    </NavLink>
  );

  if (!collapsed) return link;

  return (
    <Tooltip>
      <TooltipTrigger asChild>{link}</TooltipTrigger>
      <TooltipContent side="right" className="text-xs">
        {label}
      </TooltipContent>
    </Tooltip>
  );
}

/** Przełącznik motywu: sama ikona, w stopce rozwiniętego i zwiniętego sidebara. */
function ThemeToggle({ collapsed = false }: { collapsed?: boolean }) {
  const { isDark, toggleTheme } = useTheme();
  const label = isDark ? 'Włącz jasny motyw' : 'Włącz ciemny motyw';
  const Icon = isDark ? Sun : Moon;

  const button = (
    <button
      type="button"
      onClick={toggleTheme}
      aria-label={label}
      title={collapsed ? undefined : label}
      className={cn(
        'flex flex-shrink-0 items-center justify-center text-muted-foreground hover:text-foreground hover:bg-accent transition-colors',
        collapsed ? 'h-10 w-10 rounded-lg' : 'h-7 w-7 rounded-md',
      )}
    >
      <Icon className="h-4 w-4" />
    </button>
  );

  if (!collapsed) return button;

  return (
    <TooltipProvider delayDuration={0}>
      <Tooltip>
        <TooltipTrigger asChild>{button}</TooltipTrigger>
        <TooltipContent side="right" className="text-xs">
          {label}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

function NavContent({
  onNavigate,
  collapsed = false,
}: {
  onNavigate?: () => void;
  collapsed?: boolean;
}) {
  // Korekty i koszty ma stały wpis w APP_NAV_ITEMS (panel łączy zdarzenia korporacyjne
  // + dodatkowe koszty; wcześniejsze osobne "Inne koszty" i "Zdarzenia korp." zostały
  // zunifikowane). Link zawsze widoczny — panel pokazuje empty state gdy brak danych.
  const { pathname } = useLocation();
  const appModule = moduleOf(pathname);
  const navItems = appModule.items;
  const isPortfolio = appModule.id === 'portfolio';

  // Zbiorczy licznik spraw importu na pozycji "Import" (patrz useImportBadgeCount).
  const importBadgeCount = useImportBadgeCount();

  return (
    <TooltipProvider delayDuration={0}>
      <nav className={cn('flex flex-col gap-1 flex-1', collapsed ? 'p-2 items-center' : 'p-3')}>
        <ModuleSwitch collapsed={collapsed} className={collapsed ? 'mb-1 w-full' : 'mb-2'} />
        {/* Research dotyczy spółek, nie portfela — wybór portfela niczego by tam nie zmieniał. */}
        {!collapsed && isPortfolio && (
          <>
            <div className="px-3 py-1 mb-2">
              <p className="text-xs text-muted-foreground">Portfel inwestycyjny</p>
            </div>
            <div className="px-1 mb-2">
              <PortfolioSelector />
            </div>
            <Separator className="mb-2" />
          </>
        )}
        {navItems.map((item) => (
          <NavItem
            key={item.to}
            to={item.to}
            label={item.label}
            Icon={item.icon}
            collapsed={collapsed}
            onNavigate={onNavigate}
          />
        ))}
        {/* Hub importu — narzędzie, nie widok danych portfela: dopchnięty na dół
            kolumny nav i odcięty separatorem od zakładek portfelowych. */}
        {isPortfolio && (
          <div className={cn('mt-auto w-full flex flex-col gap-1', collapsed && 'items-center')}>
            <Separator className="my-1" />
            <NavItem
              to="/app/import"
              label="Import"
              Icon={Upload}
              collapsed={collapsed}
              onNavigate={onNavigate}
              badgeCount={importBadgeCount}
            />
          </div>
        )}
      </nav>
    </TooltipProvider>
  );
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const { data: session } = useSession();
  const { isDark: dark, toggleTheme } = useTheme();
  const [changePasswordOpen, setChangePasswordOpen] = useState(false);
  const [bugReportOpen, setBugReportOpen] = useState(false);
  const [collapsed, setCollapsed] = useLocalStorage('sidebar-collapsed', false);

  const handleLogout = async () => {
    await signOut();
    navigate('/login', { replace: true });
  };

  const isPortfolio = moduleOf(pathname).id === 'portfolio';

  // Ten sam licznik dla menu mobilnego i jego przycisku.
  const importBadgeCount = useImportBadgeCount();

  return (
    <div className="flex h-screen overflow-hidden">
      <aside
        className={cn(
          'hidden md:flex flex-col border-r bg-sidebar transition-[width] duration-200 ease-in-out',
          collapsed ? 'w-14' : 'w-60',
        )}
      >
        <div className="flex items-center justify-between gap-1 p-2 border-b border-border">
          {collapsed ? (
            <TooltipProvider delayDuration={0}>
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    onClick={() => setCollapsed(false)}
                    aria-label="Rozwiń sidebar"
                    className="w-full flex items-center justify-center py-1 rounded-md hover:bg-accent transition-colors cursor-pointer"
                  >
                    <Logo size="md" showWord={false} />
                  </button>
                </TooltipTrigger>
                <TooltipContent side="right" className="text-xs">
                  Rozwiń sidebar
                </TooltipContent>
              </Tooltip>
            </TooltipProvider>
          ) : (
            <>
              <Logo size="md" className="ml-2" />
              <button
                onClick={() => setCollapsed(true)}
                title="Zwiń sidebar"
                aria-label="Zwiń sidebar"
                className="p-1.5 rounded-md text-muted-foreground hover:text-foreground hover:bg-accent transition-colors flex-shrink-0"
              >
                <PanelLeftClose className="h-4 w-4" />
              </button>
            </>
          )}
        </div>
        <NavContent collapsed={collapsed} />
        {collapsed ? (
          <div className="flex justify-center px-2 pb-2">
            <ThemeToggle collapsed />
          </div>
        ) : (
          <div className="px-3 pb-3">
            {/* Wgrywanie mieszka na hubie /app/import (pozycja "Import" na dole nav);
                stopka zostaje dla ustawień sesyjnych: menu użytkownika + motyw.
                Gość w demo nie ma menu konta — zostaje mu sama ikona motywu. */}
            <div className="flex items-center justify-end gap-1 border-t border-border pt-2">
              {session?.user && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button className="flex h-7 min-w-0 flex-1 items-center justify-between text-xs text-muted-foreground hover:text-foreground transition-colors group">
                      <span className="flex items-center gap-1.5 min-w-0">
                        <span className="w-5 h-5 rounded-full bg-muted flex items-center justify-center text-[9px] font-semibold text-foreground flex-shrink-0">
                          {session.user.email?.[0]?.toUpperCase() ?? '?'}
                        </span>
                        <span className="truncate">{session.user.email}</span>
                      </span>
                      <ChevronUp className="h-3 w-3 opacity-0 group-hover:opacity-100 transition-opacity flex-shrink-0" />
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" side="top" className="w-52">
                    <DropdownMenuLabel className="text-xs text-muted-foreground font-normal truncate">
                      {session.user.email}
                    </DropdownMenuLabel>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onSelect={() => setChangePasswordOpen(true)}>
                      <KeyRound className="h-4 w-4" />
                      Zmień hasło
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => setBugReportOpen(true)}>
                      <Bug className="h-4 w-4" />
                      Zgłoś błąd
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onSelect={handleLogout} variant="destructive">
                      <LogOut className="h-4 w-4" />
                      Wyloguj
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
              <ThemeToggle />
            </div>
          </div>
        )}
      </aside>

      <div className="flex flex-col flex-1 overflow-hidden">
        <header className="flex md:hidden items-center justify-between border-b px-3 py-2 gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Logo size="md" showWord={false} />
            <div className="min-w-0 flex-1">
              {isPortfolio ? (
                <PortfolioSelector />
              ) : (
                <span className="text-base font-semibold">Research</span>
              )}
            </div>
          </div>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              {/* Licznik spraw importu musi być widać BEZ otwierania menu — na
                  telefonie „Import” nie ma własnej zakładki, więc bez kropki na
                  przycisku wiersze czekające w skrzynce były niewidoczne. */}
              <Button
                variant="ghost"
                size="icon"
                className="relative"
                aria-label={
                  importBadgeCount > 0 ? `Menu — ${importIssuesLabel(importBadgeCount)}` : 'Menu'
                }
              >
                <MoreHorizontal className="h-5 w-5" />
                {importBadgeCount > 0 && (
                  <span
                    aria-hidden
                    className="absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-warning px-1 text-[10px] font-semibold leading-none text-warning-foreground"
                  >
                    {importBadgeCount > 9 ? '9+' : importBadgeCount}
                  </span>
                )}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              <DropdownMenuItem onSelect={() => navigate('/app/import')}>
                <Upload className="h-4 w-4" />
                Import
                {importBadgeCount > 0 && (
                  <span className="ml-auto flex h-5 min-w-5 items-center justify-center rounded-full bg-warning px-1.5 text-[10px] font-semibold text-warning-foreground">
                    {importBadgeCount}
                  </span>
                )}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={toggleTheme}>
                {dark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
                {dark ? 'Tryb jasny' : 'Tryb ciemny'}
              </DropdownMenuItem>
              {/* Pozycje sesyjne tylko z sesją — gość w trybie demo widzi zamiast nich CTA. */}
              {session?.user ? (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={() => setChangePasswordOpen(true)}>
                    <KeyRound className="h-4 w-4" />
                    Zmień hasło
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => setBugReportOpen(true)}>
                    <Bug className="h-4 w-4" />
                    Zgłoś błąd
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuLabel className="text-xs text-muted-foreground font-normal truncate">
                    {session.user.email}
                  </DropdownMenuLabel>
                  <DropdownMenuItem onSelect={handleLogout} variant="destructive">
                    <LogOut className="h-4 w-4" />
                    Wyloguj
                  </DropdownMenuItem>
                </>
              ) : (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={() => navigate('/login?register=1')}>
                    <KeyRound className="h-4 w-4" />
                    Załóż konto
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </header>

        {isDemoMode() && <DemoBanner />}

        {/* Pasek to dodatek do powłoki — jego awaria nie może zabrać całej strony. */}
        {isPortfolio && (
          <ErrorBoundary variant="silent">
            <MetricsBar />
          </ErrorBoundary>
        )}

        {/* Błąd renderowania jednej strony zostaje w obszarze treści: menu działa,
            a przejście na inną zakładkę (zmiana ścieżki) czyści komunikat. */}
        <main className="flex-1 overflow-auto p-4 md:p-6 pb-32 md:pb-6">
          <ErrorBoundary variant="inline" resetKey={pathname}>
            {children}
          </ErrorBoundary>
        </main>
      </div>

      <BottomTabBar />

      <ChangePasswordDialog
        open={changePasswordOpen}
        onOpenChange={setChangePasswordOpen}
        hideTrigger
      />
      <BugReportDialog open={bugReportOpen} onOpenChange={setBugReportOpen} hideTrigger />
    </div>
  );
}
