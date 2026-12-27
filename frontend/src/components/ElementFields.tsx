import { ArrowDown, ArrowUp, Minus, Plus, Trash2, Upload } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent, type ReactNode } from "react";
import type { Field, Option, ProjectContext, RecordColumn, Values } from "../elements/types";

export interface FieldContext {
  project: ProjectContext;
  /** Store an image and return its path, or null if that failed. */
  uploadImage: (file: File) => Promise<string | null>;
}

interface FieldsProps {
  fields: Field[];
  values: Values;
  context: FieldContext;
  onChange: (next: Values) => void;
}

export function ElementFields({ fields, values, context, onChange }: FieldsProps) {
  return (
    <>
      {fields
        .filter((f) => f.when?.(values) ?? true)
        .map((field) => (
          <FieldRow
            key={field.key}
            field={field}
            values={values}
            context={context}
            set={(patch) => onChange({ ...values, ...patch })}
          />
        ))}
    </>
  );
}

function FieldRow({
  field,
  values,
  context,
  set,
}: {
  field: Field;
  values: Values;
  context: FieldContext;
  set: (patch: Values) => void;
}) {
  const id = useId();
  const value = values[field.key];
  const put = (next: unknown) => set({ [field.key]: next });
  const hint = field.hint ? <small id={`${id}-hint`}>{field.hint}</small> : null;
  const described = field.hint ? `${id}-hint` : undefined;

  if (field.kind === "toggle") {
    return (
      <div className="el-field el-toggle">
        <label htmlFor={id}>{field.label}</label>
        <input id={id} type="checkbox" checked={Boolean(value)} aria-describedby={described} onChange={(e) => put(e.target.checked)} />
        {hint}
      </div>
    );
  }

  let control: ReactNode;
  let group = false;
  switch (field.kind) {
    case "text":
    case "label":
      control = (
        <TextInput
          id={id}
          describedBy={described}
          value={String(value ?? "")}
          mono={field.kind === "label" || field.mono}
          placeholder={field.kind === "label" ? "Needed only to refer to it" : field.placeholder}
          onChange={put}
        />
      );
      break;
    case "area":
      control = (
        <textarea
          id={id}
          className={field.mono ? "mono" : undefined}
          rows={field.rows ?? 5}
          value={String(value ?? "")}
          placeholder={field.placeholder}
          aria-describedby={described}
          spellCheck={!field.mono}
          onChange={(e) => put(e.target.value)}
        />
      );
      break;
    case "number":
      control = <NumberInput id={id} field={field} value={value} onChange={put} />;
      break;
    case "select":
      control = (
        <Select
          id={id}
          value={String(value ?? "")}
          options={typeof field.options === "function" ? field.options(values, context.project) : field.options}
          onChange={put}
        />
      );
      break;
    case "image":
      control = <ImageInput id={id} value={String(value ?? "")} context={context} onChange={put} />;
      break;
    case "citations":
      group = true;
      control = <Citations value={value as string[]} context={context} onChange={put} />;
      break;
    case "lines":
      group = true;
      control = (
        <Records
          item={field.item}
          columns={[{ key: "text", label: field.item, kind: "text", mono: field.mono }]}
          blank={{ text: "" }}
          rows={(value as string[]).map((text) => ({ text }))}
          all={values}
          context={context}
          onChange={(rows) => put(rows.map((r) => r.text))}
        />
      );
      break;
    case "records":
      group = true;
      control = (
        <Records
          item={field.item}
          columns={field.columns}
          blank={field.blank}
          rows={value as Values[]}
          all={values}
          context={context}
          onChange={put}
        />
      );
      break;
    case "grid":
      group = true;
      control = <Grid field={field} values={values} set={set} />;
      break;
  }

  return (
    <div className="el-field" role={group ? "group" : undefined} aria-labelledby={group ? id : undefined}>
      {group ? (
        <span id={id} className="el-label">
          {field.label}
        </span>
      ) : (
        <label htmlFor={id}>{field.label}</label>
      )}
      {control}
      {hint}
    </div>
  );
}

