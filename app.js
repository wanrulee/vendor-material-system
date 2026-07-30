const SUPABASE_URL = "https://ilwknwxspgwcyakslltb.supabase.co";
const SUPABASE_KEY = "sb_publishable_WsJMVAl9RlXEMz1C2wPMvA_lzYC5JBA";

const db = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY);
let state = { items: [], suppliers: [], profile: null, user: null };
let activeView = "dashboard";
let editingItemId = null;
let pendingImportRows = [];

const $ = (id) => document.getElementById(id);
const today = new Date().toISOString().slice(0, 10);
const money = (value) => Number(value || 0).toLocaleString("zh-TW", { maximumFractionDigits: 4 });
const isAdmin = () => state.profile?.role === "admin";

function init() {
  bindEvents();
  db.auth.getSession().then(({ data }) => {
    if (data.session) startApp(data.session.user);
    else showLogin();
  });
}

function bindEvents() {
  $("loginForm").addEventListener("submit", login);
  $("logoutBtn").addEventListener("click", logout);
  $("refreshBtn").addEventListener("click", loadCloudData);
  $("newItemBtn").addEventListener("click", () => openItemDialog());
  $("saveItemBtn").addEventListener("click", saveItemFromDialog);
  $("deleteItemBtn").addEventListener("click", deleteEditingItem);
  $("editSupplier").addEventListener("change", () => {
    toggleCustomSupplierField();
    setCategoryField("");
    setProductField("");
  });
  $("editCategory").addEventListener("change", () => {
    toggleCustomCategoryField();
    setProductField("");
  });
  $("editProduct").addEventListener("change", toggleCustomProductField);
  $("itemSearch").addEventListener("input", renderItems);
  $("supplierFilter").addEventListener("change", () => {
    $("categoryFilter").value = "";
    $("productFilter").value = "";
    renderCategoryFilter();
    renderProductFilter();
    renderItems();
  });
  $("categoryFilter").addEventListener("change", () => {
    $("productFilter").value = "";
    renderProductFilter();
    renderItems();
  });
  $("productFilter").addEventListener("change", renderItems);
  $("statusFilter").addEventListener("change", renderItems);
  $("saveSupplierBtn").addEventListener("click", saveSupplier);
  $("downloadCsvBtn").addEventListener("click", exportCsv);
  $("seedDataBtn").addEventListener("click", seedInitialData);
  $("excelImportInput").addEventListener("change", previewExcelImport);
  $("confirmExcelImportBtn").addEventListener("click", confirmExcelImport);
  document.querySelectorAll(".nav-item").forEach((btn) => btn.addEventListener("click", () => switchView(btn.dataset.view)));
  document.querySelectorAll("[data-view-link]").forEach((btn) => btn.addEventListener("click", () => switchView(btn.dataset.viewLink)));
}

async function login(event) {
  event.preventDefault();
  $("loginMessage").textContent = "登入中...";
  const { data, error } = await db.auth.signInWithPassword({
    email: $("loginEmail").value.trim(),
    password: $("loginPassword").value,
  });
  if (error) {
    $("loginMessage").textContent = `登入失敗：${error.message}`;
    return;
  }
  await startApp(data.user);
}

async function logout() {
  await db.auth.signOut();
  state = { items: [], suppliers: [], profile: null, user: null };
  showLogin();
}

function showLogin() {
  $("loginView").classList.remove("hidden");
  $("appShell").classList.add("hidden");
}

async function startApp(user) {
  state.user = user;
  $("loginView").classList.add("hidden");
  $("appShell").classList.remove("hidden");
  $("userEmail").textContent = user.email || "";
  await loadProfile();
  await loadCloudData();
}

async function loadProfile() {
  const { data, error } = await db.from("profiles").select("*").eq("id", state.user.id).single();
  if (error) throwError(error);
  state.profile = data;
  $("userRole").textContent = data.role === "admin" ? "管理者" : "一般使用者";
}

