import { NavLink } from 'react-router-dom';
import { cn } from '@/lib/utils';
import { APP_NAV_ITEMS } from './nav-items';

const tabs = APP_NAV_ITEMS;

/**
 * Zakładki dzielą szerokość wg długości nazw (`flex-auto`), nie po równo: przy
 * siedmiu równych kolumnach „Transakcje” i „Dywidendy” stały 1–4 px od siebie
 * (telefony 360–375 px), a krótkie „Portfel”/„Koszty” miały po kilkanaście.
 * Teraz wolne miejsce rozkłada się po równo między wszystkie zakładki.
 */
export function BottomTabBar() {
  return (
    <nav
      className="md:hidden fixed bottom-0 inset-x-0 z-40 flex bg-background/95 backdrop-blur border-t border-border"
      style={{ paddingBottom: 'env(safe-area-inset-bottom, 14px)' }}
    >
      {tabs.map((tab) => (
        <NavLink
          key={tab.to}
          to={tab.to}
          end={tab.to === '/app'}
          className={({ isActive }) =>
            cn(
              'relative flex flex-auto flex-col items-center gap-1 pt-2.5 pb-2 text-muted-foreground transition-colors',
              isActive && 'text-foreground',
            )
          }
        >
          {({ isActive }) => (
            <>
              {isActive && (
                <span className="absolute top-0 left-[42%] right-[42%] h-[2px] rounded-full bg-primary" />
              )}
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
    </nav>
  );
}
