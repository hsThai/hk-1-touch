// CashierConfirmPage.jsx — Trang xác nhận thu tiền cho Thu ngân
// HK One Touch
import React, { useState, useEffect } from "react";
import { HintDot } from "../components/HintSystem.jsx";
import { SaleOrder, SaleOrderItem, Customer, CashJournal, DebtVoucher, getLocalDate, getPbUrl, getAuth, logAction, notifyRoles, sortNewestFirst, receiveReturnStock, issueExchangeStock } from "./pb.jsx";
import { printSaleReceiptA5 } from "../utils/printClient.js";
import { usePermission } from "./PermissionContext.jsx";

const PM_COLORS = { cash:"#059669", transfer:"#0369a1", combined:"#7c3aed", credit:"#dc2626" };
const PM_LABELS = { cash:"💵 Tiền mặt", transfer:"🏦 Chuyển khoản", combined:"🔀 Kết hợp", credit:"💳 Ghi nợ" };

function fmtMoney(n){ return (n||0).toLocaleString("vi-VN")+"đ"; }
function fmtTime(s){
  if(!s) return "";
  const d=new Date(s);
  return d.toLocaleTimeString("vi-VN",{hour:"2-digit",minute:"2-digit"})+" "+d.toLocaleDateString("vi-VN");
}