async function loadCloudData() {
  const [materialsResult, suppliersResult] = await Promise.all([
    db.from("materials").select("*").order("supplier_name").order("category").order("product").order("item_code"),
    db.from("suppliers").select("*").order("name"),
  ]);
  if (materialsResult.error) throwError(materialsResult.error);
  if (suppliersResult.error) throwError(suppliersResult.error);
  state.items = materialsResult.data.map(fromDbMaterial).sort(compareImportedOrder);
  state.suppliers = suppliersResult.data.map(fromDbSupplier);
  refreshAll();
}

function compareImportedOrder(a, b) {
  return compareText(a.supplier, b.supplier)
    || compareText(a.category, b.category)
    || compareText(a.product, b.product)
    || compareSortOrder(a.sortOrder, b.sortOrder)
    || compareItemCode(a.itemCode, b.itemCode)
    || compareText(a.spec, b.spec);
}

function compareText(a, b) {
  return String(a || "").localeCompare(String(b || ""), "zh-Hant", { numeric: true, sensitivity: "base" });
}

function compareItemCode(a, b) {
  const left = itemCodeParts(a);
  const right = itemCodeParts(b);
  if (left.hasCode !== right.hasCode) return left.hasCode ? -1 : 1;
  return compareText(left.prefix, right.prefix) || left.number - right.number || compareText(a, b);
}

function compareSortOrder(a, b) {
  const left = Number.isFinite(Number(a)) ? Number(a) : Number.MAX_SAFE_INTEGER;
  const right = Number.isFinite(Number(b)) ? Number(b) : Number.MAX_SAFE_INTEGER;
  return left - right;
}

function itemCodeParts(value) {
  const text = String(value || "");
  const match = text.match(/^(.+?)-(\d+)$/);
  return {
    hasCode: Boolean(match),
    prefix: match ? match[1] : text,
    number: match ? Number(match[2]) : Number.MAX_SAFE_INTEGER,
  };
}

function switchView(view) {
  activeView = view;
  const titleMap = { dashboard: "總覽", items: "材料主檔", suppliers: "廠商資料", settings: "資料工具" };
  document.querySelectorAll(".nav-item").forEach((b) => b.classList.toggle("active", b.dataset.view === view));
  document.querySelectorAll(".view").forEach((v) => v.classList.remove("active"));
  $(`${view}View`).classList.add("active");
  $("viewTitle").textContent = titleMap[view];
  renderForView(view);
}

function renderForView(view) {
  if (view === "items") renderItems();
  if (view === "suppliers") renderSuppliers();
}

function refreshAll() {
  renderDashboard();
  renderFilters();
  renderOptions();
  renderItems();
  renderSuppliers();
}

function renderDashboard() {
  const pending = state.items.filter((i) => i.priceStatus === "待詢價").length;
  const recent = [...state.items].filter((i) => i.sourceDate)
    .sort((a, b) => String(b.sourceDate).localeCompare(String(a.sourceDate))).slice(0, 10);
  $("itemCount").textContent = state.items.length;
  $("supplierCount").textContent = supplierNames().length;
  $("pendingPriceCount").textContent = pending;
  $("recentPriceRows").innerHTML = recent.map((i) => `
    <tr><td>${esc(i.supplier)}</td><td>${esc(i.category)}</td><td>${esc(i.product)}</td><td>${esc(i.sourceDate)}</td></tr>
  `).join("") || emptyRow(4);
  $("pendingPreviewRows").innerHTML = state.items.filter((i) => i.priceStatus === "待詢價").slice(0, 8).map((i) => `
    <tr><td>${esc(i.category)}</td><td>${esc(i.spec)}</td><td>${esc(i.supplier)}</td></tr>
  `).join("") || emptyRow(3);
}

function renderFilters() {
  const currentSupplier = $("supplierFilter").value;
  const suppliers = supplierNames();
  $("supplierFilter").innerHTML = `<option value="">全部廠商</option>${suppliers.map((s) => `<option>${esc(s)}</option>`).join("")}`;
  $("supplierFilter").value = suppliers.includes(currentSupplier) ? currentSupplier : "";
  renderCategoryFilter();
  renderProductFilter();
}