// ---------------------------------------------------------------------------

/** One line normally; grows when the source already holds several lines. */
function TextInput({
  id,
  value,
  onChange,
  mono,
  placeholder,
  label,
  describedBy,
  onKeyDown,
}: {
  id?: string;
  value: string;
  onChange: (v: string) => void;
  mono?: boolean;
  placeholder?: string;
  label?: string;
  describedBy?: string;
  onKeyDown?: (e: KeyboardEvent<HTMLElement>) => void;
}) {
  const shared = {
    id,
    value,
    placeholder,
    className: mono ? "mono" : undefined,
    "aria-label": label,
    "aria-describedby": describedBy,
    spellCheck: !mono,
  };
  return value.includes("\n") ? (
    <textarea {...shared} rows={Math.min(8, value.split("\n").length)} onChange={(e) => onChange(e.target.value)} />
  ) : (
    <input {...shared} type="text" onChange={(e) => onChange(e.target.value)} onKeyDown={onKeyDown} />
  );
}

function Select({
  id,
  value,
  options,
  onChange,
  label,
}: {
  id?: string;
  value: string;
  options: Option[];
  onChange: (v: string) => void;
  label?: string;
}) {
  return (
    <select id={id} aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

function NumberInput({
  id,
  field,
  value,
  onChange,
}: {
  id: string;
  field: Extract<Field, { kind: "number" }>;
  value: unknown;
  onChange: (v: number | "") => void;
}) {
  // What is being typed, which may be empty or below the minimum for a moment.
  const [typing, setTyping] = useState<string | null>(null);
  const shown = typing ?? String(value ?? "");
  return (
    <span className="el-number">
      <input
        id={id}
        type="number"
        min={field.min}
        max={field.max}
        step={field.step ?? 1}
        value={shown}
        placeholder={field.optional}
        onChange={(e) => {
          const text = e.target.value;
          setTyping(text);
          if (text === "") {
            if (field.optional) onChange("");
            return;
          }
          const n = Number(text);
          if (n >= field.min && n <= field.max) onChange(n);
        }}
        onBlur={() => {
          const n = Number(typing);
          if (typing) onChange(Math.min(field.max, Math.max(field.min, n)));
          setTyping(null);
        }}
      />
      {field.suffix && (shown !== "" || !field.optional) ? <span>{field.suffix}</span> : null}
    </span>
  );
}

function ImageInput({
  id,
  value,
  context,
  onChange,
  label,
}: {
  id?: string;
  value: string;
  context: FieldContext;
  onChange: (v: string) => void;
  label?: string;
}) {
  const picker = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  // The form may have changed by the time an upload finishes.
  const latest = useRef(onChange);
  latest.current = onChange;
  const images = context.project.images;
  const options = [
    { value: "", label: "Placeholder image" },
    ...[...new Set([...images, ...(value ? [value] : [])])].map((p) => ({ value: p, label: p })),
  ];
  const upload = async (file: File | undefined) => {
    if (!file || busy) return;
    setBusy(true);
    const path = await context.uploadImage(file);
    setBusy(false);
    if (path) latest.current(path);
  };
  return (
    <span
      className="el-image"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        void upload(e.dataTransfer.files[0]);
      }}
    >
      <Select id={id} label={label} value={value} options={options} onChange={onChange} />
      <button type="button" className="tool" disabled={busy} onClick={() => picker.current?.click()} title="Add an image from your computer">
        <Upload />
        {busy ? "Adding…" : "Upload"}
      </button>
      <input
        ref={picker}
        type="file"
        hidden
        accept=".png,.jpg,.jpeg,.pdf,.eps"
        onChange={(e) => {
          void upload(e.target.files?.[0]);
          e.target.value = "";
        }}
      />
    </span>
  );
}

