/* SaleOrderEditModal.jsx — Sửa đơn bán hàng: thêm / bớt / đổi số lượng hàng
 * - Chỉ dùng cho đơn CHƯA giao (chưa bàn giao / chưa giao ĐVVC / chưa giao khách)
 * - Tự điều chỉnh tồn kho bán được (Kho BH), tự ghi thẻ kho
 * - Đơn đã thu tiền → tự ghi sổ quỹ phần chênh lệch
 * - Đơn ghi nợ → tự cập nhật công nợ
 * - Mọi thay đổi đều ghi audit qua logAction
 */
import React, { useEffect, useMemo, useState } from "react";
import {
  SaleOrder, SaleOrderItem, StockLedger, StockMovement, SparePart,
  CashJournal, DebtVoucher, Warehouse, getLocalDate, logAction,
} from "./pb.jsx";

const fmt = (n) => (Number(n) || 0).toLocaleString("vi-VN") + "đ";

/** Bỏ dấu tiếng Việt để tìm hàng */
function noAccent(s) {
  return String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d").replace(/Đ/g, "D").toLowerCase();
}

/** Kho được phép bán: Kho BH */
async function getSellableWarehouses() {
  try {
    const whs = await Warehouse.listAll({});
    return (whs || []).filter(w => {
      const code = (w.code || "").toUpperCase().replace(/[_-]/g, "");
      const name = (w.name || "").toLowerCase();
      return w.is_active !== false && (code === "KHOBH" || /kho\s*bh/.test(name));
    });
  } catch { return []; }
}

/** Điều chỉnh tồn kho cho 1 mặt hàng: delta > 0 = bán thêm (trừ tồn), delta < 0 = bớt (hoàn tồn) */
async function adjustStock({ part_id, part_name, sku, delta, unit_price, order, user, sellWhIds }) {
  if (!delta || !part_id) return;
  const ledgers = await StockLedger.listAll({ filter: `part_id="${part_id}"` }).catch(() => []);
  const sellable = (ledgers || []).filter(l => sellWhIds.includes(l.warehouse_id));
  const pool = (sellable.length ? sellable : (ledgers || [])).slice()
    .sort((a, b) => (Number(b.qty_on_hand) || 0) - (Number(a.qty_on_hand) || 0));

  if (delta > 0) {
    // Trừ thêm tồn
    let remaining = delta;
    for (const l of pool) {
      if (remaining <= 0) break;
      const onHand = Number(l.qty_on_hand) || 0;
      const take = Math.min(onHand, remaining);
      if (take <= 0) continue;
      const after = onHand - take;
      await StockLedger.update(l.id, {
        qty_on_hand: after,
        qty_available: Math.max(0, after - (Number(l.qty_reserved) || 0)),
        last_movement_at: new Date().toISOString(),
      }).catch(() => {});
      await StockMovement.create({
        movement_code: "ADJ-" + Date.now() + "-" + Math.floor(Math.random() * 900 + 100),
        movement_type: "adjust",
        created_date: new Date().toISOString().replace("T", " ").split(".")[0],
        warehouse_id: l.warehouse_id || "", warehouse_name: l.warehouse_name || "",
        part_id, part_name, sku: sku || "",
        qty_before: onHand, qty_change: -take, qty_after: after,
        unit_price: unit_price || 0,
        ref_type: "sale_order", ref_id: order.id, ref_code: order.order_code,
        note: `Sửa đơn ${order.order_code}: bán thêm ${take}`,
        created_by_name: user?.full_name || user?.name || "",
      }).catch(() => {});
      remaining -= take;
    }
    if (remaining > 0) {
      await StockMovement.create({
        movement_code: "ADJ-" + Date.now() + "-" + Math.floor(Math.random() * 900 + 100),
        movement_type: "adjust",
        created_date: new Date().toISOString().replace("T", " ").split(".")[0],
        warehouse_id: pool[0]?.warehouse_id || "", warehouse_name: pool[0]?.warehouse_name || "",
        part_id, part_name, sku: sku || "",
        qty_before: Number(pool[0]?.qty_on_hand) || 0, qty_change: -remaining,
        qty_after: Math.max(0, (Number(pool[0]?.qty_on_hand) || 0) - remaining),
        unit_price: unit_price || 0,
        ref_type: "sale_order", ref_id: order.id, ref_code: order.order_code,
        note: `Sửa đơn ${order.order_code}: bán thêm ${remaining} (vượt tồn)`,
        created_by_name: user?.full_name || user?.name || "",
      }).catch(() => {});
    }
    return;
  }

  // Hoàn tồn: ưu tiên kho đã xuất của chính đơn này
  const back = Math.abs(delta);
  let target = null;
  try {
    const mvs = await StockMovement.listAll({
      filter: `ref_code="${order.order_code}" && part_id="${part_id}" && movement_type="sale"`,
    });
    if (mvs && mvs[0]?.warehouse_id) {
      target = (ledgers || []).find(l => l.warehouse_id === mvs[0].warehouse_id) || null;
    }
  } catch {}
  if (!target) target = pool[0] || null;
  if (!target) return;

  const onHand = Number(target.qty_on_hand) || 0;
  const after = onHand + back;
  await StockLedger.update(target.id, {
    qty_on_hand: after,
    qty_available: after - (Number(target.qty_reserved) || 0),
    last_movement_at: new Date().toISOString(),
  }).catch(() => {});
  await StockMovement.create({
    movement_code: "ADJ-" + Date.now() + "-" + Math.floor(Math.random() * 900 + 100),
    movement_type: "adjust",
    created_date: new Date().toISOString().replace("T", " ").split(".")[0],
    warehouse_id: target.warehouse_id || "", warehouse_name: target.warehouse_name || "",
    part_id, part_name, sku: sku || "",
    qty_before: onHand, qty_change: back, qty_after: after,
    unit_price: unit_price || 0,
    ref_type: "sale_order", ref_id: order.id, ref_code: order.order_code,
    note: `Sửa đơn ${order.order_code}: bớt ${back}`,
    created_by_name: user?.full_name || user?.name || "",
  }).catch(() => {});
}

