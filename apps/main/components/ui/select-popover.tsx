"use client";

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { Check, ChevronDown, Search, X } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

export interface SelectPopoverOption {
  value: string;
  label: string;
  /** Optional text shown on the right (count, department meta, scope hint). */
  meta?: string;
  metaTone?: "muted" | "warning";
  /** Optional subtle status dot before the label (e.g. warning dot for 未归属). */
  dotTone?: "warning" | "neutral";
  /** Extra keywords matched by search (not displayed separately). */
  keywords?: string;
  /** Render a thin divider above this option when unfiltered. */
  separatorBefore?: boolean;
  /** Disable selection of this option (skipped by keyboard navigation). */
  disabled?: boolean;
  /** Compact reason pill shown on the right side when disabled. */
  disabledReason?: string;
  /** Optional tooltip text; defaults to `label` when omitted. */
  title?: string;
  testId?: string;
}

export function findFirstEnabledIndex(
  options: readonly Pick<SelectPopoverOption, "disabled">[],
): number {
  return options.findIndex((opt) => !opt.disabled);
}

export function findLastEnabledIndex(
  options: readonly Pick<SelectPopoverOption, "disabled">[],
): number {
  for (let i = options.length - 1; i >= 0; i -= 1) {
    if (!options[i]?.disabled) return i;
  }
  return -1;
}

export function findInitialActiveIndex(
  options: readonly Pick<SelectPopoverOption, "value" | "disabled">[],
  selectedValue: string,
): number {
  const selectedIdx = options.findIndex((opt) => opt.value === selectedValue && !opt.disabled);
  if (selectedIdx >= 0) return selectedIdx;
  return findFirstEnabledIndex(options);
}

export function findNextEnabledIndex(
  options: readonly Pick<SelectPopoverOption, "disabled">[],
  currentIndex: number,
  direction: 1 | -1,
): number {
  const len = options.length;
  if (len === 0) return -1;
  const start =
    currentIndex < 0 || currentIndex >= len
      ? direction === 1
        ? -1
        : len
      : currentIndex;
  for (let step = 1; step <= len; step += 1) {
    const candidate = (((start + direction * step) % len) + len) % len;
    if (!options[candidate]?.disabled) {
      return candidate;
    }
  }
  return -1;
}

export interface SelectPopoverProps {
  value: string;
  options: readonly SelectPopoverOption[];
  onValueChange: (nextValue: string, triggerEl: HTMLButtonElement | null) => void;
  ariaLabel: string;
  /** Muted prefix rendered before the selected value inside the trigger (e.g. "人员："). */
  prefixLabel?: string;
  /** Optional custom label shown in the trigger instead of selected option's label. */
  triggerLabel?: string;
  /** Optional tooltip title shown on the trigger button. */
  triggerTitle?: string;
  /** Optional small icon on the left side of the trigger. */
  leadingIcon?: ReactNode;
  /** Optional small icon rendered after the label inside the trigger. */
  trailingIcon?: ReactNode;
  /**
   * "default": crisp bordered control (toolbars, filters, sort).
   * "inline": Linear-style ghost trigger for table cells (reveals border & chevron on hover/open).
   */
  variant?: "default" | "inline";
  /**
   * "auto" enables search when options.length >= 8.
   * true/false forces search on/off.
   */
  searchable?: boolean | "auto";
  searchPlaceholder?: string;
  emptyText?: string;
  placeholder?: string;
  disabled?: boolean;
  align?: "start" | "center" | "end";
  triggerClassName?: string;
  contentClassName?: string;
  testId?: string;
  popoverTestId?: string;
  searchTestId?: string;
  /** Highlight trigger border slightly when a non-empty filter is active. */
  active?: boolean;
}