function renderCategoryFilter() {
  const current = $("categoryFilter").value;
  const supplier = $("supplierFilter").value;
  const categories = [...new Set(state.items.filter((i) => !supplier || i.supplier === supplier).map((i) => i.category).filter(Boolean))].sort();
  $("categoryFilter").innerHTML = `<option value="">全部品類</option>${categories.map((c) => `<option>${esc(c)}</option>`).join("")}`;
  $("categoryFilter").value = categories.includes(current) ? current : "";
}

function renderProductFilter() {
  const current = $("productFilter").value;
  const supplier = $("supplierFilter").value;
  const category = $("categoryFilter").value;
  const products = [...new Set(state.items
    .filter((i) => (!supplier || i.supplier === supplier) && (!category || i.category === category))
    .map((i) => i.product).filter(Boolean))].sort();
  $("productFilter").innerHTML = `<option value="">全部材料名稱</option>${products.map((p) => `<option>${esc(p)}</option>`).join("")}`;
  $("productFilter").value = products.includes(current) ? current : "";
}

function renderOptions() {
  const currentSupplier = $("editSupplier").value;
  const supplierOptions = supplierNames().map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join("");
  $("editSupplier").innerHTML = `${supplierOptions}<option value="__custom__">＋新增廠商</option>`;
  if (supplierNames().includes(currentSupplier)) $("editSupplier").value = currentSupplier;
  $("itemOptions").innerHTML = state.items.map((i) => `<option value="${esc(itemLabel(i))}"></option>`).join("");
}

function getFilteredItems() {
  const q = $("itemSearch").value.trim().toLowerCase();
  const supplier = $("supplierFilter").value;
  const category = $("categoryFilter").value;
  const product = $("productFilter").value;
  const status = $("statusFilter").value;
  return state.items.filter((i) => {
    const hay = `${i.supplier} ${i.category} ${i.product} ${i.materialCode} ${i.spec} ${i.note}`.toLowerCase();
    return (!q || hay.includes(q))
      && (!supplier || i.supplier === supplier)
      && (!category || i.category === category)
      && (!product || i.product === product)
      && (!status || i.priceStatus === status);
  });
}

function renderItems() {
  const canSort = canManualSort();
  $("itemRows").innerHTML = getFilteredItems().map((i, index, list) => `
    <tr>
      <td>${esc(i.supplier)}</td><td>${esc(i.category)}</td><td>${esc(i.product)}</td><td>${esc(i.materialCode)}</td><td>${esc(i.spec)}</td><td>${esc(i.unit)}</td>
      <td class="price-cell">${priceValue(i.latestPrice)}</td><td>${esc(i.sourceDate)}</td>
      <td class="price-cell">${priceValue(i.highestPrice)}</td><td>${esc(i.highestPriceDate)}</td>
      <td>${statusBadge(i.priceStatus)}</td>
      <td><div class="row-actions">
        ${canSort ? `<button class="small-btn icon-btn" data-move="${i.id}" data-direction="-1" ${index === 0 ? "disabled" : ""} title="上移">↑</button><button class="small-btn icon-btn" data-move="${i.id}" data-direction="1" ${index === list.length - 1 ? "disabled" : ""} title="下移">↓</button>` : ""}
        <button class="small-btn" data-edit="${i.id}">編輯</button>
      </div></td>
    </tr>
  `).join("");
  document.querySelectorAll("[data-edit]").forEach((b) => b.addEventListener("click", () => openItemDialog(b.dataset.edit)));
  document.querySelectorAll("[data-move]").forEach((b) => b.addEventListener("click", () => moveItemOrder(b.dataset.move, Number(b.dataset.direction))));
}

function canManualSort() {
  return Boolean($("supplierFilter").value && $("categoryFilter").value && $("productFilter").value && !$("itemSearch").value.trim() && !$("statusFilter").value);
}