/** Đơn đã giao thì khoá sửa/xoá */
export function isOrderLocked(order) {
  if (!order) return true;
  if (order.status === "cancelled") return true;
  if (order.delivered_at) return true;
  if (order.carrier_received_at) return true;
  if (order.handover_at) return true;
  if (["delivered", "shipping", "picked"].includes(order.ship_status)) return true;
  return false;
}

/** Xoá đơn: hoàn tồn, xoá dòng hàng, ghi đảo sổ quỹ nếu đã thu, rồi xoá đơn */
export async function deleteSaleOrder({ order, items, user }) {
  const sellWhs = await getSellableWarehouses();
  const sellWhIds = sellWhs.map(w => w.id);
  for (const it of (items || [])) {
    await adjustStock({
      part_id: it.part_id, part_name: it.part_name, sku: it.sku,
      delta: -(Number(it.qty) || 0), unit_price: it.unit_price,
      order, user, sellWhIds,
    });
  }
  // Đảo sổ quỹ nếu đơn đã thu tiền mặt/chuyển khoản
  if (order.status === "completed" && order.payment_method !== "credit" && (Number(order.total) || 0) > 0) {
    await CashJournal.create({
      journal_date: getLocalDate(),
      entry_type: "payment", amount: Number(order.total) || 0,
      ref_type: "sale_order", ref_id: order.id, ref_code: order.order_code,
      description: `Xoá đơn ${order.order_code} — hoàn tiền cho khách`,
      payment_method: order.payment_method || "cash",
      created_by_id: user?.id || "", created_by_name: user?.full_name || user?.name || "",
    }).catch(() => {});
  }
  // Xoá công nợ phát sinh từ đơn
  if (order.payment_method === "credit") {
    try {
      const dvs = await DebtVoucher.listAll({ filter: `origin_id="${order.id}"` });
      for (const d of (dvs || [])) await DebtVoucher.delete(d.id).catch(() => {});
    } catch {}
  }
  try {
    const rows = await SaleOrderItem.listAll({ filter: `sale_order_id="${order.id}"` });
    for (const r of (rows || [])) await SaleOrderItem.delete(r.id).catch(() => {});
  } catch {}
  logAction(user, "delete", "sale_order", order.id,
    `Xoá đơn ${order.order_code} — ${fmt(order.total)} — ${order.customer_name || "Khách lẻ"}`);
  await SaleOrder.delete(order.id);
}

