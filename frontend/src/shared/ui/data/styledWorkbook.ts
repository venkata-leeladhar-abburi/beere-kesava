/**
 * styledWorkbook — a formatted .xlsx writer, with no dependencies.
 * ═══════════════════════════════════════════════════════════════════════════
 * WHY THIS EXISTS. `exportTable.ts` writes data dumps through SheetJS, which
 * is the right tool for "give me the rows". It cannot do the other job: a
 * sheet a shop owner prints and walks the racks with. SheetJS's community
 * build silently DROPS every `cell.s` style it is handed — verified against
 * 0.20.3, whose `xl/styles.xml` comes out with one font, two fills and one
 * cellXf no matter what you attach — so fills, bold headers, borders and
 * frozen panes are simply not reachable through it. The styling build is
 * commercial, and ExcelJS is ~270 KB gzipped against ~110 KB of headroom in
 * `scripts/check-bundle-size.mjs`.
 *
 * So this module writes the OOXML itself. It is deliberately small: only the
 * parts a report needs — fonts, fills, borders, number formats, alignment,
 * column widths, frozen panes, merges, autofilter, and the page setup that
 * makes a sheet print correctly (landscape, fit-to-width, and a header row
 * repeated on every page). It is NOT a general spreadsheet library and
 * should not grow into one; anything it cannot express belongs in a document
 * (shared/ui/document) or a plain data export (exportTable.ts).
 *
 * TEXT CELLS ARE INLINE STRINGS. Every string is written as `t="inlineStr"`,
 * which is both simpler than a shared-string table and exactly the guarantee
 * entity codes need: Excel never re-reads an inline string, so a saree code
 * like `MAS-4899-001-01` or a bare `007` survives as typed instead of being
 * autoformatted into a date or a number.
 */

// ── The cell model ───────────────────────────────────────────────────────────

export type CellValue = string | number | Date | null | undefined;

/**
 * A cell's look. Everything is optional; identical specs are deduplicated
 * into a single Excel style record, so repeating one across 2,000 rows costs
 * nothing in the file.
 */
export interface CellStyle {
  bold?: boolean;
  italic?: boolean;
  /** Point size. Excel's default is 11. */
  size?: number;
  /** Font colour as RRGGBB, no alpha and no leading `#`. */
  color?: string;
  /** Solid background as RRGGBB. */
  fill?: string;
  align?: "left" | "center" | "right";
  vAlign?: "top" | "middle" | "bottom";
  wrap?: boolean;
  /** Thin box border on all four sides, in the shared rule colour. */
  border?: boolean;
  /** Thin rule along the bottom edge only — for a totals row. */
  underline?: boolean;
  /** Excel number format code, e.g. `#,##0` or `dd-mmm-yyyy`. */
  numFmt?: string;
}

export interface Cell {
  v: CellValue;
  s?: CellStyle;
  /** Merge this cell across N columns. The merged span is written for you. */
  span?: number;
}

/** A row is cells, or bare values where no styling is needed. */
export type Row = (Cell | CellValue)[];

export interface SheetPrintSetup {
  orientation?: "portrait" | "landscape";
  /** Squeeze all columns onto one page width; rows still flow over pages. */
  fitToWidth?: boolean;
  /**
   * 1-based, inclusive row range reprinted at the top of every page — the
   * thing that makes a 40-page stock list readable on paper.
   */
  repeatRows?: [number, number];
  /** `&L`/`&C`/`&R` sections; `&P`, `&N` and `&D` are Excel's own codes. */
  footer?: string;
}

export interface Sheet {
  /** Excel caps tab names at 31 chars and forbids : \ / ? * [ ] — enforced. */
  name: string;
  /** Column widths in characters, left to right. */
  widths?: number[];
  rows: Row[];
  /** Rows/columns locked above and to the left of the split. */
  freeze?: { rows?: number; cols?: number };
  /**
   * 1-based row holding the filter headers. The filter is applied from that
   * row down to the last row of the sheet.
   */
  autoFilterRow?: number;
  print?: SheetPrintSetup;
  /** Excel's own gridlines, off by default — a styled sheet supplies its own. */
  showGridLines?: boolean;
}

// ── XML helpers ──────────────────────────────────────────────────────────────

const XML_DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';

function esc(value: string): string {
  return (
    value
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&apos;")
      // Control characters are not representable in XML 1.0, and one that slips
      // through makes Excel declare the whole workbook corrupt rather than
      // skipping the cell — so they are stripped, deliberately.
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")
  );
}

