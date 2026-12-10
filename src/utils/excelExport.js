/**
 * excelExport.js — Xuất Excel (.xlsx) CHUẨN có định dạng cho toàn app HK One Touch
 *
 * Mọi file xuất ra đều có:
 *   1. Dòng TIÊU ĐỀ lớn (tên báo cáo) — gộp ô, in đậm, nền màu
 *   2. Khối THÔNG TIN XUẤT (bộ lọc/kỳ báo cáo, người xuất, thời điểm xuất, quy mô dữ liệu)
 *   3. Dòng TIÊU ĐỀ CỘT — in đậm, chữ trắng, nền đậm, có viền, canh giữa, xuống dòng
 *   4. Các dòng DỮ LIỆU — có viền kẻ ô, số canh phải, chữ canh trái, sọc xen kẽ
 *   5. Đóng băng phần tiêu đề (freeze) + bật AutoFilter để lọc/sắp xếp ngay trong Excel
 *
 * Dùng:
 *   exportSheet({ fileName, sheetName, title, conditions, rows, widths, numberCols })
 *   exportTable({ fileName, sheetName, title, conditions, headers, rows, widths, numberCols })
 */
import * as XLSX from "xlsx-js-style";

export function nowText(d) {
  const t = d || new Date();
  const p = n => String(n).padStart(2, "0");
  return `${p(t.getDate())}/${p(t.getMonth() + 1)}/${t.getFullYear()} ${p(t.getHours())}:${p(t.getMinutes())}`;
}

export function dayStamp(d) {
  const t = d || new Date();
  const p = n => String(n).padStart(2, "0");
  return `${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())}`;
}

