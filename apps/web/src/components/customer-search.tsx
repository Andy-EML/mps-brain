'use client';

import { useState, useTransition } from 'react';
import { Loader2, Search } from 'lucide-react';
import type { VantageCustomerMatch } from '@mps/db/queries';
import { Button } from '@/components/ui/button';

const describe = (c: VantageCustomerMatch): string =>
  [c.reference, `${c.deviceCount} linked ${c.deviceCount === 1 ? 'device' : 'devices'}`].filter(Boolean).join(' · ');

/**
 * Find-a-customer state for a dialog. The dialog holds it, not `CustomerSearch`, so picking a customer
 * and then pressing Change shows the same search again.
 */
export function useCustomerSearch(find: (term: string) => Promise<VantageCustomerMatch[]>, initial: VantageCustomerMatch | null = null) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<VantageCustomerMatch[] | null>(null);
  const [picked, setPicked] = useState<VantageCustomerMatch | null>(initial);
  const [searching, startSearch] = useTransition();
  return {
    query,
    setQuery,
    results,
    picked,
    setPicked,
    searching,
    search: () => startSearch(async () => setResults(await find(query))),
    reset: () => {
      setQuery('');
      setResults(null);
      setPicked(initial);
    },
  };
}

export type CustomerSearchState = ReturnType<typeof useCustomerSearch>;

/** The customer a dialog is acting on, with a Change button back to the search. */
export function PickedCustomer({ customer, onChange }: { customer: VantageCustomerMatch; onChange: () => void }) {
  return (
    <div className="flex items-center justify-between gap-3 rounded-lg bg-muted/60 px-3 py-2">
      <span className="min-w-0">
        <span className="block truncate text-sm font-medium">{customer.name ?? `Vantage ${customer.vantageId}`}</span>
        <span className="block truncate text-xs text-muted-foreground">{describe(customer)}</span>
      </span>
      <Button type="button" variant="ghost" size="sm" onClick={onChange}>
        Change
      </Button>
    </div>
  );
}

/** The search box and its results. `note` adds a few words to a row, e.g. "has an override". */
export function CustomerSearch({ state, note }: { state: CustomerSearchState; note?: (customer: VantageCustomerMatch) => string | null }) {
  const { query, setQuery, results, setPicked, searching, search } = state;
  return (
    <>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          search();
        }}
        className="relative"
      >
        <Search
          aria-hidden
          className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
        />
        <input
          type="search"
          autoFocus
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Customer name or reference"
          aria-label="Search customers"
          className="h-10 w-full rounded-lg border border-line bg-card pr-20 pl-9 text-sm placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/40 focus-visible:outline-none"
        />
        <Button
          type="submit"
          size="sm"
          variant="secondary"
          disabled={searching}
          className="absolute top-1/2 right-2 -translate-y-1/2"
        >
          Search
        </Button>
      </form>

      <div className="max-h-[300px] min-h-[120px] overflow-y-auto rounded-lg border border-line">
        {searching ? (
          <p className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground">
            <Loader2 aria-hidden className="size-4 animate-spin" />
            Searching…
          </p>
        ) : results === null ? (
          <p className="py-10 text-center text-sm text-muted-foreground">Type at least two characters and press Search.</p>
        ) : results.length === 0 ? (
          <p className="py-10 text-center text-sm text-muted-foreground">No customer with a linked device matches “{query}”.</p>
        ) : (
          <ul>
            {results.map((row) => (
              <li key={row.vantageId} className="flex items-center gap-3 border-b border-line px-3 py-2.5 last:border-b-0">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{row.name ?? `Vantage ${row.vantageId}`}</span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {[describe(row), note?.(row)].filter(Boolean).join(' · ')}
                  </span>
                </span>
                <Button size="sm" variant="outline" onClick={() => setPicked(row)}>
                  Choose
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </>
  );
}
