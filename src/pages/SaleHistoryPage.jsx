/* SaleHistoryPage.jsx — Quản lý đơn bán hàng (nâng cấp đầy đủ) */
import React, { useState, useEffect, lazy, Suspense } from "react";
import { ViDateInput } from "../components/ViDate.jsx";
import { SaleOrder, SaleOrderItem, DebtPayment, DebtVoucher, logAction, sortNewestFirst } from "./pb.jsx";
import { usePermission } from "./PermissionContext.jsx";
import { printSaleReceiptA5, previewSaleReceipt } from "../utils/printClient.js";
import { buildWorkbook, buildConditions } from "../utils/excelExport.js";
import ExportConfirmModal, { buildExcelResult } from "./ExportConfirm.jsx";
import SaleOrderEditModal, { deleteSaleOrder, isOrderLocked } from "./SaleOrderEditModal.jsx";

const ReturnFormLazy = lazy(() =>
  import("./ReturnOrderPage.jsx").then(m => ({ default: m.ReturnForm }))
    .catch(() => ({ default: () => <div style={{padding:30,textAlign:"center",color:"#9ca3af"}}>⚠️ Lỗi tải form Đổi trả</div> }))
);

function fmtMoney(n) { return (n||0).toLocaleString("vi-VN")+"đ"; }
function fmtDateTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  return String(d.getDate()).padStart(2,"0")+"/"+String(d.getMonth()+1).padStart(2,"0")+"/"+d.getFullYear()
    +" "+String(d.getHours()).padStart(2,"0")+":"+String(d.getMinutes()).padStart(2,"0");
}

const PM_LABELS = { cash:"Tiền mặt", transfer:"Chuyển khoản", combo:"Kết hợp", credit:"Ghi nợ" };
const PM_COLORS = { cash:"#059669", transfer:"#2563eb", combo:"#7c3aed", credit:"#dc2626" };

function statusBadge(status) {
  if (status === "completed")        return { label:"Hoàn thành",    bg:"#dcfce7", color:"#059669" };
  if (status === "credit")           return { label:"Ghi nợ",      bg:"#fee2e2", color:"#dc2626" };
  if (status === "pending_payment")  return { label:"Chờ thu tiền",  bg:"#fef9c3", color:"#ca8a04" };
  if (status === "draft")            return { label:"Báo giá / Tạm", bg:"#eff6ff", color:"#3b82f6" };
  if (status === "cancelled")        return { label:"Đã hủy",        bg:"#f3f4f6", color:"#9ca3af" };
  return { label: status||"—", bg:"#f3f4f6", color:"#6b7280" };
}

async function reprintOrder(order, items) {
  try {
    let debtPays = [];
    if (order.payment_method === "credit") {
      const dvs = await DebtVoucher.list({ filter: `origin_id="${order.id}"`, limit: 5 });
      if (dvs.length > 0) {
        debtPays = await DebtPayment.list({ filter: `voucher_id="${dvs[0].id}"`, limit: 50 });
      }
    }
    await printSaleReceiptA5({
      ...order,
      debt_payments: debtPays,
      items: items.map(it => ({
        part_name:   it.part_name,
        sku:         it.sku,
        qty:         it.qty,
        unit_price:  it.unit_price,
        total_price: it.total_price,
      })),
    });
  } catch(e) {
    alert("Lỗi in: " + e.message);
  }
}

/* ─── Detail Panel / Modal content (dùng chung PC+Mobile) ─── */
const RETURN_ADMIN_ROLES = ["owner","admin","manager","team_leader","cashier"];

function CopyCodeButton({ code, size = 16 }) {
  const [copied, setCopied] = useState(false);
  async function doCopy(e) {
    e.stopPropagation();
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(code);
      } else {
        const ta = document.createElement("textarea");
        ta.value = code; document.body.appendChild(ta); ta.select();
        document.execCommand("copy"); document.body.removeChild(ta);
      }
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {}
  }
  return (
    <button onClick={doCopy} title="Sao chép mã đơn"
      style={{ background:"none", border:"none", cursor:"pointer", padding:2,
        display:"inline-flex", alignItems:"center", color: copied ? "#059669" : "#9ca3af", flexShrink:0 }}>
      <span className="material-icons" style={{ fontFamily:"Material Icons", fontSize:size }}>
        {copied ? "check" : "content_copy"}
      </span>
    </button>
  );
}

