import { useEffect } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { useLocalStorage } from '@/lib/use-local-storage';
import { APP_MODULES, isExactTab, moduleOf } from './nav-items';

/**
 * Przełącznik modułów Portfele / Research: aktywny stoi w nawiasach z logo.
 * Wraca do okna, które było ostatnio otwarte w danym module. Linki, nie przyciski: działa „otwórz w nowej karcie”.
 */
export function ModuleSwitch({
  collapsed = false,
  className,
}: {
  /** Zwinięte menu boczne: same ikony, jedna pod drugą. */
  collapsed?: boolean;
  className?: string;
}) {
  const { pathname } = useLocation();
  const active = moduleOf(pathname);
  const [lastPaths, setLastPaths] = useLocalStorage<Record<string, string>>('module-last-path', {});

  useEffect(() => {
    // Wycena ma symbol spółki w adresie, a zapamiętujemy zakładkę.
    const tab = active.items.find(
      ({ to }) => pathname === to || (!isExactTab(to) && pathname.startsWith(`${to}/`)),
    );
    if (!tab) return;
    setLastPaths((prev) => (prev[active.id] === tab.to ? prev : { ...prev, [active.id]: tab.to }));
  }, [active, pathname, setLastPaths]);

  return (
    <div
      role="group"
      aria-label="Moduł"
      className={cn(
        'relative flex',
        collapsed && 'flex-col items-center gap-1 border-b border-border pb-2',
        className,
      )}
    >
      {/* Nawiasy z logo [T] obejmują aktywny moduł i przesuwają się przy zmianie. */}
      {!collapsed && (
        <span
          aria-hidden
          className="pointer-events-none absolute inset-y-0 left-0 flex items-center justify-between px-1 font-mono text-xl font-bold leading-none text-primary transition-transform duration-200 ease-out motion-reduce:transition-none"
          style={{
            width: `${100 / APP_MODULES.length}%`,
            transform: `translateX(${APP_MODULES.indexOf(active) * 100}%)`,
          }}
        >
          <span>[</span>
          <span>]</span>
        </span>
      )}
      {APP_MODULES.map(({ id, label, icon: Icon, items }) => {
        const isActive = id === active.id;
        // Zapisana ścieżka mogła zniknąć z menu w nowszej wersji.
        const to = items.find((i) => i.to === lastPaths[id])?.to ?? items[0].to;
        const link = (
          <Link
            key={id}
            to={isActive ? pathname : to}
            aria-current={isActive ? 'true' : undefined}
            aria-label={collapsed ? label : undefined}
            className={cn(
              'flex items-center justify-center rounded-lg transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring',
              collapsed ? 'h-10 w-10' : 'h-10 flex-1 text-[15px] tracking-tight',
              isActive
                ? 'font-semibold text-foreground'
                : 'font-medium text-muted-foreground hover:text-foreground',
              collapsed && (isActive ? 'bg-accent' : 'hover:bg-accent'),
            )}
          >
            {collapsed ? (
              <Icon className={cn('h-4 w-4', isActive && 'text-primary')} aria-hidden />
            ) : (
              label
            )}
          </Link>
        );
        if (!collapsed) return link;
        return (
          <Tooltip key={id}>
            <TooltipTrigger asChild>{link}</TooltipTrigger>
            <TooltipContent side="right" className="text-xs">
              {label}
            </TooltipContent>
          </Tooltip>
        );
      })}
    </div>
  );
}