export default function SaleOrderEditModal({ order, items, user, onClose, onSaved }) {
  const [rows, setRows] = useState(() => (items || []).map(i => ({
    id: i.id || "",
    part_id: i.part_id || "",
    part_name: i.part_name || "",
    sku: i.sku || "",
    qty: Number(i.qty) || 1,
    unit_price: Number(i.unit_price) || 0,
  })));
  const [search, setSearch] = useState("");
  const [parts, setParts] = useState([]);
  const [loadingParts, setLoadingParts] = useState(true);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState("");
  const [note, setNote] = useState("");

  useEffect(() => {
    (async () => {
      try {
        const all = await SparePart.listAll({ fields: "id,name,sku,price,is_active" });
        setParts((all || []).filter(p => p.is_active !== false));
      } catch { setParts([]); }
      setLoadingParts(false);
    })();
  }, []);

  const results = useMemo(() => {
    const q = noAccent(search).trim();
    if (q.length < 2) return [];
    const bySku = [], byName = [];
    for (const p of parts) {
      const sku = String(p.sku || "").toLowerCase();
      const name = noAccent(p.name);
      if (sku.startsWith(q)) bySku.push(p);
      else if (name.includes(q)) byName.push(p);
      if (bySku.length + byName.length > 60) break;
    }
    return [...bySku, ...byName].slice(0, 12);
  }, [search, parts]);

  // Đã có thay đổi chưa? (so với dữ liệu gốc của đơn)
  const initialSig = useMemo(() => JSON.stringify((items || []).map(i => ({
    id: i.id || "", part_id: i.part_id || "", qty: Number(i.qty) || 0, unit_price: Number(i.unit_price) || 0,
  }))), [items]);
  const currentSig = JSON.stringify(rows.map(r => ({
    id: r.id || "", part_id: r.part_id || "", qty: Number(r.qty) || 0, unit_price: Number(r.unit_price) || 0,
  })));
  const dirty = currentSig !== initialSig || !!note.trim();

  /** Đóng form: nếu đã sửa thì hỏi lại, tránh mất thay đổi do bấm ra ngoài */
  function requestClose() {
    if (saving) return;
    if (dirty && !window.confirm("Đơn đang có thay đổi chưa lưu. Đóng và bỏ các thay đổi này?")) return;
    onClose && onClose();
  }

  const subtotal = rows.reduce((s, r) => s + (Number(r.qty) || 0) * (Number(r.unit_price) || 0), 0);
  const discount = Number(order.discount) || 0;
  const shipFee = Number(order.shipping_fee) || 0;
  const total = Math.max(0, subtotal - discount) + shipFee;
  const oldTotal = Number(order.total) || 0;

  function addPart(p) {
    setRows(prev => {
      const idx = prev.findIndex(r => r.part_id && r.part_id === p.id);
      if (idx >= 0) {
        const copy = [...prev];
        copy[idx] = { ...copy[idx], qty: (Number(copy[idx].qty) || 0) + 1 };
        return copy;
      }
      return [...prev, {
        id: "", part_id: p.id, part_name: p.name, sku: p.sku || "",
        qty: 1, unit_price: Number(p.price) || 0,
      }];
    });
    setSearch("");
  }

  function setQty(idx, v) {
    const q = Math.max(1, Math.floor(Number(String(v).replace(/[^\d]/g, "")) || 1));
    setRows(prev => prev.map((r, i) => i === idx ? { ...r, qty: q } : r));
  }
  function setPrice(idx, v) {
    const n = Number(String(v).replace(/[^\d]/g, "")) || 0;
    setRows(prev => prev.map((r, i) => i === idx ? { ...r, unit_price: n } : r));
  }
  function removeRow(idx) {
    setRows(prev => prev.filter((_, i) => i !== idx));
  }

  async function handleSave() {
    if (!rows.length) { setErr("Đơn phải còn ít nhất 1 mặt hàng."); return; }
    if (rows.some(r => !r.part_name)) { setErr("Có mặt hàng chưa có tên."); return; }
    setErr(""); setSaving(true);
    try {
      const sellWhs = await getSellableWarehouses();
      const sellWhIds = sellWhs.map(w => w.id);

      // 1) Tính delta số lượng theo từng mặt hàng
      const oldQty = {}, newQty = {}, meta = {};
      for (const it of (items || [])) {
        const k = it.part_id || it.sku || it.part_name;
        oldQty[k] = (oldQty[k] || 0) + (Number(it.qty) || 0);
        meta[k] = meta[k] || { part_id: it.part_id, part_name: it.part_name, sku: it.sku, unit_price: it.unit_price };
      }
      for (const r of rows) {
        const k = r.part_id || r.sku || r.part_name;
        newQty[k] = (newQty[k] || 0) + (Number(r.qty) || 0);
        meta[k] = meta[k] || { part_id: r.part_id, part_name: r.part_name, sku: r.sku, unit_price: r.unit_price };
      }

      // 2) Cập nhật bảng sale_order_items (nếu đơn lưu dạng bảng)
      const hasTable = (items || []).some(i => i.id);
      if (hasTable) {
        const keepIds = new Set(rows.filter(r => r.id).map(r => r.id));
        for (const it of (items || [])) {
          if (it.id && !keepIds.has(it.id)) await SaleOrderItem.delete(it.id).catch(() => {});
        }
        for (const r of rows) {
          if (r.id) {
            await SaleOrderItem.update(r.id, {
              qty: r.qty, unit_price: r.unit_price, total_price: r.qty * r.unit_price,
            }).catch(() => {});
          } else {
            await SaleOrderItem.create({
              sale_order_id: order.id, sale_order_code: order.order_code,
              part_id: r.part_id, part_name: r.part_name, sku: r.sku,
              qty: r.qty, unit_price: r.unit_price, total_price: r.qty * r.unit_price,
            }).catch(() => {});
          }
        }
      }

      // 3) Cập nhật đơn (kèm snapshot items để mở lại là thấy ngay)
      const snapshot = rows.map(r => ({
        part_id: r.part_id, part_name: r.part_name, sku: r.sku,
        qty: r.qty, unit_price: r.unit_price, total_price: r.qty * r.unit_price,
      }));
      await SaleOrder.update(order.id, {
        subtotal, total, items: JSON.stringify(snapshot),
      });

      // 4) Điều chỉnh tồn kho theo chênh lệch
      for (const k of Object.keys(newQty)) {
        const delta = (newQty[k] || 0) - (oldQty[k] || 0);
        if (!delta) continue;
        const m = meta[k] || {};
        await adjustStock({
          part_id: m.part_id, part_name: m.part_name, sku: m.sku,
          delta, unit_price: m.unit_price, order, user, sellWhIds,
        });
      }
      for (const k of Object.keys(oldQty)) {
        if (newQty[k] === undefined) {
          const m = meta[k] || {};
          await adjustStock({
            part_id: m.part_id, part_name: m.part_name, sku: m.sku,
            delta: -(oldQty[k] || 0), unit_price: m.unit_price, order, user, sellWhIds,
          });
        }
      }

      // 5) Chênh lệch tiền: sổ quỹ (đơn đã thu) hoặc công nợ (đơn ghi nợ)
      const diff = total - oldTotal;
      if (diff !== 0) {
        if (order.payment_method === "credit") {
          try {
            const dvs = await DebtVoucher.listAll({ filter: `origin_id="${order.id}"` });
            for (const d of (dvs || [])) {
              const newTotalAmt = Number(d.total_amount) + diff;
              await DebtVoucher.update(d.id, {
                total_amount: newTotalAmt,
                remaining: Math.max(0, newTotalAmt - (Number(d.paid_amount) || 0)),
                status: newTotalAmt <= (Number(d.paid_amount) || 0) ? "paid" : ((Number(d.paid_amount) || 0) > 0 ? "partial" : "open"),
              }).catch(() => {});
            }
          } catch {}
        } else if (order.status === "completed") {
          await CashJournal.create({
            journal_date: getLocalDate(),
            entry_type: diff > 0 ? "receipt" : "payment",
            amount: Math.abs(diff),
            ref_type: "sale_order", ref_id: order.id, ref_code: order.order_code,
            description: `Điều chỉnh đơn ${order.order_code} (${diff > 0 ? "thu thêm" : "hoàn khách"})`,
            payment_method: order.payment_method || "cash",
            created_by_id: user?.id || "", created_by_name: user?.full_name || user?.name || "",
          }).catch(() => {});
        }
      }

      // 6) Audit
      const changes = rows.map(r => `${r.part_name} ×${r.qty}`).join("; ");
      logAction(user, "edit", "sale_order", order.id,
        `Sửa đơn ${order.order_code}: ${changes} — ${fmt(oldTotal)} → ${fmt(total)}${note ? " — " + note : ""}`);

      setSaving(false);
      onSaved && onSaved();
      onClose && onClose();
    } catch (e) {
      console.error(e);
      setErr("Lỗi lưu: " + (e?.message || e));
      setSaving(false);
    }
  }

  return (
    <div onClick={requestClose}
      style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.5)", zIndex: 10000,
        display: "flex", alignItems: "center", justifyContent: "center", padding: 14 }}>
      <div onClick={e => e.stopPropagation()}
        style={{ background: "#fff", borderRadius: 16, width: "100%", maxWidth: 680, maxHeight: "90vh",
          overflowY: "auto", padding: "18px 16px 20px" }}>

        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 4 }}>
          <div style={{ fontWeight: 900, fontSize: 16, color: "#1e1b4b" }}>
            Sửa đơn {order.order_code}
          </div>
          <button onClick={requestClose} title="Đóng" style={{ border: "none", background: "#f3f4f6", borderRadius: "50%",
            width: 30, height: 30, cursor: "pointer", fontSize: 16 }}>✕</button>
        </div>
        <div style={{ fontSize: 12, color: "#6b7280", marginBottom: 12 }}>
          {order.customer_name || "Khách lẻ"} · {order.customer_phone || "—"}
        </div>

        {/* Thêm hàng */}
        <div style={{ position: "relative", marginBottom: 12 }}>
          <input value={search} onChange={e => setSearch(e.target.value)}
            placeholder="Tìm hàng để thêm (tên hoặc SKU)..."
            style={{ width: "100%", height: 42, borderRadius: 10, border: "1.5px solid #c4b5fd",
              padding: "0 12px 0 40px", fontSize: 13.5, outline: "none", boxSizing: "border-box" }} />
          <span className="material-icons" style={{ position: "absolute", left: 12, top: 11,
            fontSize: 20, color: "#7c3aed" }}>search</span>
          {loadingParts && <div style={{ fontSize: 11, color: "#9ca3af", marginTop: 4 }}>Đang tải danh mục hàng...</div>}
          {results.length > 0 && (
            <div style={{ position: "absolute", top: 46, left: 0, right: 0, background: "#fff",
              border: "1.5px solid #e5e7eb", borderRadius: 10, boxShadow: "0 10px 30px rgba(0,0,0,.12)",
              maxHeight: 260, overflowY: "auto", zIndex: 20 }}>
              {results.map(p => (
                <button key={p.id} onClick={() => addPart(p)}
                  style={{ display: "block", width: "100%", textAlign: "left", padding: "9px 12px",
                    border: "none", borderBottom: "1px solid #f3f4f6", background: "#fff", cursor: "pointer" }}>
                  <div style={{ fontSize: 13, fontWeight: 700, color: "#1f2937" }}>{p.name}</div>
                  <div style={{ fontSize: 11, color: "#9ca3af" }}>
                    {p.sku || "—"} · {fmt(p.price)}
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Danh sách hàng */}
        {rows.length === 0 && (
          <div style={{ textAlign: "center", padding: 20, color: "#9ca3af", background: "#f9fafb", borderRadius: 12 }}>
            Đơn chưa có mặt hàng nào
          </div>
        )}
        {rows.map((r, idx) => (
          <div key={(r.id || "new") + "-" + idx}
            style={{ display: "flex", alignItems: "center", gap: 6, padding: "8px 8px",
              border: "1.5px solid #e5e7eb", borderRadius: 10, marginBottom: 8 }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 12.5, fontWeight: 700, color: "#1f2937",
                overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.part_name}</div>
              <div style={{ fontSize: 11, color: "#9ca3af" }}>{r.sku || "—"}</div>
            </div>
            <input type="text" inputMode="numeric" value={r.qty}
              onChange={e => setQty(idx, e.target.value)}
              title="Số lượng"
              style={{ width: 56, height: 36, borderRadius: 8, border: "1.5px solid #e5e7eb",
                textAlign: "center", fontSize: 13, outline: "none" }} />
            <div style={{ position: "relative", flexShrink: 0 }}>
              <input type="text" inputMode="numeric" value={(Number(r.unit_price) || 0).toLocaleString("vi-VN")}
                onChange={e => setPrice(idx, e.target.value)}
                title="Đơn giá"
                style={{ width: 100, height: 36, borderRadius: 8, border: "1.5px solid #e5e7eb",
                  textAlign: "right", padding: "0 20px 0 8px", fontSize: 13, outline: "none" }} />
              <span style={{ position: "absolute", right: 7, top: 9, fontSize: 11, color: "#9ca3af" }}>đ</span>
            </div>
            <div style={{ width: 86, textAlign: "right", fontSize: 12.5, fontWeight: 800, color: "#7c3aed" }}>
              {fmt((Number(r.qty) || 0) * (Number(r.unit_price) || 0))}
            </div>
            <button onClick={() => removeRow(idx)} title="Bớt mặt hàng"
              style={{ width: 32, height: 36, borderRadius: 8, border: "none", background: "#fff1f2",
                color: "#dc2626", cursor: "pointer", flexShrink: 0 }}>
              <span className="material-icons" style={{ fontSize: 17 }}>delete</span>
            </button>
          </div>
        ))}

        {/* Ghi chú sửa */}
        <input value={note} onChange={e => setNote(e.target.value)}
          placeholder="Lý do sửa (tuỳ chọn)..."
          style={{ width: "100%", height: 38, borderRadius: 10, border: "1.5px solid #e5e7eb",
            padding: "0 12px", fontSize: 13, outline: "none", boxSizing: "border-box", marginTop: 4 }} />

        {/* Tổng */}
        <div style={{ background: "#f0fdf4", border: "1.5px solid #86efac", borderRadius: 12,
          padding: "10px 12px", margin: "12px 0" }}>
          <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12.5, color: "#4b5563" }}>
            <span>Tạm tính</span><span>{fmt(subtotal)}</span>
          </div>
          {discount > 0 && (
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12.5, color: "#dc2626" }}>
              <span>Giảm giá</span><span>-{fmt(discount)}</span>
            </div>
          )}
          {shipFee > 0 && (
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12.5, color: "#b45309" }}>
              <span>Phí vận chuyển</span><span>+{fmt(shipFee)}</span>
            </div>
          )}
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center",
            borderTop: "1px solid #bbf7d0", paddingTop: 8, marginTop: 6 }}>
            <span style={{ fontWeight: 900, fontSize: 14 }}>Tổng thanh toán</span>
            <span style={{ fontWeight: 900, fontSize: 17, color: "#059669" }}>{fmt(total)}</span>
          </div>
          {total !== oldTotal && (
            <div style={{ fontSize: 11.5, color: total > oldTotal ? "#dc2626" : "#2563eb", marginTop: 4 }}>
              {total > oldTotal
                ? `Thu thêm khách ${fmt(total - oldTotal)}`
                : `Hoàn khách ${fmt(oldTotal - total)}`}
            </div>
          )}
        </div>

        {err && <div style={{ color: "#dc2626", fontSize: 12.5, marginBottom: 8 }}>{err}</div>}

        <div style={{ display: "flex", gap: 8 }}>
          <button onClick={requestClose} disabled={saving}
            style={{ flex: 1, height: 46, borderRadius: 12, border: "1.5px solid #e5e7eb",
              background: "#fff", color: "#6b7280", fontWeight: 800, fontSize: 14, cursor: "pointer" }}>
            Huỷ
          </button>
          <button onClick={handleSave} disabled={saving}
            style={{ flex: 2, height: 46, borderRadius: 12, border: "none",
              background: saving ? "#9ca3af" : "linear-gradient(135deg,#7c3aed,#6d28d9)",
              color: "#fff", fontWeight: 900, fontSize: 14.5,
              cursor: saving ? "not-allowed" : "pointer",
              display: "flex", alignItems: "center", justifyContent: "center", gap: 6 }}>
            <span className="material-icons" style={{ fontSize: 20 }}>save</span>
            {saving ? "Đang lưu..." : "Lưu thay đổi"}
          </button>
        </div>
      </div>
    </div>
  );
}