async function moveItemOrder(itemId, direction) {
  if (!canManualSort()) return;
  const list = getFilteredItems();
  const index = list.findIndex((item) => item.id === itemId);
  const targetIndex = index + direction;
  if (index < 0 || targetIndex < 0 || targetIndex >= list.length) return;
  const ordered = normalizeSortOrders(list);
  const item = ordered[index];
  const target = ordered[targetIndex];
  const itemOrder = item.sortOrder;
  item.sortOrder = target.sortOrder;
  target.sortOrder = itemOrder;
  const [itemResult, targetResult] = await Promise.all([
    db.from("materials").update({ sort_order: item.sortOrder }).eq("id", item.id),
    db.from("materials").update({ sort_order: target.sortOrder }).eq("id", target.id),
  ]);
  if (itemResult.error) return throwError(itemResult.error);
  if (targetResult.error) return throwError(targetResult.error);
  state.items = state.items.map((row) => {
    if (row.id === item.id) return { ...row, sortOrder: item.sortOrder };
    if (row.id === target.id) return { ...row, sortOrder: target.sortOrder };
    return row;
  }).sort(compareImportedOrder);
  renderItems();
}

function normalizeSortOrders(list) {
  return list.map((item, index) => ({
    ...item,
    sortOrder: Number.isFinite(Number(item.sortOrder)) ? Number(item.sortOrder) : sortOrderFromItemCode(item.itemCode, index),
  }));
}

function sortOrderFromItemCode(itemCode, fallbackIndex) {
  const parts = itemCodeParts(itemCode);
  return parts.hasCode ? parts.number : fallbackIndex + 1;
}

function nextSortOrder(supplier, category, product) {
  const group = state.items.filter((item) => item.supplier === supplier && item.category === category && item.product === product);
  const maxOrder = group.reduce((max, item, index) => Math.max(max, Number.isFinite(Number(item.sortOrder)) ? Number(item.sortOrder) : sortOrderFromItemCode(item.itemCode, index)), 0);
  return maxOrder + 1;
}

function priceValue(value) {
  if (value === "" || value == null) return "";
  return `<span class="price-display"><span class="money-icon">$</span><span>${money(value)}</span></span>`;
}

function renderSuppliers() {
  $("supplierRows").innerHTML = state.suppliers.map((s) => `
    <tr class="clickable-row" data-supplier-row="${esc(s.name)}"><td>${esc(s.name)}</td><td>${esc(s.contact)}</td><td>${esc(s.phone)}</td><td>${esc(s.fax)}</td><td>${esc(s.email)}</td><td>${esc(s.address)}</td><td>${esc(s.terms)}</td><td>${esc(s.leadTime)}</td><td>${esc(s.note)}</td></tr>
  `).join("");
  document.querySelectorAll("[data-supplier-row]").forEach((row) => row.addEventListener("click", () => editSupplier(row.dataset.supplierRow)));
}

function openItemDialog(itemId = null) {
  editingItemId = itemId;
  const item = itemId ? itemById(itemId) : {
    id: "", supplier: supplierNames()[0] || "", category: "", product: "", materialCode: "", spec: "", unit: "PC",
    latestPrice: "", highestPrice: "", highestPriceDate: "", sourceDate: today, note: "", sortOrder: "",
  };
  $("itemDialogTitle").textContent = itemId ? "編輯材料" : "新增材料";
  $("editItemId").value = item.id || "";
  setSupplierField(item.supplier);
  setCategoryField(item.category);
  setProductField(item.product);
  $("editMaterialCode").value = item.materialCode || "";
  $("editSpec").value = item.spec || "";
  $("editUnit").value = item.unit || "";
  $("editPrice").value = item.latestPrice;
  $("editHighestPrice").value = item.highestPrice ?? "";
  $("editDate").value = item.sourceDate || "";
  $("editHighestDate").value = item.highestPriceDate || "";
  $("editNote").value = item.note || "";
  $("deleteItemBtn").style.display = itemId && isAdmin() ? "inline-block" : "none";
  $("itemDialog").showModal();
}