function Citations({ value, context, onChange }: { value: string[]; context: FieldContext; onChange: (v: string[]) => void }) {
  const [filter, setFilter] = useState("");
  const known = context.project.citations;
  const all = [...known, ...value.filter((k) => !known.some((c) => c.key === k)).map((key) => ({ key, title: "Not in your .bib files" }))];
  const shown = all.filter((c) => `${c.key} ${c.title}`.toLowerCase().includes(filter.trim().toLowerCase()));
  return (
    <>
      {all.length > 6 && (
        <input type="search" value={filter} placeholder="Filter sources" aria-label="Filter sources" onChange={(e) => setFilter(e.target.value)} />
      )}
      <ul className="el-sources">
        {shown.map((c) => (
          <li key={c.key}>
            <label>
              <input
                type="checkbox"
                checked={value.includes(c.key)}
                onChange={(e) => onChange(e.target.checked ? [...value, c.key] : value.filter((k) => k !== c.key))}
              />
              <span>
                <code>{c.key}</code>
                {c.title}
              </span>
            </label>
          </li>
        ))}
        {!shown.length && <li className="el-none">No matching sources</li>}
      </ul>
    </>
  );
}

function Records({
  item,
  columns,
  blank,
  rows,
  all,
  context,
  onChange,
}: {
  item: string;
  columns: RecordColumn[];
  blank: Values;
  rows: Values[];
  all: Values;
  context: FieldContext;
  onChange: (rows: Values[]) => void;
}) {
  const list = useRef<HTMLOListElement>(null);
  const [focusRow, setFocusRow] = useState<number | null>(null);
  useLayoutEffect(() => {
    if (focusRow === null) return;
    const row = list.current?.children[focusRow];
    row?.querySelector<HTMLElement>("input:not([type=file]), textarea, select")?.focus();
    setFocusRow(null);
  }, [focusRow]);

  const add = (at: number) => {
    onChange([...rows.slice(0, at), { ...blank }, ...rows.slice(at)]);
    setFocusRow(at);
  };
  const move = (from: number, to: number) => {
    const next = [...rows];
    next.splice(to, 0, ...next.splice(from, 1));
    onChange(next);
  };
  const stacked = columns.length > 2;

  return (
    <div className="el-records">
      <ol ref={list} className={stacked ? "stacked" : undefined}>
        {rows.map((row, i) => (
          <li key={i}>
            <div className="el-record-fields">
              {columns
                .filter((c) => c.when?.(row, all) ?? true)
                .map((c) => {
                  const name = `${c.label}, ${item} ${i + 1}`;
                  const put = (v: string) => onChange(rows.map((r, k) => (k === i ? { ...r, [c.key]: v } : r)));
                  const control =
                    c.kind === "select" ? (
                      <Select label={name} value={String(row[c.key] ?? "")} options={c.options ?? []} onChange={put} />
                    ) : c.kind === "image" ? (
                      <ImageInput label={name} value={String(row[c.key] ?? "")} context={context} onChange={put} />
                    ) : (
                      <TextInput
                        label={name}
                        value={String(row[c.key] ?? "")}
                        mono={c.mono}
                        placeholder={stacked ? c.placeholder : c.label}
                        onChange={put}
                        onKeyDown={(e) => {
                          if (e.key !== "Enter" || stacked || e.nativeEvent.isComposing) return;
                          e.preventDefault();
                          add(i + 1);
                        }}
                      />
                    );
                  return (
                    <div key={c.key} className={`el-record-field ${c.kind}`}>
                      {stacked && <span aria-hidden="true">{c.label}</span>}
                      {control}
                    </div>
                  );
                })}
            </div>
            <div className="el-record-actions">
              <button type="button" aria-label={`Move ${item} ${i + 1} up`} title="Move up" disabled={i === 0} onClick={() => move(i, i - 1)}>
                <ArrowUp />
              </button>
              <button
                type="button"
                aria-label={`Move ${item} ${i + 1} down`}
                title="Move down"
                disabled={i === rows.length - 1}
                onClick={() => move(i, i + 1)}
              >
                <ArrowDown />
              </button>
              <button
                type="button"
                aria-label={`Remove ${item} ${i + 1}`}
                title="Remove"
                disabled={rows.length === 1}
                onClick={() => onChange(rows.filter((_, k) => k !== i))}
              >
                <Trash2 />
              </button>
            </div>
          </li>
        ))}
      </ol>
      <button type="button" className="tool" onClick={() => add(rows.length)}>
        <Plus />
        Add {item}
      </button>
    </div>
  );
}

