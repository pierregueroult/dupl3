import type { Amount } from "@dupl3/ledger"
import type { View } from "effect/ui"
import type { Html } from "effect/ui/html"
import type { Feedback } from "./feedback.ts"
import { formatMoney } from "./money.ts"
import { ui } from "./ui.ts"

export interface Choice {
  readonly value: string
  readonly label: string
}

export interface Column {
  readonly label: string
  readonly numeric?: boolean
}

export const asChoices = (items: ReadonlyArray<{ readonly id: string; readonly name: string }>): ReadonlyArray<Choice> =>
  items.map((i) => ({ value: i.id, label: i.name }))

// The building blocks every page shares, bound to the page's message type.
// Pages keep their own layout and classes; these only remove repetition.
export const viewKit = <M>(h: Html.H<M>) => {
  type Child = View.Input<M, never>

  const pageHeader = (title: string, lead: string, ...aside: ReadonlyArray<Child>) =>
    h.header.class("flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between").children(
      h.div.class("flex flex-col gap-1").children(
        h.h1.class(ui.pageTitle).children(title),
        h.p.class(ui.pageLead).children(lead)
      ),
      ...aside
    )

  const panelHeader = (title: string, note?: string) =>
    h.header.class("flex flex-col gap-0.5").children(
      h.h2.class(ui.panelTitle).children(title),
      note !== undefined && h.p.class(ui.panelNote).children(note)
    )

  const panel = (title: string, note: string | undefined, className: string | false, ...body: ReadonlyArray<Child>) =>
    h.section.class(ui.panel, className).children(panelHeader(title, note), ...body)

  const field = (label: string, ...controls: ReadonlyArray<Child>) => h.label.class(ui.label).children(label, ...controls)

  const textInput = (
    value: string,
    onInput: (value: string) => M,
    options: { readonly placeholder: string; readonly inputmode?: "decimal" | "numeric"; readonly className?: string }
  ) =>
    h.input
      .class(ui.field, options.className)
      .attr("required", "true")
      .attr("placeholder", options.placeholder)
      .attr("inputmode", options.inputmode)
      .value(value)
      .on("input", ({ value }) => onInput(value))

  const option = (choice: Choice) => h.option.attr("value", choice.value).children(choice.label)

  // A select; with a prompt, it starts on a disabled "Choose ..." option.
  const select = (
    value: string,
    onChange: (value: string) => M,
    choices: ReadonlyArray<Choice>,
    prompt?: string
  ) =>
    h.select.class(ui.field).attr("required", "true").value(value).on("change", ({ value }) => onChange(value)).children(
      prompt !== undefined && h.option.attr("value", "").attr("disabled", "true").children(prompt),
      ...choices.map(option)
    )

  const groupedSelect = (
    value: string,
    onChange: (value: string) => M,
    groups: ReadonlyArray<{ readonly label: string; readonly choices: ReadonlyArray<Choice> }>,
    prompt: string
  ) =>
    h.select.class(ui.field).attr("required", "true").value(value).on("change", ({ value }) => onChange(value)).children(
      h.option.attr("value", "").attr("disabled", "true").children(prompt),
      ...groups.map((g) => h.optgroup.attr("label", g.label).children(...g.choices.map(option)))
    )

  // The header row of a table inside a panel: edge cells line up with the
  // panel's padding.
  const tableHead = (...columns: ReadonlyArray<Column>) =>
    h.thead(h.tr(
      ...columns.map((c, i) =>
        h.th
          .class(c.numeric === true ? ui.headNum : ui.headCell, i === 0 && "pl-5", i === columns.length - 1 && "pr-5")
          .attr("scope", "col")
          .children(c.label === "" ? h.span.class("sr-only").children("Actions") : c.label)
      )
    ))

  const table = (columns: ReadonlyArray<Column>, rows: ReadonlyArray<Child>) =>
    h.div.class("-mx-5 overflow-x-auto").children(
      h.table.class(ui.table).children(tableHead(...columns), h.tbody.children(...rows))
    )

  const loading = () => h.p.class(ui.empty).children("Loading…")

  const loadFailed = (what: string) =>
    h.p.class(ui.errorNotice).attr("role", "alert").children(`${what} could not be loaded. Reload the page to try again.`)

  const empty = (text: string, link?: { readonly href: string; readonly label: string }) =>
    h.p.class(ui.empty).children(
      text,
      link !== undefined && " ",
      link !== undefined && h.a.class(ui.linkButton).attr("href", link.href).children(link.label)
    )

  const linkButton = (label: string, running: boolean, message: M, title?: string) =>
    h.button.class(ui.linkButton).attr("type", "button").attr("title", title).disabled(running).on("click", message).children(label)

  // The answer of the last action of `area`. The live region is always in
  // the page, so screen readers announce the text when it appears.
  const feedback = (current: Feedback | null, area: string) => {
    const shown = current !== null && current.area === area ? current : undefined
    return h.p
      .class("text-sm empty:hidden", shown?.failed === true ? "text-loss" : "text-gain")
      .attr("role", shown?.failed === true ? "alert" : "status")
      .attr("aria-live", "polite")
      .children(...(shown === undefined ? [] : [shown.text]))
  }

  // A form's submit button with the answer of its last submission beside it.
  const submitRow = (label: string, running: boolean, current: Feedback | null, area: string) =>
    h.div.class("flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-4").children(
      h.button.class(ui.primaryButton, "shrink-0").disabled(running).children(label),
      feedback(current, area)
    )

  const money = (amount: Amount) => h.span.class("whitespace-nowrap tabular-nums").children(`${formatMoney(amount)} €`)

  return {
    pageHeader,
    panelHeader,
    panel,
    field,
    textInput,
    select,
    groupedSelect,
    tableHead,
    table,
    loading,
    loadFailed,
    empty,
    linkButton,
    feedback,
    submitRow,
    money
  }
}