function safeName(s) {
  return String(s || "bao-cao").replace(/[\\/:*?"<>|]+/g, "-").replace(/\s+/g, "-");
}

// ── Bảng màu / kiểu dùng chung ──────────────────────────────────────────
const THIN = { style: "thin", color: { rgb: "B7BCC6" } };
const BORDER = { top: THIN, bottom: THIN, left: THIN, right: THIN };

const S_TITLE = {
  font: { bold: true, sz: 15, color: { rgb: "1E1B4B" } },
  alignment: { horizontal: "center", vertical: "center" },
};
const S_INFO = {
  font: { italic: true, sz: 10, color: { rgb: "475569" } },
  alignment: { horizontal: "left", vertical: "center" },
};
const S_HEAD = {
  font: { bold: true, sz: 11, color: { rgb: "FFFFFF" } },
  fill: { patternType: "solid", fgColor: { rgb: "4F46E5" } },
  alignment: { horizontal: "center", vertical: "center", wrapText: true },
  border: BORDER,
};
const S_CELL = {
  font: { sz: 11, color: { rgb: "1F2937" } },
  alignment: { vertical: "center", wrapText: false },
  border: BORDER,
};
const S_CELL_ALT = {
  ...S_CELL,
  fill: { patternType: "solid", fgColor: { rgb: "F5F6FA" } },
};
const S_NUM = { ...S_CELL, alignment: { horizontal: "right", vertical: "center" }, numFmt: "#,##0.##" };
const S_NUM_ALT = { ...S_CELL_ALT, alignment: { horizontal: "right", vertical: "center" }, numFmt: "#,##0.##" };
const S_CENTER = { ...S_CELL, alignment: { horizontal: "center", vertical: "center" } };
const S_CENTER_ALT = { ...S_CELL_ALT, alignment: { horizontal: "center", vertical: "center" } };
const S_FOOT = {
  font: { bold: true, sz: 11, color: { rgb: "1E1B4B" } },
  fill: { patternType: "solid", fgColor: { rgb: "E7E9F5" } },
  alignment: { vertical: "center" },
  border: BORDER,
};

/** Ô có phải số không (để canh phải + định dạng phân cách nghìn) */
function isNumericCell(v) {
  if (typeof v === "number") return true;
  if (typeof v !== "string") return false;
  const s = v.trim().replace(/\s/g, "");
  return s !== "" && /^-?[\d.,]+$/.test(s) && /\d/.test(s);
}

/**
 * rows: mảng các dòng (mỗi dòng là array). Tiêu đề + thông tin xuất được chèn lên đầu.
 * numberCols: mảng chỉ số cột (0-based) luôn canh phải/định dạng số (tuỳ chọn).
 */
export function buildSheet({ sheetName = "Báo cáo", title, conditions = [], rows = [], widths, numberCols = [] }) {
  const body = (rows || []).filter(r => Array.isArray(r));
  const colCount = Math.max(1, ...body.map(r => r.length), (widths || []).length);

  const head = [];
  if (title) head.push([title]);
  (conditions || []).filter(Boolean).forEach(c => head.push([c]));
  const headerIdx = head.length;                 // dòng tiêu đề cột (nếu rows[0] là header)
  const aoa = [...head, ...body];

  const ws = XLSX.utils.aoa_to_sheet(aoa, { cellStyles: true });

  // Gộp ô tiêu đề + từng dòng thông tin
  const merges = [];
  for (let i = 0; i < head.length; i++) {
    if (head[i] && head[i].length === 1 && colCount > 1) {
      merges.push({ s: { r: i, c: 0 }, e: { r: i, c: colCount - 1 } });
    }
  }
  if (merges.length) ws["!merges"] = merges;

  // Độ rộng cột
  if (widths && widths.length) {
    ws["!cols"] = widths.map(w => ({ wch: w }));
  } else {
    const auto = [];
    for (let c = 0; c < colCount; c++) {
      let max = 10;
      for (let r = head.length; r < aoa.length; r++) {
        const v = aoa[r]?.[c];
        const len = v == null ? 0 : String(v).length;
        if (len > max) max = len;
      }
      auto.push({ wch: Math.min(max + 2, 42) });
    }
    ws["!cols"] = auto;
  }

  // ── Áp kiểu từng ô ──
  const numSet = new Set(numberCols || []);
  for (let r = 0; r < aoa.length; r++) {
    for (let c = 0; c < colCount; c++) {
      const addr = XLSX.utils.encode_cell({ r, c });
      const cell = ws[addr];
      if (!cell) continue;

      if (r === 0 && title) { cell.s = S_TITLE; continue; }
      if (r < headerIdx)     { cell.s = S_INFO;  continue; }

      const isHeader = r === headerIdx;
      // Dòng tổng: dòng cuối và có ô nào chứa "TỔNG CỘNG"
      const isFoot = body.length > 0 && r === aoa.length - 1 &&
        (aoa[r] || []).some(v => String(v ?? "").toUpperCase().includes("TỔNG CỘNG"));

      if (isHeader) { cell.s = S_HEAD; continue; }
      if (isFoot)   { cell.s = S_FOOT; continue; }

      const alt = (r - headerIdx) % 2 === 0;
      const numeric = numSet.has(c) || isNumericCell(cell.v);
      if (numeric && typeof cell.v !== "string") {
        cell.s = alt ? S_NUM_ALT : S_NUM;
      } else if (numeric) {
        cell.s = alt ? S_NUM_ALT : S_NUM;
      } else if (typeof cell.v === "string" && cell.v.length <= 12 && /^(x|✓|—|-|\d+)$/i.test(cell.v.trim())) {
        cell.s = alt ? S_CENTER_ALT : S_CENTER;
      } else {
        cell.s = alt ? S_CELL_ALT : S_CELL;
      }
    }
  }

  // Chiều cao dòng: tiêu đề lớn hơn, dòng cột đủ chỗ xuống dòng
  ws["!rows"] = aoa.map((_, i) => {
    if (i === 0 && title) return { hpt: 26 };
    if (i === headerIdx) return { hpt: 30 };
    return { hpt: 18 };
  });

  // AutoFilter cho vùng dữ liệu
  if (body.length > 1) {
    ws["!autofilter"] = {
      ref: XLSX.utils.encode_range({
        s: { r: headerIdx, c: 0 },
        e: { r: aoa.length - 1, c: colCount - 1 },
      }),
    };
  }

  return ws;
}

/**
 * Dựng workbook đã định dạng (dùng cho luồng mở modal xác nhận rồi mới tải).
 * Trả về { wb, fileName }.
 */
export function buildWorkbook({ fileName, sheetName = "Báo cáo", title, conditions = [], rows = [], widths, numberCols = [] }) {
  const ws = buildSheet({ sheetName, title, conditions, rows, widths, numberCols });
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, String(sheetName).slice(0, 31));
  return { wb, fileName: `${safeName(fileName)}.xlsx` };
}

/** Xuất và tải file ngay (giữ nguyên API cũ). */
export function exportSheet(opts) {
  const { wb, fileName } = buildWorkbook(opts);
  XLSX.writeFile(wb, fileName);
  return fileName;
}

/**
 * Bảng phẳng: headers (mảng tên cột) + rows (mảng dòng).
 */
export function exportTable({ fileName, sheetName, title, conditions = [], headers = [], rows = [], widths, numberCols }) {
  const data = (rows || []).map(r => (Array.isArray(r) ? r : Object.values(r)));
  return exportSheet({
    fileName, sheetName, title, conditions,
    rows: headers.length ? [headers, ...data] : data,
    widths, numberCols,
  });
}

/**
 * Tạo sẵn mảng thông tin xuất chuẩn: kỳ/bộ lọc + người xuất + thời điểm xuất.
 * filters: mảng chuỗi mô tả bộ lọc đang áp dụng.
 */
export function buildConditions(user, filters = [], extra = []) {
  const who = user?.full_name || user?.name || user?.username || "—";
  return [
    ...filters.filter(Boolean),
    ...extra.filter(Boolean),
    `Người xuất: ${who}   |   Thời điểm xuất: ${nowText()}`,
  ];
}