async function saveItemFromDialog(event) {
  event.preventDefault();
  const targetItemId = editingItemId || $("editItemId").value.trim();
  const oldItem = targetItemId ? itemById(targetItemId) : null;
  const item = {
    item_code: oldItem?.itemCode || null,
    supplier_name: selectedSupplierName(),
    category: selectedCategoryName(),
    product: selectedProductName(),
    material_code: $("editMaterialCode").value.trim(),
    spec: $("editSpec").value.trim(),
    unit: $("editUnit").value.trim(),
    latest_price: numberOrNull($("editPrice").value),
    highest_price: numberOrNull($("editHighestPrice").value),
    highest_price_date: $("editHighestDate").value.trim(),
    price_status: $("editPrice").value === "" ? "待詢價" : "可採購",
    source_date: $("editDate").value.trim(),
    note: $("editNote").value.trim(),
    hidden_stock: true,
    sort_order: oldItem?.sortOrder ?? nextSortOrder(selectedSupplierName(), selectedCategoryName(), selectedProductName()),
  };
  ensureSupplierRecord(item.supplier_name);
  let result;
  if (targetItemId) result = await db.from("materials").update(item).eq("id", targetItemId).select().single();
  else result = await db.from("materials").insert(item).select().single();
  if (result.error) return throwError(result.error);
  await insertHistory(result.data.id, targetItemId ? "update" : "insert", oldItem ? toDbMaterial(oldItem) : null, result.data);
  $("itemDialog").close();
  await loadCloudData();
  switchView("items");
}

async function deleteEditingItem(event) {
  event.preventDefault();
  if (!editingItemId || !isAdmin()) return;
  const item = itemById(editingItemId);
  if (!item || !confirm(`確定要刪除「${item.supplier} / ${item.product} / ${item.spec}」嗎？`)) return;
  const { error } = await db.from("materials").delete().eq("id", editingItemId);
  if (error) return throwError(error);
  await insertHistory(editingItemId, "delete", toDbMaterial(item), null);
  $("itemDialog").close();
  await loadCloudData();
}

async function saveSupplier() {
  const supplier = {
    name: $("supplierName").value.trim(),
    contact: $("supplierContact").value.trim(),
    phone: $("supplierPhone").value.trim(),
    fax: $("supplierFax").value.trim(),
    email: $("supplierEmail").value.trim(),
    address: $("supplierAddress").value.trim(),
    terms: $("supplierTerms").value.trim(),
    lead_time: $("supplierLeadTime").value.trim(),
    note: $("supplierNote").value.trim(),
  };
  if (!supplier.name) return;
  const existing = state.suppliers.find((s) => s.name === supplier.name);
  const result = existing
    ? await db.from("suppliers").update(supplier).eq("id", existing.id)
    : await db.from("suppliers").insert(supplier);
  if (result.error) return throwError(result.error);
  await loadCloudData();
}

function editSupplier(name) {
  const supplier = state.suppliers.find((s) => s.name === name);
  if (!supplier) return;
  $("supplierName").value = supplier.name || "";
  $("supplierContact").value = supplier.contact || "";
  $("supplierPhone").value = supplier.phone || "";
  $("supplierFax").value = supplier.fax || "";
  $("supplierEmail").value = supplier.email || "";
  $("supplierAddress").value = supplier.address || "";
  $("supplierTerms").value = supplier.terms || "";
  $("supplierLeadTime").value = supplier.leadTime || "";
  $("supplierNote").value = supplier.note || "";
  $("supplierName").focus();
}

async function seedInitialData() {
  if (!confirm("確認把目前 data.js 內的初始資料匯入 Supabase？已存在的 item_code 會略過。")) return;
  const existingCodes = new Set(state.items.map((item) => item.itemCode).filter(Boolean));
  const incoming = (window.INITIAL_RECORDS || []).filter((row) => !existingCodes.has(row.itemId)).map(seedRowToDb);
  const supplierRows = supplierDefaults((window.INITIAL_RECORDS || []).map(normalizeSeedItem)).map(toDbSupplier);
  for (const batch of chunks(supplierRows, 100)) {
    const { error } = await db.from("suppliers").upsert(batch, { onConflict: "name" });
    if (error) return throwError(error);
  }
  for (const batch of chunks(incoming, 100)) {
    const { error } = await db.from("materials").insert(batch);
    if (error) return throwError(error);
  }
  alert(`初始資料匯入完成：${incoming.length} 筆`);
  await loadCloudData();
}