// ---------------------------------------------------------------------------

const MAX_ROWS = 200;

function Stepper({ label, value, min, max, onChange }: { label: string; value: number; min: number; max: number; onChange: (n: number) => void }) {
  const [typing, setTyping] = useState<string | null>(null);
  const commit = () => {
    const n = Math.round(Number(typing));
    if (typing && Number.isFinite(n)) onChange(Math.min(max, Math.max(min, n)));
    setTyping(null);
  };
  return (
    <div className="el-stepper">
      <span aria-hidden="true">{label}</span>
      <button type="button" aria-label={`Fewer ${label.toLowerCase()}`} disabled={value <= min} onClick={() => onChange(value - 1)}>
        <Minus />
      </button>
      <input
        inputMode="numeric"
        aria-label={label}
        value={typing ?? value}
        onChange={(e) => setTyping(e.target.value.replace(/\D/g, ""))}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key !== "Enter") return;
          e.preventDefault();
          commit();
        }}
      />
      <button type="button" aria-label={`More ${label.toLowerCase()}`} disabled={value >= max} onClick={() => onChange(value + 1)}>
        <Plus />
      </button>
    </div>
  );
}

const ALIGNMENTS = [
  { value: "l", label: "Left" },
  { value: "c", label: "Centre" },
  { value: "r", label: "Right" },
];

