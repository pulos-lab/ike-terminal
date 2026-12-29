import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { toast } from 'sonner';
import { TickerAutocomplete } from '@/components/shared/TickerAutocomplete';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { api, ApiError, DEMO_READ_ONLY } from '@/lib/api-client';
import { QUERY_KEYS } from '@/lib/query-keys';
import { researchError } from './CompanyTile';

export function AddCompanyDialog() {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [symbol, setSymbol] = useState('');
  const add = useMutation({
    mutationFn: api.addToWatchlist,
    onSuccess: async (added) => {
      await queryClient.invalidateQueries({ queryKey: QUERY_KEYS.watchlist });
      toast.success(`Dodano ${added.symbol} do watchlisty`);
      setOpen(false);
    },
  });
  const changeOpen = (next: boolean) => {
    setOpen(next);
    setSymbol('');
    add.reset();
  };
  // W demo klient API pokazał już zachętę do założenia konta.
  const error =
    add.error instanceof ApiError && add.error.code === DEMO_READ_ONLY ? null : add.error;

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogTrigger asChild>
        <Button size="sm" className="h-9">
          <Plus className="h-4 w-4" aria-hidden />
          Dodaj spółkę
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Dodaj spółkę</DialogTitle>
          <DialogDescription>
            Spółki z Twoich portfeli są na liście od razu. Tu dodasz inne albo przywrócisz usunięte.
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (symbol.trim()) add.mutate(symbol.trim());
          }}
        >
          <TickerAutocomplete
            value={symbol}
            onChange={(value) => {
              setSymbol(value);
              if (add.isError) add.reset();
            }}
            placeholder="Nazwa albo ticker, np. CDR.WA"
          />
          {error && (
            <p role="alert" className="text-sm text-loss">
              {researchError(error)}
            </p>
          )}
          <DialogFooter>
            <Button type="submit" disabled={!symbol.trim() || add.isPending}>
              {add.isPending ? 'Sprawdzam dane…' : 'Dodaj'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