/** 0 → "A", 25 → "Z", 26 → "AA". */
export function columnLetter(index: number): string {
  let n = index + 1;
  let out = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - rem) / 26);
  }
  return out;
}

/** Excel serial date: whole days since 1899-12-30, in the sheet's own zone. */
function excelSerial(d: Date): number {
  const utcNoon = Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  return Math.round((utcNoon - Date.UTC(1899, 11, 30)) / 86_400_000);
}

function isCell(c: Cell | CellValue): c is Cell {
  return typeof c === "object" && c !== null && !(c instanceof Date) && "v" in c;
}

/**
 * Excel rejects a workbook outright if a tab name is over 31 characters or
 * contains one of its reserved characters, so names are sanitised rather
 * than trusted.
 */
function safeSheetName(name: string, index: number): string {
  const cleaned = name.replace(/[:\\/?*[\]]/g, " ").trim();
  return (cleaned || `Sheet${index + 1}`).slice(0, 31);
}

// ── Style registry ───────────────────────────────────────────────────────────

/** Shared rule colour for every border this module draws. */
const BORDER_RGB = "FFD9D2C8";
const DEFAULT_FONT = "Calibri";

class StyleRegistry {
  private numFmts: string[] = [];
  private fonts: string[] = [];
  private fills: string[] = [];
  private borders: string[] = [];
  private xfs: string[] = [];
  private index = new Map<string, number>();

  constructor() {
    // Excel requires these exact first entries: fill 0 is "none" and fill 1
    // is "gray125". Writing anything else there makes every later fill index
    // render as the wrong colour.
    this.fills.push('<fill><patternFill patternType="none"/></fill>');
    this.fills.push('<fill><patternFill patternType="gray125"/></fill>');
    this.fonts.push(
      `<font><sz val="11"/><color rgb="FF1D1814"/><name val="${DEFAULT_FONT}"/></font>`
    );
    this.borders.push("<border><left/><right/><top/><bottom/><diagonal/></border>");
    this.xfs.push('<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>');
    this.index.set("", 0);
  }

  /** Style id for a spec, creating the underlying records on first sight. */
  idFor(style: CellStyle | undefined): number {
    if (!style) return 0;
    const key = JSON.stringify([
      style.bold,
      style.italic,
      style.size,
      style.color,
      style.fill,
      style.align,
      style.vAlign,
      style.wrap,
      style.border,
      style.underline,
      style.numFmt,
    ]);
    const existing = this.index.get(key);
    if (existing !== undefined) return existing;

    const fontId = this.fontId(style);
    const fillId = this.fillId(style);
    const borderId = this.borderId(style);
    const numFmtId = this.numFmtId(style);

    const alignment =
      style.align || style.vAlign || style.wrap
        ? `<alignment${style.align ? ` horizontal="${style.align}"` : ""}` +
          `${style.vAlign ? ` vertical="${style.vAlign === "middle" ? "center" : style.vAlign}"` : ""}` +
          `${style.wrap ? ' wrapText="1"' : ""}/>`
        : "";

    const attrs =
      `numFmtId="${numFmtId}" fontId="${fontId}" fillId="${fillId}" borderId="${borderId}" xfId="0"` +
      `${fontId ? ' applyFont="1"' : ""}${fillId ? ' applyFill="1"' : ""}` +
      `${borderId ? ' applyBorder="1"' : ""}${numFmtId ? ' applyNumberFormat="1"' : ""}` +
      `${alignment ? ' applyAlignment="1"' : ""}`;

    this.xfs.push(alignment ? `<xf ${attrs}>${alignment}</xf>` : `<xf ${attrs}/>`);
    const id = this.xfs.length - 1;
    this.index.set(key, id);
    return id;
  }

  private fontId(s: CellStyle): number {
    if (!s.bold && !s.italic && !s.size && !s.color) return 0;
    const xml =
      "<font>" +
      (s.bold ? "<b/>" : "") +
      (s.italic ? "<i/>" : "") +
      `<sz val="${s.size ?? 11}"/>` +
      `<color rgb="FF${(s.color ?? "1D1814").toUpperCase()}"/>` +
      `<name val="${DEFAULT_FONT}"/>` +
      "</font>";
    return dedupe(this.fonts, xml);
  }

