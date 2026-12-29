import { useState, useMemo, useRef } from 'react';
import { toast } from 'sonner';
import { useQuery } from '@tanstack/react-query';
import { usePortfolio } from '@/lib/portfolio-context';
import { api } from '@/lib/api-client';
import { describeError, errorToast } from '@/lib/error-toast';
import { QUERY_KEYS } from '@/lib/query-keys';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogDescription,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Separator } from '@/components/ui/separator';
import { Check, ChevronDown, Plus, Settings, Trash2 } from 'lucide-react';
import type { PortfolioSettings, FreeCashInterestRate } from 'shared';

export function PortfolioSelector() {
  const {
    portfolios,
    activeId,
    activeSettings,
    activeName,
    switchPortfolio,
    createPortfolio,
    deletePortfolio,
    purgeData,
    updateSettings,
    updateName,
  } = usePortfolio();
  const triggerRef = useRef<HTMLButtonElement>(null);
  // Okno otwarte z menu nie ma dokąd oddać fokusu (pozycja menu już nie istnieje),
  // więc bez tego klawiatura po zamknięciu wraca na początek strony.
  const focusTrigger = (e: Event) => {
    e.preventDefault();
    triggerRef.current?.focus();
  };
  const [createDialogOpen, setCreateDialogOpen] = useState(false);
  const [settingsDialogOpen, setSettingsDialogOpen] = useState(false);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [purgeConfirmOpen, setPurgeConfirmOpen] = useState(false);
  const [purging, setPurging] = useState(false);
  const [newName, setNewName] = useState('');
  const [creating, setCreating] = useState(false);

  // Local settings state for the dialog
  const [editName, setEditName] = useState('');
  const [editSettings, setEditSettings] = useState<PortfolioSettings>({
    isIKE: false,
    isIKZE: false,
    ikzeIsDG: false,
    commissionPl: 0,
    commissionForeign: 0,
    minCommissionPl: 0,
    minCommissionForeign: 0,
    freeCashInterest: [],
  });

  // Oprocentowanie wolnych środków — helpery na tablicy stawek per waluta.
  const interestRows: FreeCashInterestRate[] = editSettings.freeCashInterest ?? [];
  const setInterestRows = (rows: FreeCashInterestRate[]) =>
    setEditSettings({ ...editSettings, freeCashInterest: rows });
  const updateInterestRow = (index: number, patch: Partial<FreeCashInterestRate>) =>
    setInterestRows(interestRows.map((r, i) => (i === index ? { ...r, ...patch } : r)));
  const addInterestRow = () =>
    setInterestRows([
      ...interestRows,
      { currency: portfolioBaseCurrency, annualRatePct: 0, cap: undefined },
    ]);
  const removeInterestRow = (index: number) =>
    setInterestRows(interestRows.filter((_, i) => i !== index));

  // Detect dominant currency of the active portfolio from its deposits.
  // IKE/IKZE are PLN-only products; for non-PLN portfolios (e.g. XTB USD sub-account)
  // the IKE/IKZE checkboxes are disabled — wpłaty do IKE/IKZE zawsze są w PLN,
  // więc portfel walutowy nie może być IKE/IKZE.
  const { data: depositsData } = useQuery({
    queryKey: QUERY_KEYS.deposits,
    queryFn: api.getDeposits,
    enabled: !!activeId,
    staleTime: 5 * 60 * 1000,
  });
  const portfolioBaseCurrency = useMemo(() => {
    const deposits = depositsData?.deposits || [];
    if (!deposits.length) return 'PLN'; // domyślnie — pusty portfel nie blokuje IKE/IKZE
    const currencies = new Set<string>(deposits.map((d) => (d.currency || 'PLN').toUpperCase()));
    if (currencies.size === 1) return [...currencies][0];
    return 'PLN'; // mixed — nie blokujemy (PLN przeważa w typowym use case)
  }, [depositsData]);
  const isPlnPortfolio = portfolioBaseCurrency === 'PLN';
  const ikeIkzeDisabledReason = !isPlnPortfolio
    ? `Portfel w walucie ${portfolioBaseCurrency} — IKE/IKZE są kontami rozliczanymi w PLN.`
    : '';

  const [createError, setCreateError] = useState('');

  const handleCreate = async () => {
    if (!newName.trim()) return;
    setCreating(true);
    setCreateError('');
    try {
      await createPortfolio(newName.trim());
      setNewName('');
      setCreateDialogOpen(false);
    } catch (err) {
      setCreateError(describeError(err));
    } finally {
      setCreating(false);
    }
  };

  const openSettings = () => {
    setEditName(activeName);
    setEditSettings({ ...activeSettings });
    setSettingsDialogOpen(true);
  };

  const saveSettings = async () => {
    if (editName.trim() && editName.trim() !== activeName) {
      await updateName(editName.trim());
    }
    await updateSettings(editSettings);
    setSettingsDialogOpen(false);
  };

  const handleDelete = async () => {
    const nameSnapshot = activeName;
    setDeleting(true);
    try {
      await deletePortfolio(activeId);
      setDeleteConfirmOpen(false);
      setSettingsDialogOpen(false);
      toast.success(`Portfel „${nameSnapshot}" usunięty`);
    } catch (err) {
      errorToast('Nie udało się usunąć portfela', err);
    } finally {
      setDeleting(false);
    }
  };

  const handlePurge = async () => {
    const nameSnapshot = activeName;
    setPurging(true);
    try {
      await purgeData(activeId);
      setPurgeConfirmOpen(false);
      setSettingsDialogOpen(false);
      toast.success(`Dane portfela „${nameSnapshot}" wyczyszczone`);
    } catch (err) {
      errorToast('Nie udało się wyczyścić danych', err);
    } finally {
      setPurging(false);
    }
  };

  return (
    <>
      {/* Menu zamiast listy wyboru z zębatką obok: ustawienia dotyczą aktywnego
          portfela, więc stoją w tym samym menu i mówią, którego portfela dotyczą. */}
      <DropdownMenu>
        <DropdownMenuTrigger
          ref={triggerRef}
          aria-label={`Portfel: ${activeName}`}
          className="flex h-9 w-full min-w-0 items-center gap-1.5 rounded-lg px-3 text-sm font-semibold transition-colors hover:bg-accent data-[state=open]:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
        >
          <span className="truncate">{activeName}</span>
          <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          className="w-(--radix-dropdown-menu-trigger-width) min-w-52"
        >
          {portfolios.map((p) => {
            const isActive = p.id === activeId;
            return (
              <DropdownMenuItem
                key={p.id}
                role="menuitemradio"
                aria-checked={isActive}
                onSelect={() => {
                  if (!isActive) switchPortfolio(p.id);
                }}
              >
                <Check className={isActive ? 'text-primary' : 'invisible'} aria-hidden />
                <span className="truncate">{p.name}</span>
              </DropdownMenuItem>
            );
          })}
          {portfolios.length > 0 && <DropdownMenuSeparator />}
          <DropdownMenuItem onSelect={openSettings}>
            <Settings aria-hidden />
            <span className="truncate">Ustawienia: {activeName}</span>
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setCreateDialogOpen(true)}>
            <Plus aria-hidden />
            Nowy portfel
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      {/* Create dialog */}
      <Dialog open={createDialogOpen} onOpenChange={setCreateDialogOpen}>
        <DialogContent onCloseAutoFocus={focusTrigger}>
          <DialogHeader>
            <DialogTitle>Nowy portfel</DialogTitle>
          </DialogHeader>
          <div className="flex flex-col gap-2">
            <label className="text-sm text-muted-foreground">Nazwa portfela</label>
            <Input
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="np. IKE, IKZE, rachunek maklerski"
              onKeyDown={(e) => e.key === 'Enter' && handleCreate()}
              autoFocus
            />
          </div>
          {createError && <p className="text-sm text-destructive">{createError}</p>}
          <DialogFooter>
            <Button variant="outline" onClick={() => setCreateDialogOpen(false)}>
              Anuluj
            </Button>
            <Button onClick={handleCreate} disabled={!newName.trim() || creating}>
              {creating ? 'Tworzę…' : 'Utwórz'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Settings dialog */}
      <Dialog open={settingsDialogOpen} onOpenChange={setSettingsDialogOpen}>
        <DialogContent onCloseAutoFocus={focusTrigger}>
          <DialogHeader>
            <DialogTitle>Ustawienia portfela</DialogTitle>
            <DialogDescription>
              Nazwa, typ konta, domyślne prowizje i oprocentowanie gotówki.
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-2">
              <label className="text-sm font-medium">Nazwa portfela</label>
              <Input value={editName} onChange={(e) => setEditName(e.target.value)} />
            </div>

            <Separator />

            <div className="flex flex-col gap-3">
              <label className="text-sm font-medium">Typ portfela</label>

              {!isPlnPortfolio && (
                <p className="text-xs text-muted-foreground bg-muted/40 rounded px-2 py-1.5">
                  {ikeIkzeDisabledReason}
                </p>
              )}

              <label
                className={`flex items-center gap-2 ${isPlnPortfolio ? 'cursor-pointer' : 'cursor-not-allowed opacity-50'}`}
                title={ikeIkzeDisabledReason || undefined}
              >
                <input
                  type="checkbox"
                  checked={editSettings.isIKE}
                  disabled={!isPlnPortfolio}
                  onChange={(e) => setEditSettings({ ...editSettings, isIKE: e.target.checked })}
                  className="h-4 w-4 rounded border-input accent-primary disabled:cursor-not-allowed"
                />
                <span className="text-sm">Portfel IKE</span>
                <span className="text-xs text-muted-foreground">
                  — limit wpłat IKE, bez podatku Belki
                </span>
              </label>

              <label
                className={`flex items-center gap-2 ${isPlnPortfolio ? 'cursor-pointer' : 'cursor-not-allowed opacity-50'}`}
                title={ikeIkzeDisabledReason || undefined}
              >
                <input
                  type="checkbox"
                  checked={editSettings.isIKZE}
                  disabled={!isPlnPortfolio}
                  onChange={(e) =>
                    setEditSettings({
                      ...editSettings,
                      isIKZE: e.target.checked,
                      ikzeIsDG: e.target.checked ? editSettings.ikzeIsDG : false,
                    })
                  }
                  className="h-4 w-4 rounded border-input accent-primary disabled:cursor-not-allowed"
                />
                <span className="text-sm">Portfel IKZE</span>
                <span className="text-xs text-muted-foreground">
                  — limit wpłat IKZE, bez podatku Belki
                </span>
              </label>

              {editSettings.isIKZE && isPlnPortfolio && (
                <label className="flex items-center gap-2 cursor-pointer ml-6">
                  <input
                    type="checkbox"
                    checked={editSettings.ikzeIsDG}
                    onChange={(e) =>
                      setEditSettings({ ...editSettings, ikzeIsDG: e.target.checked })
                    }
                    className="h-4 w-4 rounded border-input accent-primary"
                  />
                  <span className="text-sm">Działalność gospodarcza</span>
                  <span className="text-xs text-muted-foreground">— wyższy limit IKZE</span>
                </label>
              )}
            </div>

            <Separator />

            <div className="flex flex-col gap-3">
              <label className="text-sm font-medium">Prowizje domyślne</label>

              <div className="flex flex-col gap-2">
                <span className="text-xs text-muted-foreground">Giełda polska (GPW)</span>
                <div className="flex gap-2 items-center">
                  <Input
                    type="number"
                    step="0.01"
                    min="0"
                    placeholder="0,39"
                    value={editSettings.commissionPl || ''}
                    onChange={(e) =>
                      setEditSettings({
                        ...editSettings,
                        commissionPl: parseFloat(e.target.value) || 0,
                      })
                    }
                    className="w-20 text-right"
                  />
                  <span className="text-xs text-muted-foreground">%</span>
                  <span className="text-xs text-muted-foreground ml-2">min.</span>
                  <Input
                    type="number"
                    step="0.01"
                    min="0"
                    placeholder="5,00"
                    value={editSettings.minCommissionPl || ''}
                    onChange={(e) =>
                      setEditSettings({
                        ...editSettings,
                        minCommissionPl: parseFloat(e.target.value) || 0,
                      })
                    }
                    className="w-20 text-right"
                  />
                  <span className="text-xs text-muted-foreground">PLN</span>
                </div>
              </div>

              <div className="flex flex-col gap-2">
                <span className="text-xs text-muted-foreground">Giełdy zagraniczne</span>
                <div className="flex gap-2 items-center">
                  <Input
                    type="number"
                    step="0.01"
                    min="0"
                    placeholder="0,29"
                    value={editSettings.commissionForeign || ''}
                    onChange={(e) =>
                      setEditSettings({
                        ...editSettings,
                        commissionForeign: parseFloat(e.target.value) || 0,
                      })
                    }
                    className="w-20 text-right"
                  />
                  <span className="text-xs text-muted-foreground">%</span>
                  <span className="text-xs text-muted-foreground ml-2">min.</span>
                  <Input
                    type="number"
                    step="0.01"
                    min="0"
                    placeholder="1,00"
                    value={editSettings.minCommissionForeign || ''}
                    onChange={(e) =>
                      setEditSettings({
                        ...editSettings,
                        minCommissionForeign: parseFloat(e.target.value) || 0,
                      })
                    }
                    className="w-20 text-right"
                  />
                  <span className="text-xs text-muted-foreground">w walucie giełdy</span>
                </div>
              </div>
            </div>

            <Separator />

            <div className="flex flex-col gap-3">
              <div className="flex flex-col gap-0.5">
                <label className="text-sm font-medium">Oprocentowanie wolnych środków</label>
                <span className="text-xs text-muted-foreground">
                  Aplikacja co miesiąc dopisze odsetki od dodatniego salda gotówki (kategoria
                  „Odsetki”). Podaj roczną stawkę i opcjonalny limit kwoty osobno dla każdej waluty.
                </span>
              </div>

              {interestRows.length > 0 && (
                <div className="flex flex-col gap-2">
                  <div className="flex items-center gap-2 text-xs text-muted-foreground">
                    <span className="w-16">Waluta</span>
                    <span className="w-20 text-right">Stawka %</span>
                    <span className="w-28 text-right">Limit kwoty</span>
                    <span className="w-8" />
                  </div>
                  {interestRows.map((row, i) => (
                    <div key={i} className="flex items-center gap-2">
                      <Input
                        type="text"
                        placeholder="PLN"
                        value={row.currency}
                        maxLength={3}
                        onChange={(e) =>
                          updateInterestRow(i, { currency: e.target.value.toUpperCase().trim() })
                        }
                        className="w-16 uppercase"
                      />
                      <Input
                        type="number"
                        step="0.01"
                        min="0"
                        placeholder="4,00"
                        value={row.annualRatePct || ''}
                        onChange={(e) =>
                          updateInterestRow(i, { annualRatePct: parseFloat(e.target.value) || 0 })
                        }
                        className="w-20 text-right"
                      />
                      <Input
                        type="number"
                        step="0.01"
                        min="0"
                        placeholder="bez limitu"
                        value={row.cap ?? ''}
                        onChange={(e) => {
                          const v = parseFloat(e.target.value);
                          updateInterestRow(i, { cap: Number.isFinite(v) ? v : undefined });
                        }}
                        className="w-28 text-right"
                      />
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8 text-muted-foreground hover:text-destructive"
                        onClick={() => removeInterestRow(i)}
                        aria-label="Usuń walutę"
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                  ))}
                </div>
              )}

              <Button
                type="button"
                variant="outline"
                size="sm"
                className="self-start"
                onClick={addInterestRow}
              >
                <Plus className="h-4 w-4 mr-1" />
                Dodaj walutę
              </Button>
            </div>
          </div>

          {/* Jedyny wypełniony przycisk to „Zapisz”. Pełny czerwony „Usuń portfel” obok
              niego przyciągał wzrok bardziej niż główna akcja; mocne ostrzeżenie i tak
              pokazuje okno potwierdzenia. */}
          <DialogFooter className="flex !justify-between">
            <div className="flex gap-2">
              <Button
                variant="ghost"
                size="sm"
                className="text-destructive hover:text-destructive/80 hover:bg-destructive/10"
                onClick={() => setPurgeConfirmOpen(true)}
              >
                <Trash2 className="h-4 w-4 mr-1" />
                Wyczyść dane
              </Button>
              {activeId !== 'default' && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="text-destructive hover:text-destructive/80 hover:bg-destructive/10"
                  onClick={() => setDeleteConfirmOpen(true)}
                >
                  <Trash2 className="h-4 w-4 mr-1" />
                  Usuń portfel
                </Button>
              )}
            </div>
            <div className="flex gap-2 ml-auto">
              <Button variant="outline" onClick={() => setSettingsDialogOpen(false)}>
                Anuluj
              </Button>
              <Button onClick={saveSettings}>Zapisz</Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete confirmation dialog */}
      <Dialog open={deleteConfirmOpen} onOpenChange={setDeleteConfirmOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Usuń portfel</DialogTitle>
            <DialogDescription>
              Czy na pewno chcesz usunąć portfel „{activeName}”? Wszystkie dane (transakcje,
              operacje, wpłaty) zostaną trwale usunięte.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleteConfirmOpen(false)}>
              Anuluj
            </Button>
            <Button variant="destructive" onClick={handleDelete} disabled={deleting}>
              {deleting ? 'Usuwam…' : 'Usuń'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Purge data confirmation dialog */}
      <Dialog open={purgeConfirmOpen} onOpenChange={setPurgeConfirmOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Wyczyść dane portfela</DialogTitle>
            <DialogDescription>
              Czy na pewno chcesz usunąć wszystkie dane z portfela „{activeName}”? Usunięte zostaną
              wszystkie transakcje, dywidendy, wpłaty, wymiany walut i historia — zarówno
              zaimportowane, jak i dodane ręcznie. Ustawienia portfela zostaną zachowane.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPurgeConfirmOpen(false)}>
              Anuluj
            </Button>
            <Button variant="destructive" onClick={handlePurge} disabled={purging}>
              {purging ? 'Czyszczę…' : 'Wyczyść wszystko'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
