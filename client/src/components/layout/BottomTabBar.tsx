import { NavLink, useLocation } from 'react-router-dom';
import { cn } from '@/lib/utils';
import { ModuleSwitch } from './ModuleSwitch';
import { isExactTab, moduleOf } from './nav-items';

/**
 * Zakładki dzielą szerokość wg długości nazw (`flex-auto`), nie po równo: przy
 * siedmiu równych kolumnach „Transakcje” i „Dywidendy” stały 1–4 px od siebie
 * (telefony 360–375 px), a krótkie „Portfel”/„Koszty” miały po kilkanaście.
 * Teraz wolne miejsce rozkłada się po równo między wszystkie zakładki.
 */
export function BottomTabBar() {
  const { pathname } = useLocation();
  const tabs = moduleOf(pathname).items;
  return (
    <nav
      className="md:hidden fixed bottom-0 inset-x-0 z-40 bg-background/95 backdrop-blur border-t border-border"
      style={{ paddingBottom: 'env(safe-area-inset-bottom, 14px)' }}
    >
      <ModuleSwitch className="mx-3 mt-1" />
      <div className="flex">
        {tabs.map((tab) => (
          <NavLink
            key={tab.to}
            to={tab.to}
            end={isExactTab(tab.to)}
            className={({ isActive }) =>
              cn(
                'flex flex-auto flex-col items-center gap-1 pt-2.5 pb-2 text-muted-foreground transition-colors',
                isActive && 'text-foreground',
              )
            }
          >
            {({ isActive }) => (
              <>
                <tab.icon className={cn('h-5 w-5', isActive && 'stroke-[2.25]')} aria-hidden />
                <span
                  className={cn(
                    'text-[10px] leading-none tracking-tight',
                    isActive && 'text-primary font-semibold',
                  )}
                >
                  {tab.shortLabel ?? tab.label}
                </span>
              </>
            )}
          </NavLink>
        ))}
      </div>
    </nav>
  );
}