function Grid({ field, values, set }: { field: Extract<Field, { kind: "grid" }>; values: Values; set: (patch: Values) => void }) {
  const cells = values[field.key] as string[][];
  const aligns = field.alignKey ? (values[field.alignKey] as string[]) : null;
  const table = useRef<HTMLTableElement>(null);
  const [active, setActive] = useState({ row: 0, col: 0 });
  const rows = cells.length;
  const cols = cells[0]?.length ?? 1;
  const minCols = field.minColumns ?? 1;
  const row = Math.min(active.row, rows - 1);
  const col = Math.min(active.col, cols - 1);

  const put = (nextCells: string[][], nextAligns?: string[]) =>
    set({ [field.key]: nextCells, ...(field.alignKey && nextAligns ? { [field.alignKey]: nextAligns } : {}) });

  const resize = (r: number, c: number, from = cells) => {
    const width = Math.min(field.maxColumns, Math.max(minCols, c));
    const height = Math.min(MAX_ROWS, Math.max(1, r));
    put(
      Array.from({ length: height }, (_, i) => Array.from({ length: width }, (_, j) => from[i]?.[j] ?? "")),
      aligns ? Array.from({ length: width }, (_, j) => aligns[j] ?? "c") : undefined,
    );
  };
  const removeRow = () => put(cells.filter((_, i) => i !== row));
  const addRow = () => put([...cells.slice(0, row + 1), Array<string>(cols).fill(""), ...cells.slice(row + 1)]);
  const removeCol = () =>
    put(cells.map((r) => r.filter((_, j) => j !== col)), aligns?.filter((_, j) => j !== col));
  const addCol = () =>
    put(
      cells.map((r) => [...r.slice(0, col + 1), "", ...r.slice(col + 1)]),
      aligns ? [...aligns.slice(0, col + 1), aligns[col] ?? "c", ...aligns.slice(col + 1)] : undefined,
    );

  const focusCell = (r: number, c: number) =>
    table.current?.querySelector<HTMLInputElement>(`[data-cell="${r}-${c}"]`)?.focus();

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>, r: number, c: number) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Enter" || e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      focusCell(r + (e.key === "ArrowUp" || e.shiftKey ? -1 : 1), c);
    }
  };

  /** A block copied from a spreadsheet fills cells from here on, growing the grid. */
  const onPaste = (e: ClipboardEvent<HTMLInputElement>, r: number, c: number) => {
    const text = e.clipboardData.getData("text/plain").replace(/\r\n?/g, "\n").replace(/\n$/, "");
    if (!/[\t\n]/.test(text)) return;
    e.preventDefault();
    const block = text.split("\n").map((l) => l.split("\t"));
    const next = cells.map((x) => [...x]);
    block.forEach((line, i) =>
      line.forEach((v, j) => {
        (next[r + i] ??= [])[c + j] = v.trim();
      }),
    );
    resize(next.length, Math.max(cols, ...next.map((x) => x.length)), next);
  };

  return (
    <div className="el-grid">
      <div className="el-grid-size">
        <Stepper label="Rows" value={rows} min={1} max={MAX_ROWS} onChange={(n) => resize(n, cols)} />
        <Stepper label="Columns" value={cols} min={minCols} max={field.maxColumns} onChange={(n) => resize(rows, n)} />
      </div>
      <div className="el-grid-scroll">
        <table ref={table}>
          {aligns && (
            <thead>
              <tr>
                {aligns.map((a, j) => {
                  const wrap = `p{${Math.floor(90 / cols) / 100}\\linewidth}`;
                  const wrapped = !/^[lcr]$/.test(a);
                  return (
                    <th key={j}>
                      <Select
                        label={`Alignment of column ${j + 1}`}
                        value={a}
                        options={[...ALIGNMENTS, { value: wrapped ? a : wrap, label: "Wrap text" }]}
                        onChange={(v) => put(cells, aligns.map((x, k) => (k === j ? v : x)))}
                      />
                    </th>
                  );
                })}
              </tr>
            </thead>
          )}
          <tbody>
            {cells.map((line, r) => (
              <tr key={r}>
                {line.map((cell, c) => (
                  <td key={c}>
                    <input
                      data-cell={`${r}-${c}`}
                      className={field.mono ? "mono" : undefined}
                      aria-label={`Row ${r + 1}, column ${c + 1}`}
                      value={cell}
                      onFocus={() => setActive({ row: r, col: c })}
                      onChange={(e) =>
                        put(cells.map((x, i) => (i === r ? x.map((y, j) => (j === c ? e.target.value : y)) : x)))
                      }
                      onKeyDown={(e) => onKeyDown(e, r, c)}
                      onPaste={(e) => onPaste(e, r, c)}
                    />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="el-grid-actions">
        <span>
          Row {row + 1}
          <button type="button" title={`Add a row below row ${row + 1}`} aria-label={`Add a row below row ${row + 1}`} disabled={rows >= MAX_ROWS} onClick={addRow}>
            <Plus />
          </button>
          <button type="button" title={`Remove row ${row + 1}`} aria-label={`Remove row ${row + 1}`} disabled={rows <= 1} onClick={removeRow}>
            <Trash2 />
          </button>
        </span>
        <span>
          Column {col + 1}
          <button
            type="button"
            title={`Add a column after column ${col + 1}`}
            aria-label={`Add a column after column ${col + 1}`}
            disabled={cols >= field.maxColumns}
            onClick={addCol}
          >
            <Plus />
          </button>
          <button type="button" title={`Remove column ${col + 1}`} aria-label={`Remove column ${col + 1}`} disabled={cols <= minCols} onClick={removeCol}>
            <Trash2 />
          </button>
        </span>
      </div>
    </div>
  );
}
