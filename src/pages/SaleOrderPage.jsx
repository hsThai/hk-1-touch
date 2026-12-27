/* SaleOrderPage.jsx — POS bán hàng lẻ */
import React, { useState, useEffect, useRef } from "react";
import { loadCatalogForSearch, searchProducts, normalizeVN } from "../utils/productSearch.js";
import { ProductThumb } from "./ProductThumb.jsx";
import { SparePart, SaleOrder, SaleOrderItem, StockMovement, StockLedger, AppSettings, Customer , DebtVoucher, CashJournal, logAction, notifyRoles, sortNewestFirst, getPbUrl, nowLocal, ProductUnit, Warehouse } from "./pb.jsx";
import { previewSaleReceipt } from "../utils/printClient.js";
import { usePermission } from "./PermissionContext.jsx";
import { useUnsaved } from "../utils/unsavedGuard.jsx";

function fmtMoney(n) { return (n||0).toLocaleString("vi-VN") + "đ"; }
function padZ(n) { return String(n).padStart(4,"0"); }
function genCode() {
  const d = new Date();
  const ymd = String(d.getFullYear()).slice(2) + String(d.getMonth()+1).padStart(2,"0") + String(d.getDate()).padStart(2,"0");
  return "BL-" + ymd + "-" + padZ(Math.floor(Math.random()*9999));
}
function isToday(dateStr) {
  if (!dateStr) return false;
  const d = new Date(dateStr); const now = new Date();
  return d.getFullYear()===now.getFullYear() && d.getMonth()===now.getMonth() && d.getDate()===now.getDate();
}
function fmtTime(dateStr) {
  if (!dateStr) return "";
  const d = new Date(dateStr);
  return String(d.getHours()).padStart(2,"0") + ":" + String(d.getMinutes()).padStart(2,"0");
}
function fmtDateTime(dateStr) {
  if (!dateStr) return "";
  const d = new Date(dateStr);
  return String(d.getDate()).padStart(2,"0") + "/" + String(d.getMonth()+1).padStart(2,"0") + "/" + d.getFullYear() + " " + fmtTime(dateStr);
}

const PM_LABELS = { cash:"Tiền mặt", transfer:"Chuyển khoản", combo:"Kết hợp", credit:"Ghi nợ" };
const PM_COLORS = { cash:"#059669", transfer:"#2563eb", combo:"#7c3aed", credit:"#dc2626" };

const INP = { width:"100%", height:44, borderRadius:12, border:"1.5px solid #e5e7eb", padding:"0 14px", fontSize:14, outline:"none", boxSizing:"border-box", transition:"border-color .15s, box-shadow .15s" };