  private fillId(s: CellStyle): number {
    if (!s.fill) return 0;
    const rgb = s.fill.toUpperCase();
    const xml = `<fill><patternFill patternType="solid"><fgColor rgb="FF${rgb}"/><bgColor indexed="64"/></patternFill></fill>`;
    return dedupe(this.fills, xml);
  }

  private borderId(s: CellStyle): number {
    if (!s.border && !s.underline) return 0;
    const edge = (tag: string, on: boolean) =>
      on ? `<${tag} style="thin"><color rgb="${BORDER_RGB}"/></${tag}>` : `<${tag}/>`;
    const xml =
      "<border>" +
      edge("left", !!s.border) +
      edge("right", !!s.border) +
      edge("top", !!s.border) +
      edge("bottom", !!s.border || !!s.underline) +
      "<diagonal/></border>";
    return dedupe(this.borders, xml);
  }

  private numFmtId(s: CellStyle): number {
    if (!s.numFmt) return 0;
    const at = this.numFmts.indexOf(s.numFmt);
    // Ids below 164 are Excel's own built-ins; custom formats must start there.
    if (at >= 0) return 164 + at;
    this.numFmts.push(s.numFmt);
    return 164 + this.numFmts.length - 1;
  }

  toXml(): string {
    const numFmts = this.numFmts.length
      ? `<numFmts count="${this.numFmts.length}">` +
        this.numFmts
          .map((code, i) => `<numFmt numFmtId="${164 + i}" formatCode="${esc(code)}"/>`)
          .join("") +
        "</numFmts>"
      : "";
    return (
      XML_DECL +
      '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      numFmts +
      `<fonts count="${this.fonts.length}">${this.fonts.join("")}</fonts>` +
      `<fills count="${this.fills.length}">${this.fills.join("")}</fills>` +
      `<borders count="${this.borders.length}">${this.borders.join("")}</borders>` +
      '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
      `<cellXfs count="${this.xfs.length}">${this.xfs.join("")}</cellXfs>` +
      '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
      '<dxfs count="0"/><tableStyles count="0"/></styleSheet>'
    );
  }
}

function dedupe(list: string[], xml: string): number {
  const at = list.indexOf(xml);
  if (at >= 0) return at;
  list.push(xml);
  return list.length - 1;
}

// ── Worksheet XML ────────────────────────────────────────────────────────────

