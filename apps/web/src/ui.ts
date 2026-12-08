// Class lists shared by the pages, written out in full so Tailwind finds them.
export const ui = {
  page: "flex flex-col gap-6",
  pageTitle: "text-2xl font-semibold tracking-tight text-ink",
  pageLead: "text-sm text-muted",
  panel: "flex min-w-0 flex-col gap-4 rounded-lg border border-line bg-surface p-5",
  panelTitle: "text-sm font-semibold text-ink",
  panelNote: "text-xs text-subtle",
  label: "flex flex-col gap-1.5 text-xs font-medium text-muted",
  field: "h-9 w-full rounded-md border border-line-strong bg-surface px-3 text-sm text-ink placeholder:text-subtle focus:border-accent focus:outline-none focus-visible:outline-none focus:ring-2 focus:ring-accent/20",
  primaryButton: "inline-flex h-9 items-center justify-center gap-2 rounded-md bg-accent px-4 text-sm font-medium text-white hover:bg-accent-strong disabled:opacity-50",
  secondaryButton: "inline-flex h-9 items-center justify-center gap-2 rounded-md border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-sunken disabled:opacity-50",
  linkButton: "text-sm font-medium text-accent hover:text-accent-strong hover:underline",
  notice: "rounded-md border border-line bg-sunken px-4 py-3 text-sm text-ink",
  errorNotice: "rounded-md border border-loss/30 bg-loss-soft px-4 py-3 text-sm text-loss",
  empty: "text-sm text-muted",
  table: "w-full border-collapse text-sm",
  headCell: "border-b border-line px-3 py-2 text-left text-xs font-medium text-subtle",
  headNum: "border-b border-line px-3 py-2 text-right text-xs font-medium text-subtle",
  cell: "border-b border-line px-3 py-2.5 text-ink",
  numCell: "border-b border-line px-3 py-2.5 text-right tabular-nums"
} as const
