/**
 * UnitSettingsPage.jsx — Thiết lập đơn vị tính & quy đổi đơn vị cho hàng hoá
 * Ví dụ: đơn vị cơ bản "10 LƯỠI" giá 10.000đ
 *        50 LƯỠI = 5 × 10 LƯỠI, giá 45.000đ
 *        100 LƯỠI = 10 × 10 LƯỠI, giá 75.000đ
 * Đơn vị quy đổi dùng được ở màn Bán hàng: chọn đơn vị, giá tự theo đơn vị,
 * tồn kho trừ theo đơn vị cơ bản (SL bán × giá trị quy đổi).
 */
import React, { useEffect, useMemo, useState } from "react";
import { SparePart, ProductUnit, logAction } from "./pb.jsx";
import { usePermission } from "./PermissionContext.jsx";
import { invalidateCatalogCache } from "../utils/productSearch.js";

const fmtMoney = (n) => (Number(n) || 0).toLocaleString("vi-VN") + "đ";

const INP = {
  width: "100%", height: 40, borderRadius: 10, border: "1.5px solid #e5e7eb",
  padding: "0 12px", fontSize: 14, outline: "none", boxSizing: "border-box",
};

export default function UnitSettingsPage({ user }) {
  const { can } = usePermission();
  const canEdit = !!can("product_mgr", "edit") || !!can("product_mgr", "create");

  const [search, setSearch] = useState("");
  const [results, setResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const [part, setPart] = useState(null);          // hàng hoá đang chọn
  const [rows, setRows] = useState([]);            // [{name, conversion, price, is_direct_sale}]
  const [base, setBase] = useState({ name: "", price: 0 });
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState("");

  function showToast(msg) { setToast(msg); setTimeout(() => setToast(""), 2600); }

  // ── Tìm hàng hoá (server-side, tìm cả tên và SKU) ──
  useEffect(() => {
    const q = search.trim();
    if (q.length < 2) { setResults([]); return; }
    const t = setTimeout(async () => {
      setSearching(true);
      try {
        const esc = q.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
        const found = await SparePart.list({
          filter: `is_active=true && (name~"${esc}" || sku~"${esc}")`,
          sort: "-stock_qty", limit: 20,
        });
        setResults(found || []);
      } catch { setResults([]); }
      setSearching(false);
    }, 300);
    return () => clearTimeout(t);
  }, [search]);

  async function pickPart(p) {
    setPart(p);
    setResults([]);
    setSearch("");
    setLoading(true);
    try {
      const units = await ProductUnit.listAll({ filter: `part_id="${p.id}"` }).catch(() => []);
      const sorted = (units || []).slice().sort((a, b) => (a.sort || 0) - (b.sort || 0));
      const baseRow = sorted.find(u => u.is_base);
      setBase({
        name: baseRow?.name || p.unit || "Cái",
        price: Number(baseRow?.price ?? p.price ?? 0),
      });
      setRows(sorted.filter(u => !u.is_base).map(u => ({
        name: u.name || "", conversion: Number(u.conversion) || 1,
        price: Number(u.price) || 0, is_direct_sale: u.is_direct_sale !== false,
        autoPrice: !(Number(u.price) > 0),
      })));
    } catch { setRows([]); }
    setLoading(false);
  }

  function addRow() {
    setRows(r => [...r, { name: "", conversion: 1, price: 0, is_direct_sale: true, autoPrice: true }]);
  }
  function updateRow(i, patch) {
    setRows(r => r.map((x, idx) => {
      if (idx !== i) return x;
      let next = { ...x, ...patch };
      if (Object.prototype.hasOwnProperty.call(patch, "price")) next.autoPrice = false;
      if (next.autoPrice) {
        next.price = Math.round((Number(base.price) || 0) * (Number(next.conversion) || 1));
      }
      return next;
    }));
  }

  // Giá cơ bản đổi → cập nhật lại các dòng đang để giá tự tính
  function changeBasePrice(v) {
    const price = Number(v) || 0;
    setBase(b => ({ ...b, price }));
    setRows(r => r.map(x => x.autoPrice
      ? { ...x, price: Math.round(price * (Number(x.conversion) || 1)) }
      : x));
  }
  function removeRow(i) {
    setRows(r => r.filter((_, idx) => idx !== i));
  }

  async function save() {
    if (!part) return;
    if (!base.name.trim()) { showToast("⚠️ Nhập tên đơn vị cơ bản"); return; }
    const bad = rows.find(r => !r.name.trim() || !(Number(r.conversion) > 0));
    if (bad) { showToast("⚠️ Mỗi dòng cần tên đơn vị và giá trị quy đổi lớn hơn 0"); return; }
    setSaving(true);
    try {
      // Xoá cấu hình cũ rồi ghi lại toàn bộ (đơn giản, tránh rác)
      const old = await ProductUnit.listAll({ filter: `part_id="${part.id}"` }).catch(() => []);
      for (const u of (old || [])) {
        await ProductUnit.delete(u.id).catch(() => {});
      }
      await ProductUnit.create({
        part_id: part.id, part_name: part.name, sku: part.sku || "",
        name: base.name.trim(), conversion: 1, price: Number(base.price) || 0,
        is_base: true, is_direct_sale: true, sort: 0, is_active: true,
      });
      let i = 1;
      for (const r of rows) {
        await ProductUnit.create({
          part_id: part.id, part_name: part.name, sku: part.sku || "",
          name: r.name.trim(), conversion: Number(r.conversion) || 1,
          price: Number(r.price) || (Number(base.price) || 0) * (Number(r.conversion) || 1), is_base: false,
          is_direct_sale: r.is_direct_sale !== false, sort: i++, is_active: true,
        });
      }
      // Đơn vị cơ bản = đơn vị bán lẻ chuẩn → đồng bộ vào hàng hoá
      await SparePart.update(part.id, {
        unit: base.name.trim(),
        price: Number(base.price) || 0,
        retail_price: Number(base.price) || 0,
      }).catch(() => {});
      invalidateCatalogCache();
      logAction(user, "update", "spare_part", part.id,
        `Thiết lập đơn vị: ${part.name} — cơ bản ${base.name.trim()} ${fmtMoney(base.price)}` +
        (rows.length ? ` + ${rows.length} đơn vị quy đổi` : ""));
      showToast("✅ Đã lưu thiết lập đơn vị");
      setPart({ ...part, unit: base.name.trim(), price: Number(base.price) || 0 });
    } catch (e) {
      showToast("❌ Lỗi lưu: " + (e?.message || e));
    }
    setSaving(false);
  }

  const preview = useMemo(() => {
    if (!part) return [];
    return [{ name: base.name || "—", conversion: 1, price: base.price, is_direct_sale: true, base: true },
      ...rows.map(r => ({ ...r,
        price: (r.autoPrice || !(Number(r.price) > 0))
          ? Math.round((Number(base.price) || 0) * (Number(r.conversion) || 1))
          : Number(r.price) || 0 }))];
  }, [part, base, rows]);

  return (
    <div style={{ padding: "20px 16px 90px", maxWidth: 900, margin: "0 auto" }}>
      <div style={{ marginBottom: 16 }}>
        <div style={{ fontWeight: 900, fontSize: 20, color: "#1e1b4b" }}>📐 Đơn vị tính & quy đổi</div>
        <div style={{ fontSize: 13, color: "#6b7280", marginTop: 2 }}>
          Thiết lập đơn vị cơ bản và các đơn vị quy đổi kèm giá bán riêng cho từng hàng hoá.
          Đơn vị bật "Bán trực tiếp" sẽ chọn được ở màn Bán hàng.
        </div>
      </div>

      {/* Tìm hàng hoá */}
      <div style={{ position: "relative", marginBottom: 14 }}>
        <span className="material-icons" style={{ position: "absolute", left: 14, top: 11, fontSize: 20, color: "#9ca3af" }}>search</span>
        <input value={search} onChange={e => setSearch(e.target.value)}
          placeholder="Tìm hàng hoá theo tên hoặc SKU..."
          style={{ ...INP, height: 44, paddingLeft: 44 }} />
        {searching && <div style={{ fontSize: 12, color: "#9ca3af", marginTop: 4 }}>Đang tìm...</div>}
        {results.length > 0 && (
          <div style={{ position: "absolute", top: 50, left: 0, right: 0, background: "#fff", border: "1.5px solid #e5e7eb",
            borderRadius: 12, boxShadow: "0 10px 28px rgba(0,0,0,.12)", zIndex: 30, maxHeight: 320, overflowY: "auto" }}>
            {results.map(p => (
              <div key={p.id} onClick={() => pickPart(p)}
                style={{ padding: "10px 14px", borderBottom: "1px solid #f3f4f6", cursor: "pointer" }}>
                <div style={{ fontWeight: 700, fontSize: 14 }}>{p.name}</div>
                <div style={{ fontSize: 12, color: "#6b7280" }}>{p.sku} · {fmtMoney(p.price)} · tồn {p.stock_qty || 0}</div>
              </div>
            ))}
          </div>
        )}
      </div>

      {!part ? (
        <div style={{ background: "#fff", borderRadius: 14, padding: 30, textAlign: "center", color: "#9ca3af", border: "1.5px dashed #e5e7eb" }}>
          <div style={{ fontSize: 40, marginBottom: 6 }}>📐</div>
          Chọn một hàng hoá để thiết lập đơn vị
        </div>
      ) : (
        <div style={{ background: "#fff", borderRadius: 14, padding: 16, border: "1.5px solid #f3f4f6" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 10, marginBottom: 14 }}>
            <div>
              <div style={{ fontWeight: 800, fontSize: 16, color: "#1e1b4b" }}>{part.name}</div>
              <div style={{ fontSize: 12.5, color: "#6b7280" }}>SKU: {part.sku || "—"} · Tồn: {part.stock_qty || 0} {part.unit || ""}</div>
            </div>
            <button onClick={() => { setPart(null); setRows([]); }}
              style={{ height: 34, padding: "0 12px", borderRadius: 10, border: "1.5px solid #e5e7eb", background: "#f9fafb", fontWeight: 700, fontSize: 13, cursor: "pointer" }}>
              Đổi hàng khác
            </button>
          </div>

          {loading ? <div style={{ padding: 20, textAlign: "center", color: "#9ca3af" }}>Đang tải...</div> : (
            <>
              {/* Đơn vị cơ bản */}
              <div style={{ background: "#eef2ff", borderRadius: 12, padding: 12, marginBottom: 12 }}>
                <div style={{ fontSize: 12.5, fontWeight: 800, color: "#4338ca", marginBottom: 8 }}>Đơn vị cơ bản (tồn kho tính theo đơn vị này)</div>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 160px", gap: 10 }}>
                  <div>
                    <label style={{ fontSize: 11.5, color: "#6b7280", fontWeight: 700 }}>Tên đơn vị cơ bản</label>
                    <input value={base.name} onChange={e => setBase(b => ({ ...b, name: e.target.value }))}
                      placeholder="VD: Cái, 10 LƯỠI" style={{ ...INP, marginTop: 4 }} />
                  </div>
                  <div>
                    <label style={{ fontSize: 11.5, color: "#6b7280", fontWeight: 700 }}>Giá bán</label>
                    <input type="number" value={base.price} onChange={e => changeBasePrice(e.target.value)}
                      style={{ ...INP, marginTop: 4, textAlign: "right" }} />
                  </div>
                </div>
              </div>

              {/* Đơn vị quy đổi */}
              <div style={{ fontSize: 12.5, fontWeight: 800, color: "#374151", marginBottom: 8 }}>Đơn vị quy đổi</div>
              {rows.length === 0 && (
                <div style={{ fontSize: 12.5, color: "#9ca3af", marginBottom: 8 }}>
                  Chưa có đơn vị quy đổi. Bấm "Thêm đơn vị" nếu hàng bán theo hộp/thùng/lố.
                </div>
              )}
              {rows.map((r, i) => (
                <div key={i} style={{ border: "1.5px solid #f3f4f6", borderRadius: 12, padding: 10, marginBottom: 8 }}>
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 110px 130px 34px", gap: 8, alignItems: "end" }}>
                    <div>
                      <label style={{ fontSize: 11, color: "#6b7280", fontWeight: 700 }}>Tên đơn vị</label>
                      <input value={r.name} onChange={e => updateRow(i, { name: e.target.value })}
                        placeholder="VD: 50 LƯỠI" style={{ ...INP, marginTop: 3 }} />
                    </div>
                    <div>
                      <label style={{ fontSize: 11, color: "#6b7280", fontWeight: 700 }}>= bao nhiêu {base.name || "đơn vị cơ bản"}</label>
                      <input type="number" min="1" value={r.conversion}
                        onChange={e => updateRow(i, { conversion: Number(e.target.value) || 1 })}
                        style={{ ...INP, marginTop: 3, textAlign: "center" }} />
                    </div>
                    <div>
                      <label style={{ fontSize: 11, color: "#6b7280", fontWeight: 700 }}>Giá bán</label>
                      <input type="number" value={r.price}
                        onChange={e => updateRow(i, { price: Number(e.target.value) || 0 })}
                        style={{ ...INP, marginTop: 3, textAlign: "right" }} />
                      {r.autoPrice && (
                        <div style={{ fontSize: 10.5, color: "#059669", fontWeight: 700, marginTop: 2 }}>
                          tự tính = {(Number(base.price) || 0).toLocaleString("vi-VN")}đ × {r.conversion}
                        </div>
                      )}
                    </div>
                    <button onClick={() => removeRow(i)} title="Xoá đơn vị"
                      style={{ height: 40, borderRadius: 10, border: "1.5px solid #fecaca", background: "#fef2f2", color: "#dc2626", fontWeight: 900, cursor: "pointer" }}>✕</button>
                  </div>
                  <label style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 8, fontSize: 12.5, color: "#374151" }}>
                    <input type="checkbox" checked={r.is_direct_sale}
                      onChange={e => updateRow(i, { is_direct_sale: e.target.checked })} />
                    Bán trực tiếp (chọn được ở màn Bán hàng)
                  </label>
                </div>
              ))}
              <button onClick={addRow}
                style={{ height: 40, padding: "0 16px", borderRadius: 10, border: "1.5px dashed #c7d2fe", background: "#eef2ff",
                  color: "#4338ca", fontWeight: 800, fontSize: 13, cursor: "pointer", marginBottom: 14 }}>
                + Thêm đơn vị
              </button>

              {/* Xem trước */}
              <div style={{ background: "#f9fafb", borderRadius: 12, padding: 12, marginBottom: 14 }}>
                <div style={{ fontSize: 12, fontWeight: 800, color: "#374151", marginBottom: 6 }}>Xem trước</div>
                {preview.map((r, i) => (
                  <div key={i} style={{ display: "flex", justifyContent: "space-between", fontSize: 13, padding: "3px 0", color: "#374151" }}>
                    <span>
                      {r.name || "—"}{r.base ? " (cơ bản)" : ` = ${r.conversion} × ${base.name || "đơn vị cơ bản"}`}
                      {r.is_direct_sale === false ? " · không bán trực tiếp" : ""}
                    </span>
                    <b>{fmtMoney(r.price)}</b>
                  </div>
                ))}
              </div>

              {canEdit ? (
                <button onClick={save} disabled={saving}
                  style={{ width: "100%", height: 48, borderRadius: 12, border: "none", background: saving ? "#9ca3af" : "#4f46e5",
                    color: "#fff", fontWeight: 900, fontSize: 15, cursor: saving ? "wait" : "pointer" }}>
                  {saving ? "Đang lưu..." : "Lưu thiết lập đơn vị"}
                </button>
              ) : (
                <div style={{ fontSize: 13, color: "#b45309", background: "#fffbeb", borderRadius: 10, padding: 10 }}>
                  Bạn chỉ có quyền xem phần này.
                </div>
              )}
            </>
          )}
        </div>
      )}

      {toast && (
        <div style={{ position: "fixed", left: "50%", bottom: 24, transform: "translateX(-50%)", background: "#111827",
          color: "#fff", padding: "10px 18px", borderRadius: 12, fontSize: 13.5, fontWeight: 700, zIndex: 100 }}>
          {toast}
        </div>
      )}
    </div>
  );
}