function sheetXml(sheet: Sheet, styles: StyleRegistry): string {
  const merges: string[] = [];
  let maxCols = 0;

  const rowsXml = sheet.rows
    .map((row, r) => {
      const rowNum = r + 1;
      let col = 0;
      const cells: string[] = [];

      for (const raw of row) {
        const cell: Cell = isCell(raw) ? raw : { v: raw as CellValue };
        const ref = `${columnLetter(col)}${rowNum}`;
        const sid = styles.idFor(cell.s);
        const sAttr = sid ? ` s="${sid}"` : "";
        const { v } = cell;

        if (v instanceof Date) {
          cells.push(`<c r="${ref}"${sAttr}><v>${excelSerial(v)}</v></c>`);
        } else if (typeof v === "number" && Number.isFinite(v)) {
          cells.push(`<c r="${ref}"${sAttr}><v>${v}</v></c>`);
        } else if (v === null || v === undefined || v === "") {
          // Still emitted when styled, so a fill or border covers the cell.
          if (sid) cells.push(`<c r="${ref}"${sAttr}/>`);
        } else {
          cells.push(
            `<c r="${ref}"${sAttr} t="inlineStr"><is><t xml:space="preserve">${esc(String(v))}</t></is></c>`
          );
        }

        if (cell.span && cell.span > 1) {
          merges.push(`${ref}:${columnLetter(col + cell.span - 1)}${rowNum}`);
          col += cell.span;
        } else {
          col += 1;
        }
      }

      maxCols = Math.max(maxCols, col);
      return cells.length ? `<row r="${rowNum}">${cells.join("")}</row>` : "";
    })
    .join("");

  const lastCol = columnLetter(Math.max(0, maxCols - 1));
  const lastRow = Math.max(1, sheet.rows.length);
  const dimension = `<dimension ref="A1:${lastCol}${lastRow}"/>`;

  const fr = sheet.freeze?.rows ?? 0;
  const fc = sheet.freeze?.cols ?? 0;
  const pane =
    fr || fc
      ? `<pane${fc ? ` xSplit="${fc}"` : ""}${fr ? ` ySplit="${fr}"` : ""}` +
        ` topLeftCell="${columnLetter(fc)}${fr + 1}" activePane="bottomRight" state="frozen"/>`
      : "";
  const sheetViews =
    `<sheetViews><sheetView workbookViewId="0"${sheet.showGridLines ? "" : ' showGridLines="0"'}>` +
    pane +
    "</sheetView></sheetViews>";

  const cols = sheet.widths?.length
    ? "<cols>" +
      sheet.widths
        .map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`)
        .join("") +
      "</cols>"
    : "";

  const autoFilter = sheet.autoFilterRow
    ? `<autoFilter ref="A${sheet.autoFilterRow}:${lastCol}${lastRow}"/>`
    : "";

  const mergeCells = merges.length
    ? `<mergeCells count="${merges.length}">` +
      merges.map((ref) => `<mergeCell ref="${ref}"/>`).join("") +
      "</mergeCells>"
    : "";

  const print = sheet.print;
  // fitToPage must be declared on the sheet before pageSetup's fitToWidth is
  // honoured — without it Excel ignores the scaling and prints at 100%.
  const sheetPr = print?.fitToWidth ? '<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>' : "";
  const pageMargins =
    '<pageMargins left="0.3" right="0.3" top="0.5" bottom="0.5" header="0.2" footer="0.2"/>';
  const pageSetup = print
    ? `<pageSetup paperSize="9" orientation="${print.orientation ?? "portrait"}"` +
      (print.fitToWidth ? ' fitToWidth="1" fitToHeight="0"' : "") +
      "/>"
    : "";
  const headerFooter = print?.footer
    ? `<headerFooter><oddFooter>${esc(print.footer)}</oddFooter></headerFooter>`
    : "";

  return (
    XML_DECL +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    sheetPr +
    dimension +
    sheetViews +
    '<sheetFormatPr defaultRowHeight="15"/>' +
    cols +
    `<sheetData>${rowsXml}</sheetData>` +
    autoFilter +
    mergeCells +
    pageMargins +
    pageSetup +
    headerFooter +
    "</worksheet>"
  );
}

// ── Package assembly ─────────────────────────────────────────────────────────

function buildParts(sheets: Sheet[]): { path: string; data: string }[] {
  const styles = new StyleRegistry();
  const names = sheets.map((s, i) => safeSheetName(s.name, i));
  // Worksheet XML is generated first: it is what registers every style, so
  // styles.xml can only be serialised once all sheets have been walked.
  const worksheets = sheets.map((s) => sheetXml(s, styles));

  const sheetEntries = names
    .map((n, i) => `<sheet name="${esc(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
    .join("");

  // Print_Titles is a defined name, not a sheet property — this is what makes
  // the header row reprint at the top of every printed page.
  const printTitles = sheets
    .map((s, i) =>
      s.print?.repeatRows
        ? `<definedName name="_xlnm.Print_Titles" localSheetId="${i}">` +
          `'${names[i]!.replace(/'/g, "''")}'!$${s.print.repeatRows[0]}:$${s.print.repeatRows[1]}` +
          "</definedName>"
        : ""
    )
    .join("");

  const workbook =
    XML_DECL +
    '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"' +
    ' xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
    `<sheets>${sheetEntries}</sheets>` +
    (printTitles ? `<definedNames>${printTitles}</definedNames>` : "") +
    "</workbook>";

  const stylesRelId = sheets.length + 1;
  const workbookRels =
    XML_DECL +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    sheets
      .map(
        (_, i) =>
          `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`
      )
      .join("") +
    `<Relationship Id="rId${stylesRelId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
    "</Relationships>";

  const contentTypes =
    XML_DECL +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
    sheets
      .map(
        (_, i) =>
          `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
      )
      .join("") +
    '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
    "</Types>";

  const rootRels =
    XML_DECL +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
    "</Relationships>";

  return [
    { path: "[Content_Types].xml", data: contentTypes },
    { path: "_rels/.rels", data: rootRels },
    { path: "xl/workbook.xml", data: workbook },
    { path: "xl/_rels/workbook.xml.rels", data: workbookRels },
    { path: "xl/styles.xml", data: styles.toXml() },
    ...worksheets.map((data, i) => ({ path: `xl/worksheets/sheet${i + 1}.xml`, data })),
  ];
}

// ── ZIP container ────────────────────────────────────────────────────────────

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * Raw-deflate a part, falling back to stored (uncompressed) entries where
 * CompressionStream is unavailable. A stored .xlsx is a perfectly valid zip —
 * just larger — so an older browser gets a bigger file, never a broken one.
 */