export function SelectPopover({
  value,
  options,
  onValueChange,
  ariaLabel,
  prefixLabel,
  triggerLabel,
  triggerTitle,
  leadingIcon,
  trailingIcon,
  variant = "default",
  searchable = "auto",
  searchPlaceholder = "搜索…",
  emptyText = "无匹配项",
  placeholder = "请选择",
  disabled = false,
  align = "start",
  triggerClassName,
  contentClassName,
  testId,
  popoverTestId,
  searchTestId,
  active = false,
}: SelectPopoverProps) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [activeIndex, setActiveIndex] = useState(-1);

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLUListElement | null>(null);

  const showSearch = searchable === "auto" ? options.length >= 8 : Boolean(searchable);

  const selectedOption = useMemo(
    () => options.find((opt) => opt.value === value) ?? null,
    [options, value],
  );

  const filteredOptions = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return options;
    return options.filter((opt) => {
      if (opt.label.toLowerCase().includes(q)) return true;
      if (opt.meta && opt.meta.toLowerCase().includes(q)) return true;
      if (opt.keywords && opt.keywords.toLowerCase().includes(q)) return true;
      return false;
    });
  }, [options, search]);

  useEffect(() => {
    if (!open) return;
    setActiveIndex(findInitialActiveIndex(filteredOptions, value));
  }, [open, filteredOptions, value]);

  useEffect(() => {
    if (!open || activeIndex < 0 || !listRef.current) return;
    const el = listRef.current.querySelector<HTMLElement>(`[data-option-index="${activeIndex}"]`);
    el?.scrollIntoView({ block: "nearest" });
  }, [open, activeIndex]);

  function handleOpenChange(next: boolean) {
    if (disabled && next) return;
    setOpen(next);
    if (!next) {
      setSearch("");
      setActiveIndex(-1);
    }
  }

  function commitSelection(nextValue: string) {
    const target = options.find((opt) => opt.value === nextValue);
    if (target?.disabled) return;
    setOpen(false);
    setSearch("");
    setActiveIndex(-1);
    onValueChange(nextValue, triggerRef.current);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (filteredOptions.length === 0) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveIndex((prev) => findNextEnabledIndex(filteredOptions, prev, 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveIndex((prev) => findNextEnabledIndex(filteredOptions, prev, -1));
    } else if (event.key === "Home") {
      event.preventDefault();
      setActiveIndex(findFirstEnabledIndex(filteredOptions));
    } else if (event.key === "End") {
      event.preventDefault();
      setActiveIndex(findLastEnabledIndex(filteredOptions));
    } else if (event.key === "Enter") {
      const target = filteredOptions[activeIndex];
      if (target && !target.disabled) {
        event.preventDefault();
        commitSelection(target.value);
      }
    }
  }

  const displayLabel = triggerLabel ?? selectedOption?.label ?? placeholder;
  const isInline = variant === "inline";
  const hasSearchText = search.trim().length > 0;

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <button
          ref={triggerRef}
          type="button"
          disabled={disabled}
          title={triggerTitle}
          aria-label={ariaLabel}
          aria-haspopup="listbox"
          aria-expanded={open}
          data-testid={testId}
          data-value={value}
          className={cn(
            "group/trigger inline-flex items-center justify-between gap-1.5 text-left transition-colors select-none cursor-pointer",
            "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink-900 focus-visible:ring-offset-1 focus-visible:ring-offset-white",
            "disabled:opacity-45 disabled:cursor-not-allowed",
            isInline
              ? cn(
                  "h-7 -mx-2 px-2 rounded-[var(--radius-sm)] border border-transparent text-[12px]",
                  "hover:border-ink-200 hover:bg-ink-100/70",
                  "data-[state=open]:border-ink-300 data-[state=open]:bg-ink-100/80",
                  selectedOption?.dotTone === "warning" ? "text-ink-600" : "text-ink-800",
                )
              : cn(
                  "h-8 px-2.5 rounded-[var(--radius-md)] border text-[12.5px] bg-white text-ink-800",
                  active
                    ? "border-ink-400 bg-ink-50/70 text-ink-950"
                    : "border-ink-200 hover:border-ink-300 hover:bg-ink-50/40",
                  "data-[state=open]:border-ink-500",
                ),
            triggerClassName,
          )}
        >
          <span className="inline-flex items-center gap-1.5 min-w-0 truncate">
            {leadingIcon ? (
              <span className="text-ink-400 shrink-0 inline-flex items-center">{leadingIcon}</span>
            ) : null}
            {selectedOption?.dotTone === "warning" ? (
              <span
                aria-hidden
                className="w-1.5 h-1.5 rounded-full bg-[color:var(--color-warning)] shrink-0"
              />
            ) : null}
            <span className="truncate">
              {prefixLabel ? <span className="text-ink-400 font-normal">{prefixLabel}</span> : null}
              <span className={active && !isInline ? "font-medium text-ink-950" : undefined}>
                {displayLabel}
              </span>
            </span>
            {trailingIcon ? (
              <span className="text-ink-400 shrink-0 inline-flex items-center">{trailingIcon}</span>
            ) : null}
          </span>
          <ChevronDown
            size={isInline ? 12 : 13}
            strokeWidth={2}
            aria-hidden
            className={cn(
              "shrink-0 transition-all duration-150",
              isInline
                ? "text-ink-300 group-hover/trigger:text-ink-600 group-focus-visible/trigger:text-ink-700 group-data-[state=open]/trigger:text-ink-700"
                : "text-ink-400 group-hover/trigger:text-ink-600",
              open && "rotate-180",
            )}
          />
        </button>
      </PopoverTrigger>

      <PopoverContent
        align={align}
        data-testid={popoverTestId}
        className={cn("min-w-[200px] p-1 shadow-[var(--shadow-popup)]", contentClassName)}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          if (showSearch) {
            searchInputRef.current?.focus();
          } else {
            listRef.current?.focus();
          }
        }}
      >
        {showSearch ? (
          <div className="relative p-0.5 pb-1">
            <Search
              size={12}
              aria-hidden
              className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 -mt-0.5 text-ink-400"
            />
            <input
              ref={searchInputRef}
              type="text"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              onKeyDown={handleKeyDown}
              placeholder={searchPlaceholder}
              aria-label={searchPlaceholder}
              data-testid={searchTestId}
              className="h-7 w-full pl-7 pr-6 text-[12px] bg-ink-50/70 border border-ink-200 rounded-[var(--radius-sm)] text-ink-900 placeholder:text-ink-400 transition-colors focus-visible:outline-none focus-visible:bg-white focus-visible:border-ink-400"
            />
            {hasSearchText ? (
              <button
                type="button"
                aria-label="清空搜索"
                onClick={() => {
                  setSearch("");
                  searchInputRef.current?.focus();
                }}
                className="absolute right-1.5 top-1/2 -translate-y-1/2 -mt-0.5 p-0.5 rounded-[var(--radius-sm)] text-ink-400 hover:text-ink-800 hover:bg-ink-150 transition-colors cursor-pointer"
              >
                <X size={11} />
              </button>
            ) : null}
          </div>
        ) : null}

        <ul
          ref={listRef}
          tabIndex={showSearch ? -1 : 0}
          role="listbox"
          aria-label={ariaLabel}
          onKeyDown={showSearch ? undefined : handleKeyDown}
          className="max-h-60 overflow-y-auto space-y-0.5 outline-none"
        >
          {filteredOptions.map((opt, index) => {
            const isDisabled = Boolean(opt.disabled);
            const selected = opt.value === value;
            const highlighted = !isDisabled && index === activeIndex;
            const showDivider = Boolean(opt.separatorBefore && !hasSearchText && index > 0);
            const optionTitle = opt.title ?? opt.label;
            return (
              <li
                key={opt.value}
                className={showDivider ? "pt-1 mt-1 border-t border-ink-150" : undefined}
              >
                <button
                  type="button"
                  role="option"
                  disabled={isDisabled}
                  aria-disabled={isDisabled ? "true" : undefined}
                  aria-selected={selected}
                  title={optionTitle}
                  data-option-index={index}
                  data-value={opt.value}
                  data-testid={opt.testId}
                  onMouseEnter={() => {
                    if (!isDisabled) setActiveIndex(index);
                  }}
                  onFocus={() => {
                    if (!isDisabled) setActiveIndex(index);
                  }}
                  onClick={() => {
                    if (!isDisabled) commitSelection(opt.value);
                  }}
                  className={cn(
                    "w-full px-2 py-1.5 rounded-[var(--radius-sm)] text-[12.5px] flex items-center justify-between gap-2 text-left transition-colors",
                    isDisabled
                      ? cn("text-ink-400 cursor-not-allowed", selected && "bg-ink-50")
                      : selected
                        ? "bg-ink-100/90 text-ink-950 font-medium cursor-pointer"
                        : highlighted
                          ? "bg-ink-100 text-ink-900 cursor-pointer"
                          : "text-ink-700 hover:bg-ink-100 hover:text-ink-900 cursor-pointer",
                  )}
                >
                  <span className="inline-flex items-center gap-1.5 min-w-0 flex-1">
                    <span className="w-3.5 shrink-0 inline-flex items-center justify-center">
                      {selected ? (
                        <Check
                          size={12}
                          strokeWidth={2.5}
                          className={isDisabled ? "text-ink-400" : "text-ink-900"}
                        />
                      ) : null}
                    </span>
                    {opt.dotTone === "warning" ? (
                      <span
                        aria-hidden
                        className="w-1.5 h-1.5 rounded-full bg-[color:var(--color-warning)] shrink-0"
                      />
                    ) : null}
                    <span className="truncate">
                      {opt.label}
                    </span>
                  </span>
                  {opt.disabledReason ? (
                    <span className="text-[10.5px] leading-4 shrink-0 px-1.5 py-0.5 rounded-[var(--radius-sm)] bg-ink-100 text-ink-400">
                      {opt.disabledReason}
                    </span>
                  ) : opt.meta ? (
                    <span
                      className={cn(
                        "text-[11px] tabular-nums shrink-0 max-w-[104px] truncate",
                        opt.metaTone === "warning"
                          ? "px-1.5 py-0.5 rounded-[var(--radius-sm)] bg-ink-100 text-ink-600"
                          : "text-ink-400",
                      )}
                      title={opt.meta}
                    >
                      {opt.meta}
                    </span>
                  ) : null}
                </button>
              </li>
            );
          })}

          {filteredOptions.length === 0 ? (
            <li className="py-3 text-center text-[12px] text-ink-400 select-none">{emptyText}</li>
          ) : null}
        </ul>
      </PopoverContent>
    </Popover>
  );
}