export default function SaleOrderPage({ user }) {
  const { can } = usePermission();
  const canCreate = !!can("pos_sale","create"); // Xác nhận bán
  const canSave   = !!can("pos_sale","edit");   // Lưu tạm
  const canTransfer = !!can("stock_transfer","create") || !!can("stock_transfer","edit");
  const [search,      setSearch]      = useState("");
  const [searchRes,   setSearchRes]   = useState([]);
  const [cart,        setCart]        = useState([]);
  // ── Tồn kho theo kho: chỉ bán từ Kho BH, kho khác chỉ để THAM KHẢO ──
  const [sellWhIds, setSellWhIds] = useState([]);   // kho được phép bán: Kho BH + Kho Haravan
  const [allWh, setAllWh]         = useState([]);   // toàn bộ kho (để hiện tồn kho khác, kể cả = 0)
  const [bhWhId, setBhWhId]       = useState("");   // kho BH — kho bán chính
  const [combos, setCombos]       = useState([]);    // combo sản phẩm (bán như mặt hàng)
  const [comboItems, setComboItems] = useState({});  // combo_id -> [thành phần]
  const [sellWhNames, setSellWhNames] = useState([]);
  const [stockMap, setStockMap] = useState({}); // part_id -> { bh, others:[{name,qty}], hasLedger }
  // Đang làm dở → chặn rời trang
  const [infoPop, setInfoPop] = useState(null); // { id, top, left } — bong bóng tồn kho tham khảo

  // Mở/đóng bong bóng tồn kho ngay cạnh nút (i)
  function toggleInfo(e, id) {
    if (e) { e.stopPropagation(); e.preventDefault(); }
    if (infoPop && infoPop.id === id) { setInfoPop(null); return; }
    const r = e?.currentTarget?.getBoundingClientRect?.();
    const W = 250;
    let left = 12, top = 12;
    if (r) {
      left = r.left - W - 10;
      if (left < 8) left = Math.min(r.right + 10, window.innerWidth - W - 8);
      top = r.top - 8;
      const H = othersHeightFor(id);
      if (top + H > window.innerHeight - 8) top = Math.max(8, window.innerHeight - H - 8);
    }
    setInfoPop({ id, top, left });
  }
  function othersHeightFor(id) {
    const p = searchRes.find(x => x.id === id) || cart.find(c => c.part_id === id);
    const info = stockMap[p?.id || p?.part_id || id];
    return 96 + ((info?.others?.length || 0) * 16);
  }
  const stockCache = useRef({});
  const [custName,       setCustName]       = useState("");
  const [custPhone,      setCustPhone]      = useState("");
  const [deliveryType,   setDeliveryType]   = useState("pickup"); // pickup | carrier (ĐVVC) | staff (NV giao)
  const [deliveryAddress,setDeliveryAddress] = useState("");
  const [custSearch,     setCustSearch]     = useState("");
  const [custSuggestions,setCustSuggestions]= useState([]);
  const [showAddCust,    setShowAddCust]    = useState(false);
  useUnsaved("sale_order",
    cart.length > 0 || (custName || "").trim().length > 0,
    "Đơn bán hàng đang tạo (chưa lưu)");

  const [newCustName,    setNewCustName]    = useState("");
  const [newCustPhone,   setNewCustPhone]   = useState("");
  useUnsaved("sale_new_customer",
    (newCustName || "").trim().length > 0 || (newCustPhone || "").trim().length > 0,
    "Khách hàng mới đang nhập (chưa lưu)");

  const [savingNewCust,  setSavingNewCust]  = useState(false);
  const [discount,    setDiscount]    = useState(0);
  const [shippingFee, setShippingFee] = useState(0); // phí vận chuyển (ĐVVC / NV giao) — khách trả, cộng vào tổng
  const [payMethod,   setPayMethod]   = useState("");
  const [cashAmt,     setCashAmt]     = useState(0);
  const [transferAmt, setTransferAmt] = useState(0);
  const [submitting,  setSubmitting]  = useState(false);
  const [shopInfo,    setShopInfo]    = useState({});
  React.useEffect(() => {
    AppSettings.filter({}).then(settings => {
      const map = {};
      (settings||[]).forEach(s => { map[s.key] = s.value; });
      setShopInfo({ shop_name: map.shop_name||"", shop_phone: map.shop_phone||"", shop_address: map.shop_address||"" });
    }).catch(()=>{});
  }, []);
  const [toast,       setToast]       = useState("");
  const [todayOrders, setTodayOrders] = useState([]);
  const [detailOrder, setDetailOrder] = useState(null);
  const [lastOrder,   setLastOrder]   = useState(null);
  const [lastDraft,   setLastDraft]   = useState(null);
  const [shopName,    setShopName]    = useState("HK One Touch");
  const [shopPhone,   setShopPhone]   = useState("");
  const [isPC, setIsPC] = React.useState(window.innerWidth >= 1024);
  React.useEffect(() => {
    const fn = () => setIsPC(window.innerWidth >= 1024);
    window.addEventListener("resize", fn);
    return () => window.removeEventListener("resize", fn);
  }, []);
  const searchTimer = useRef(null);

  useEffect(() => {
    loadTodayOrders();
    AppSettings.list({ limit:200 }).then(list => {
      const m = {}; (list||[]).forEach(s => { m[s.key] = s.value; });
      if (m.shop_name)  setShopName(m.shop_name);
      if (m.shop_phone) setShopPhone(m.shop_phone);
    }).catch(()=>{});
  }, []);

  // Autocomplete khách hàng — tìm server-side trên TOÀN BỘ danh sách khách
  useEffect(() => {
    if (custSearch.length < 2) { setCustSuggestions([]); return; }
    const t = setTimeout(async () => {
      try {
        const q = custSearch.trim().replace(/\\/g, "\\\\").replace(/"/g, '\\"');
        const found = await Customer.list({
          filter: `full_name~"${q}" || phone~"${q}"`,
          limit: 10,
        });
        setCustSuggestions(found || []);
      } catch { setCustSuggestions([]); }
    }, 300);
    return () => clearTimeout(t);
  }, [custSearch]);

  function openAddCust() {
    setNewCustName(custSearch.trim());
    setNewCustPhone("");
    setShowAddCust(true);
  }

  async function saveNewCustomer() {
    if (!newCustName.trim()) { showToast("⚠️ Vui lòng nhập tên khách hàng!"); return; }
    setSavingNewCust(true);
    try {
      const created = await Customer.create({
        full_name: newCustName.trim(),
        phone: newCustPhone.trim() || "",
      });
      setCustName(created.full_name || newCustName.trim());
      setCustPhone(created.phone || newCustPhone.trim() || "");
      setCustSearch(""); setCustSuggestions([]);
      setShowAddCust(false);
      logAction(user, "create_customer", "customer", created.id, `Tạo khách hàng: ${newCustName.trim()} — ${newCustPhone.trim()||""}`);
      showToast(`✅ Đã thêm khách hàng "${newCustName.trim()}"`);
    } catch (e) {
      showToast("⚠️ Lỗi thêm khách hàng: " + (e?.message || ""));
    } finally {
      setSavingNewCust(false);
    }
  }

  async function loadTodayOrders() {
    try {
      const list = await SaleOrder.list({ limit:100, sort:"-id" });
      setTodayOrders(sortNewestFirst(list).filter(o => {
        const dateVal = o.created_date || o.created || o.created_at || "";
        return isToday(dateVal);
      }));
    } catch {}
  }

  function showToast(msg) { setToast(msg); setTimeout(() => setToast(""), 3000); }

  // Kho BH (kho bán hàng chính)
  useEffect(() => {
    (async () => {
      try {
        const whs = await fetch(`${getPbUrl()}/api/collections/warehouses/records?perPage=50&filter=${encodeURIComponent("(is_active=true)")}`)
          .then(r => r.ok ? r.json() : { items: [] }).catch(() => ({ items: [] }));
        // Kho BÁN ĐƯỢC = Kho BH + Kho Haravan. Kho 16 là kho nhập/chuyển (không bán).
        // CHỈ bán từ Kho BH. (Kho Haravan bán riêng trên hệ thống Haravan.)
        const sellable = (whs.items || []).filter(w => {
          const code = (w.code || "").toUpperCase().replace(/[_-]/g, "");
          const name = (w.name || "").toLowerCase();
          return code === "KHOBH" || /kho\s*bh/.test(name);
        });
        setSellWhIds(sellable.map(w => w.id));
        setSellWhNames(sellable.map(w => w.name || w.code));
        const list = (whs.items || []).filter(w => w.is_active !== false)
          .map(w => ({ id: w.id, name: w.name || w.code || "Kho" }));
        setAllWh(list);
        const bh = (whs.items || []).find(w => {
          const code = (w.code || "").toUpperCase().replace(/[_-]/g, "");
          return code === "KHOBH" || /kho\s*bh/i.test(w.name || "");
        });
        setBhWhId(bh?.id || "");
      } catch {}
    })();
  }, []);

  // Combo sản phẩm: bán trừ tồn combo (linh kiện đã trừ lúc ghép)
  useEffect(() => {
    (async () => {
      try {
        const [cs, its] = await Promise.all([
          fetch(`${getPbUrl()}/api/collections/product_combos/records?perPage=300&filter=${encodeURIComponent("(is_active=true)")}`).then(r => r.ok ? r.json() : { items: [] }).catch(() => ({ items: [] })),
          fetch(`${getPbUrl()}/api/collections/product_combo_items/records?perPage=1000`).then(r => r.ok ? r.json() : { items: [] }).catch(() => ({ items: [] })),
        ]);
        setCombos(cs.items || []);
        const map = {};
        (its.items || []).forEach(it => { (map[it.combo_id] = map[it.combo_id] || []).push(it); });
        setComboItems(map);
      } catch { }
    })();
  }, []);

  // Lấy tồn kho các kho cho danh sách sản phẩm (1 lần cho cả danh sách tìm kiếm)
  const STOCK_TTL = 20000; // tồn kho chỉ cache 20 giây để nhập hàng xong là bán được ngay
  async function loadStockInfo(parts) {
    const now = Date.now();
    const need = (parts || []).map(x => x.id)
      .filter(id => id && (!stockCache.current[id] || (now - (stockCache.current[id]._at || 0)) > STOCK_TTL));
    if (need.length === 0) return;
    try {
      const filter = need.map(id => `part_id="${id}"`).join(" || ");
      const r = await fetch(`${getPbUrl()}/api/collections/stock_ledgers/records?perPage=500&filter=${encodeURIComponent(`(${filter})`)}`)
        .then(x => x.ok ? x.json() : { items: [] }).catch(() => ({ items: [] }));
      const grouped = {};
      for (const led of (r.items || [])) {
        const qty = Number(led.qty_on_hand || 0);
        const g = grouped[led.part_id] || { bh: 0, others: [], byWh: {}, hasLedger: true };
        const q = Number(led.qty_on_hand || 0);
        if (sellWhIds.includes(led.warehouse_id)) g.bh += q;
        g.byWh[led.warehouse_id] = (g.byWh[led.warehouse_id] || 0) + q;
        grouped[led.part_id] = g;
      }
      // Bổ sung danh sách "kho khác" = mọi kho trừ kho BH (hiện cả kho tồn 0, dạng "—")
      const othersFor = (byWh) => (allWh || [])
        .filter(w => w.id !== bhWhId)
        .map(w => ({ name: w.name, qty: Number(byWh?.[w.id] || 0) }))
        .sort((a, b) => (b.qty - a.qty) || a.name.localeCompare(b.name, "vi"));
      Object.keys(grouped).forEach(id => {
        grouped[id].others = othersFor(grouped[id].byWh);
        grouped[id]._at = now;
        stockCache.current[id] = grouped[id];
      });
      need.forEach(id => {
        if (!stockCache.current[id]) stockCache.current[id] = { bh: 0, others: othersFor({}), byWh: {}, hasLedger: false, _at: now };
      });
      setStockMap({ ...stockCache.current });
    } catch {}
  }

  useEffect(() => {
    if (sellWhIds.length === 0) return;
    stockCache.current = {};
    if (searchRes.length) loadStockInfo(searchRes);
  }, [sellWhIds.join(",")]);

  // Quay lại tab/app sau khi kho nhập hàng → nạp lại tồn để bán được ngay
  const searchResRef = React.useRef([]);
  useEffect(() => { searchResRef.current = searchRes; }, [searchRes]);
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === "hidden") return;
      stockCache.current = {};
      if (searchResRef.current.length) loadStockInfo(searchResRef.current);
      // Nạp lại danh mục nếu đã cũ > 5 phút → giá vừa sửa ở màn Quản lý hàng hoá hiện ra ngay
      loadCatalogForSearch(undefined, { maxAgeMs: 5 * 60 * 1000 })
        .then(idx => { if (idx) setCatalogIdx(idx); })
        .catch(() => {});
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);

  // Tồn BÁN ĐƯỢC = tồn các kho bán được (Kho BH + Kho Haravan)
  function sellableQty(part) {
    const info = stockMap[part.id];
    if (info && info.hasLedger) return info.bh;
    if (info && !info.hasLedger) return Number(part.stock_qty || 0);
    return Number(part.stock_qty || 0); // chưa tải xong
  }
  function otherStockLines(part) {
    const info = stockMap[part.id];
    return info?.others || [];
  }

  // ── Tìm hàng: dùng chỉ mục danh mục tải sẵn để tìm theo từ, bỏ dấu, không cần đúng thứ tự
  const [catalogIdx, setCatalogIdx] = useState(null);
  // Đơn vị quy đổi theo hàng hoá: { part_id: [{name, conversion, price, is_base}] }
  const [unitMap, setUnitMap] = useState({});
  const unitCache = useRef({});
  async function loadUnits(parts) {
    const need = (parts || []).map(x => x.id).filter(id => id && !unitCache.current[id]);
    if (!need.length) return;
    try {
      const filter = need.map(id => `part_id="${id}"`).join(" || ");
      const rows = await ProductUnit.listAll({ filter }).catch(() => []);
      const grouped = {};
      for (const u of (rows || [])) {
        if (u.is_active === false) continue;
        (grouped[u.part_id] = grouped[u.part_id] || []).push(u);
      }
      Object.keys(grouped).forEach(id => {
        grouped[id].sort((a, b) => (a.sort || 0) - (b.sort || 0));
      });
      need.forEach(id => { unitCache.current[id] = grouped[id] || []; });
      setUnitMap({ ...unitCache.current });
    } catch {}
  }
  function unitsOf(partId) { return unitMap[partId] || []; }
  function baseUnitOf(part) {
    const list = unitsOf(part.id);
    const b = list.find(u => u.is_base);
    return b ? { name: b.name, conversion: 1, price: Number(b.price) || Number(part.price) || 0, is_base: true } : null;
  }
  function sellableUnits(part) {
    const list = unitsOf(part.id);
    if (!list.length) return [];
    const base = list.find(u => u.is_base);
    return list.filter(u => u.is_base || u.is_direct_sale !== false)
      .map(u => ({ name: u.name, conversion: Number(u.conversion) || 1,
        price: Number(u.price) || (base ? Number(base.price) : 0) || 0, is_base: !!u.is_base }));
  }
  const [idxPct, setIdxPct] = useState(0);

  useEffect(() => {
    let alive = true;
    loadCatalogForSearch((pct) => { if (alive) setIdxPct(pct); })
      .then(idx => { if (alive) setCatalogIdx(idx); })
      .catch(() => {});
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    if (searchTimer.current) clearTimeout(searchTimer.current);
    const q = search.trim();
    if (!q) { setSearchRes([]); return; }

    searchTimer.current = setTimeout(async () => {
      // 1) Ghép combo theo cùng cách chuẩn hoá
      const qn = normalizeVN(q);
      const comboHits = (combos || []).filter(c => {
        const nn = normalizeVN(c.name);
        return qn.split(" ").filter(Boolean).every(t => nn.includes(t));
      }).map(c => ({ id: c.id, name: c.name, sku: c.sku, price: c.price || 0,
        stock_qty: Number(c.stock_qty || 0), _combo: true }));

      // 2) Tìm trong danh mục đã tải (chính xác, không phụ thuộc dấu/thứ tự)
      if (catalogIdx) {
        const local = searchProducts(catalogIdx, q, { limit: 30 });
        setSearchRes([...comboHits, ...local]);
        loadStockInfo(local);
        loadUnits(local);
        if (local.length > 0) return;
        // Danh mục trên máy có thể chưa tải đủ → tìm dự phòng trên server để không bỏ sót hàng
        try {
          const qq = q.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
          const found = await SparePart.list({
            filter: `is_active=true && (name~"${qq}" || sku~"${qq}")`,
            sort: "-stock_qty", limit: 30,
          });
          if ((found || []).length) {
            setSearchRes([...comboHits, ...found]);
            loadStockInfo(found);
            loadUnits(found);
          }
        } catch {}
        return;
      }

      // 3) Chưa tải xong danh mục → tìm tạm trên server
      try {
        const qq = q.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
        const found = await SparePart.list({
          filter: `is_active=true && (name~"${qq}" || sku~"${qq}")`,
          sort: "-stock_qty",
          limit: 30,
        });
        setSearchRes([...comboHits, ...(found || [])]);
        loadStockInfo(found || []);
        loadUnits(found || []);
      } catch { setSearchRes(comboHits); }
    }, 250);
  }, [search, combos, catalogIdx]);

  function addToCart(part) {
    const avail = part._combo ? Number(part.stock_qty || 0) : sellableQty(part);
    if (avail <= 0) {
      const others = otherStockLines(part).filter(o => o.qty > 0);
      const refTxt = others.length
        ? " · Kho khác (tham khảo): " + others.map(o => `${o.name} ${o.qty}`).join(", ")
        : "";
      showToast(`⛔ Kho BH hết hàng — không bán được${refTxt}`);
      return;
    }
    setCart(prev => {
      const ex = prev.find(i => i.part_id === part.id);
      if (ex) return prev.map(i => i.part_id===part.id ? {...i, qty:Math.min(i.qty+1, avail)} : i);
      const u = sellableUnits(part);
      const baseU = u.find(x => x.is_base) || null;
      return [...prev, { part_id:part.id, part_name:part.name, sku:part.sku||"",
        unit_price: baseU ? baseU.price : (part.price||0), qty:1,
        stock_max: avail, stock_base: avail,
        base_price: baseU ? Number(baseU.price) || 0 : (Number(part.price) || 0),
        unit_name: baseU ? baseU.name : "", conv: 1,
        units: u, is_combo: !!part._combo }];
    });
    setSearch(""); setSearchRes([]);
  }

  function updateQty(idx, delta) {
    setCart(prev => prev.map((item,i) => {
      if (i!==idx) return item;
      return {...item, qty: Math.max(1, Math.min(item.qty+delta, item.stock_max))};
    }));
  }
  function updatePrice(idx, val) {
    setCart(prev => prev.map((item,i) => i===idx ? {...item, unit_price:Number(val)||0} : item));
  }
  function changeUnit(idx, unitName) {
    setCart(prev => prev.map((item, i) => {
      if (i !== idx) return item;
      const u = (item.units || []).find(x => x.name === unitName);
      if (!u) return item;
      const stockBase = Number(item.stock_base ?? item.stock_max ?? 0);
      const conv = Number(u.conversion) || 1;
      const maxQty = Math.max(1, Math.floor(stockBase / conv));
      const basePrice = Number(item.base_price) || 0;
      // Tự hiện giá bán theo đơn vị: ưu tiên giá riêng của đơn vị, chưa có thì = giá cơ bản × quy đổi
      const autoPrice = Math.round(basePrice * conv);
      const price = Number(u.price) > 0 ? Number(u.price) : autoPrice;
      return { ...item, unit_name: u.name, conv,
        unit_price: price, price_auto: !(Number(u.price) > 0),
        qty: Math.min(item.qty, maxQty), stock_max: maxQty };
    }));
  }
  // ── Chuyển nhanh hàng từ kho khác sang Kho BH để bán được ──
  const [quickMove, setQuickMove] = useState(null);   // { part, fromWh:{id,name}, qty, max }
  const [movingBusy, setMovingBusy] = useState(false);
  const [bhWh, setBhWh] = useState(null);
  useEffect(() => {
    (async () => {
      try {
        const whs = await Warehouse.listAll({}).catch(() => []);
        const bh = (whs || []).find(w => /^kho\s*bh$/i.test((w.name || "").trim()) || (w.code || "").toUpperCase() === "KHO-BH");
        if (bh) setBhWh(bh);
      } catch {}
    })();
  }, []);

  async function openQuickMove(part) {
    const others = otherStockLines(part).filter(o => Number(o.qty) > 0);
    const top = others[0];
    if (!top) { showToast("⛔ Không còn tồn ở kho nào khác"); return; }
    const whs = await Warehouse.listAll({}).catch(() => []);
    const src = (whs || []).find(w => (w.name || "").trim() === top.name);
    if (!src || !bhWh) { showToast("⚠️ Chưa xác định được kho nguồn/đích"); return; }
    setQuickMove({ part, fromWh: src, qty: Number(top.qty) || 1, max: Number(top.qty) || 1 });
  }

  async function doQuickMove() {
    if (!quickMove || movingBusy) return;
    const { part, fromWh, qty, max } = quickMove;
    const n = Math.max(1, Math.min(Math.floor(Number(qty) || 1), max));
    setMovingBusy(true);
    try {
      const code = "DC" + new Date().toISOString().slice(2,10).replace(/-/g,"") + "-" + Math.floor(Math.random()*9000+1000);
      const srcLed = await StockLedger.list({ filter:`part_id="${part.id}" && warehouse_id="${fromWh.id}"`, limit:5 }).catch(()=>[]);
      const dstLed = await StockLedger.list({ filter:`part_id="${part.id}" && warehouse_id="${bhWh.id}"`, limit:5 }).catch(()=>[]);
      const s0 = Number(srcLed?.[0]?.qty_on_hand) || 0;
      const d0 = Number(dstLed?.[0]?.qty_on_hand) || 0;
      if (srcLed?.[0]) {
        await StockLedger.update(srcLed[0].id, { qty_on_hand: Math.max(0, s0 - n),
          qty_available: Math.max(0, s0 - n - (Number(srcLed[0].qty_reserved)||0)), last_movement_at: nowLocal() });
      }
      if (dstLed?.[0]) {
        await StockLedger.update(dstLed[0].id, { qty_on_hand: d0 + n,
          qty_available: Math.max(0, d0 + n - (Number(dstLed[0].qty_reserved)||0)), last_movement_at: nowLocal() });
      } else {
        await StockLedger.create({ warehouse_id: bhWh.id, warehouse_name: bhWh.name,
          part_id: part.id, part_name: part.name, sku: part.sku || "",
          category: part.category || "spare_part", unit: part.unit || "Cái",
          qty_on_hand: n, qty_reserved: 0, qty_available: n, min_qty: 0, cost_price: Number(part.cost_price)||0,
          last_movement_at: nowLocal(), note: "Chuyển nhanh từ " + fromWh.name });
      }
      await StockMovement.create({ movement_code: "MV-"+Date.now()+"-1", movement_type: "transfer_out",
        created_date: nowLocal(), warehouse_id: fromWh.id, warehouse_name: fromWh.name,
        part_id: part.id, part_name: part.name, sku: part.sku || "",
        qty_before: s0, qty_change: -n, qty_after: Math.max(0, s0-n),
        unit_price: Number(part.cost_price)||0, ref_type: "transfer", ref_code: code,
        note: `Chuyển nhanh sang ${bhWh.name} để bán`, created_by_name: user.full_name || user.name || "" }).catch(()=>{});
      await StockMovement.create({ movement_code: "MV-"+Date.now()+"-2", movement_type: "transfer_in",
        created_date: nowLocal(), warehouse_id: bhWh.id, warehouse_name: bhWh.name,
        part_id: part.id, part_name: part.name, sku: part.sku || "",
        qty_before: d0, qty_change: n, qty_after: d0+n,
        unit_price: Number(part.cost_price)||0, ref_type: "transfer", ref_code: code,
        note: `Nhận chuyển nhanh từ ${fromWh.name}`, created_by_name: user.full_name || user.name || "" }).catch(()=>{});
      // đồng bộ tồn tổng trong danh mục
      const fresh = await StockLedger.list({ filter:`part_id="${part.id}"`, limit:20 }).catch(()=>[]);
      const sum = (fresh||[]).reduce((t,l)=>t+(Number(l.qty_on_hand)||0),0);
      await SparePart.update(part.id, { stock_qty: sum }).catch(()=>{});
      logAction(user, "transfer", "spare_part", part.id,
        `Chuyển nhanh ${n} ${part.unit||""} ${part.name} từ ${fromWh.name} sang ${bhWh.name} (${code})`);
      stockCache.current = {};
      setQuickMove(null);
      showToast(`✅ Đã chuyển ${n} sang ${bhWh.name} — bán được ngay`);
      // tải lại tồn cho danh sách đang tìm
      if (searchResRef.current.length) loadStockInfo(searchResRef.current);
    } catch (e) {
      showToast("❌ Lỗi chuyển kho: " + (e?.message || e));
    }
    setMovingBusy(false);
  }

  function removeItem(idx) { setCart(prev => prev.filter((_,i)=>i!==idx)); }

  const subtotal = cart.reduce((s,i) => s + i.qty*i.unit_price, 0);
  const shipFee  = deliveryType !== "pickup" ? (Number(shippingFee) || 0) : 0;
  const total    = Math.max(0, subtotal - (discount||0)) + shipFee;

  async function handleSubmit() {
    if (!canCreate) { showToast("⛔ Bạn không có quyền tạo đơn bán", "err"); return; }
    if (!custName.trim()) { showToast("⚠️ Vui lòng nhập tên khách hàng!"); return; }
    if (cart.length===0) { showToast("⚠️ Giỏ hàng trống!"); return; }
    if (cart.some(i => !Number(i.qty) || Number(i.qty) < 1)) { showToast("⚠️ Số lượng phải từ 1 trở lên!"); return; }
    if (!payMethod)       { showToast("⚠️ Chưa chọn hình thức thanh toán!"); return; }
    if (deliveryType !== "pickup" && !deliveryAddress.trim()) { showToast("⚠️ Vui lòng nhập địa chỉ giao hàng!"); return; }
    setSubmitting(true);
    try {
      const orderCode = genCode();
      const itemsPayload = cart.map(i => ({
        part_id:i.part_id,
        part_name: (i.conv && Number(i.conv) > 1 && i.unit_name) ? `${i.part_name} (${i.unit_name})` : i.part_name,
        sku:i.sku||"",
        qty:i.qty, unit_price:i.unit_price, total_price:i.qty*i.unit_price,
        unit_name: i.unit_name || "", conv: Number(i.conv) || 1,
      }));

      // Bước 1: Tạo sale_order (KHÔNG truyền field items)
      let so;
      try {
        console.log("🔵 Đang tạo sale_order...", { orderCode, custName, payMethod, subtotal, discount, total });
        so = await SaleOrder.create({
          order_code:     orderCode,
          created_date:   new Date().toISOString(),
          customer_name:  custName.trim(),
          customer_phone: custPhone || "",
          subtotal,
          discount:       discount || 0,
          shipping_fee:   shipFee,
          total,
          payment_method: payMethod,
          seller_id:      user.id || "",
          seller_name:    user.full_name || user.name || "",
          cashier_id:     "",
          cashier_name:   "",
          status:         "pending_payment",
          delivery_type:    deliveryType,
          delivery_address: deliveryType !== "pickup" ? deliveryAddress.trim() : "",
        });
        console.log("✅ Tạo sale_order thành công:", so);
        logAction(user, "create_sale", "sale_order", so.id, `Tạo đơn bán ${orderCode}: ${custName} — ${total.toLocaleString("vi-VN")}đ`);
        // Bao thu ngan: co don cho thu tien
        notifyRoles(["cashier","accountant"], {
          title: `💰 Đơn chờ thu tiền: ${orderCode}`,
          message: `${custName.trim() || "Khách lẻ"} · ${total.toLocaleString("vi-VN")}đ · ${user.full_name || user.name || ""}`,
          order: so, type: "assign", excludeId: user.id || "",
        });
      } catch(e) {
        console.error("❌ Lỗi tạo sale_order:", e);
        showToast("❌ Lỗi tạo đơn: " + (e?.message || e?.data?.message || JSON.stringify(e)));
        setSubmitting(false); return;
      }

      // Bước 2: Tạo sale_order_items
      try {
        await Promise.all(itemsPayload.map(item => SaleOrderItem.create({
          sale_order_id:   so.id,
          sale_order_code: orderCode,
          part_id:         item.part_id,
          part_name:       item.part_name,
          sku:             item.sku,
          qty:             item.qty,
          unit_price:      item.unit_price,
          total_price:     item.total_price,
        })));
      } catch(e) { console.warn("Lỗi tạo items:", e.message); }

      // Bước 2b: Đồng bộ danh bạ khách hàng (bán hàng cũng phải có thẻ khách như sửa chữa)
      try {
        const ph = String(custPhone || "").trim();
        const digits = ph.replace(/\D/g, "");
        if (digits.length >= 8) {
          const cs = await Customer.list({ filter: `phone~"${digits.slice(-9)}"`, limit: 5 }).catch(()=>[]);
          const hit = (cs||[]).find(x => String(x.phone||"").replace(/\D/g,"").slice(-9) === digits.slice(-9));
          if (!hit) {
            await Customer.create({ full_name: custName.trim() || "Khách lẻ", phone: ph });
          } else if (custName.trim() && hit.full_name !== custName.trim()) {
            // giữ tên cũ nếu khách đã có trong danh bạ
          }
        }
      } catch (e) { console.warn("Đồng bộ khách hàng lỗi:", e?.message || e); }

      // Bước 3: Trừ stock + tạo movement
      for (const item of cart) {
        if (item.is_combo) {
          try {
            await fetch(`${getPbUrl()}/api/collections/product_combos/records/${item.part_id}`, {
              method: "PATCH", headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ stock_qty: Math.max(0, Number(item.stock_max) - Number(item.qty)) }),
            });
          } catch {}
          continue;
        }
        // ── Trừ tồn: CHỈ trừ ở kho bán được (Kho BH), không trừ Kho 16 hay kho khác
        let ledgers = [];
        try {
          ledgers = await StockLedger.list({ filter:`part_id="${item.part_id}"`, limit:20 }).catch(()=>[]) || [];
        } catch { ledgers = []; }
        const sellableLedgers = ledgers.filter(l => (sellWhIds || []).includes(l.warehouse_id));
        const deductRows = (sellableLedgers.length ? sellableLedgers : ledgers)
          .slice()
          .sort((a, b) => (Number(b.qty_on_hand)||0) - (Number(a.qty_on_hand)||0));

        // Bán theo đơn vị quy đổi → quy về số lượng đơn vị cơ bản để trừ tồn
        const qtyBase = (Number(item.qty) || 0) * (Number(item.conv) || 1);
        let remaining = qtyBase;
        let movementWhId = "", movementWhName = "", firstBefore = 0, totalAfter = 0;

        for (const l of deductRows) {
          if (remaining <= 0) break;
          const onHand = Number(l.qty_on_hand) || 0;
          const take = Math.min(onHand, remaining);
          if (take <= 0) { totalAfter += onHand; continue; }
          const newOnHand = onHand - take;
          const newReserved = Number(l.qty_reserved) || 0;
          if (!movementWhId) {
            movementWhId = l.warehouse_id || "";
            movementWhName = l.warehouse_name || "";
            firstBefore = onHand;
          }
          try {
            await StockLedger.update(l.id, {
              qty_on_hand: newOnHand,
              qty_available: Math.max(0, newOnHand - newReserved),
              last_movement_at: new Date().toISOString(),
            });
          } catch (e) { console.warn("Lỗi update ledger:", e.message); }
          try {
            await StockMovement.create({
              movement_code:  "SL-" + Date.now() + "-" + Math.floor(Math.random()*900+100),
              movement_type:  "sale",
              created_date:   nowLocal(),
              warehouse_id:   l.warehouse_id || "",
              warehouse_name: l.warehouse_name || "",
              part_id:        item.part_id,
              part_name:      item.part_name,
              sku:            item.sku || "",
              qty_before:     onHand,
              qty_change:     -take,
              qty_after:      newOnHand,
              unit_price:     item.unit_price,
              ref_type:       "sale_order",
              ref_code:       orderCode,
              note:           (Number(item.conv) > 1 && item.unit_name) ? `Bán ${item.qty} ${item.unit_name} = ${qtyBase} đơn vị cơ bản` : "",
              created_by_name:user.full_name || user.name || "",
            });
          } catch (e) { console.warn("Lỗi ghi movement:", e.message); }
          l.qty_on_hand = newOnHand;
          remaining -= take;
        }

        // Bán vượt tồn (hiếm): vẫn ghi nhận để thẻ kho khớp đơn
        if (remaining > 0) {
          try {
            await StockMovement.create({
              movement_code:  "SL-" + Date.now() + "-" + Math.floor(Math.random()*900+100),
              movement_type:  "sale",
              created_date:   nowLocal(),
              warehouse_id:   movementWhId,
              warehouse_name: movementWhName,
              part_id:        item.part_id,
              part_name:      item.part_name,
              sku:            item.sku || "",
              qty_before:     firstBefore,
              qty_change:     -remaining,
              qty_after:      0,
              unit_price:     item.unit_price,
              ref_type:       "sale_order",
              ref_code:       orderCode,
              note:           "Bán vượt tồn kho bán được",
              created_by_name:user.full_name || user.name || "",
            });
          } catch {}
        }

        // Cập nhật lại tồn tổng trong danh mục = tổng tồn các kho (không dùng số cũ trên máy)
        try {
          const fresh = await StockLedger.list({ filter:`part_id="${item.part_id}"`, limit:20 }).catch(()=>[]) || [];
          const sum = fresh.reduce((t, l) => t + (Number(l.qty_on_hand)||0), 0);
          await SparePart.update(item.part_id, { stock_qty: sum });
        } catch (e) { console.warn("Lỗi đồng bộ tồn danh mục:", e.message); }
      }

      // Bước 4: Ghi kế toán — ĐÃ CHUYỂN sang CashierConfirmPage (Thu ngân xác nhận thu tiền mới ghi)
      // Kế toán sẽ được ghi khi Thu ngân bấm "Xác nhận Thu"

      // Reset form
      setLastOrder({ ...so, order_code: orderCode, items: itemsPayload, subtotal, discount: discount||0, shipping_fee: shipFee, total,
        payment_method: payMethod, customer_name: custName, customer_phone: custPhone });
      setCart([]); setCustName(""); setCustPhone(""); setDiscount(0); setShippingFee(0); setDeliveryAddress(""); setDeliveryType("pickup"); setPayMethod(""); setCashAmt(0); setTransferAmt(0);
      stockCache.current = {}; // bán xong → xoá cache tồn để số liệu tươi ngay
      showToast("✅ Bán hàng thành công!");
      loadTodayOrders();
    } catch(e) {
      showToast("❌ Lỗi không xác định: " + e.message);
    }
    setSubmitting(false);
  }

  async function handleSaveDraft() {
    if (!canSave) { showToast("⛔ Bạn không có quyền lưu tạm đơn", "err"); return; }
    if (!custName.trim()) { showToast("⚠️ Vui lòng nhập tên khách hàng!"); return; }
    if (cart.length === 0) return;
    setSubmitting(true);
    try {
      const code   = "BH-" + Date.now().toString().slice(-6);
      const sub    = cart.reduce((s,i) => s + i.unit_price * i.qty, 0);
      const disc   = Number(discount) || 0;
      const sFee   = deliveryType !== "pickup" ? (Number(shippingFee) || 0) : 0;
      const total  = Math.max(0, sub - disc) + sFee;
      const itemsPayload = cart.map(i => ({
        part_id: i.part_id||"", part_name: i.part_name, sku: i.sku||"",
        qty: i.qty, unit_price: i.unit_price, total_price: i.unit_price*i.qty,
      }));
      const draft = await SaleOrder.create({
        order_code:     code,
        customer_name:  custName.trim(),
        customer_phone: custPhone || "",
        items:          JSON.stringify(itemsPayload),
        subtotal:       sub,
        discount:       disc,
        shipping_fee:   sFee,
        total:          total,
        payment_method: payMethod || "",
        seller_id:      user.id   || "",
        seller_name:    user.full_name || user.name || "",
        cashier_id:     "",
        cashier_name:   "",
        note:           "",
        status:         "draft",
        delivery_type:    deliveryType,
        delivery_address: deliveryType !== "pickup" ? deliveryAddress.trim() : "",
      });
      setLastDraft({ ...draft, order_code: code, items: itemsPayload,
        subtotal: sub, discount: disc, shipping_fee: sFee, total,
        customer_name: custName.trim(), payment_method: payMethod||"" });
      setCart([]); setCustName(""); setCustPhone(""); setDiscount(0); setShippingFee(0); setDeliveryAddress(""); setDeliveryType("pickup");
      setPayMethod(""); setCashAmt(0); setTransferAmt(0);
      logAction(user, "create", "sale_order", draft.id, `Lưu đơn tạm: ${code} — ${custName.trim()} — ${total.toLocaleString("vi-VN")}đ`);
      showToast("💾 Đã lưu đơn tạm!");
      loadTodayOrders();
    } catch(e) { showToast("❌ Lỗi lưu tạm: " + e.message); }
    setSubmitting(false);
  }

  async function handleConfirmDraft(draft) {
    try {
      await SaleOrder.update(draft.id, { status: "pending_payment" });
      notifyRoles(["cashier","accountant"], {
        title: `💰 Đơn chờ thu tiền: ${draft.order_code}`,
        message: `${draft.customer_name || "Khách lẻ"} · ${(draft.total||0).toLocaleString("vi-VN")}đ · ${user.full_name || user.name || ""}`,
        order: draft, type: "assign", excludeId: user.id || "",
      });
      logAction(user, "update", "sale_order", draft.id, `Xác nhận đơn ${draft.order_code}`);
      setLastDraft(null);
      loadTodayOrders();
      showToast("✅ Đơn đã chuyển chờ thu ngân!");
    } catch(e) { showToast("❌ Lỗi: " + e.message); }
  }

  async function handleCancelDraft(draft) {
    if (!window.confirm(`Hủy đơn ${draft.order_code}?`)) return;
    try {
      await SaleOrder.update(draft.id, { status: "cancelled" });
      logAction(user, "delete", "sale_order", draft.id, `Hủy đơn ${draft.order_code}`);
      setLastDraft(null);
      loadTodayOrders();
      showToast("🗑️ Đã hủy đơn tạm");
    } catch(e) { showToast("❌ Lỗi: " + e.message); }
  }

  return (
    <div style={{ padding: isPC ? "20px 28px 40px" : "16px 14px 100px", maxWidth: isPC ? 1200 : "100%", margin: "0 auto" }}>
      
      {lastDraft && !lastOrder && (
        <div style={{ padding:"24px 16px" }}>
          <div style={{ textAlign:"center", marginBottom:24 }}>
            <div style={{ fontSize:56, marginBottom:8 }}>📋</div>
            <div style={{ fontWeight:900, fontSize:20, color:"#1e1b4b" }}>Đơn tạm đã lưu</div>
            <div style={{ color:"#6b7280", fontSize:14, marginTop:4 }}>
              Báo giá <b>{lastDraft.order_code}</b> — chờ khách xác nhận
            </div>
          </div>
          <div style={{ background:"#fffbeb", border:"2px solid #fde68a", borderRadius:18, padding:"18px 20px", marginBottom:20 }}>
            <div style={{ fontWeight:800, fontSize:14, color:"#92400e", marginBottom:12 }}>📋 Chi tiết báo giá</div>
            {(Array.isArray(lastDraft.items) ? lastDraft.items : []).map((it,i) => (
              <div key={i} style={{ display:"flex", justifyContent:"space-between", fontSize:13, marginBottom:6,
                paddingBottom:6, borderBottom:"1px solid #fef3c7" }}>
                <span style={{ flex:1 }}>{it.part_name} <span style={{ color:"#9ca3af" }}>×{it.qty}</span></span>
                <span style={{ fontWeight:700 }}>{((it.total_price||0)).toLocaleString("vi-VN")}đ</span>
              </div>
            ))}
            <div style={{ borderTop:"2px solid #fde68a", paddingTop:10, marginTop:4,
              display:"flex", justifyContent:"space-between", alignItems:"center" }}>
              <span style={{ fontWeight:700, color:"#92400e" }}>Tổng báo giá</span>
              <span style={{ fontWeight:900, fontSize:22, color:"#d97706" }}>
                {(lastDraft.total||0).toLocaleString("vi-VN")}đ
              </span>
            </div>
          </div>
          <div style={{ display:"flex", gap:12, marginBottom:12 }}>
            <button onClick={() => handleCancelDraft(lastDraft)}
              style={{ flex:1, padding:"15px 8px", borderRadius:14, border:"2px solid #fca5a5",
                background:"#fff", color:"#dc2626", fontSize:14, fontWeight:800, cursor:"pointer" }}>
              ❌ Khách từ chối
            </button>
            <button onClick={() => handleConfirmDraft(lastDraft)}
              style={{ flex:2, padding:"15px 8px", borderRadius:14, border:"none",
                background:"linear-gradient(135deg,#059669,#047857)",
                color:"#fff", fontSize:14, fontWeight:900, cursor:"pointer",
                boxShadow:"0 4px 16px rgba(5,150,105,0.4)" }}>
              ✅ Khách đồng ý
            </button>
          </div>
          <button onClick={() => setLastDraft(null)}
            style={{ width:"100%", padding:"12px", borderRadius:12, border:"1.5px solid #e5e7eb",
              background:"none", color:"#6b7280", fontSize:14, fontWeight:600, cursor:"pointer" }}>
            + Tạo đơn khác (đơn tạm vẫn giữ)
          </button>
        </div>
      )}

      {lastOrder && (
        <div className="print-receipt">
          <div style={{ textAlign:"center", marginBottom:8 }}>
            <b style={{ fontSize:16 }}>{shopName}</b><br/>
            {shopPhone && <span>SĐT: {shopPhone}</span>}
          </div>
          <div style={{ borderTop:"1px dashed #000", margin:"8px 0" }} />
          <div>Mã đơn: {lastOrder.order_code}</div>
          <div>Ngày: {fmtDateTime(new Date().toISOString())}</div>
          {lastOrder.customer_name  && <div>Khách: {lastOrder.customer_name}</div>}
          {lastOrder.customer_phone && <div>SĐT: {lastOrder.customer_phone}</div>}
          <div style={{ borderTop:"1px dashed #000", margin:"8px 0" }} />
          <table style={{ width:"100%", fontSize:11 }}>
            <thead><tr><th style={{ textAlign:"left" }}>Sản phẩm</th><th>SL</th><th style={{ textAlign:"right" }}>T.Tiền</th></tr></thead>
            <tbody>{(lastOrder.items||[]).map((it,i)=>(
              <tr key={i}><td>{it.part_name}</td><td style={{ textAlign:"center" }}>{it.qty}</td><td style={{ textAlign:"right" }}>{fmtMoney(it.total_price)}</td></tr>
            ))}</tbody>
          </table>
          <div style={{ borderTop:"1px dashed #000", margin:"8px 0" }} />
          {lastOrder.discount>0 && <div>Giảm giá: -{fmtMoney(lastOrder.discount)}</div>}
          {lastOrder.shipping_fee>0 && <div>Phí vận chuyển: +{fmtMoney(lastOrder.shipping_fee)}</div>}
          <div><b>Tổng thanh toán: {fmtMoney(lastOrder.total)}</b></div>
          <div>HTTT: {PM_LABELS[lastOrder.payment_method]||lastOrder.payment_method}</div>
          <div style={{ textAlign:"center", marginTop:8, borderTop:"1px dashed #000", paddingTop:8 }}>Cảm ơn quý khách!</div>
        </div>
      )}

      <div style={{ fontWeight:900, fontSize:18, color:"#1e1b4b", marginBottom:16 }}>
        🛒 Bán hàng lẻ
      </div>

      {/* ── LAYOUT WRAPPER 2 cột (PC) / 1 cột (Mobile) ── */}
      <div style={{
        display: isPC ? "grid" : "block",
        gridTemplateColumns: isPC ? "1fr minmax(360px, 440px)" : undefined,
        gap: isPC ? 24 : undefined,
        alignItems: "start",
      }}>

      {/* ═══ CỘT TRÁI — Search + Giỏ hàng + Đơn hôm nay ═══ */}
      <div>

      {/* ─── Banner chờ thu ngân ─── */}
      {lastOrder && (
        <div style={{ textAlign:"center", padding:"40px 20px" }}>
          {/* Icon chờ */}
          <div style={{ fontSize:64, marginBottom:16 }}>⏳</div>
          <div style={{ fontWeight:900, fontSize:20, color:"#1e1b4b", marginBottom:8 }}>
            Đơn đã tạo thành công!
          </div>
          <div style={{ color:"#6b7280", fontSize:14, marginBottom:24 }}>
            Đơn <b>{lastOrder.order_code}</b> đang chờ thu ngân xác nhận thanh toán
          </div>

          {/* Tóm tắt đơn */}
          <div style={{ background:"#f0fdf4", border:"1.5px solid #86efac", borderRadius:16,
            padding:"16px 20px", marginBottom:20, textAlign:"left" }}>
            <div style={{ display:"flex", justifyContent:"space-between", marginBottom:8 }}>
              <span style={{ color:"#6b7280", fontSize:13 }}>Khách hàng</span>
              <span style={{ fontWeight:700 }}>{lastOrder.customer_name || "Khách lẻ"}</span>
            </div>
            <div style={{ display:"flex", justifyContent:"space-between", marginBottom:8 }}>
              <span style={{ color:"#6b7280", fontSize:13 }}>Tổng tiền</span>
              <span style={{ fontWeight:900, fontSize:18, color:"#059669" }}>{fmtMoney(lastOrder.total)}</span>
            </div>
            <div style={{ display:"flex", justifyContent:"space-between" }}>
              <span style={{ color:"#6b7280", fontSize:13 }}>Hình thức</span>
              <span style={{ fontWeight:700 }}>
                {lastOrder.payment_method === "cash" ? "💵 Tiền mặt"
                  : lastOrder.payment_method === "transfer" ? "🏦 Chuyển khoản"
                  : lastOrder.payment_method === "credit" ? "💳 Ghi nợ"
                  : lastOrder.payment_method}
              </span>
            </div>
          </div>

          {/* Nút tạo đơn mới */}
          <button onClick={() => setLastOrder(null)}
            style={{ background:"#059669", color:"#fff", border:"none", borderRadius:14,
              padding:"14px 40px", fontSize:16, fontWeight:900, cursor:"pointer", width:"100%" }}>
            + Tạo đơn mới
          </button>
        </div>
      )}

      {/* ─── 1. Search sản phẩm ─── */}
      <div style={{ marginBottom:16, position:"relative" }}>
        <div style={{ position:"relative" }}>
          <span className="material-icons" style={{ fontFamily:"Material Icons", position:"absolute", left:12, top:"50%", transform:"translateY(-50%)", color:"#9ca3af", fontSize:20 }}>search</span>
          <input value={search} onChange={e=>setSearch(e.target.value)}
  placeholder="Tìm linh kiện theo tên hoặc SKU..."
  style={{...INP, paddingLeft:44, height:48, fontSize:15,
    border:"2px solid #d1fae5", background:"#f0fdf4",
    boxShadow:"0 1px 4px rgba(5,150,105,.08)"}} />
        </div>
        {/* Danh mục đang tải lần đầu */}
        {search.trim() && !catalogIdx && (
          <div style={{ marginTop:6, fontSize:12, color:"#6b7280", display:"flex", alignItems:"center", gap:6 }}>
            <span>⏳ Đang tải danh mục để tìm chính xác</span>
            <div style={{ flex:1, maxWidth:140, height:5, background:"#e5e7eb", borderRadius:4, overflow:"hidden" }}>
              <div style={{ width:`${Math.max(5, idxPct)}%`, height:"100%", background:"#059669" }} />
            </div>
            <span>{Math.round(idxPct)}%</span>
          </div>
        )}
        {/* Gợi ý không có kết quả */}
        {search.trim() && catalogIdx && searchRes.length === 0 && (
          <div style={{ position:"absolute", top:48, left:0, right:0, background:"#fff", border:"1.5px solid #e5e7eb",
            borderRadius:12, zIndex:50, boxShadow:"0 8px 24px rgba(0,0,0,.12)", padding:"14px 16px",
            fontSize:13, color:"#6b7280" }}>
            Không tìm thấy hàng nào khớp “<b>{search.trim()}</b>”. Thử gõ ngắn hơn (ví dụ “mk 14p”) hoặc gõ mã SKU.
          </div>
        )}
        {searchRes.length > 0 && (
          <div style={{ position:"absolute", top:48, left:0, right:0, background:"#fff", border:"1.5px solid #e5e7eb",
            borderRadius:12, zIndex:50, boxShadow:"0 8px 24px rgba(0,0,0,.12)", maxHeight:320, overflowY:"auto" }}>
            {searchRes.map(p => (
              <div key={p.id} onClick={()=>addToCart(p)}
                style={{ padding:"12px 16px", cursor:(p._combo ? Number(p.stock_qty||0) : sellableQty(p))>0?"pointer":"not-allowed",
                  borderBottom:"1px solid #f3f4f6", opacity:(p._combo ? Number(p.stock_qty||0) : sellableQty(p))>0?1:0.5,
                  display:"flex", justifyContent:"space-between", alignItems:"center" }}>
                <div style={{ display:"flex", alignItems:"center", gap:10, minWidth:0 }}>
                  <ProductThumb partId={p.id} sku={p.sku} size={44} zoom={false} />
                  <div style={{ minWidth:0 }}>
                  <div style={{ fontWeight:700, fontSize:14 }}>{p.name}</div>
                  <div style={{ fontSize:12, color:"#6b7280" }}>{p.sku} · {fmtMoney(p.price)}</div>
                </div>
                </div>
                <div style={{ display:"flex", alignItems:"center", gap:6, flexShrink:0 }}>
                  {p._combo ? (
                    <span style={{ fontSize:12, background:"#ede9fe", color:"#7c3aed", borderRadius:99, padding:"2px 10px", fontWeight:800 }}>
                      COMBO: {Number(p.stock_qty||0)}
                    </span>
                  ) : sellableQty(p) > 0
                    ? <span style={{ fontSize:12, background:"#dcfce7", color:"#059669", borderRadius:99, padding:"2px 10px", fontWeight:700 }}>Kho BH: {sellableQty(p)}</span>
                    : <span style={{ fontSize:12, background:"#fee2e2", color:"#dc2626", borderRadius:99, padding:"2px 10px", fontWeight:700 }}>Kho BH: 0</span>}
                  {!p._combo && sellableQty(p) <= 0 && (() => {
                    const o = otherStockLines(p).filter(x => Number(x.qty) > 0)[0];
                    return o ? (
                      canTransfer ? (
                        <button type="button" onClick={(e)=>{ e.stopPropagation(); openQuickMove(p); }}
                          title="Chuyển hàng từ kho này sang Kho BH để bán được"
                          style={{ fontSize:11, background:"#fffbeb", color:"#b45309", border:"1px solid #fde68a",
                            borderRadius:99, padding:"3px 9px", fontWeight:800, whiteSpace:"nowrap", cursor:"pointer" }}>
                          {o.name}: {o.qty} ⇄ chuyển
                        </button>
                      ) : (
                        <span title="Hàng đang nằm ở kho khác — chuyển sang Kho BH mới bán được"
                          style={{ fontSize:11, background:"#fffbeb", color:"#b45309", border:"1px solid #fde68a",
                            borderRadius:99, padding:"2px 8px", fontWeight:800, whiteSpace:"nowrap" }}>
                          {o.name}: {o.qty}
                        </span>
                      )
                    ) : null;
                  })()}
                  <button type="button"
                    onClick={e=>toggleInfo(e, p.id)}
                    title="Xem tồn kho các kho khác (tham khảo)"
                    style={{ width:24, height:24, borderRadius:"50%", border:"1.5px solid #93c5fd",
                      background: infoPop?.id===p.id ? "#2563eb" : "#eff6ff",
                      color: infoPop?.id===p.id ? "#fff" : "#2563eb",
                      fontWeight:900, fontSize:12, cursor:"pointer", lineHeight:1 }}>i</button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* ─── Placeholder giỏ trống ─── */}
      {cart.length === 0 && !lastOrder && (
        <div style={{
          background:"linear-gradient(135deg,#f0fdf4,#ecfdf5)",
          borderRadius:16, border:"2px dashed #86efac",
          padding:"40px 20px", textAlign:"center",
          marginBottom:16,
        }}>
          <div style={{ fontSize:48, marginBottom:10, opacity:.6 }}>🛒</div>
          <div style={{ fontSize:15, fontWeight:800, color:"#059669", marginBottom:6 }}>
            Giỏ hàng trống
          </div>
          <div style={{ fontSize:13, color:"#6b7280" }}>
            Tìm kiếm linh kiện / phụ kiện ở ô bên trên
          </div>
        </div>
      )}

      {/* ─── Modal chuyển nhanh sang Kho BH ─── */}
      {quickMove && (
        <div onClick={()=>!movingBusy && setQuickMove(null)}
          style={{ position:"fixed", inset:0, background:"rgba(15,23,42,.55)", zIndex:1200,
            display:"flex", alignItems:"center", justifyContent:"center", padding:16 }}>
          <div onClick={e=>e.stopPropagation()}
            style={{ background:"#fff", borderRadius:16, padding:20, width:"100%", maxWidth:420 }}>
            <div style={{ fontWeight:900, fontSize:16, color:"#1e1b4b", marginBottom:4 }}>⇄ Chuyển sang Kho BH</div>
            <div style={{ fontSize:13, color:"#6b7280", marginBottom:14 }}>{quickMove.part.name}</div>
            <div style={{ fontSize:13, color:"#374151", marginBottom:10 }}>
              Đang có <b>{quickMove.max}</b> {quickMove.part.unit || "cái"} ở <b>{quickMove.fromWh.name}</b>. Chuyển bao nhiêu sang <b>Kho BH</b>?
            </div>
            <input type="number" inputMode="numeric" min="1" max={quickMove.max}
              value={quickMove.qty}
              onChange={e=>setQuickMove(q => ({ ...q, qty: e.target.value }))}
              style={{ width:"100%", height:44, borderRadius:10, border:"1.5px solid #e5e7eb", padding:"0 12px",
                fontSize:15, fontWeight:800, textAlign:"center", boxSizing:"border-box", marginBottom:14 }} />
            <div style={{ display:"flex", gap:10 }}>
              <button onClick={()=>setQuickMove(null)} disabled={movingBusy}
                style={{ flex:1, height:46, borderRadius:12, border:"1.5px solid #e5e7eb", background:"#f9fafb",
                  fontWeight:700, fontSize:14, cursor:"pointer" }}>Huỷ</button>
              <button onClick={doQuickMove} disabled={movingBusy}
                style={{ flex:2, height:46, borderRadius:12, border:"none", background: movingBusy ? "#9ca3af" : "#059669",
                  color:"#fff", fontWeight:800, fontSize:14, cursor: movingBusy ? "wait" : "pointer" }}>
                {movingBusy ? "Đang chuyển..." : "Chuyển ngay"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ─── 5. Giỏ hàng — chỉ hiện khi có sản phẩm ─── */}
      {cart.length > 0 && (
        <div style={{ background:"#fff", borderRadius:16, border:"1.5px solid #e5e7eb", marginBottom:16, overflow:"hidden" }}>
          <div style={{ padding:"12px 16px", borderBottom:"1px solid #f3f4f6", fontWeight:800, fontSize:14 }}>
            🛒 Giỏ hàng ({cart.length} SP)
          </div>
          {cart.map((item,idx) => isPC ? (
            /* ── PC: một hàng ngang ── */
            <div key={idx} style={{ padding:"12px 16px", borderBottom:"1px solid #f3f4f6",
              display:"flex", alignItems:"center", gap:10 }}>
              <ProductThumb partId={item.part_id} sku={item.sku} size={48} />
              <div style={{ flex:1, minWidth:0 }}>
                <div style={{ fontWeight:700, fontSize:13, marginBottom:4 }}>
                  {item.part_name}
                  {item.is_combo && (
                    <span style={{ marginLeft:6, fontSize:10, fontWeight:800, color:"#7c3aed",
                      background:"#ede9fe", borderRadius:99, padding:"1px 7px", verticalAlign:"middle" }}>
                      COMBO
                    </span>
                  )}
                </div>
                {item.is_combo && (
                  <div style={{ background:"#faf5ff", border:"1px dashed #ddd6fe", borderRadius:8,
                    padding:"5px 8px", marginBottom:6 }}>
                    <div style={{ fontSize:10, fontWeight:800, color:"#7c3aed", marginBottom:2, letterSpacing:.2 }}>
                      GỒM {(comboItems[item.part_id] || []).length} MÓN
                    </div>
                    {(comboItems[item.part_id] || []).map((ci, k) => (
                      <div key={k} style={{ fontSize:11, color:"#4b5563", lineHeight:1.5, display:"flex", justifyContent:"space-between", gap:6 }}>
                        <span style={{ overflow:"hidden", textOverflow:"ellipsis", whiteSpace:"nowrap" }}>• {ci.part_name}</span>
                        <b style={{ flexShrink:0, color:"#7c3aed" }}>x{(Number(ci.qty) || 1) * item.qty}</b>
                      </div>
                    ))}
                  </div>
                )}
                <div style={{ display:"flex", alignItems:"center", gap:8, flexWrap:"wrap" }}>
                  {(item.units || []).length > 1 && (
                    <select value={item.unit_name || ""} onChange={e=>changeUnit(idx, e.target.value)}
                      style={{ height:34, borderRadius:9, border:"1.5px solid #c7d2fe", background:"#eef2ff",
                        padding:"0 6px", fontSize:12.5, fontWeight:700, color:"#4338ca", maxWidth:150 }}>
                      {(item.units || []).map(u => (
                        <option key={u.name} value={u.name}>
                          {u.name}{u.is_base ? " (cơ bản)" : ` = ${u.conversion}`}
                        </option>
                      ))}
                    </select>
                  )}
                  <input type="number" value={item.unit_price} min={0}
                    onChange={e=>updatePrice(idx,e.target.value)}
                    style={{ width:100, height:32, borderRadius:8, border:"1.5px solid #e5e7eb", padding:"0 8px", fontSize:13 }} />
                  <span style={{ fontSize:12, color:"#6b7280" }}>{item.is_combo ? "đ/combo" : `đ/${item.unit_name || "cái"}`}</span>
                  {!Number(item.unit_price) && (
                    <span style={{ fontSize:11, fontWeight:800, color:"#dc2626", background:"#fef2f2",
                      border:"1px solid #fecaca", borderRadius:99, padding:"2px 8px" }}>⚠ chưa có giá</span>
                  )}
                </div>
              </div>
                  <button type="button" onClick={e=>toggleInfo(e, item.part_id)}
                    title="Xem tồn kho các kho khác (tham khảo)"
                    style={{ width:26, height:26, borderRadius:"50%", border:"1.5px solid #93c5fd",
                      background: infoPop?.id===item.part_id ? "#2563eb" : "#eff6ff",
                      color: infoPop?.id===item.part_id ? "#fff" : "#2563eb",
                      fontWeight:900, fontSize:12, cursor:"pointer", lineHeight:1, flexShrink:0 }}>i</button>
              <div style={{ display:"flex", alignItems:"center", gap:6 }}>
                  <button onClick={()=>updateQty(idx,-1)} aria-label="Giảm"
                    style={{ width:34, height:34, borderRadius:9, border:"1.5px solid #e5e7eb", background:"#f9fafb", cursor:"pointer", fontSize:17, fontWeight:800, color:"#374151", lineHeight:1 }}>−</button>
                  <input
                    className="qty-input"
                    type="number" inputMode="numeric" min="1"
                    max={item.stock_max || undefined}
                    value={item.qty}
                    placeholder="SL"
                    onChange={e => {
                      const v = e.target.value;
                      setCart(prev => prev.map((x,j) => j===idx
                        ? { ...x, qty: v === "" ? "" : Math.max(0, Math.floor(Number(v) || 0)) }
                        : x));
                    }}
                    onFocus={e => e.target.select()}
                    onBlur={() => setCart(prev => prev.map((x,j) => j===idx
                      ? { ...x, qty: Math.min(Math.max(1, Math.floor(Number(x.qty) || 1)), Number(x.stock_max) || 999999) }
                      : x))}
                    onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); } }}
                    style={{ width:64, height:34, textAlign:"center", fontWeight:800, fontSize:15,
                      border:"1.5px solid #d1d5db", borderRadius:9, padding:0, color:"#111827", background:"#fff" }}
                  />
                  <button onClick={()=>updateQty(idx,+1)} aria-label="Tăng"
                    style={{ width:34, height:34, borderRadius:9, border:"1.5px solid #e5e7eb", background:"#f9fafb", cursor:"pointer", fontSize:17, fontWeight:800, color:"#374151", lineHeight:1 }}>+</button>
              </div>
              <div style={{ fontWeight:800, fontSize:14, color:"#059669", minWidth:72, textAlign:"right" }}>{fmtMoney(item.qty*item.unit_price)}</div>
              <button onClick={()=>removeItem(idx)} style={{ background:"none", border:"none", cursor:"pointer", color:"#dc2626", fontSize:22, padding:2 }}>×</button>
            </div>
          ) : (
            /* ── Điện thoại: thẻ 3 tầng, dễ bấm ── */
            <div key={idx} style={{ padding:"12px 14px", borderBottom:"1px solid #f3f4f6" }}>
              <div style={{ display:"flex", gap:10, alignItems:"flex-start" }}>
                <ProductThumb partId={item.part_id} sku={item.sku} size={46} />
                <div style={{ flex:1, minWidth:0 }}>
                  <div style={{ display:"flex", alignItems:"flex-start", gap:8 }}>
                    <div style={{ flex:1, minWidth:0, fontWeight:700, fontSize:13.5, lineHeight:1.35 }}>
                      {item.part_name}
                      {item.is_combo && (
                        <span style={{ marginLeft:6, fontSize:10, fontWeight:800, color:"#7c3aed",
                          background:"#ede9fe", borderRadius:99, padding:"1px 7px", verticalAlign:"middle" }}>
                          COMBO
                        </span>
                      )}
                    </div>
                    <button onClick={()=>removeItem(idx)} aria-label="Xoá"
                      style={{ background:"#fef2f2", border:"1px solid #fecaca", color:"#dc2626", width:28, height:28,
                        borderRadius:8, fontSize:16, fontWeight:900, cursor:"pointer", lineHeight:1, flexShrink:0 }}>×</button>
                  </div>
                {item.is_combo && (
                  <div style={{ background:"#faf5ff", border:"1px dashed #ddd6fe", borderRadius:8,
                    padding:"5px 8px", marginBottom:6 }}>
                    <div style={{ fontSize:10, fontWeight:800, color:"#7c3aed", marginBottom:2, letterSpacing:.2 }}>
                      GỒM {(comboItems[item.part_id] || []).length} MÓN
                    </div>
                    {(comboItems[item.part_id] || []).map((ci, k) => (
                      <div key={k} style={{ fontSize:11, color:"#4b5563", lineHeight:1.5, display:"flex", justifyContent:"space-between", gap:6 }}>
                        <span style={{ overflow:"hidden", textOverflow:"ellipsis", whiteSpace:"nowrap" }}>• {ci.part_name}</span>
                        <b style={{ flexShrink:0, color:"#7c3aed" }}>x{(Number(ci.qty) || 1) * item.qty}</b>
                      </div>
                    ))}
                  </div>
                )}
                  <div style={{ display:"flex", alignItems:"center", gap:8, marginTop:8, flexWrap:"wrap" }}>
                  {(item.units || []).length > 1 && (
                    <select value={item.unit_name || ""} onChange={e=>changeUnit(idx, e.target.value)}
                      style={{ height:34, borderRadius:9, border:"1.5px solid #c7d2fe", background:"#eef2ff",
                        padding:"0 6px", fontSize:12.5, fontWeight:700, color:"#4338ca", maxWidth:150 }}>
                      {(item.units || []).map(u => (
                        <option key={u.name} value={u.name}>
                          {u.name}{u.is_base ? " (cơ bản)" : ` = ${u.conversion}`}
                        </option>
                      ))}
                    </select>
                  )}
                    <input type="number" value={item.unit_price} min={0} inputMode="numeric"
                      onChange={e=>updatePrice(idx,e.target.value)}
                      style={{ width:104, height:34, borderRadius:9, border:"1.5px solid #e5e7eb", padding:"0 8px", fontSize:13.5, textAlign:"right" }} />
                    <span style={{ fontSize:12.5, color:"#6b7280" }}>{item.is_combo ? "đ/combo" : `đ/${item.unit_name || "cái"}`}</span>
                    {!Number(item.unit_price) && (
                      <span style={{ fontSize:11, fontWeight:800, color:"#dc2626", background:"#fef2f2",
                        border:"1px solid #fecaca", borderRadius:99, padding:"2px 8px" }}>⚠ chưa có giá</span>
                    )}
                  <button type="button" onClick={e=>toggleInfo(e, item.part_id)}
                    title="Xem tồn kho các kho khác (tham khảo)"
                    style={{ width:26, height:26, borderRadius:"50%", border:"1.5px solid #93c5fd",
                      background: infoPop?.id===item.part_id ? "#2563eb" : "#eff6ff",
                      color: infoPop?.id===item.part_id ? "#fff" : "#2563eb",
                      fontWeight:900, fontSize:12, cursor:"pointer", lineHeight:1, flexShrink:0 }}>i</button>
                  </div>
                  <div style={{ display:"flex", alignItems:"center", justifyContent:"space-between", gap:8, marginTop:10 }}>
                    <div style={{ display:"flex", alignItems:"center", gap:6 }}>
                  <button onClick={()=>updateQty(idx,-1)} aria-label="Giảm"
                    style={{ width:34, height:34, borderRadius:9, border:"1.5px solid #e5e7eb", background:"#f9fafb", cursor:"pointer", fontSize:17, fontWeight:800, color:"#374151", lineHeight:1 }}>−</button>
                  <input
                    className="qty-input"
                    type="number" inputMode="numeric" min="1"
                    max={item.stock_max || undefined}
                    value={item.qty}
                    placeholder="SL"
                    onChange={e => {
                      const v = e.target.value;
                      setCart(prev => prev.map((x,j) => j===idx
                        ? { ...x, qty: v === "" ? "" : Math.max(0, Math.floor(Number(v) || 0)) }
                        : x));
                    }}
                    onFocus={e => e.target.select()}
                    onBlur={() => setCart(prev => prev.map((x,j) => j===idx
                      ? { ...x, qty: Math.min(Math.max(1, Math.floor(Number(x.qty) || 1)), Number(x.stock_max) || 999999) }
                      : x))}
                    onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); } }}
                    style={{ width:64, height:34, textAlign:"center", fontWeight:800, fontSize:15,
                      border:"1.5px solid #d1d5db", borderRadius:9, padding:0, color:"#111827", background:"#fff" }}
                  />
                  <button onClick={()=>updateQty(idx,+1)} aria-label="Tăng"
                    style={{ width:34, height:34, borderRadius:9, border:"1.5px solid #e5e7eb", background:"#f9fafb", cursor:"pointer", fontSize:17, fontWeight:800, color:"#374151", lineHeight:1 }}>+</button>
                    </div>
                    <div style={{ fontWeight:800, fontSize:15, color:"#059669" }}>{fmtMoney(item.qty*item.unit_price)}</div>
                  </div>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}





      </div>{/* end cột trái */}

      {/* ═══ CỘT PHẢI — Khách hàng + Giảm giá + HTTT + Summary + Nút XN ═══ */}
      <div style={{
        background: isPC ? "#fff" : "transparent",
        border: isPC ? "1.5px solid #e5e7eb" : "none",
        borderRadius: isPC ? 20 : 0,
        padding: isPC ? "20px 20px" : 0,
        position: isPC ? "sticky" : undefined,
        top: isPC ? 20 : undefined,
      }}>

      {/* ─── 2. Khách hàng — luôn hiển thị ─── */}
      <div style={{ marginBottom:16 }}>
        <label style={{ fontSize:12, fontWeight:700, color:"#374151", display:"block", marginBottom:5 }}>Khách hàng *</label>
        {custName ? (
          <div style={{ display:"flex", alignItems:"center", gap:8, padding:"10px 14px",
            background:"#f0fdf4", border:"1.5px solid #86efac", borderRadius:12 }}>
            <span style={{ fontSize:14, fontWeight:700, color:"#059669", flex:1 }}>
              ✅ {custName}{custPhone ? " — " + custPhone : ""}
            </span>
            <button onClick={()=>{ setCustName(""); setCustPhone(""); setCustSearch(""); setCustSuggestions([]); }}
              style={{ background:"none", border:"none", color:"#dc2626", fontWeight:800, fontSize:18, cursor:"pointer", lineHeight:1 }}>×</button>
          </div>
        ) : (
          <div style={{ display:"flex", gap:8, alignItems:"flex-start" }}>
            <div style={{ position:"relative", flex:1 }}>
              <input value={custSearch} onChange={e=>setCustSearch(e.target.value)}
                placeholder="Nhập tên khách (bắt buộc)..." style={INP} />
              {custSuggestions.length > 0 && (
                <div style={{ position:"absolute", top:48, left:0, right:0, background:"#fff",
                  border:"1.5px solid #e5e7eb", borderRadius:12, zIndex:50,
                  boxShadow:"0 8px 24px rgba(0,0,0,.12)", maxHeight:220, overflowY:"auto" }}>
                  {custSuggestions.map(c => (
                    <div key={c.id} onClick={()=>{ setCustName(c.full_name||c.name||""); setCustPhone(c.phone||""); setCustSearch(""); setCustSuggestions([]); }}
                      style={{ padding:"10px 14px", cursor:"pointer", borderBottom:"1px solid #f3f4f6",
                        display:"flex", justifyContent:"space-between", alignItems:"center" }}>
                      <div>
                        <div style={{ fontWeight:700, fontSize:13 }}>{c.full_name||c.name}</div>
                        <div style={{ fontSize:12, color:"#6b7280" }}>{c.phone}</div>
                      </div>
                      {c.total_orders > 0 && (
                        <span style={{ fontSize:11, color:"#4f46e5", background:"#eef2ff", borderRadius:99, padding:"2px 8px", fontWeight:700 }}>
                          {c.total_orders} đơn
                        </span>
                      )}
                    </div>
                  ))}
                  <div onClick={()=>{ setCustName(custSearch); setCustPhone(""); setCustSearch(""); setCustSuggestions([]); }}
                    style={{ padding:"10px 14px", cursor:"pointer", color:"#4f46e5", fontWeight:700, fontSize:13,
                      borderTop:"1.5px solid #e5e7eb", background:"#f5f3ff" }}>
                    + Dùng "{custSearch}" (khách mới)
                  </div>
                </div>
              )}
            </div>
            <button onClick={openAddCust} title="Thêm khách hàng mới"
              style={{ width:44, height:44, flexShrink:0, borderRadius:12, border:"1.5px solid #4f46e5",
                background:"#eef2ff", color:"#4f46e5", fontSize:22, fontWeight:800, cursor:"pointer",
                display:"flex", alignItems:"center", justifyContent:"center" }}>
              +
            </button>
          </div>
        )}
      </div>

      {/* ─── 2b. Hình thức nhận hàng — Giao hàng / Nhận tại tiệm ─── */}
      <div style={{ marginBottom:16 }}>
        <label style={{ fontSize:12, fontWeight:700, color:"#374151", display:"block", marginBottom:5 }}>Hình thức nhận hàng *</label>
        <div style={{ display:"flex", gap:8, marginBottom: deliveryType !== "pickup" ? 10 : 0 }}>
          {[
            { key:"pickup",  label:"Nhận tại tiệm", icon:"storefront",     color:"#059669", bg:"#f0fdf4" },
            { key:"carrier", label:"Giao ĐVVC",     icon:"local_shipping", color:"#0369a1", bg:"#eff6ff" },
            { key:"staff",   label:"NV giao",       icon:"two_wheeler",    color:"#b45309", bg:"#fffbeb" },
          ].map(o => (
            <button key={o.key} onClick={() => setDeliveryType(o.key)}
              style={{
                flex:1, padding:"11px 6px", borderRadius:12, cursor:"pointer",
                border: deliveryType === o.key ? `2px solid ${o.color}` : "1.5px solid #e5e7eb",
                background: deliveryType === o.key ? o.bg : "#fff",
                color: deliveryType === o.key ? o.color : "#6b7280",
                fontWeight:800, fontSize:12.5, display:"flex", flexDirection:"column", alignItems:"center", justifyContent:"center", gap:3,
              }}>
              <span className="material-icons" style={{fontFamily:"Material Icons",fontSize:20}}>{o.icon}</span>
              {o.label}
            </button>
          ))}
        </div>
        {deliveryType !== "pickup" && (
          <textarea value={deliveryAddress} onChange={e => setDeliveryAddress(e.target.value)}
            placeholder="Địa chỉ nhận hàng (bắt buộc)..."
            style={{ width:"100%", minHeight:64, borderRadius:12, border:"1.5px solid #bfdbfe",
              padding:"10px 14px", fontSize:14, outline:"none", boxSizing:"border-box", resize:"vertical",
              fontFamily:"inherit" }} />
        )}
        {deliveryType !== "pickup" && (
          <div style={{ display:"flex", alignItems:"center", gap:10, marginTop:10, background:"#fff", border:"1.5px solid #fde68a", borderRadius:12, padding:"8px 12px" }}>
            <span className="material-icons" style={{ fontFamily:"Material Icons", fontSize:20, color:"#d97706" }}>local_shipping</span>
            <label style={{ fontSize:13, fontWeight:700, color:"#374151", flexShrink:0 }}>Phí vận chuyển</label>
            <input type="number" inputMode="numeric" min={0} value={shippingFee || ""} placeholder="0"
              onChange={e => setShippingFee(Math.max(0, Number(e.target.value) || 0))}
              style={{ flex:1, minWidth:0, height:40, border:"none", outline:"none", textAlign:"right", fontSize:16, fontWeight:800, color:"#b45309", background:"transparent" }} />
            <span style={{ fontSize:13, fontWeight:700, color:"#6b7280" }}>đ</span>
          </div>
        )}
      </div>

      {/* ─── 3. Giảm giá — luôn hiển thị ─── */}
      <div style={{ background:"#fff", borderRadius:16, border:"1.5px solid #e5e7eb", padding:"12px 16px", marginBottom:16 }}>
        <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:4 }}>
          <span style={{ fontWeight:700, fontSize:14, color:"#374151" }}>Giảm giá</span>
          <div style={{ display:"flex", alignItems:"center", gap:6 }}>
            <input
              type="number"
              value={discount || ""}
              min={0}
              max={subtotal || 0}
              placeholder="0"
              onChange={e => setDiscount(Math.min(subtotal || 0, Number(e.target.value) || 0))}
              style={{ width:140, height:40, borderRadius:10, border:"1.5px solid #e5e7eb",
                padding:"0 12px", fontSize:14, textAlign:"right", outline:"none" }}
            />
            <span style={{ fontSize:13, color:"#6b7280", fontWeight:600 }}>đ</span>
          </div>
        </div>
        {discount > 0 && (
          <div style={{ fontSize:12, color:"#059669", fontWeight:600, textAlign:"right" }}>
            Tiết kiệm: -{fmtMoney(discount)}
          </div>
        )}
      </div>

      {/* ─── 4. Hình thức thanh toán — luôn hiển thị ─── */}
      <div style={{ marginBottom:16 }}>
        <label style={{ fontSize:12, fontWeight:700, color:"#374151", display:"block", marginBottom:8 }}>Hình thức thanh toán</label>
        <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:8 }}>
          {["cash","transfer","combo","credit"].map(pm => (
            <button key={pm} onClick={()=>setPayMethod(pm)}
              style={{
                height:44, borderRadius:12,
                border:"2px solid " + (payMethod===pm ? PM_COLORS[pm] : "#e5e7eb"),
                background: payMethod===pm ? PM_COLORS[pm] : "#fff",
                color: payMethod===pm ? "#fff" : "#374151",
                fontWeight:800, fontSize:13, cursor:"pointer",
                boxShadow: payMethod===pm ? "0 2px 8px rgba(0,0,0,.15)" : "0 1px 3px rgba(0,0,0,.06)",
                transform: payMethod===pm ? "scale(1.02)" : "scale(1)",
                transition:"all .15s",
              }}>
              {PM_LABELS[pm]}
            </button>
          ))}
        </div>
        {payMethod==="combo" && (
          <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:12, marginTop:12 }}>
            <div>
              <label style={{ fontSize:12, fontWeight:700, color:"#374151", display:"block", marginBottom:5 }}>Tiền mặt</label>
              <input type="number" value={cashAmt} onChange={e=>setCashAmt(Number(e.target.value)||0)} style={INP} />
            </div>
            <div>
              <label style={{ fontSize:12, fontWeight:700, color:"#374151", display:"block", marginBottom:5 }}>Chuyển khoản</label>
              <input type="number" value={transferAmt} onChange={e=>setTransferAmt(Number(e.target.value)||0)} style={INP} />
            </div>
          </div>
        )}
      </div>

      {/* ─── 6. Summary — luôn hiển thị ─── */}
      <div style={{ background:"#f0fdf4", borderRadius:16, border:"1.5px solid #86efac", padding:"14px 16px", marginBottom:16 }}>
        <div style={{ display:"flex", justifyContent:"space-between", marginBottom:4 }}>
          <span style={{ color:"#6b7280", fontSize:13 }}>Tạm tính</span>
          <span style={{ fontWeight:700 }}>{fmtMoney(subtotal)}</span>
        </div>
        {discount > 0 && (
          <div style={{ display:"flex", justifyContent:"space-between", marginBottom:4 }}>
            <span style={{ color:"#6b7280", fontSize:13 }}>Giảm giá</span>
            <span style={{ fontWeight:700, color:"#dc2626" }}>-{fmtMoney(discount)}</span>
          </div>
        )}
        {shipFee > 0 && (
          <div style={{ display:"flex", justifyContent:"space-between", marginBottom:4 }}>
            <span style={{ color:"#6b7280", fontSize:13 }}>Phí vận chuyển</span>
            <span style={{ fontWeight:700, color:"#b45309" }}>+{fmtMoney(shipFee)}</span>
          </div>
        )}
        <div style={{ display:"flex", justifyContent:"space-between", paddingTop:8, borderTop:"1.5px solid #86efac" }}>
          <span style={{ fontWeight:900, fontSize:16 }}>Tổng thanh toán</span>
          <span style={{ fontWeight:900, fontSize:28, color:"#059669", letterSpacing:"-0.5px" }}>{fmtMoney(total)}</span>
        </div>
      </div>

      {/* ─── 7. Nút Lưu tạm + Xác nhận ─── */}
      <div style={{ display:"flex", gap:10, marginBottom:28 }}>
        <button
          onClick={handleSaveDraft}
          disabled={submitting || cart.length === 0 || !canSave}
          title={!canSave ? "Bạn không có quyền Lưu tạm" : ""}
          style={{
            flex:1, height:56, borderRadius:14,
            border:"2px solid #e5e7eb",
            background: cart.length===0 ? "#f9fafb" : "#fff",
            color: cart.length===0 ? "#d1d5db" : "#374151",
            fontSize:14, fontWeight:800,
            cursor: cart.length===0 ? "not-allowed" : "pointer",
          }}>
          💾 Lưu tạm
        </button>
        <button
          onClick={handleSubmit}
          disabled={submitting || cart.length === 0 || !payMethod || !canCreate}
          title={!canCreate ? "Bạn không có quyền tạo đơn" : ""}
          style={{
            flex:2, height:56, borderRadius:14, border:"none",
            background: (submitting || cart.length === 0 || !payMethod || !canCreate) ? "#d1d5db" : "linear-gradient(135deg,#059669,#047857)",
            color: (submitting || cart.length === 0 || !payMethod || !canCreate) ? "#9ca3af" : "#fff",
            fontWeight:900, fontSize:17, letterSpacing:"0.3px",
            cursor: (submitting || cart.length === 0 || !payMethod || !canCreate) ? "not-allowed" : "pointer",
            boxShadow: (cart.length > 0 && payMethod) ? "0 4px 16px rgba(5,150,105,.35)" : "none",
            transition:"all .15s",
          }}>
          {!canCreate ? "🔒 Không có quyền tạo đơn" : submitting ? "⏳ Đang lưu..." : cart.length === 0 ? "Chưa có sản phẩm" : !payMethod ? "Chọn hình thức TT" : "✅ Xác nhận bán"}
        </button>
      </div>

      </div>{/* end cột phải */}
      </div>{/* end layout wrapper */}

      {/* ─── 9. Detail modal ─── */}
      {detailOrder && (
        <div onClick={()=>setDetailOrder(null)}
          style={{ position:"fixed", inset:0, background:"rgba(0,0,0,.5)", zIndex:200, display:"flex", alignItems:isPC?"center":"flex-end", justifyContent:"center", padding:isPC?20:0 }}>
          <div onClick={e=>e.stopPropagation()}
            style={{ background:"#fff", borderRadius:isPC?16:"20px 20px 0 0", padding:"20px 16px 40px",
              width:"100%", maxWidth:isPC?480:"100%", maxHeight:isPC?"85vh":"80vh", overflowY:"auto", boxShadow:isPC?"0 24px 70px rgba(0,0,0,.3)":"none" }}>
            <div style={{ fontWeight:900, fontSize:16, marginBottom:4 }}>{detailOrder.order_code}</div>
            <div style={{ fontSize:12, color:"#6b7280", marginBottom:16 }}>{fmtDateTime(detailOrder.created_date||detailOrder.created)}</div>
            {(detailOrder.items||[]).map((it,i) => (
              <div key={i} style={{ display:"flex", justifyContent:"space-between", padding:"8px 0", borderBottom:"1px solid #f3f4f6" }}>
                <span style={{ fontSize:13 }}>{it.part_name} × {it.qty}</span>
                <span style={{ fontWeight:700, fontSize:13 }}>{fmtMoney(it.total_price)}</span>
              </div>
            ))}
            <div style={{ marginTop:12, display:"flex", justifyContent:"space-between", fontWeight:900, fontSize:15 }}>
              <span>Tổng</span><span style={{ color:"#059669" }}>{fmtMoney(detailOrder.total)}</span>
            </div>
            <div style={{ marginTop:6, fontSize:12, color:"#6b7280" }}>HTTT: {PM_LABELS[detailOrder.payment_method]||detailOrder.payment_method}</div>
            <button onClick={()=>setDetailOrder(null)}
              style={{ marginTop:16, width:"100%", height:44, background:"#f3f4f6", border:"none", borderRadius:12, fontWeight:700, cursor:"pointer" }}>
              Đóng
            </button>
          </div>
        </div>
      )}

      {/* ─── Modal thêm khách hàng mới ─── */}
      {showAddCust && (
        <div onClick={()=>setShowAddCust(false)}
          style={{ position:"fixed", inset:0, background:"rgba(0,0,0,.5)", zIndex:300, display:"flex", alignItems:"center", justifyContent:"center", padding:20 }}>
          <div onClick={e=>e.stopPropagation()}
            style={{ background:"#fff", borderRadius:18, padding:24, maxWidth:380, width:"100%", boxShadow:"0 12px 40px rgba(0,0,0,.25)" }}>
            <div style={{ fontSize:17, fontWeight:900, color:"#1e1b4b", marginBottom:16 }}>➕ Thêm khách hàng mới</div>
            <label style={{ fontSize:12, fontWeight:700, color:"#374151", display:"block", marginBottom:5 }}>Tên khách hàng *</label>
            <input autoFocus value={newCustName} onChange={e=>setNewCustName(e.target.value)}
              placeholder="Nhập tên khách hàng..." style={{ ...INP, marginBottom:14 }} />
            <label style={{ fontSize:12, fontWeight:700, color:"#374151", display:"block", marginBottom:5 }}>Số điện thoại</label>
            <input value={newCustPhone} onChange={e=>setNewCustPhone(e.target.value)}
              placeholder="Nhập SĐT (không bắt buộc)..." style={{ ...INP, marginBottom:20 }} />
            <div style={{ display:"flex", gap:10 }}>
              <button onClick={()=>setShowAddCust(false)}
                style={{ flex:1, height:46, borderRadius:12, border:"1.5px solid #e5e7eb", background:"#f9fafb", fontWeight:700, fontSize:14, cursor:"pointer" }}>
                Hủy
              </button>
              <button onClick={saveNewCustomer} disabled={savingNewCust}
                style={{ flex:2, height:46, borderRadius:12, border:"none", background:"#4f46e5", color:"#fff", fontWeight:800, fontSize:14, cursor:"pointer" }}>
                {savingNewCust ? "Đang lưu..." : "Thêm khách hàng"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Bong bóng tồn kho tham khảo — nằm ngay cạnh nút (i) */}
      {infoPop && (() => {
        const pp = searchRes.find(x => x.id === infoPop.id) || null;
        const ci = cart.find(c => c.part_id === infoPop.id) || null;
        const name = pp?.name || ci?.part_name || "";
        const combo = (combos || []).find(c => c.id === infoPop.id) || null;
        const info = stockMap[infoPop.id];
        const others = info?.others || [];
        const bhQty = info?.hasLedger ? info.bh : (ci?.stock_max ?? (pp ? sellableQty(pp) : 0));
        return (
          <>
            <div onClick={()=>setInfoPop(null)} style={{ position:"fixed", inset:0, zIndex:900 }} />
            <div style={{ position:"fixed", top:infoPop.top, left:infoPop.left, width:250, zIndex:901,
              background:"#fff", border:"1.5px solid #bfdbfe", borderRadius:12, padding:"10px 12px",
              boxShadow:"0 10px 30px rgba(0,0,0,.18)" }}>
              {combo ? (
                <div>
                  <div style={{ fontSize:12, color:"#7c3aed", fontWeight:800, marginBottom:4 }}>
                    🎁 Combo sẵn: {Number(combo.stock_qty || 0)}
                  </div>
                  <div style={{ fontSize:11.5, color:"#1e3a8a", fontWeight:800, marginBottom:2 }}>Thành phần:</div>
                  {(comboItems[combo.id] || []).map((it, i) => (
                    <div key={i} style={{ fontSize:11.5, color:"#4b5563", lineHeight:1.5 }}>
                      {it.part_name}: {it.qty}
                    </div>
                  ))}
                </div>
              ) : (
              <div style={{ fontSize:12, color:"#059669", fontWeight:800 }}>
                🏦 Kho BH: {bhQty}
              </div>
              )}
              {!combo && others.length > 0 && (
                <div style={{ marginTop:6, borderTop:"1px dashed #e5e7eb", paddingTop:6 }}>
                  <div style={{ fontSize:11.5, fontWeight:800, color:"#1e3a8a", marginBottom:3 }}>Tồn kho khác:</div>
                  {others.map((o,i) => (
                    <div key={i} style={{ fontSize:11.5, color: o.qty > 0 ? "#374151" : "#9ca3af", lineHeight:1.5 }}>
                      {o.name}: {o.qty}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </>
        );
      })()}

      {toast && (
        <div style={{ position:"fixed", bottom:80, left:"50%", transform:"translateX(-50%)",
          background:"#1e1b4b", color:"#fff", borderRadius:14, padding:"12px 24px",
          fontSize:14, fontWeight:700, zIndex:500, whiteSpace:"nowrap" }}>
          {toast}
        </div>
      )}
    </div>
  );
}