async function previewExcelImport(event) {
  const file = event.target.files[0];
  if (!file) return;
  const buffer = await file.arrayBuffer();
  const workbook = XLSX.read(buffer, { type: "array" });
  const sheetName = workbook.SheetNames.includes("標準資料") ? "標準資料" : workbook.SheetNames.find((name) => !name.includes("說明")) || workbook.SheetNames[0];
  const rows = XLSX.utils.sheet_to_json(workbook.Sheets[sheetName], { defval: "" });
  pendingImportRows = rows.map(excelRowToItem).filter((row) => row.supplier && (row.product || row.spec));
  $("importPreviewPanel").classList.remove("hidden");
  $("importPreviewSummary").textContent = `讀取 ${sheetName}，共 ${pendingImportRows.length} 筆。下方只顯示前 20 筆，確認後才匯入。`;
  $("importPreviewRows").innerHTML = pendingImportRows.slice(0, 20).map((i) => `
    <tr><td>${esc(i.supplier)}</td><td>${esc(i.category)}</td><td>${esc(i.product)}</td><td>${esc(i.materialCode)}</td><td>${esc(i.spec)}</td><td>${esc(i.unit)}</td><td class="price-cell">${priceValue(i.latestPrice)}</td><td>${esc(i.sourceDate)}</td></tr>
  `).join("") || emptyRow(8);
}

async function confirmExcelImport() {
  if (!pendingImportRows.length) return;
  const rows = pendingImportRows.map((row, index) => toDbMaterial({ ...row, id: "", sortOrder: row.sortOrder || index + 1 }));
  const supplierRows = supplierDefaults(pendingImportRows).map(toDbSupplier);
  for (const batch of chunks(supplierRows, 100)) {
    const { error } = await db.from("suppliers").upsert(batch, { onConflict: "name" });
    if (error) return throwError(error);
  }
  for (const batch of chunks(rows, 100)) {
    const { error } = await db.from("materials").insert(batch);
    if (error) return throwError(error);
  }
  alert(`Excel 匯入完成：${pendingImportRows.length} 筆`);
  pendingImportRows = [];
  $("importPreviewPanel").classList.add("hidden");
  await loadCloudData();
}

function fromDbMaterial(row) {
  return {
    id: row.id,
    itemCode: row.item_code || "",
    supplier: row.supplier_name || "",
    category: row.category || "",
    product: row.product || "",
    materialCode: row.material_code || "",
    spec: row.spec || "",
    unit: row.unit || "",
    latestPrice: row.latest_price ?? "",
    highestPrice: row.highest_price ?? "",
    highestPriceDate: row.highest_price_date || "",
    priceStatus: row.price_status || (row.latest_price == null ? "待詢價" : "可採購"),
    sourceDate: row.source_date || "",
    note: row.note || "",
    stock: row.stock ?? 0,
    location: row.location || "",
    sortOrder: row.sort_order ?? "",
  };
}

function toDbMaterial(item) {
  return {
    item_code: item.itemCode || item.itemId || null,
    supplier_name: item.supplier || "",
    category: item.category || "",
    product: item.product || "",
    material_code: item.materialCode || "",
    spec: item.spec || "",
    unit: item.unit || "",
    latest_price: item.latestPrice === "" ? null : Number(item.latestPrice),
    source_date: item.sourceDate || "",
    highest_price: item.highestPrice === "" ? null : Number(item.highestPrice),
    highest_price_date: item.highestPriceDate || "",
    price_status: item.priceStatus || (item.latestPrice === "" ? "待詢價" : "可採購"),
    location: item.location || "",
    stock: Number(item.stock || 0),
    note: item.note || "",
    hidden_stock: true,
    sort_order: item.sortOrder === "" || item.sortOrder == null ? null : Number(item.sortOrder),
  };
}

function seedRowToDb(row) {
  return toDbMaterial(normalizeSeedItem(row));
}

function fromDbSupplier(row) {
  return {
    id: row.id,
    name: row.name || "",
    contact: row.contact || "",
    phone: row.phone || "",
    fax: row.fax || "",
    email: row.email || "",
    address: row.address || "",
    terms: row.terms || "",
    leadTime: row.lead_time || "",
    note: row.note || "",
  };
}