function DetailContent({ detail, detailItems, onClose, user, onCollect, canCollect, onReload }) {
  // Nút hành động: cùng chiều cao, cùng cỡ chữ, chia đều bề ngang
  const actBtn = { flex:"1 1 0", minWidth:108, height:44, borderRadius:12, fontSize:13.5, fontWeight:800,
    cursor:"pointer", display:"flex", alignItems:"center", justifyContent:"center", gap:6,
    whiteSpace:"nowrap", padding:"0 10px", lineHeight:1.1 };
  const actIcon = { fontFamily:"Material Icons", fontSize:17, lineHeight:1 };
  const sb = statusBadge(detail.status);
  const subtotal = detail.subtotal ?? detailItems.reduce((s,i)=>s+(i.total_price||0),0);
  const [showReturnForm, setShowReturnForm] = useState(false);
  const { can } = usePermission();
  const canReturn = !!can("return_order","create"); // theo phan quyen
  const canEdit   = !!can("pos_orders","edit");     // sửa đơn: thêm/bớt hàng
  const canDelete = !!can("pos_orders","delete");   // xoá đơn
  const locked    = isOrderLocked(detail);          // đã giao / đã huỷ thì khoá
  /** Bấm Thu tiền: nếu đang ở trong POS thì chuyển tab ngay,
   *  nếu mở từ menu "Quản lý đơn bán hàng" thì sang trang Thu ngân › Thu tiền và mở sẵn đơn này */
  function goCollect(o) {
    if (onCollect) { onCollect(o); return; }
    try {
      sessionStorage.setItem("hk_collect_order", JSON.stringify({
        id: o.id, order_code: o.order_code, status: o.status || "pending_payment",
        customer_name: o.customer_name || "", customer_phone: o.customer_phone || "",
        total: Number(o.total) || 0, discount: Number(o.discount) || 0,
        payment_method: o.payment_method || "cash", delivery_type: o.delivery_type || "",
      }));
    } catch {}
    const u = new URL(window.location.href);
    u.search = new URLSearchParams({ p: "cashier_home", t: "confirm" }).toString();
    window.location.href = u.toString();
  }

  const notCollected = detail.status === "pending_payment"; // chưa thu tiền = chưa giao hàng
  const collected    = detail.status === "completed";       // đã thu tiền
  const [showEdit, setShowEdit] = useState(false);
  const [deleting, setDeleting] = useState(false);

  return (
    <div style={{ padding: 24 }}>
      {/* Header */}
      <div style={{ display:"flex", justifyContent:"space-between", alignItems:"flex-start", marginBottom:16 }}>
        <div>
          <div style={{ display:"flex", alignItems:"center", gap:4, flexWrap:"wrap", marginBottom:4 }}>
            <span style={{ fontWeight:900, fontSize:17, color:"#1e1b4b" }}>{detail.order_code}</span>
            <CopyCodeButton code={detail.order_code} />
            <span style={{ fontSize:11, fontWeight:700, borderRadius:99, padding:"2px 10px", marginLeft:4,
              background:(PM_COLORS[detail.payment_method]||"#9ca3af")+"20",
              color:PM_COLORS[detail.payment_method]||"#6b7280" }}>
              {PM_LABELS[detail.payment_method]||detail.payment_method||"?"}
            </span>
            <span style={{ fontSize:11, fontWeight:700, borderRadius:99, padding:"2px 10px",
              background:sb.bg, color:sb.color }}>
              {sb.label}
            </span>
          </div>
          <div style={{ fontSize:12, color:"#6b7280" }}>
            🕐 {fmtDateTime(detail.created||detail.created_date)}
          </div>
        </div>
        {onClose && (
          <button onClick={onClose}
            style={{ background:"none", border:"none", cursor:"pointer", fontSize:24, color:"#6b7280", lineHeight:1, flexShrink:0 }}>×</button>
        )}
      </div>

      {/* Block 2 — Thông tin giao dịch */}
      <div style={{ background:"#f9fafb", borderRadius:12, padding:"12px 14px", marginBottom:14, fontSize:13, display:"grid", gridTemplateColumns:"auto 1fr", gap:"6px 12px" }}>

        {/* Thời gian tạo đơn */}
        <span style={{ color:"#9ca3af", fontWeight:600 }}>🕐 Tạo đơn</span>
        <span style={{ fontWeight:700, color:"#374151" }}>
          {fmtDateTime(detail.created_date || detail.created || "")}
        </span>

        {/* NV bán hàng */}
        {detail.seller_name && <>
          <span style={{ color:"#9ca3af", fontWeight:600 }}>🛒 NV bán</span>
          <span style={{ fontWeight:700 }}>{detail.seller_name}</span>
        </>}

        {/* Thời gian thanh toán */}
        {detail.status === "completed" && detail.payment_method !== "credit" && (detail.updated || detail.updated_date) && <>
          <span style={{ color:"#9ca3af", fontWeight:600 }}>💳 Thanh toán lúc</span>
          <span style={{ fontWeight:700, color:"#059669" }}>
            {fmtDateTime(detail.updated || detail.updated_date || "")}
          </span>
        </>}
        {/* Ghi nợ — hiện ngày đã TT nếu có */}
        {detail.payment_method === "credit" && <>
          <span style={{ color:"#9ca3af", fontWeight:600 }}>💳 Đã TT nợ</span>
          <span style={{ fontWeight:700, color: detail.paid_date ? "#059669" : "#dc2626" }}>
            {detail.paid_date
              ? (detail.paid_method === "transfer" ? "🏦 CK — " : "💵 TM — ") + fmtDateTime(detail.paid_date)
              : "Chưa thanh toán"}
          </span>
        </>}

        {/* NV thu ngân */}
        <span style={{ color:"#9ca3af", fontWeight:600 }}>🧑‍💼 Thu ngân</span>
        <span style={{ fontWeight:700 }}>{detail.cashier_name || "—"}</span>

        {/* Khách hàng */}
        <span style={{ color:"#9ca3af", fontWeight:600 }}>👤 Khách hàng</span>
        <span style={{ fontWeight:700 }}>
          {detail.customer_name || "Khách lẻ"}
          {detail.customer_phone
            ? <span style={{ color:"#6b7280", fontWeight:500 }}> — {detail.customer_phone}</span>
            : ""}
        </span>

        {/* Hình thức thanh toán */}
        <span style={{ color:"#9ca3af", fontWeight:600 }}>💰 HTTT</span>
        <span style={{ fontWeight:700 }}>
          {PM_LABELS[detail.payment_method] || detail.payment_method || "—"}
        </span>

        {/* Ghi chú */}
        {detail.note && <>
          <span style={{ color:"#9ca3af", fontWeight:600 }}>📝 Ghi chú</span>
          <span style={{ fontWeight:500, fontStyle:"italic", color:"#374151" }}>{detail.note}</span>
        </>}

      </div>

      {/* Block 3 — Danh sách sản phẩm */}
      <div style={{ marginBottom:14 }}>
        <div style={{ fontWeight:800, fontSize:13, marginBottom:8, color:"#374151" }}>📦 Sản phẩm</div>
        {detailItems.length === 0 ? (
          <div style={{ color:"#9ca3af", fontSize:13, textAlign:"center", padding:"16px 0" }}>⏳ Đang tải...</div>
        ) : (
          <div style={{ borderRadius:12, border:"1.5px solid #e5e7eb", overflow:"hidden" }}>
            <table style={{ width:"100%", borderCollapse:"collapse", fontSize:13 }}>
              <thead>
                <tr style={{ background:"#f9fafb" }}>
                  <th style={{ textAlign:"left",   padding:"8px 12px", fontWeight:700, color:"#374151", fontSize:12 }}>Sản phẩm</th>
                  <th style={{ textAlign:"right",  padding:"8px 12px", fontWeight:700, color:"#374151", fontSize:12, whiteSpace:"nowrap" }}>Đ.Giá</th>
                  <th style={{ textAlign:"center", padding:"8px 12px", fontWeight:700, color:"#374151", fontSize:12 }}>SL</th>
                  <th style={{ textAlign:"right",  padding:"8px 12px", fontWeight:700, color:"#374151", fontSize:12, whiteSpace:"nowrap" }}>T.Tiền</th>
                </tr>
              </thead>
              <tbody>
                {detailItems.map((it,i) => (
                  <tr key={i} style={{ borderTop:"1px solid #f3f4f6" }}>
                    <td style={{ padding:"8px 12px" }}>
                      <div style={{ fontWeight:700, fontSize:13, color:"#1e1b4b" }}>{it.part_name}</div>
                      {it.sku && (
                        <div style={{ display:"flex", alignItems:"center", gap:2, marginTop:2 }}>
                          <span style={{ fontSize:11, color:"#9ca3af" }}>SKU: {it.sku}</span>
                          <CopyCodeButton code={it.sku} size={13} />
                        </div>
                      )}
                    </td>
                    <td style={{ padding:"8px 12px", textAlign:"right", fontSize:13, color:"#374151", whiteSpace:"nowrap" }}>
                      {fmtMoney(it.unit_price)}
                    </td>
                    <td style={{ padding:"8px 12px", textAlign:"center", fontWeight:700, fontSize:13 }}>
                      {it.qty}
                    </td>
                    <td style={{ padding:"8px 12px", textAlign:"right", fontWeight:800, fontSize:13, color:"#059669", whiteSpace:"nowrap" }}>
                      {fmtMoney(it.total_price)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Block 4 — Tổng kết */}
      <div style={{ background:"#f0fdf4", borderRadius:12, padding:"14px 16px", marginBottom:14, fontSize:13 }}>
        <div style={{ display:"flex", justifyContent:"space-between", marginBottom:6, color:"#6b7280" }}>
          <span>Tạm tính</span>
          <span style={{ fontWeight:700, color:"#374151" }}>{fmtMoney(subtotal)}</span>
        </div>
        {(detail.discount||0) > 0 && (
          <div style={{ display:"flex", justifyContent:"space-between", marginBottom:6, color:"#dc2626" }}>
            <span>Giảm giá</span>
            <span style={{ fontWeight:700 }}>-{fmtMoney(detail.discount)}</span>
          </div>
        )}
        {(detail.shipping_fee||0) > 0 && (
          <div style={{ display:"flex", justifyContent:"space-between", marginBottom:6, color:"#b45309" }}>
            <span>Phí vận chuyển</span>
            <span style={{ fontWeight:700 }}>+{fmtMoney(detail.shipping_fee)}</span>
          </div>
        )}
        <div style={{ borderTop:"1.5px solid #86efac", paddingTop:10, display:"flex", justifyContent:"space-between" }}>
          <span style={{ fontWeight:900, fontSize:15 }}>Tổng thanh toán</span>
          <span style={{ fontWeight:900, fontSize:18, color:"#059669" }}>{fmtMoney(detail.total)}</span>
        </div>
      </div>

      {/* Block 5 — Actions */}
      <div style={{ display:"flex", gap:8, flexWrap:"wrap" }}>
        {canEdit && !locked && notCollected && (
          <button onClick={()=>setShowEdit(true)}
            style={{...actBtn, border:"1.5px solid #c4b5fd", background:"#faf5ff", color:"#6d28d9"}}>
            <span className="material-icons" style={{...actIcon}}>edit</span>
            Sửa đơn
          </button>
        )}
        {canDelete && !locked && notCollected && (
          <button disabled={deleting} onClick={async ()=>{
              if (!window.confirm(`Xoá hẳn đơn ${detail.order_code}? Tồn kho sẽ được hoàn lại và không khôi phục được.`)) return;
              setDeleting(true);
              try {
                await deleteSaleOrder({ order: detail, items: detailItems, user });
                setDeleting(false);
                onReload && onReload();
                onClose && onClose();
              } catch(e) { setDeleting(false); alert("Lỗi xoá đơn: " + (e?.message || e)); }
            }}
            style={{...actBtn, border:"1.5px solid #fecaca", background:"#fef2f2", color:"#dc2626"}}>
            <span className="material-icons" style={{...actIcon}}>delete_forever</span>
            {deleting ? "Đang xoá..." : "Xoá đơn"}
          </button>
        )}
        {detail.status === "pending_payment" && canCollect && (
          <button onClick={()=>goCollect(detail)}
            style={{...actBtn, border:"1.5px solid #047857", background:"linear-gradient(135deg,#059669,#047857)", color:"#fff"}}>
            <span className="material-icons" style={{...actIcon}}>payments</span>
            Thu tiền
          </button>
        )}
        {detailItems.length > 0 && (
          <button onClick={()=>reprintOrder(detail, detailItems)}
            style={{...actBtn, border:"1.5px solid #bfdbfe", background:"#eff6ff", color:"#1d4ed8"}}>
            <span className="material-icons" style={{...actIcon}}>print</span>
            In lại hóa đơn
          </button>
        )}
        {canReturn && (
          <button onClick={()=>{ if (!collected) return; setShowReturnForm(true); }}
            disabled={!collected}
            title={collected ? "Đổi trả hàng" : "Đơn chưa thu tiền nên chưa thể đổi trả"}
            style={{...actBtn, border:"1.5px solid #fde68a",
              background: collected ? "#fffbeb" : "#f9fafb",
              color: collected ? "#b45309" : "#c4c4c4",
              opacity: collected ? 1 : 0.6,
              cursor: collected ? "pointer" : "not-allowed"}}>
            <span className="material-icons" style={{...actIcon}}>swap_horiz</span>
            Đổi Trả
          </button>
        )}
      </div>

      {showEdit && (
        <SaleOrderEditModal
          order={detail}
          items={detailItems}
          user={user}
          onClose={()=>setShowEdit(false)}
          onSaved={()=>{ onReload && onReload(); }}
        />
      )}

      {showReturnForm && (
        <Suspense fallback={null}>
          <ReturnFormLazy
            user={user}
            onClose={() => setShowReturnForm(false)}
            onSave={() => setShowReturnForm(false)}
            orderItems={detailItems}
            initialData={{
              customer_name:  detail.customer_name || "",
              customer_phone: detail.customer_phone || "",
              ref_code:       detail.order_code || "",
              product_name:   (detailItems||[]).map(it=>it.part_name).filter(Boolean).join(", "),
              refund_amount:  detail.total || 0,
              return_date:    new Date().toISOString().slice(0,10),
            }}
          />
        </Suspense>
      )}
    </div>
  );
}

export default function SaleHistoryPage({ user, onCollect }) {
  const { can: canPerm } = usePermission();
  const canExportSale = !!canPerm("sale_order","export");
  const [exportDone, setExportDone] = useState(null);
  const [exporting, setExporting]   = useState(false);
  const canEditOrd = !!canPerm("pos_orders","edit"); // Sửa / Huỷ / Xác nhận đơn nháp
  const canCollect = !!canPerm("pos_collect","approve"); // Thu tiền đơn chờ thanh toán
  const [orders, setOrders]           = useState([]);
  const [loading, setLoading]         = useState(true);
  const [search, setSearch]           = useState("");
  const [filterPM, setFilterPM]       = useState("all");
  const [filterStatus, setFilterStatus] = useState("all");
  const [dateFrom, setDateFrom]       = useState("");
  const [dateTo, setDateTo]           = useState("");
  const urlOrderOpened = React.useRef(false);
  const [detail, setDetail]           = useState(null);
  const [detailItems, setDetailItems] = useState([]);
  const [isPC, setIsPC]               = React.useState(window.innerWidth >= 1024);

  React.useEffect(() => {
    const fn = () => setIsPC(window.innerWidth >= 1024);
    window.addEventListener("resize", fn);
    return () => window.removeEventListener("resize", fn);
  }, []);

  useEffect(() => {
    load(); openRequestedOrder();
    const h = () => openRequestedOrder();
    window.addEventListener("open-sale-order", h);
    return () => window.removeEventListener("open-sale-order", h);
  }, []);

  // Mở thẳng chi tiết đơn khi được chuyển từ nút quét QR (mã đơn lưu ở sessionStorage)
  // Mở đơn trong tab mới: ?p=sale_history&o=<mã đơn>
  function openOrderInNewTab(o) {
    try {
      const u = new URL(window.location.href);
      const q = new URLSearchParams();
      q.set("p", "sale_order");
      q.set("o", o.order_code || o.id);
      u.search = q.toString(); u.hash = "";
      window.open(u.toString(), "_blank", "noopener");
    } catch {}
  }

  async function openRequestedOrder() {
    let code = null;
    try { code = sessionStorage.getItem("open_sale_order"); sessionStorage.removeItem("open_sale_order"); } catch {}
    if (!code) {
      // Tab mới mở bằng link có ?o=<mã đơn>
      try {
        const urlCode = new URLSearchParams(window.location.search).get("o");
        if (urlCode && !urlOrderOpened.current) { urlOrderOpened.current = true; code = urlCode; }
      } catch {}
    }
    if (!code) return;
    try {
      const esc = String(code).replace(/"/g, '\\"');
      const found = await SaleOrder.list({ filter: `order_code="${esc}"`, limit: 1 });
      if (found && found[0]) openDetail(found[0]);
    } catch (e) { console.error(e); }
  }

  // Tải TOÀN BỘ đơn (tự phân trang) — trước đây chỉ lấy 500 đơn mới nhất nên
  // đơn cũ rơi khỏi danh sách, số đơn và tổng tiền bị hụt dần.
  async function load() {
    setLoading(true);
    try {
      const all = await SaleOrder.listAll({ sort: "-id" });
      setOrders(sortNewestFirst(all));
    } catch(e) { console.error(e); }
    setLoading(false);
  }

  async function openDetail(o) {
    setDetail(o);
    setDetailItems([]);
    try {
      // Ưu tiên field items (json snapshot) nếu có — hỗ trợ cả dạng chuỗi JSON
      let snap = o.items;
      if (typeof snap === "string" && snap.trim()) {
        try { snap = JSON.parse(snap); } catch { snap = null; }
      }
      if (Array.isArray(snap) && snap.length > 0) {
        setDetailItems(snap);
      } else {
        const items = await SaleOrderItem.filter({ sale_order_id: o.id });
        setDetailItems(items || []);
      }
    } catch { setDetailItems([]); }
  }

  async function reloadDetail() {
    if (!detail) return;
    try {
      const fresh = await SaleOrder.list({ filter: `id="${detail.id}"`, limit: 1 });
      if (fresh && fresh[0]) { await openDetail(fresh[0]); return; }
    } catch {}
    closeDetail();
  }
  function closeDetail() { setDetail(null); setDetailItems([]); }

  async function handleConfirmFromHistory(order) {
    if (!canEditOrd) { alert("⛔ Bạn không có quyền xác nhận đơn"); return; }
    if (!window.confirm(`Xác nhận khách đồng ý đơn ${order.order_code}?`)) return;
    try {
      await SaleOrder.update(order.id, { status: "pending_payment" });
      logAction(user, "update", "sale_order", order.id, `Xác nhận đơn ${order.order_code} từ lịch sử`);
      load();
    } catch(e) { alert("Lỗi: " + e.message); }
  }

  async function handleCancelFromHistory(order) {
    if (!canEditOrd) { alert("⛔ Bạn không có quyền huỷ đơn"); return; }
    if (!window.confirm(`Hủy đơn ${order.order_code}?`)) return;
    try {
      await SaleOrder.update(order.id, { status: "cancelled" });
      // Hủy debt_voucher liên quan (nếu đơn bán ghi nợ khách) — tránh nợ ma
      try {
        const dvs = await DebtVoucher.filter({ origin_id: order.id }).catch(()=>[]);
        for (const v of (dvs||[])) {
          if (v.status === "cancelled") continue;
          await DebtVoucher.update(v.id, {
            status: "cancelled", remaining: 0,
            note: (v.note||"") + " | Hủy do đơn " + order.order_code + " đã bị hủy",
          });
          logAction(user, "cancel_debt", "debt_voucher", v.id, `Hủy nợ ${v.party_name} (${v.voucher_code}) do hủy đơn ${order.order_code}`);
        }
      } catch(e) { console.error("Cancel debt_voucher error:", e); }
      logAction(user, "delete", "sale_order", order.id, `Hủy đơn ${order.order_code} từ lịch sử`);
      load();
    } catch(e) { alert("Lỗi: " + e.message); }
  }

  const filtered = orders.filter(o => {
    const q = search.toLowerCase();
    const matchSearch = !q
      || (o.order_code||"").toLowerCase().includes(q)
      || (o.customer_name||"").toLowerCase().includes(q)
      || (o.customer_phone||"").includes(q)
      || (o.cashier_name||"").toLowerCase().includes(q);
    const matchPM = filterPM === "all" || o.payment_method === filterPM;
    const matchStatus = filterStatus === "all" || o.status === filterStatus;
    const matchDate = (() => {
      if (!dateFrom && !dateTo) return true;
      const d = new Date(o.created_date || o.created || "");
      if (dateFrom && d < new Date(dateFrom)) return false;
      if (dateTo   && d > new Date(dateTo + "T23:59:59")) return false;
      return true;
    })();
    return matchSearch && matchPM && matchStatus && matchDate;
  });

  const totalRevenue = filtered.reduce((s,o) => s+(o.total||0), 0);

  const PM_LABEL = { cash:"Tiền mặt", transfer:"Chuyển khoản", card:"Thẻ", combo:"Kết hợp", credit:"Ghi nợ" };
  const ST_LABEL = { completed:"Hoàn thành", pending_payment:"Chờ thu tiền", draft:"Báo giá / Tạm", cancelled:"Đã hủy", credit:"Ghi nợ" };
  async function exportExcel() {
    if (exporting) return;
    setExporting(true);
    try {
      // Tải toàn bộ dòng hàng để xuất kèm mã hàng / tên hàng / SL / giá bán
      const allItems = await SaleOrderItem.listAll({}).catch(() => []);
      const byOrder = {};
      for (const it of (allItems || [])) {
        (byOrder[it.sale_order_id] = byOrder[it.sale_order_id] || []).push(it);
      }
      const HEADERS = ["Mã đơn","Ngày","Khách hàng","SĐT","Thu ngân","HT thanh toán","Trạng thái",
                       "Mã hàng","Tên hàng đã bán","SL","Giá bán","Tổng tiền đơn","Thành tiền"];
      const rows = [];
      let sumOrder = 0, sumQty = 0, sumLine = 0;
      for (const o of filtered) {
        let its = byOrder[o.id] || [];
        if (!its.length && o.items) {
          try { const j = typeof o.items === "string" ? JSON.parse(o.items) : o.items; if (Array.isArray(j)) its = j; } catch {}
        }
        const base = [
          o.order_code || "",
          String(o.created_date || o.created || "").slice(0,16).replace("T"," "),
          o.customer_name || "",
          o.customer_phone || "",
          o.cashier_name || "",
          PM_LABEL[o.payment_method] || o.payment_method || "",
          ST_LABEL[o.status] || o.status || "",
        ];
        sumOrder += Number(o.total) || 0;
        if (!its.length) {
          rows.push([...base, "", "(không có dòng hàng)", "", "", Number(o.total)||0, ""]);
          continue;
        }
        its.forEach((it, idx) => {
          const qty = Number(it.qty) || 0;
          const price = Number(it.unit_price) || 0;
          const line = qty * price;
          sumQty += qty; sumLine += line;
          rows.push([
            ...base,
            it.sku || "",
            it.part_name || "",
            qty,
            price,
            idx === 0 ? (Number(o.total)||0) : "",   // tổng tiền đơn chỉ ghi ở dòng đầu để không cộng trùng
            line,
          ]);
        });
      }
      rows.push(["","","","","","","","","TỔNG CỘNG","","", sumOrder, sumLine]);
      const { wb, fileName } = buildWorkbook({
        fileName: `don-ban-hang_${new Date().toISOString().slice(0,10)}`,
        sheetName: "Đơn bán hàng",
        title: "DANH SÁCH ĐƠN BÁN HÀNG",
        conditions: buildConditions(user, [
          `Số đơn: ${filtered.length}`,
          `Số lượng hàng đã bán: ${sumQty.toLocaleString("vi-VN")}`,
          `Tổng doanh thu: ${totalRevenue.toLocaleString("vi-VN")}đ`,
        ]),
        rows: [HEADERS, ...rows],
        widths: [16,17,24,13,16,14,15,12,34,7,12,14,14],
        numberCols: [9,10,11,12],
      });
      setExportDone(buildExcelResult(wb, fileName));
    } catch (e) {
      alert("Lỗi xuất Excel: " + (e?.message || e));
    }
    setExporting(false);
  }

  /* ─── Card mỗi đơn ─── */
  function OrderCard({ o }) {
    const sb = statusBadge(o.status);
    const itemCount = Array.isArray(o.items) ? o.items.length : null;
    const isSelected = detail?.id === o.id;
    return (
      <div onClick={()=>openDetail(o)}
        style={{ background:"#fff", borderRadius:14,
          border: isSelected ? "2px solid #059669" : "1.5px solid #e5e7eb",
          padding:"14px 16px", cursor:"pointer", transition:"box-shadow .15s, border .15s",
          boxShadow: isSelected ? "0 0 0 3px #dcfce7" : "none" }}
        onMouseEnter={e=>{ if(!isSelected) e.currentTarget.style.boxShadow="0 4px 16px rgba(0,0,0,.08)"; }}
        onMouseLeave={e=>{ if(!isSelected) e.currentTarget.style.boxShadow="none"; }}>
        {/* Row 1 */}
        <div style={{ display:"flex", alignItems:"center", gap:8, marginBottom:5, flexWrap:"wrap" }}>
          <span style={{ fontWeight:800, fontSize:14, color:"#1e1b4b" }}>{o.order_code}</span>
          <span style={{ fontSize:11, fontWeight:700, borderRadius:99, padding:"2px 8px",
            background:(PM_COLORS[o.payment_method]||"#9ca3af")+"20",
            color:PM_COLORS[o.payment_method]||"#6b7280" }}>
            {PM_LABELS[o.payment_method]||o.payment_method||"?"}
          </span>
          <span style={{ fontSize:11, fontWeight:700, borderRadius:99, padding:"2px 8px",
            background:sb.bg, color:sb.color }}>
            {sb.label}
          </span>
          <button
            onClick={(e) => { e.stopPropagation(); openOrderInNewTab(o); }}
            title="Mở đơn này trong tab mới"
            style={{ marginLeft:"auto", background:"#f3f4f6", border:"1px solid #e5e7eb",
              borderRadius:8, width:28, height:28, cursor:"pointer", color:"#4f46e5",
              display:"flex", alignItems:"center", justifyContent:"center", padding:0, flexShrink:0 }}>
            <span className="material-icons" style={{ fontFamily:"Material Icons", fontSize:16, lineHeight:1 }}>open_in_new</span>
          </button>
        </div>
        {/* Row 2 */}
        <div style={{ fontSize:13, color:"#374151", marginBottom:3 }}>
          👤 {o.customer_name||"Khách lẻ"}{o.customer_phone?" · "+o.customer_phone:""}
        </div>
        {/* Row 3 */}
        <div style={{ fontSize:12, color:"#9ca3af", marginBottom:6 }}>
          🕐 {fmtDateTime(o.created_date||o.created)}
          {o.cashier_name ? " · 🧑‍💼 "+o.cashier_name : ""}
        </div>
        {/* Row 4 */}
        <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center" }}>
          <span style={{ fontSize:12, color:"#6b7280" }}>
            {itemCount !== null ? `📦 ${itemCount} sản phẩm` : ""}
          </span>
          <div style={{ textAlign:"right" }}>
            {(o.discount||0) > 0 && (
              <div style={{ fontSize:11, color:"#dc2626" }}>-{fmtMoney(o.discount)}</div>
            )}
            <div style={{ fontWeight:900, fontSize:17, color:"#059669" }}>{fmtMoney(o.total)}</div>
          </div>
        </div>
        {o.status === "draft" && canEditOrd && (
          <div style={{ display:"flex", gap:8, marginTop:10 }}>
            <button onClick={(e)=>{ e.stopPropagation(); handleCancelFromHistory(o); }}
              style={{ flex:1, padding:"8px", border:"1.5px solid #fca5a5", borderRadius:10,
                background:"#fff", color:"#dc2626", fontSize:12, fontWeight:700, cursor:"pointer" }}>
              ❌ Hủy đơn
            </button>
            <button onClick={(e)=>{ e.stopPropagation(); handleConfirmFromHistory(o); }}
              style={{ flex:2, padding:"8px", border:"none", borderRadius:10,
                background:"#059669", color:"#fff", fontSize:12, fontWeight:800, cursor:"pointer" }}>
              ✅ Khách đồng ý
            </button>
          </div>
        )}
      </div>
    );
  }

  /* ─── Bộ lọc ─── */
  function FilterBar() {
    const sel = { height:38, borderRadius:10, border:"1.5px solid #e5e7eb", padding:"0 10px",
      fontSize:13, outline:"none", background:"#fff", width:"100%" };
    const dateInput = { height:38, borderRadius:10, border:"1.5px solid #e5e7eb",
      padding:"0 8px", fontSize:12, outline:"none", background:"#fff", width:"100%", boxSizing:"border-box", minWidth:0 };
    return (
      <div style={{ display:"flex", flexDirection:"column", gap:8, marginBottom:14 }}>
        {/* Hàng 1: Search full width */}
        <div style={{ position:"relative" }}>
          <span className="material-icons" style={{
            position:"absolute", left:10, top:"50%", transform:"translateY(-50%)",
            fontSize:18, color:"#9ca3af", fontFamily:"Material Icons", pointerEvents:"none"
          }}>search</span>
          <input value={search} onChange={e=>setSearch(e.target.value)}
            placeholder="Mã đơn, tên KH, SĐT, thu ngân..."
            style={{ width:"100%", height:38, borderRadius:10, border:"1.5px solid #e5e7eb",
              paddingLeft:44, paddingRight:14, fontSize:13, outline:"none", boxSizing:"border-box" }}
          />
        </div>
        {/* Hàng 2: HTTT + Trạng thái */}
        <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:8 }}>
          <select value={filterPM} onChange={e=>setFilterPM(e.target.value)} style={sel}>
            <option value="all">Tất cả HTTT</option>
            <option value="cash">Tiền mặt</option>
            <option value="transfer">Chuyển khoản</option>
            <option value="combo">Kết hợp</option>
            <option value="credit">Ghi nợ</option>
          </select>
          <select value={filterStatus} onChange={e=>setFilterStatus(e.target.value)} style={sel}>
            <option value="all">Tất cả trạng thái</option>
            <option value="completed">Hoàn thành</option>
            <option value="pending_payment">Chờ thu tiền</option>
            <option value="draft">Báo giá / Tạm</option>
            <option value="cancelled">Đã hủy</option>
            <option value="credit">Ghi nợ</option>
          </select>
        </div>
        {/* Hàng 3: Từ ngày + Đến ngày — 2 hàng riêng trên mobile */}
        <div style={{ display:"flex", gap:8, alignItems:"center" }}>
          <div style={{ flex:1 }}>
            <div style={{ fontSize:11, color:"#9ca3af", marginBottom:3, paddingLeft:2 }}>Từ ngày</div>
            <ViDateInput value={dateFrom} onChange={e=>{
                setDateFrom(e.target.value);
                if (!dateTo) setDateTo(e.target.value);
              }}
              style={{ ...dateInput, width:"100%", boxSizing:"border-box", appearance:"none", WebkitAppearance:"none" }} />
          </div>
          <div style={{ flex:1 }}>
            <div style={{ fontSize:11, color:"#9ca3af", marginBottom:3, paddingLeft:2 }}>Đến ngày</div>
            <ViDateInput value={dateTo} onChange={e=>{
                setDateTo(e.target.value);
                if (!dateFrom) setDateFrom(e.target.value);
              }}
              style={{ ...dateInput, width:"100%", boxSizing:"border-box", appearance:"none", WebkitAppearance:"none" }} />
          </div>
        </div>
        {/* Hàng 4: Nút reload */}
        <div style={{ display:"flex", justifyContent:"flex-end", gap:8 }}>
          {canExportSale && (
          <button onClick={exportExcel} disabled={exporting} style={{ height:36, padding:"0 16px", borderRadius:10,
            border:"none", background: exporting ? "#9ca3af" : "#059669", color:"#fff",
            cursor: exporting ? "wait" : "pointer",
            display:"flex", alignItems:"center", gap:6, fontSize:13, fontWeight:700 }}>
            <span className="material-icons" style={{ fontSize:16, fontFamily:"Material Icons" }}>download</span>
            {exporting ? "Đang xuất..." : `Xuất Excel (${filtered.length} đơn)`}
          </button>
          )}
          <button onClick={load} style={{ height:36, padding:"0 16px", borderRadius:10,
            border:"1.5px solid #e5e7eb", background:"#fff", cursor:"pointer",
            display:"flex", alignItems:"center", gap:6, fontSize:13, color:"#6b7280" }}>
            <span className="material-icons" style={{ fontSize:16, fontFamily:"Material Icons" }}>refresh</span>
            Tải lại
          </button>
        </div>
      </div>
    );
  }

  /* ─── List ─── */
  function OrderList() {
    if (loading) return <div style={{ textAlign:"center", padding:48, color:"#9ca3af" }}>⏳ Đang tải...</div>;
    if (filtered.length === 0) return (
      <div style={{ textAlign:"center", padding:48, color:"#9ca3af" }}>
        <div style={{ fontSize:40, marginBottom:8 }}>📭</div>
        <div>Không có đơn nào</div>
      </div>
    );
    return (
      <div style={{ display:"flex", flexDirection:"column", gap:10 }}>
        {filtered.map(o => <OrderCard key={o.id} o={o} />)}
      </div>
    );
  }

  /* ─── Render ─── */
  return (
    <div style={{ padding: isPC ? "20px 28px 40px" : "12px 10px 80px", maxWidth: isPC ? 1200 : "100%", margin: "0 auto", width: "100%", boxSizing:"border-box" }}>
      {/* Title + summary */}
      <div style={{ fontWeight:900, fontSize:20, color:"#1e1b4b", marginBottom:4 }}>
        📋 Quản lý đơn bán hàng
      </div>
      <div style={{ fontSize:13, color:"#6b7280", marginBottom:20 }}>
        Toàn bộ lịch sử đơn bán lẻ · {filtered.length} đơn · Tổng: {fmtMoney(totalRevenue)}
      </div>

      {/* Layout wrapper */}
      <div style={{
        display: isPC ? "grid" : "block",
        gridTemplateColumns: isPC ? "minmax(300px, 360px) 1fr" : undefined,
        gap: isPC ? 24 : undefined,
        alignItems: "start",
      }}>
        {/* Cột trái: filter + list */}
        <div>
          {FilterBar()}
          {OrderList()}
        </div>

        {/* Cột phải: detail panel (PC only) */}
        {isPC && (
          <div style={{ position:"sticky", top:20 }}>
            {detail ? (
              <div style={{ background:"#fff", border:"1.5px solid #e5e7eb", borderRadius:20,
                maxHeight:"calc(100vh - 60px)", overflowY:"auto" }}>
                <DetailContent detail={detail} detailItems={detailItems} onClose={closeDetail} user={user} onCollect={onCollect} onReload={reloadDetail} canCollect={canCollect} />
              </div>
            ) : (
              <div style={{ background:"#f9fafb", borderRadius:16, border:"1.5px dashed #e5e7eb",
                padding:40, textAlign:"center", color:"#9ca3af", fontSize:14 }}>
                👆 Chọn một đơn để xem chi tiết
              </div>
            )}
          </div>
        )}
      </div>

      {/* Mobile: modal popup */}
      {!isPC && detail && (
        <div style={{ position:"fixed", inset:0, background:"rgba(0,0,0,.5)", zIndex:4000,
          display:"flex", alignItems:"flex-end", justifyContent:"center" }}
          onClick={e=>{ if(e.target===e.currentTarget) closeDetail(); }}>
          <div style={{ background:"#fff", borderRadius:"20px 20px 0 0", width:"100%",
            maxHeight:"90vh", overflowY:"auto" }}
            onClick={e=>e.stopPropagation()}>
            <DetailContent detail={detail} detailItems={detailItems} onClose={closeDetail} user={user} onCollect={onCollect} onReload={reloadDetail} canCollect={canCollect} />
          </div>
        </div>
      )}
      {exportDone && <ExportConfirmModal fileName={exportDone.fileName} url={exportDone.url}
        onClose={() => { URL.revokeObjectURL(exportDone.url); setExportDone(null); }} />}
    </div>
  );
}