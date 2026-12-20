/* v1774860462-1148 */
import { useState, useEffect } from "react";
import { Customer, RepairOrder, SaleOrder, logAction } from "./pb.jsx";
import CustomerImportExportModal from "./CustomerImportExportModal.jsx";
import { usePermission } from "./PermissionContext.jsx";
import { useUnsaved } from "../utils/unsavedGuard.jsx";

const EMPTY = { full_name:"", phone:"", address:"", note:"" };

/** So khớp SĐT linh hoạt: bỏ khoảng trắng/dấu, chấp nhận lệch đầu số, so 9 số cuối */
const normPhone = (v) => String(v || "").replace(/\D/g, "");
function phoneMatches(a, b) {
  const x = normPhone(a), y = normPhone(b);
  if (!x || !y) return false;
  if (x === y) return true;
  if (x.length >= 9 && y.length >= 9) return x.slice(-9) === y.slice(-9);
  return false;
}
const esc = (v) => String(v || "").replace(/\\/g, "\\\\").replace(/"/g, '\\"');

export default function CustomerManager({ onSelectCustomer, user }) {
  const [list, setList]   = useState([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch]   = useState("");
  const [modal, setModal]     = useState(null);
  const [form, setForm]       = useState(EMPTY);
  useUnsaved("cust_new", !!modal && !!((form.full_name || "").trim() || (form.phone || "").trim() || (form.address || "").trim()),
    "Khách hàng đang nhập (chưa lưu)");
  const [saving, setSaving]   = useState(false);
  const [err, setErr]         = useState("");
  const [detail, setDetail]   = useState(null); // customer history
  const [orders, setOrders]   = useState([]);
  const [buys, setBuys]       = useState([]);   // lịch sử mua hàng
  const [toast, setToast]     = useState("");
  const [showImportExport, setShowImportExport] = useState(false);
  const { can: canPerm } = usePermission();
  const canExportCustomers = !!canPerm("customer","export");

  useEffect(() => { load(); }, []);

  async function load() {
    setLoading(true);
    try {
      const d = await Customer.listAll({ sort: "-id" });
      setList(d || []);
    } catch(e) {
      console.error("CustomerManager load error:", e);
      showToast("⚠️ Không tải được danh sách khách hàng. Kiểm tra kết nối PocketBase.");
    }
    setLoading(false);
  }

  async function openDetail(c) {
    setDetail(c); setOrders([]); setBuys([]);
    try {
      // Tìm cả đơn sửa chữa và đơn bán theo SĐT (so khớp linh hoạt, không phụ thuộc định dạng)
      const tail = normPhone(c.phone).slice(-9);
      const parts = [];
      if (c.phone) parts.push(`customer_phone~"${esc(c.phone)}"`);
      if (tail && tail.length >= 7) parts.push(`customer_phone~"${tail}"`);
      const f = parts.join(" || ");
      const [sc, sale] = await Promise.all([
        (f ? RepairOrder.listAll({ filter:f }) : RepairOrder.listAll({})).catch(()=>[]),
        (f ? SaleOrder.listAll({ filter:f }) : SaleOrder.listAll({})).catch(()=>[]),
      ]);
      const nameLc = String(c.full_name || "").trim().toLowerCase();
      const keep = (o) => phoneMatches(o.customer_phone, c.phone)
        || (!!nameLc && String(o.customer_name || "").trim().toLowerCase() === nameLc);
      const dOf = (o) => new Date(o.received_date || o.created_date || o.created || 0).getTime();
      setOrders((sc || []).filter(keep).sort((a,b)=>dOf(b)-dOf(a)));
      setBuys((sale || []).filter(keep).sort((a,b)=>dOf(b)-dOf(a)));
    } catch { setOrders([]); setBuys([]); }
  }

  function openAdd()  { setForm(EMPTY); setErr(""); setModal({ mode:"add" }); }
  function openEdit(c){ setForm(c); setErr(""); setModal({ mode:"edit", id:c.id }); }

  async function save() {
    setErr("");
    if (!form.full_name.trim()) { setErr("Cần nhập họ tên."); return; }
    if (!form.phone.trim())     { setErr("Cần nhập số điện thoại."); return; }
    setSaving(true);
    try {
      if (modal.mode==="add") {
        await Customer.create({ ...form, full_name:form.full_name.trim(), phone:form.phone.trim() });
        logAction(user, "create", "customer", "", "Tao KH: " + form.full_name + " - " + form.phone);
        showToast("✅ Đã thêm khách hàng");
      } else {
        await Customer.update(modal.id, form);
        logAction(user, "update", "customer", modal.id, "Sua KH: " + form.full_name + " - " + form.phone);
        showToast("✅ Đã cập nhật khách hàng");
      }
      setModal(null); load();
    } catch(e) {
      console.error("CustomerManager save error:", e);
      const dataStr = e?.data && Object.keys(e.data).length > 0 ? " | " + JSON.stringify(e.data) : "";
      const msg = (e?.message || "Lỗi không xác định") + dataStr;
      setErr("Lỗi lưu dữ liệu: " + msg);
    }
    setSaving(false);
  }

  function showToast(msg) { setToast(msg); setTimeout(()=>setToast(""),2500); }

  const filtered = list.filter(c => {
    const q = search.toLowerCase();
    return !q || c.full_name?.toLowerCase().includes(q) || c.phone?.includes(q) || c.address?.toLowerCase().includes(q);
  });

  const STATUS_COLOR = {
    "Tiếp nhận":"#3b82f6","Đang sửa":"#f59e0b","Chờ linh kiện":"#8b5cf6",
    "Hoàn thành":"#10b981","Bàn giao":"#6b7280","Huỷ":"#ef4444"
  };

  return (
    <div style={{ padding:16, maxWidth:900, margin:"0 auto" }}>
      <div style={{ marginBottom:16 }}>
        <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:10 }}>
          <div>
            <div style={{ fontSize:20, fontWeight:900, color:"#1e1b4b" }}>👤 Quản lý khách hàng</div>
            <div style={{ fontSize:13, color:"#6b7280" }}>{list.length} khách hàng</div>
          </div>
          {onSelectCustomer && <div style={{ fontSize:12, color:"#6b7280" }}>Chọn khách để điền vào đơn</div>}
        </div>
        <div style={{ display:"flex", gap:8 }}>
          <button onClick={openAdd}
            style={{ flex:2, height:46, background:"#4f46e5", color:"#fff", border:"none", borderRadius:12, fontWeight:800, fontSize:15, cursor:"pointer" }}>
            ＋ Thêm khách hàng mới
          </button>
          {canExportCustomers && (
            <button onClick={()=>setShowImportExport(true)}
              style={{ flex:1, height:46, background:"#059669", color:"#fff", border:"none", borderRadius:12, fontWeight:800, fontSize:13.5, cursor:"pointer", whiteSpace:"nowrap" }}>
              📁 Xuất/Nhập KH
            </button>
          )}
        </div>
      </div>

      <input value={search} onChange={e=>setSearch(e.target.value)}
        placeholder="🔍 Tìm tên, số điện thoại, địa chỉ..."
        style={{ width:"100%", height:44, borderRadius:12, border:"1.5px solid #e5e7eb", padding:"0 14px", fontSize:14, outline:"none", marginBottom:16, boxSizing:"border-box" }} />

      {loading ? (
        <div style={{ textAlign:"center", padding:40, color:"#9ca3af" }}>Đang tải...</div>
      ) : filtered.length===0 ? (
        <div style={{ textAlign:"center", padding:40, color:"#9ca3af" }}>
          <div style={{ fontSize:40 }}>👤</div>
          <div style={{ marginTop:8 }}>Không tìm thấy khách hàng</div>
          <button onClick={openAdd} style={{ marginTop:12, padding:"10px 24px", background:"#4f46e5", color:"#fff", border:"none", borderRadius:10, fontWeight:700, cursor:"pointer" }}>
            Thêm khách mới
          </button>
        </div>
      ) : (
        <div style={{ display:"flex", flexDirection:"column", gap:8 }}>
          {filtered.map(c => (
            <div key={c.id} style={{ background:"#fff", borderRadius:14, padding:14, boxShadow:"0 2px 10px rgba(0,0,0,.06)", border:"1.5px solid #f3f4f6", display:"flex", alignItems:"center", gap:12, flexWrap:"wrap" }}>
              <div style={{ width:44, height:44, borderRadius:"50%", background:"#eef2ff", display:"flex", alignItems:"center", justifyContent:"center", fontSize:20, flexShrink:0 }}>👤</div>
              <div style={{ flex:1, minWidth:140 }}>
                <div style={{ fontWeight:800, fontSize:15, color:"#1e1b4b" }}>{c.full_name}</div>
                <div style={{ fontSize:13, color:"#6b7280" }}>📞 {c.phone} {c.address ? `· 📍 ${c.address}` : ""}</div>
              </div>
              <div style={{ display:"flex", gap:6, flexShrink:0 }}>
                {onSelectCustomer && (
                  <button onClick={() => onSelectCustomer(c)}
                    style={{ height:36, padding:"0 14px", borderRadius:10, border:"none", background:"#ecfdf5", color:"#065f46", fontWeight:700, fontSize:13, cursor:"pointer" }}>
                    ✔ Chọn
                  </button>
                )}
                <button onClick={() => openDetail(c)}
                  style={{ height:36, padding:"0 14px", borderRadius:10, border:"1.5px solid #e5e7eb", background:"#f9fafb", fontWeight:700, fontSize:13, cursor:"pointer" }}>
                  📋 Lịch sử
                </button>
                <button onClick={() => openEdit(c)}
                  style={{ height:36, padding:"0 14px", borderRadius:10, border:"1.5px solid #e5e7eb", background:"#f9fafb", fontWeight:700, fontSize:13, cursor:"pointer" }}>
                  ✏️
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Modal thêm/sửa */}
      {modal && (
        <div style={{ position:"fixed", inset:0, background:"rgba(0,0,0,.5)", zIndex:1000, display:"flex", alignItems:"center", justifyContent:"center", padding:16 }}
          onClick={e=>{ if(e.target===e.currentTarget) setModal(null); }}>
          <div style={{ background:"#fff", borderRadius:20, padding:28, width:"100%", maxWidth:440 }}>
            <div style={{ fontSize:18, fontWeight:900, color:"#1e1b4b", marginBottom:20 }}>
              {modal.mode==="add" ? "➕ Thêm khách hàng" : "✏️ Sửa thông tin khách"}
            </div>
            {[
              { label:"Họ tên *", key:"full_name", placeholder:"Nguyễn Văn A" },
              { label:"Số điện thoại *", key:"phone", placeholder:"0901234567" },
              { label:"Địa chỉ", key:"address", placeholder:"123 Đường ABC, Q.1, TP.HCM" },
            ].map(f=>(
              <div key={f.key} style={{ marginBottom:14 }}>
                <label style={{ fontSize:13, fontWeight:700, color:"#374151", display:"block", marginBottom:5 }}>{f.label}</label>
                <input value={form[f.key]||""} onChange={e=>setForm(p=>({...p,[f.key]:e.target.value}))}
                  placeholder={f.placeholder}
                  style={{ width:"100%", height:44, borderRadius:10, border:"1.5px solid #e5e7eb", padding:"0 12px", fontSize:14, outline:"none", boxSizing:"border-box" }} />
              </div>
            ))}
            <div style={{ marginBottom:20 }}>
              <label style={{ fontSize:13, fontWeight:700, color:"#374151", display:"block", marginBottom:5 }}>Ghi chú</label>
              <textarea value={form.note||""} onChange={e=>setForm(p=>({...p,note:e.target.value}))}
                rows={2} placeholder="VIP, hay trả chậm, v.v..."
                style={{ width:"100%", borderRadius:10, border:"1.5px solid #e5e7eb", padding:"10px 12px", fontSize:14, outline:"none", resize:"vertical", boxSizing:"border-box" }} />
            </div>
            {err && <div style={{ background:"#fef2f2", border:"1px solid #fca5a5", borderRadius:10, padding:"10px 14px", fontSize:13, color:"#dc2626", marginBottom:16, fontWeight:600 }}>⚠️ {err}</div>}
            <div style={{ display:"flex", gap:10 }}>
              <button onClick={()=>setModal(null)} style={{ flex:1, height:46, borderRadius:12, border:"1.5px solid #e5e7eb", background:"#f9fafb", fontWeight:700, fontSize:14, cursor:"pointer" }}>Hủy</button>
              <button onClick={save} disabled={saving} style={{ flex:2, height:46, borderRadius:12, border:"none", background:"#4f46e5", color:"#fff", fontWeight:800, fontSize:14, cursor:"pointer" }}>
                {saving ? "Đang lưu..." : modal.mode==="add" ? "Thêm khách" : "Lưu"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal lịch sử */}
      {detail && (
        <div style={{ position:"fixed", inset:0, background:"rgba(0,0,0,.5)", zIndex:1000, display:"flex", alignItems:"center", justifyContent:"center", padding:16 }}
          onClick={e=>{ if(e.target===e.currentTarget) setDetail(null); }}>
          <div style={{ background:"#fff", borderRadius:20, padding:24, width:"100%", maxWidth:520, maxHeight:"85vh", overflowY:"auto" }}>
            <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:16 }}>
              <div>
                <div style={{ fontSize:17, fontWeight:900, color:"#1e1b4b" }}>📋 {detail.full_name}</div>
                <div style={{ fontSize:13, color:"#6b7280" }}>📞 {detail.phone}</div>
              </div>
              <button onClick={()=>setDetail(null)} style={{ background:"#f3f4f6", border:"none", width:32, height:32, borderRadius:"50%", cursor:"pointer", fontSize:14 }}>✕</button>
            </div>
            <div style={{ fontSize:14, fontWeight:700, color:"#374151", marginBottom:10 }}>🔧 Lịch sử sửa chữa ({orders.length} đơn)</div>
            {orders.length===0 ? (
              <div style={{ textAlign:"center", padding:24, color:"#9ca3af" }}>Chưa có đơn nào</div>
            ) : orders.map(o => (
              <div key={o.id} style={{ background:"#f9fafb", borderRadius:12, padding:12, marginBottom:8, border:"1px solid #f3f4f6" }}>
                <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center" }}>
                  <span style={{ fontWeight:800, color:"#4f46e5", fontSize:14 }}>{o.order_code}</span>
                  <span style={{ background: STATUS_COLOR[o.status]+"22", color:STATUS_COLOR[o.status], fontSize:11, fontWeight:700, padding:"3px 10px", borderRadius:20 }}>{o.status}</span>
                </div>
                <div style={{ fontSize:13, color:"#374151", marginTop:4 }}>{o.device_model} {o.imei ? `· ${o.imei}` : ""}</div>
                <div style={{ fontSize:12, color:"#6b7280", marginTop:2 }}>{o.issue_description}</div>
                <div style={{ display:"flex", justifyContent:"space-between", marginTop:6, fontSize:12, color:"#9ca3af" }}>
                  <span>{o.received_date ? new Date(o.received_date).toLocaleDateString("vi-VN") : new Date(o.created||o.created_date).toLocaleDateString("vi-VN")}</span>
                  {o.final_cost > 0 && <span style={{ fontWeight:700, color:"#065f46" }}>{o.final_cost?.toLocaleString()}đ</span>}
                </div>
              </div>
            ))}

            <div style={{ fontSize:14, fontWeight:700, color:"#374151", margin:"14px 0 10px" }}>
              🛒 Lịch sử mua hàng ({buys.length} đơn)
              {buys.length > 0 && (
                <span style={{ float:"right", fontSize:13, color:"#059669" }}>
                  {buys.reduce((t,b)=>t+(Number(b.total)||0),0).toLocaleString("vi-VN")}đ
                </span>
              )}
            </div>
            {buys.length === 0 ? (
              <div style={{ textAlign:"center", padding:16, color:"#9ca3af" }}>Chưa có đơn mua nào</div>
            ) : buys.map(b => (
              <div key={b.id} style={{ background:"#f0fdf4", borderRadius:12, padding:12, marginBottom:8, border:"1px solid #dcfce7" }}>
                <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center" }}>
                  <span style={{ fontWeight:800, color:"#059669", fontSize:14 }}>{b.order_code}</span>
                  <span style={{ fontSize:12, fontWeight:800, color:"#065f46" }}>{(Number(b.total)||0).toLocaleString("vi-VN")}đ</span>
                </div>
                <div style={{ fontSize:12, color:"#6b7280", marginTop:4 }}>
                  {b.payment_method === "credit" ? "Ghi nợ" : b.payment_method === "transfer" ? "Chuyển khoản" : "Tiền mặt"}
                  {b.status === "pending_payment" ? " · Chờ thu tiền" : b.status === "completed" ? " · Đã thu" : ""}
                </div>
                <div style={{ fontSize:12, color:"#9ca3af", marginTop:2 }}>
                  {new Date(b.created_date || b.created || 0).toLocaleDateString("vi-VN")}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {showImportExport && (
        <CustomerImportExportModal
          user={user}
          customers={list}
          onClose={()=>setShowImportExport(false)}
          onImported={()=>{ load(); showToast("✅ Đã nhập danh sách khách hàng"); }}
        />
      )}

      {toast && (
        <div style={{ position:"fixed", bottom:24, left:"50%", transform:"translateX(-50%)", background:"#1e1b4b", color:"#fff", borderRadius:14, padding:"12px 24px", fontSize:14, fontWeight:700, zIndex:5000 }}>
          {toast}
        </div>
      )}
    </div>
  );
}