function toDbSupplier(row) {
  return {
    name: row.name || row.supplier || "",
    contact: row.contact || "",
    phone: row.phone || "",
    fax: row.fax || "",
    email: row.email || "",
    address: row.address || "",
    terms: row.terms || "",
    lead_time: row.leadTime || "",
    note: row.note || "",
  };
}

function excelRowToItem(row) {
  return {
    supplier: String(row["廠商"] || "").trim(),
    category: String(row["品類"] || "").trim(),
    product: String(row["材料名稱"] || row["品名"] || "").trim(),
    materialCode: String(row["材料編號"] || "").trim(),
    spec: String(row["規格"] || "").trim(),
    unit: String(row["單位"] || "").trim(),
    latestPrice: numberString(row["最新單價"] ?? row["單價"]),
    sourceDate: String(row["價格日期"] || row["日期"] || "").trim(),
    highestPrice: numberString(row["最高價格"]),
    highestPriceDate: String(row["最高價格日期"] || "").trim(),
    priceStatus: row["最新單價"] === "" || row["最新單價"] == null ? "待詢價" : "可採購",
    note: String(row["備註"] || "").trim(),
  };
}

function normalizeSeedItem(item) {
  const price = item.latestPrice === "" || item.latestPrice == null ? "" : Number(item.latestPrice);
  const highestPrice = item.highestPrice === "" || item.highestPrice == null ? "" : Number(item.highestPrice);
  return {
    id: "",
    itemCode: item.itemId || "",
    supplier: item.supplier || "",
    category: item.category || "",
    product: item.product || "",
    materialCode: item.materialCode || item.itemCode || item["材料編號"] || "",
    spec: item.spec || "",
    unit: item.unit || "",
    latestPrice: Number.isFinite(price) ? price : "",
    highestPrice: Number.isFinite(highestPrice) ? highestPrice : "",
    highestPriceDate: item.highestPriceDate || "",
    priceStatus: Number.isFinite(price) ? "可採購" : "待詢價",
    sourceDate: item.sourceDate || "",
    note: item.note || "",
    stock: item.stock || 0,
    location: item.location || "",
    sortOrder: item.sortOrder ?? sortOrderFromItemCode(item.itemId || item.itemCode, 0),
  };
}

function supplierDefaults(items) {
  return [...new Set(items.map((item) => item.supplier).filter(Boolean))]
    .sort()
    .map((name) => ({ name, contact: "", phone: "", fax: "", email: "", address: "", terms: "", leadTime: "", note: "" }));
}

function supplierNames() {
  return [...new Set([...state.suppliers.map((supplier) => supplier.name), ...state.items.map((item) => item.supplier)].filter(Boolean))].sort();
}

function categoryNamesForSupplier(supplier) {
  if (!supplier) return [];
  return [...new Set(state.items.filter((item) => item.supplier === supplier).map((item) => item.category).filter(Boolean))].sort();
}

function productNamesForSupplierCategory(supplier, category) {
  if (!supplier || !category) return [];
  return [...new Set(state.items.filter((item) => item.supplier === supplier && item.category === category).map((item) => item.product).filter(Boolean))].sort();
}

function setSupplierField(name) {
  renderOptions();
  if (supplierNames().includes(name)) {
    $("editSupplier").value = name;
    $("editSupplierCustom").value = "";
  } else {
    $("editSupplier").value = "__custom__";
    $("editSupplierCustom").value = name || "";
  }
  toggleCustomSupplierField();
}

function setCategoryField(name) {
  const categories = categoryNamesForSupplier(selectedSupplierName());
  $("editCategory").innerHTML = `${categories.map((category) => `<option value="${esc(category)}">${esc(category)}</option>`).join("")}<option value="__custom__">＋新品類</option>`;
  if (categories.includes(name)) {
    $("editCategory").value = name;
    $("editCategoryCustom").value = "";
  } else if (!name && categories.length) {
    $("editCategory").value = categories[0];
    $("editCategoryCustom").value = "";
  } else {
    $("editCategory").value = "__custom__";
    $("editCategoryCustom").value = name || "";
  }
  toggleCustomCategoryField();
}