export default function CashierConfirmPage({ user, focusOrder, onFocusDone }) {
  const { can } = usePermission();
  const canCollect = !!can("pos_collect","approve"); // Xác nhận thu tiền
  const [isPC, setIsPC] = useState(() => window.innerWidth >= 900);
  useEffect(() => {
    const fn = () => setIsPC(window.innerWidth >= 900);
    window.addEventListener("resize", fn);
    return () => window.removeEventListener("resize", fn);
  }, []);
  const [tab,setTab]               = useState("pending");
  const [orders,setOrders]         = useState([]);
  const [items,setItems]           = useState({});
  const [viewing,setViewing]       = useState(null); // đơn đang xem hoá đơn trước khi thu
  const [confirming,setConfirming] = useState(null);
  const [payMethod,setPayMethod]   = useState("");
  const [loading,setLoading]       = useState(false);
  const [submitting,setSubmitting] = useState(false);
  const [todayPaidIds,setTodayPaidIds] = useState(new Set());
  const [payouts, setPayouts] = useState([]); // phiếu chi hoàn tiền đổi trả
  const [payingOut, setPayingOut] = useState("");

  useEffect(()=>{
    loadOrders();
    const t=setInterval(loadOrders,30000);
    return ()=>clearInterval(t);
  },[]);

  async function loadOrders(){
    setLoading(true);
    try{
      const [all, journals, dtOrders] = await Promise.all([
        SaleOrder.listAll({sort:"-id"}),
        CashJournal.listAll({sort:"-id",filter:`(journal_date="${getLocalDate()}")&&(ref_type="sale_order")`}),
        fetch(`${getPbUrl()}/api/collections/return_orders/records?perPage=100&sort=-id&filter=(return_type="refund")`, {
          headers: (()=>{ const t=getAuth().token; return t?{Authorization:t}:{}; })()
        }).then(r=>r.ok?r.json():{items:[]}).catch(()=>({items:[]})),
      ]);
      setPayouts(((dtOrders.items)||[]).filter(o => o.status === "processing" && (o.refund_amount||0) > 0));
      setOrders(sortNewestFirst(all));
      // Lưu tập ref_id đã thu hôm nay theo journal (chính xác hơn dùng created_date)
      const todayPaidIds = new Set((journals||[]).map(j=>j.ref_id).filter(Boolean));
      setTodayPaidIds(todayPaidIds);
    }catch(e){console.warn("load orders:",e.message);}
    setLoading(false);
  }

  async function loadItems(orderId){
    if(items[orderId]) return;
    try{
      const its=await SaleOrderItem.list({limit:50,filter:`sale_order_id="${orderId}"`,sort:"-id"});
      setItems(prev=>({...prev,[orderId]:its||[]}));
    }catch{}
  }

  const today=getLocalDate();
  const pending  =orders.filter(o=>o.status==="pending_payment");
  // Dùng journal entries làm nguồn truth — chính xác hơn created_date (đơn cũ có thể thiếu field này)
  const doneToday = orders.filter(o => o.status === "completed" && todayPaidIds.has(o.id));

  async function openInvoice(order){
    setViewing(order);
    if (!items[order.id]) await loadItems(order.id);
  }

  // Đơn được chọn từ tab "Đơn hàng" / trang Quản lý đơn bán hàng → mở thẳng hộp thu tiền
  useEffect(() => {
    if (!focusOrder) return;
    let cancelled = false;
    (async () => {
      let target = (list||[]).find(o => o.id === focusOrder.id) || focusOrder;
      // Object chuyển sang có thể chỉ có id/mã đơn → nạp lại bản ghi đầy đủ (có total, giảm giá, HTTT...)
      if (!target || target.total === undefined || target.total === null) {
        try {
          const r = await SaleOrder.list({ filter: `id="${focusOrder.id}"`, limit: 1 });
          if (r && r[0]) target = r[0];
        } catch {}
      }
      if (cancelled) return;
      if (target?.status === "pending_payment" && canCollect) {
        setTab("pending");
        openConfirm(target);
      }
      onFocusDone && onFocusDone();
    })();
    return () => { cancelled = true; };
  }, [focusOrder]);

  function openConfirm(order){
    setConfirming(order);
    setPayMethod(order.payment_method||"cash");
    loadItems(order.id);
  }

  async function handleConfirm(){
    if(!canCollect){ alert("⛔ Bạn không có quyền xác nhận thu tiền"); return; }
    if(!confirming||!payMethod) return;
    setSubmitting(true);
    try{
      // Đọc lại đơn mới nhất để không bao giờ ghi sổ quỹ sai số tiền
      let ord = confirming;
      try {
        const fresh = await SaleOrder.list({ filter: `id="${confirming.id}"`, limit: 1 });
        if (fresh && fresh[0]) ord = fresh[0];
      } catch {}
      if (!(Number(ord.total) > 0)) {
        alert("Đơn này chưa có tổng tiền (0đ) nên không thể thu. Mở đơn kiểm tra lại hàng hoá trước khi thu tiền.");
        setSubmitting(false);
        return;
      }
      if (ord !== confirming) setConfirming(ord);
      // Cộng dồn thống kê khách hàng (số đơn + tổng chi) để thẻ khách hàng đồng bộ
      try {
        const ph = String(ord.customer_phone || "").trim();
        const digits = ph.replace(/\D/g, "");
        if (digits.length >= 8) {
          const cs = await Customer.list({ filter: `phone~"${digits.slice(-9)}"`, limit: 5 }).catch(()=>[]);
          const hit = (cs||[]).find(x => String(x.phone||"").replace(/\D/g,"").slice(-9) === digits.slice(-9));
          if (hit) {
            await Customer.update(hit.id, {
              total_orders: (Number(hit.total_orders)||0) + 1,
              total_spent:  (Number(hit.total_spent)||0) + (Number(ord.total)||0),
            }).catch(()=>{});
          } else {
            await Customer.create({
              full_name: ord.customer_name || "Khách lẻ", phone: ph,
              total_orders: 1, total_spent: Number(ord.total)||0,
            }).catch(()=>{});
          }
        }
      } catch {}
      await SaleOrder.update(ord.id,{
        status:"completed",
        cashier_id:   user.id||"",
        cashier_name: user.full_name||user.name||"",
        payment_method: payMethod,
      });
      logAction(user, "confirm_payment", "sale_order", ord.id, `Thu tiền ${ord.order_code}: ${ord.total.toLocaleString("vi-VN")}đ (${payMethod})`);
      // Quy trình 2026-10-09: mọi đơn đã thu tiền đều phải soạn/xuất kho (kể cả lấy tại quầy)
      {
        notifyRoles(["packer", "delivery"], {
          title: `${({ pickup:"Đơn tại quầy cần soạn", staff:"Đơn NV giao cần soạn" })[ord.delivery_type || ""] || "Đơn ĐVVC cần soạn"}: ${ord.order_code}`,
          message: `${({ pickup:"Khách lấy tại quầy · ", staff:"NV giao tận nơi · " })[ord.delivery_type || ""] || "Gửi ĐVVC · "}${ord.customer_name || "Khách lẻ"} · ${(ord.total||0).toLocaleString("vi-VN")}đ${ord.delivery_address ? " · " + ord.delivery_address : ""}`,
          order: confirming, type: "pack_ship", excludeId: user?.id || "",
        });
      }
      if(payMethod==="credit"){
        await DebtVoucher.create({
          voucher_code:"PT-BL-"+String(Date.now()).slice(-6),
          voucher_type:"receivable",party_type:"customer",
          party_name:ord.customer_name||"Khách lẻ",
          origin_type:"sale_order",origin_id:ord.id,origin_code:ord.order_code,
          total_amount:ord.total,paid_amount:0,remaining:ord.total,status:"open",
          created_by_id:user.id,created_by_name:user.full_name||user.name||"",
        });
      } else {
        await CashJournal.create({
          journal_date:today,entry_type:"receipt",amount:ord.total,
          ref_type:"sale_order",ref_id:ord.id,ref_code:ord.order_code,
          description:"Thu tiền bán lẻ theo đơn "+(ord.order_code||"")+" — "+(ord.customer_name||"Khách lẻ"),
          payment_method:payMethod,
          created_by_id:user.id,created_by_name:user.full_name||user.name||"",
        });
      }
      try{
        const orderItems = items[ord.id] || [];
        await printSaleReceiptA5({...confirming,payment_method:payMethod,cashier_name:user.full_name||user.name||"",items:orderItems});
      }catch{}
      setConfirming(null);
      loadOrders();
    }catch(e){alert("Lỗi xác nhận: "+(e.message||JSON.stringify(e)));}
    setSubmitting(false);
  }

  async function payPayout(r){
    if(!window.confirm(`Xác nhận ĐÃ CHI hoàn tiền ${Number(r.refund_amount||0).toLocaleString("vi-VN")}đ cho ${r.customer_name||"khách"} (đơn ${r.code})?`)) return;
    setPayingOut(r.id);
    try{
      const { token } = getAuth();
      const res = await fetch(`${getPbUrl()}/api/collections/return_orders/records/${r.id}`, {
        method: "PATCH",
        headers: { "Content-Type":"application/json", ...(token?{Authorization:token}:{}) },
        body: JSON.stringify({ status: "done" }),
      });
      if(!res.ok) throw new Error("Lỗi cập nhật đơn đổi trả");
      // Ghi sổ quỹ chi hoàn tiền (nếu chưa có bút toán)
      try{
        const jres = await fetch(`${getPbUrl()}/api/collections/cash_journal/records?perPage=1&filter=(ref_code="${r.code}")`, {
          headers: token?{Authorization:token}:{} });
        const jjson = jres.ok?await jres.json():{items:[]};
        if(((jjson.items)||[]).length === 0){
          await CashJournal.create({
            entry_type: "payment",
            amount: r.refund_amount,
            description: `Hoàn tiền đổi trả — ${r.customer_name||"khách"} — ${r.code}`,
            journal_date: getLocalDate(),
            ref_code: r.code,
            ref_type: "return",
            payment_method: r.refund_method || "cash",
          });
        }
      }catch{}
      logAction(user, "return_payout", "return_order", r.id, `Thu ngân ĐÃ CHI hoàn tiền đơn ${r.code}: ${Number(r.refund_amount||0).toLocaleString("vi-VN")}đ`);
      // Nhập hàng khách trả về vào kho BH / kho lỗi
      receiveReturnStock(r, user).then(res2 => {
        if (res2.ok) logAction(user, "return_stock_in", "return_order", r.id,
          `Nhập ${res2.count} mặt hàng trả về vào ${res2.warehouse} — đơn ${r.code}`);
        // Đổi/bảo hành sang hàng khác → xuất hàng đổi cho khách
        if (r.return_type === "exchange" || r.return_type === "warranty") {
          return issueExchangeStock(r, user);
        }
      }).then(res3 => {
        if (res3?.ok) logAction(user, "exchange_out", "return_order", r.id,
          `Xuất ${res3.count} ${res3.part?.name || r.new_product_name} đổi cho khách — đơn ${r.code}`);
      }).catch(()=>{});
      loadOrders();
    }catch(e){ alert("Lỗi: " + (e.message||e)); }
    setPayingOut("");
  }

  const list=tab==="pending"?pending:doneToday;

  const CONFIRM_TABS = [
    { key:"pending", icon:"pending_actions", label:`Chờ xác nhận (${pending.length})` },
    { key:"done",    icon:"check_circle",     label:`Đã thu hôm nay (${doneToday.length})` },
    ...(canCollect && payouts.length > 0 ? [{ key:"payout", icon:"currency_exchange", label:`Chi đổi trả (${payouts.length})` }] : []),
  ];

  return (
    <div style={{paddingBottom:20}}>
      {/* Windows-style tabs */}
      <div style={{display:"flex",alignItems:"center",gap:4,background:"#f0fdf4",padding:"8px 8px 0"}}>
        <HintDot page="cashier_home" id="collect" />
        {CONFIRM_TABS.map(t => {
          const active = tab === t.key;
          return (
            <button key={t.key} onClick={()=>setTab(t.key)} style={{
              flex:1, display:"flex", flexDirection:"column", alignItems:"center", justifyContent:"center", gap:2,
              padding:"7px 4px 8px", cursor:"pointer",
              border: active ? "1.5px solid #d1fae5" : "1.5px solid transparent",
              borderBottom: active ? "2px solid #fff" : "1.5px solid #d1fae5",
              borderRadius:"10px 10px 0 0",
              background: active ? "#fff" : "transparent",
              color: active ? "#059669" : "#6b7280",
              fontWeight: active ? 800 : 500, fontSize:11, lineHeight:1.2,
              marginBottom: active ? "-1px" : 0, zIndex: active ? 2 : 1, position:"relative",
            }}>
              <span className="material-icons" style={{fontSize:20,lineHeight:1,fontFamily:"Material Icons",color:active?"#059669":"#9ca3af"}}>{t.icon}</span>
              <span style={{whiteSpace:"nowrap",fontSize:11}}>{t.label}</span>
            </button>
          );
        })}
      </div>
      <div style={{height:1,background:"#d1fae5",position:"relative",zIndex:1}} />
      {/* Toolbar */}
      <div style={{display:"flex",justifyContent:"flex-end",padding:"8px 16px"}}>
        <button onClick={loadOrders} style={{background:"none",border:"1.5px solid #d1d5db",borderRadius:20,padding:"6px 14px",fontSize:12,fontWeight:700,color:"#6b7280",cursor:"pointer"}}>
          <span className="material-icons" style={{fontSize:13,verticalAlign:"-2px",marginRight:3}}>refresh</span>Làm mới
        </button>
      </div>

      <div style={{padding:"12px 16px"}}>
        {loading&&<div style={{textAlign:"center",color:"#9ca3af",padding:24}}>⏳ Đang tải...</div>}

        {/* Phiếu chi hoàn tiền đổi trả */}
        {tab==="payout" && !loading && (payouts.length===0
          ? <div style={{textAlign:"center",padding:"40px 20px",color:"#9ca3af"}}>
              <div style={{fontSize:40,marginBottom:12}}>📭</div>
              <div style={{fontWeight:700,fontSize:15,color:"#6b7280"}}>Không có phiếu chi hoàn tiền nào đang chờ</div>
            </div>
          : payouts.map(r=>(
            <div key={r.id} style={{background:"#fff",borderRadius:16,border:"1.5px solid #fecaca",marginBottom:12,padding:"14px 16px",boxShadow:"0 2px 8px rgba(0,0,0,.06)"}}>
              <div style={{display:"flex",justifyContent:"space-between",alignItems:"flex-start",gap:10}}>
                <div>
                  <div style={{fontWeight:900,fontSize:15,color:"#1e1b4b",marginBottom:3}}>💵 {r.code} <span style={{fontSize:11,fontWeight:700,color:"#d97706",background:"#fef3c7",borderRadius:20,padding:"2px 10px",marginLeft:4}}>Hoàn tiền</span></div>
                  <div style={{fontSize:13,color:"#374151",marginBottom:2}}>👤 {r.customer_name||"Khách"}{r.customer_phone?" · "+r.customer_phone:""}</div>
                  {r.product_name && <div style={{fontSize:12,color:"#9ca3af"}}>📦 {r.product_name}</div>}
                  {r.ref_code && <div style={{fontSize:11,color:"#6b7280"}}>📎 Đơn gốc: {r.ref_code}</div>}
                </div>
                <div style={{textAlign:"right"}}>
                  <div style={{fontWeight:900,fontSize:17,color:"#dc2626"}}>{Number(r.refund_amount||0).toLocaleString("vi-VN")}đ</div>
                  <div style={{fontSize:11,color:"#9ca3af",marginBottom:8}}>{r.refund_method==="transfer"?"Chuyển khoản":"Tiền mặt"}</div>
                  <button onClick={()=>payPayout(r)} disabled={payingOut===r.id}
                    style={{padding:"8px 16px",borderRadius:10,border:"none",background:"#059669",color:"#fff",fontWeight:800,fontSize:13,cursor:"pointer",opacity:payingOut===r.id?.6:1}}>
                    {payingOut===r.id?"Đang ghi...":"✅ Đã chi tiền"}
                  </button>
                </div>
              </div>
            </div>
          ))
        )}
        {!loading&&list.length===0&&(
          <div style={{textAlign:"center",padding:"40px 20px",color:"#9ca3af"}}>
            <div style={{fontSize:40,marginBottom:12}}>{tab==="pending"?"📭":"✅"}</div>
            <div style={{fontWeight:700,fontSize:15,color:"#6b7280"}}>
              {tab==="pending"?"Không có đơn chờ xác nhận":"Chưa thu đơn nào hôm nay"}
            </div>
          </div>
        )}
        {list.map(o=>{
          const isPending=o.status==="pending_payment";
          const its=items[o.id]||[];
          return(
            <div key={o.id} style={{background:"#fff",borderRadius:16,border:"1.5px solid #e5e7eb",marginBottom:12,overflow:"hidden",boxShadow:"0 2px 8px rgba(0,0,0,.06)"}}>
              {/* Card header */}
              <div style={{padding:"14px 16px",borderBottom:"1px solid #f3f4f6",display:"flex",justifyContent:"space-between",alignItems:"flex-start",cursor:isPending?"pointer":"default"}}
                onClick={()=>isPending&&loadItems(o.id)}>
                <div>
                  <div style={{fontWeight:900,fontSize:15,color:"#1e1b4b",marginBottom:3}}>{o.order_code}</div>
                  <div style={{fontSize:13,color:"#374151",marginBottom:2}}>👤 {o.customer_name||"Khách lẻ"}{o.customer_phone?" · "+o.customer_phone:""}</div>
                  <div style={{fontSize:12,color:"#9ca3af"}}>🕐 {fmtTime(o.created || o.created_date || "")}{o.seller_name?" · NV: "+o.seller_name:""}</div>
                </div>
                <div style={{textAlign:"right"}}>
                  <div style={{fontWeight:900,fontSize:20,color:"#059669"}}>{fmtMoney(o.total)}</div>
                  <div style={{marginTop:4}}>
                    {isPending
                      ?<span style={{background:"#fef3c7",color:"#92400e",fontWeight:800,fontSize:11,padding:"3px 10px",borderRadius:20}}>⏳ Chờ xác nhận</span>
                      :<span style={{background:"#d1fae5",color:"#065f46",fontWeight:800,fontSize:11,padding:"3px 10px",borderRadius:20}}>✅ Đã thu</span>}
                  </div>
                </div>
              </div>
              {/* HTTT */}
              <div style={{padding:"8px 16px",background:"#f9fafb",display:"flex",alignItems:"center",justifyContent:"space-between"}}>
                <span style={{fontSize:13,color:"#6b7280"}}>{PM_LABELS[o.payment_method]||o.payment_method||"—"}</span>
                {o.discount>0&&<span style={{fontSize:12,color:"#dc2626"}}>Giảm: -{fmtMoney(o.discount)}</span>}
              </div>
              {/* Items */}
              {its.length>0&&(
                <div style={{padding:"8px 16px 4px"}}>
                  {its.map((it,i)=>(
                    <div key={i} style={{display:"flex",justifyContent:"space-between",fontSize:13,color:"#374151",padding:"4px 0",borderBottom:i<its.length-1?"1px solid #f3f4f6":"none"}}>
                      <span>{it.part_name} × {it.qty}</span>
                      <span style={{fontWeight:700}}>{fmtMoney(it.total_price)}</span>
                    </div>
                  ))}
                </div>
              )}
              {/* Nút xác nhận */}
              {isPending&&(
                <div style={{padding:"10px 16px 14px",display:"flex",gap:10}}>
                  <button onClick={()=>openInvoice(o)}
                    style={{flex:"0 0 auto",height:46,minHeight:46,padding:"0 16px",borderRadius:12,border:"1.5px solid #059669",
                      background:"#fff",color:"#047857",fontWeight:900,fontSize:14,cursor:"pointer",whiteSpace:"nowrap",
                      display:"flex",alignItems:"center",justifyContent:"center",gap:6}}>
                    🧾 Xem hóa đơn
                  </button>
                  <HintDot page="cashier_home" id="invoice" size={14} />
                  <button onClick={()=>openConfirm(o)} disabled={!canCollect} title={!canCollect?"Bạn không có quyền xác nhận thu tiền":""} style={{opacity:canCollect?1:.45,flex:1,height:46,minHeight:46,padding:"0 14px",borderRadius:12,border:"none",
                    background: o.payment_method==="credit"
                      ? "linear-gradient(135deg,#7c3aed,#6d28d9)"
                      : "linear-gradient(135deg,#059669,#047857)",
                    color:"#fff",fontWeight:900,fontSize:14.5,cursor:"pointer",lineHeight:1.1,
                    boxShadow: o.payment_method==="credit"
                      ? "0 4px 12px rgba(124,58,237,.3)"
                      : "0 4px 12px rgba(5,150,105,.3)"}}>
                    {o.payment_method==="credit" ? "📋 Xác nhận Ghi nợ" : "✅ Xác nhận Thu tiền"}
                  </button>
                </div>
              )}
              {!isPending&&o.cashier_name&&(
                <div style={{padding:"6px 16px 12px",fontSize:12,color:"#9ca3af"}}>Thu bởi: 👤 {o.cashier_name}</div>
              )}
            </div>
          );
        })}
      </div>

      {/* Modal xem hoá đơn trước khi thu tiền */}
      {viewing && (()=>{
        const vIts = items[viewing.id] || [];
        const sumLine = vIts.reduce((a,it)=>a+Number(it.total_price||0),0);
        const discount = Number(viewing.discount||0);
        const payable = Number(viewing.total||0) || Math.max(0, sumLine - discount);
        return (
          <div style={{position:"fixed",inset:0,zIndex:610,background:"rgba(0,0,0,.55)",display:"flex",
            alignItems:isPC?"center":"flex-end",justifyContent:"center"}}
            onClick={e=>e.target===e.currentTarget&&setViewing(null)}>
            <div style={{background:"#fff",borderRadius:isPC?16:"20px 20px 0 0",width:"100%",maxWidth:480,
              maxHeight:"88vh",overflowY:"auto",padding:"16px 18px 24px"}}>
              <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:12}}>
                <div style={{fontWeight:900,fontSize:16,color:"#1e1b4b"}}>🧾 Hoá đơn {viewing.order_code}</div>
                <button onClick={()=>setViewing(null)}
                  style={{border:"none",background:"#f3f4f6",width:30,height:30,borderRadius:"50%",cursor:"pointer",fontSize:15}}>✕</button>
              </div>

              <div style={{fontSize:13,color:"#374151",lineHeight:1.7,marginBottom:10}}>
                <div>👤 <b>{viewing.customer_name||"Khách lẻ"}</b>{viewing.customer_phone?" · "+viewing.customer_phone:""}</div>
                <div style={{color:"#6b7280"}}>🕐 {fmtTime(viewing.created || viewing.created_date || "")}{viewing.seller_name?" · NV bán: "+viewing.seller_name:""}</div>
                <div style={{color:"#6b7280"}}>💳 {PM_LABELS[viewing.payment_method]||viewing.payment_method||"—"}</div>
              </div>

              <div style={{border:"1.5px solid #e5e7eb",borderRadius:12,overflow:"hidden",marginBottom:12}}>
                <div style={{display:"flex",background:"#f9fafb",padding:"8px 12px",fontSize:11.5,fontWeight:800,color:"#6b7280"}}>
                  <div style={{flex:1}}>Hàng hoá</div>
                  <div style={{width:44,textAlign:"center"}}>SL</div>
                  <div style={{width:86,textAlign:"right"}}>Thành tiền</div>
                </div>
                {vIts.length===0 && (
                  <div style={{padding:"14px 12px",fontSize:13,color:"#9ca3af"}}>Đang tải hàng hoá…</div>
                )}
                {vIts.map((it,i)=>(
                  <div key={i} style={{display:"flex",padding:"9px 12px",borderTop:"1px solid #f3f4f6",fontSize:13,alignItems:"flex-start"}}>
                    <div style={{flex:1,minWidth:0}}>
                      <div style={{fontWeight:600,color:"#1e1b4b"}}>{it.part_name}</div>
                      <div style={{fontSize:11,color:"#9ca3af"}}>
                        {it.sku?`SKU ${it.sku} · `:""}{fmtMoney(it.unit_price)}/cái
                      </div>
                    </div>
                    <div style={{width:44,textAlign:"center",fontWeight:700}}>{it.qty}</div>
                    <div style={{width:86,textAlign:"right",fontWeight:700}}>{fmtMoney(it.total_price)}</div>
                  </div>
                ))}
              </div>

              <div style={{fontSize:13}}>
                <div style={{display:"flex",justifyContent:"space-between",color:"#6b7280",marginBottom:4}}>
                  <span>Tiền hàng</span><span>{fmtMoney(sumLine||payable+discount)}</span>
                </div>
                {discount>0 && (
                  <div style={{display:"flex",justifyContent:"space-between",color:"#dc2626",marginBottom:4}}>
                    <span>Giảm giá</span><span>-{fmtMoney(discount)}</span>
                  </div>
                )}
                <div style={{display:"flex",justifyContent:"space-between",fontWeight:900,fontSize:17,color:"#059669",
                  borderTop:"1.5px dashed #e5e7eb",paddingTop:8,marginTop:4}}>
                  <span>Khách phải trả</span><span>{fmtMoney(payable)}</span>
                </div>
              </div>

              {(viewing.note||viewing.customer_note) && (
                <div style={{marginTop:10,fontSize:12.5,color:"#6b7280",background:"#f9fafb",borderRadius:10,padding:"8px 12px"}}>
                  📝 {viewing.note||viewing.customer_note}
                </div>
              )}

              <div style={{display:"flex",gap:10,marginTop:16}}>
                <button onClick={async()=>{
                    try{
                      await printSaleReceiptA5({...viewing, items:vIts});
                    }catch(e){ alert("Không in được: "+(e.message||e)); }
                  }}
                  style={{flex:"0 0 auto",padding:"12px 16px",borderRadius:11,border:"1.5px solid #d1d5db",
                    background:"#fff",fontWeight:800,fontSize:14,cursor:"pointer"}}>🖨 In</button>
                <button onClick={()=>{ const o=viewing; setViewing(null); openConfirm(o); }} disabled={!canCollect}
                  style={{flex:1,padding:"12px 16px",borderRadius:11,border:"none",
                    background: !canCollect ? "#9ca3af" : (viewing.payment_method==="credit"
                      ? "linear-gradient(135deg,#7c3aed,#6d28d9)" : "linear-gradient(135deg,#059669,#047857)"),
                    color:"#fff",fontWeight:900,fontSize:14,cursor:canCollect?"pointer":"not-allowed"}}>
                  {viewing.payment_method==="credit" ? "📋 Ghi nợ đơn này" : "💰 Thu tiền đơn này"}
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Modal xác nhận */}
      {confirming&&(
        <div style={{position:"fixed",inset:0,zIndex:600,background:"rgba(0,0,0,.55)",display:"flex",alignItems:isPC?"center":"flex-end",justifyContent:"center",padding:isPC?20:0}}
          onClick={e=>e.target===e.currentTarget&&setConfirming(null)}>
          <div style={{background:"#fff",borderRadius:isPC?16:"20px 20px 0 0",width:"100%",maxWidth:480,padding:"20px 20px 32px",maxHeight:"85vh",overflowY:"auto",boxShadow:isPC?"0 24px 70px rgba(0,0,0,.3)":"none"}}>
            <div style={{fontWeight:900,fontSize:18,color: confirming?.payment_method==="credit"?"#6d28d9":"#1e1b4b",marginBottom:16,textAlign:"center"}}>
              {confirming?.payment_method==="credit" ? "📋 Xác nhận Ghi nợ" : "💰 Xác nhận Thu tiền"}
            </div>
            {confirming?.payment_method==="credit" && (
              <div style={{background:"#f5f3ff",border:"2px solid #c4b5fd",borderRadius:12,padding:"12px 14px",marginBottom:16,fontSize:13,color:"#5b21b6"}}>
                ⚠️ Đơn này sẽ được ghi vào <strong>công nợ phải thu</strong>. Khách chưa thanh toán ngay — số tiền sẽ hiển thị trong module Công nợ.
              </div>
            )}
            {/* Tóm tắt */}
            <div style={{background:"#f0fdf4",border:"1.5px solid #86efac",borderRadius:14,padding:"14px 16px",marginBottom:16}}>
              <div style={{display:"flex",justifyContent:"space-between",marginBottom:6}}>
                <span style={{color:"#6b7280",fontSize:13}}>Mã đơn</span>
                <span style={{fontWeight:700}}>{confirming.order_code}</span>
              </div>
              <div style={{display:"flex",justifyContent:"space-between",marginBottom:6}}>
                <span style={{color:"#6b7280",fontSize:13}}>Khách hàng</span>
                <span style={{fontWeight:700}}>{confirming.customer_name||"Khách lẻ"}</span>
              </div>
              {(items[confirming.id]||[]).map((it,i)=>(
                <div key={i} style={{display:"flex",justifyContent:"space-between",fontSize:13,color:"#374151",padding:"3px 0"}}>
                  <span>{it.part_name} × {it.qty}</span>
                  <span style={{fontWeight:600}}>{fmtMoney(it.total_price)}</span>
                </div>
              ))}
              {confirming.discount>0&&(
                <div style={{display:"flex",justifyContent:"space-between",marginTop:6}}>
                  <span style={{color:"#dc2626",fontSize:13}}>Giảm giá</span>
                  <span style={{color:"#dc2626",fontWeight:700}}>-{fmtMoney(confirming.discount)}</span>
                </div>
              )}
              <div style={{display:"flex",justifyContent:"space-between",paddingTop:10,marginTop:6,borderTop:"1.5px solid #86efac"}}>
                <span style={{fontWeight:800,fontSize:15}}>Tổng thu</span>
                <span style={{fontWeight:900,fontSize:22,color:"#059669"}}>{fmtMoney(confirming.total)}</span>
              </div>
            </div>
            {/* HTTT — ẩn khi ghi nợ */}
            {confirming?.payment_method !== "credit" && (
            <div style={{marginBottom:16}}>
              <div style={{fontSize:13,fontWeight:700,color:"#374151",marginBottom:8}}>Hình thức thanh toán</div>
              <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:8}}>
                {Object.entries(PM_LABELS).filter(([k])=>k!=="credit").map(([key,label])=>(
                  <button key={key} onClick={()=>setPayMethod(key)} style={{
                    padding:"10px 8px",borderRadius:10,
                    border:`2px solid ${payMethod===key?PM_COLORS[key]:"#e5e7eb"}`,
                    background:payMethod===key?PM_COLORS[key]:"#fff",
                    color:payMethod===key?"#fff":"#374151",
                    fontWeight:800,fontSize:13,cursor:"pointer",transition:"all .15s",
                  }}>{label}</button>
                ))}
              </div>
            </div>
            )}
            {/* Buttons */}
            <div style={{display:"flex",gap:10}}>
              <button onClick={()=>setConfirming(null)} style={{flex:1,padding:"13px",borderRadius:12,border:"1.5px solid #e5e7eb",background:"#fff",color:"#6b7280",fontWeight:700,fontSize:14,cursor:"pointer"}}>
                Huỷ
              </button>
              <button onClick={handleConfirm} disabled={submitting} style={{
                flex:2,padding:"13px",borderRadius:12,border:"none",
                background:submitting?"#e5e7eb":confirming?.payment_method==="credit"?"linear-gradient(135deg,#7c3aed,#6d28d9)":"linear-gradient(135deg,#059669,#047857)",
                color:submitting?"#9ca3af":"#fff",fontWeight:900,fontSize:15,
                cursor:submitting?"not-allowed":"pointer",
                boxShadow:submitting?"none":confirming?.payment_method==="credit"?"0 4px 14px rgba(124,58,237,.35)":"0 4px 14px rgba(5,150,105,.35)",
              }}>
                {submitting ? "Đang xử lý..." : confirming?.payment_method==="credit" ? "📋 Xác nhận Ghi nợ" : "✅ Xác nhận Thu tiền"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}