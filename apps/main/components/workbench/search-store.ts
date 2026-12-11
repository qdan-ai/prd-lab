"use client";

import { create } from "zustand";
import type { WorkbenchSort } from "./types";

interface WorkbenchState {
  /** Matches the current server-rendered request signature so SSR never leaks state across requests. */
  syncKey: string | null;
  lastTab: "mine" | "team" | null;
  query: string;
  sort: WorkbenchSort;
  dept: string;
  owner: string;
  setQuery: (q: string) => void;
  hydrate: (
    syncKey: string,
    next: { tab: "mine" | "team"; sort: WorkbenchSort; dept: string; owner: string },
  ) => void;
  updateFilters: (
    syncKey: string,
    next: Partial<{ sort: WorkbenchSort; dept: string; owner: string; query: string }>,
    fallback: { sort: WorkbenchSort; dept: string; owner: string },
  ) => { sort: WorkbenchSort; dept: string; owner: string; query: string };
  clearForTabSwitch: () => void;
}

export const useWorkbenchSearchStore = create<WorkbenchState>((set, get) => ({
  syncKey: null,
  lastTab: null,
  query: "",
  sort: "updated",
  dept: "",
  owner: "",
  setQuery: (query) => set({ query }),
  hydrate: (syncKey, next) =>
    set((state) => ({
      syncKey,
      lastTab: next.tab,
      // Clear stale query when navigating back from another route onto a different tab.
      query: state.lastTab !== null && state.lastTab !== next.tab ? "" : state.query,
      sort: next.sort,
      dept: next.dept,
      owner: next.owner,
    })),
  updateFilters: (syncKey, next, fallback) => {
    const cur = get();
    const base =
      cur.syncKey === syncKey
        ? { sort: cur.sort, dept: cur.dept, owner: cur.owner, query: cur.query }
        : { sort: fallback.sort, dept: fallback.dept, owner: fallback.owner, query: cur.query };
    const merged = {
      sort: next.sort ?? base.sort,
      dept: next.dept !== undefined ? next.dept : base.dept,
      owner: next.owner !== undefined ? next.owner : base.owner,
      query: next.query !== undefined ? next.query : base.query,
    };
    set({
      syncKey,
      ...merged,
    });
    return merged;
  },
  clearForTabSwitch: () => set({ query: "", dept: "", owner: "", syncKey: null }),
}));