function setProductField(name) {
  const products = productNamesForSupplierCategory(selectedSupplierName(), selectedCategoryName());
  $("editProduct").innerHTML = `${products.map((product) => `<option value="${esc(product)}">${esc(product)}</option>`).join("")}<option value="__custom__">＋新材料名稱</option>`;
  if (products.includes(name)) {
    $("editProduct").value = name;
    $("editProductCustom").value = "";
  } else if (!name && products.length) {
    $("editProduct").value = products[0];
    $("editProductCustom").value = "";
  } else {
    $("editProduct").value = "__custom__";
    $("editProductCustom").value = name || "";
  }
  toggleCustomProductField();
}

function selectedSupplierName() {
  return $("editSupplier").value === "__custom__" ? $("editSupplierCustom").value.trim() : $("editSupplier").value.trim();
}

function selectedCategoryName() {
  return $("editCategory").value === "__custom__" ? $("editCategoryCustom").value.trim() : $("editCategory").value.trim();
}

function selectedProductName() {
  return $("editProduct").value === "__custom__" ? $("editProductCustom").value.trim() : $("editProduct").value.trim();
}

function toggleCustomSupplierField() {
  const isCustom = $("editSupplier").value === "__custom__";
  $("customSupplierField").style.display = isCustom ? "block" : "none";
  if (isCustom) $("editSupplierCustom").focus();
}

function toggleCustomCategoryField() {
  const isCustom = $("editCategory").value === "__custom__";
  $("customCategoryField").style.display = isCustom ? "block" : "none";
  if (isCustom) $("editCategoryCustom").focus();
}

function toggleCustomProductField() {
  const isCustom = $("editProduct").value === "__custom__";
  $("customProductField").style.display = isCustom ? "block" : "none";
  if (isCustom) $("editProductCustom").focus();
}

function ensureSupplierRecord(name) {
  if (!name || state.suppliers.some((supplier) => supplier.name === name)) return;
  state.suppliers.push({ name, contact: "", phone: "", fax: "", email: "", address: "", terms: "", leadTime: "", note: "" });
  db.from("suppliers").upsert({ name }, { onConflict: "name" }).then(({ error }) => { if (error) console.warn(error); });
}

function itemById(itemId) {
  return state.items.find((i) => i.id === itemId);
}

function itemLabel(item) {
  if (!item) return "";
  return [item.category, item.product, item.materialCode, item.spec].filter(Boolean).join("｜");
}

function exportCsv() {
  const headers = ["廠商", "品類", "材料名稱", "材料編號", "規格", "單位", "最新單價", "價格日期", "最高價格", "最高價格日期", "狀態", "備註"];
  const rows = state.items.map((i) => [i.supplier, i.category, i.product, i.materialCode, i.spec, i.unit, i.latestPrice, i.sourceDate, i.highestPrice, i.highestPriceDate, i.priceStatus, i.note]);
  download("工程材料主檔.csv", [headers, ...rows].map((row) => row.map(csvCell).join(",")).join("\n"), "text/csv;charset=utf-8");
}

async function insertHistory(materialId, action, oldData, newData) {
  const { error } = await db.from("material_history").insert({
    material_id: materialId,
    action,
    old_data: oldData,
    new_data: newData,
    changed_by: state.user.id,
  });
  if (error) console.warn(error);
}

function throwError(error) {
  console.error(error);
  alert(error.message || "操作失敗");
}

function chunks(items, size) {
  const result = [];
  for (let i = 0; i < items.length; i += size) result.push(items.slice(i, i + size));
  return result;
}

function numberOrNull(value) {
  return value === "" || value == null ? null : Number(value);
}

function numberString(value) {
  if (value === "" || value == null) return "";
  const number = Number(String(value).replace(/,/g, ""));
  return Number.isFinite(number) ? number : "";
}

function statusBadge(status) {
  const cls = ["待詢價", "待備料", "待下單"].includes(status) ? "status pending" : "status";
  return `<span class="${cls}">${esc(status)}</span>`;
}

function emptyRow(cols) {
  return `<tr><td colspan="${cols}" class="muted">目前沒有資料</td></tr>`;
}

function csvCell(value) {
  const text = value == null ? "" : String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function download(filename, content, type) {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (m) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#039;",
  }[m]));
}

init();