async function deflateRaw(bytes: Uint8Array): Promise<{ data: Uint8Array; method: number }> {
  const Stream = (globalThis as { CompressionStream?: typeof CompressionStream }).CompressionStream;
  if (!Stream) return { data: bytes, method: 0 };
  try {
    const cs = new Stream("deflate-raw");
    const writer = cs.writable.getWriter();
    void writer.write(bytes);
    void writer.close();
    const buf = await new Response(cs.readable).arrayBuffer();
    return { data: new Uint8Array(buf), method: 8 };
  } catch {
    return { data: bytes, method: 0 };
  }
}

class ByteWriter {
  private chunks: Uint8Array[] = [];
  length = 0;

  push(bytes: Uint8Array) {
    this.chunks.push(bytes);
    this.length += bytes.length;
  }

  /** Little-endian fixed-width integer, the only byte order a zip uses. */
  int(value: number, bytes: 2 | 4) {
    const out = new Uint8Array(bytes);
    for (let i = 0; i < bytes; i++) out[i] = (value >>> (i * 8)) & 0xff;
    this.push(out);
  }

  ascii(text: string) {
    this.push(new TextEncoder().encode(text));
  }

  toBlob(type: string): Blob {
    return new Blob(this.chunks as BlobPart[], { type });
  }
}

async function zip(parts: { path: string; data: string }[]): Promise<Blob> {
  const encoder = new TextEncoder();
  const out = new ByteWriter();
  const central: {
    path: string;
    crc: number;
    comp: number;
    raw: number;
    method: number;
    offset: number;
  }[] = [];

  for (const part of parts) {
    const raw = encoder.encode(part.data);
    const { data, method } = await deflateRaw(raw);
    const crc = crc32(raw);
    const offset = out.length;

    out.ascii("PK\x03\x04");
    out.int(20, 2); // version needed
    out.int(0, 2); // flags
    out.int(method, 2);
    out.int(0, 2); // mod time — fixed, so the same data zips byte-identically
    out.int(0x2821, 2); // mod date — 2000-01-01
    out.int(crc, 4);
    out.int(data.length, 4);
    out.int(raw.length, 4);
    out.int(part.path.length, 2);
    out.int(0, 2); // extra field length
    out.ascii(part.path);
    out.push(data);

    central.push({ path: part.path, crc, comp: data.length, raw: raw.length, method, offset });
  }

  const centralOffset = out.length;
  for (const e of central) {
    out.ascii("PK\x01\x02");
    out.int(20, 2); // version made by
    out.int(20, 2); // version needed
    out.int(0, 2);
    out.int(e.method, 2);
    out.int(0, 2);
    out.int(0x2821, 2);
    out.int(e.crc, 4);
    out.int(e.comp, 4);
    out.int(e.raw, 4);
    out.int(e.path.length, 2);
    out.int(0, 2); // extra
    out.int(0, 2); // comment
    out.int(0, 2); // disk number
    out.int(0, 2); // internal attrs
    out.int(0, 4); // external attrs
    out.int(e.offset, 4);
    out.ascii(e.path);
  }
  const centralSize = out.length - centralOffset;

  out.ascii("PK\x05\x06");
  out.int(0, 2);
  out.int(0, 2);
  out.int(central.length, 2);
  out.int(central.length, 2);
  out.int(centralSize, 4);
  out.int(centralOffset, 4);
  out.int(0, 2); // comment length

  return out.toBlob("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
}

// ── Public API ───────────────────────────────────────────────────────────────

/**
 * The workbook's OOXML parts, before they are zipped. Exposed so tests can
 * assert on the markup directly — the zip container is covered separately by
 * reading the finished bytes back with a third-party reader.
 */
export function buildWorkbookParts(sheets: Sheet[]): { path: string; data: string }[] {
  return buildParts(sheets);
}

/** Build the .xlsx bytes without touching the DOM — used by the tests. */
export function buildWorkbookBlob(sheets: Sheet[]): Promise<Blob> {
  return zip(buildParts(sheets));
}

/** Build the workbook and hand it to the browser as a download. */
export async function downloadWorkbook(filename: string, sheets: Sheet[]): Promise<void> {
  const blob = await buildWorkbookBlob(sheets);
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename.endsWith(".xlsx") ? filename : `${filename}.xlsx`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
