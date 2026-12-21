/**
 * Inventory Tracker — Google Sheet backend
 * ------------------------------------------------------------
 * Paste this whole file into: your Google Sheet → Extensions → Apps Script
 * (replace everything in Code.gs), then follow the README "Google Sheet" steps.
 *
 * Data lives in tabs of this Sheet: Locations, Vendors, Items, BOM,
 * Transactions, Settings (+ a Stock Report tab the app can refresh).
 * Who can use the app = who this Sheet is shared with (Editor).
 */

// The app page is loaded from GitHub so updates arrive automatically.
var APP_URL = 'https://hunny352.github.io/inventory-app/index.html';

// For a standalone script: the ID of your Google Sheet (from its URL /d/<ID>/edit).
// Leave empty if this script was opened from the Sheet (Extensions → Apps Script).
var SHEET_ID = '';

var TABLES = {
  locations:    { tab: 'Locations',    cols: ['id','name','created_at'] },
  vendors:      { tab: 'Vendors',      cols: ['id','name','contact','phone','email','lead_days','notes','created_at'] },
  items:        { tab: 'Items',        cols: ['id','sku','name','category','type','unit','vendor_id','unit_cost','sell_price','reorder_level','reorder_qty','active','created_at','details'] },
  bom:          { tab: 'BOM',          cols: ['id','finished_item_id','material_item_id','qty_per_unit','created_at'] },
  transactions: { tab: 'Transactions', cols: ['id','tx_date','type','item_id','location_id','to_location_id','qty','unit_price','unit_cost','discount','party','ref','reason','notes','batch_id','created_by','created_at','item_name','against','cancelled'] },
  // Solar quotation rates (Admin uploads the Master Sheet CSV in the app: Setup → Quotation rates). No id column.
  qmaster:      { tab: 'Quote Master', cols: ['kw','size','panel_type','category','description','qty','rate','gst'] },
  quotes:       { tab: 'Quotations',   cols: ['id','ref','q_date','bom','bom_ref','customer','phone','address','panel_type','panel_kw','structure_kw','inverter_kw','total','lines','notes','status','approved_by','created_by','created_at','cancelled'] }
};
// Sheet header text for a column when it differs from the column key (matched case-insensitively).
// Columns are found by their header, so columns can be inserted or moved in the Sheet without breaking anything.
// A list = several accepted header texts; the first one is used when the app writes the header.
var HEADER_NAMES = {
  items: { details: 'Item Details' },
  qmaster: { kw: 'Value KW', size: 'System Size', panel_type: 'Panel Type', category: 'Category', description: 'Item Description',
             qty: 'Quantity', rate: ['Rate Without GST', 'New Rate Without GST'], gst: 'GST %' }
};
var NUM_COLS = ['id','kw','rate','panel_kw','structure_kw','inverter_kw','total','lead_days','vendor_id','unit_cost','sell_price','reorder_level','reorder_qty','finished_item_id','material_item_id','qty_per_unit','item_id','location_id','to_location_id','qty','unit_price','discount'];
var BOOL_COLS = ['active'];
var UNIQUE = { items: 'sku', locations: 'name', vendors: 'name' };
var TX_TYPES = ['purchase','po','dc','bom','cut','sret','pret','sale','adjustment','transfer','production','consume'];

// ---------------------------------------------------------------- web app
function doGet() {
  ensureSetup_();
  var cache = CacheService.getScriptCache();
  var html = cache.get('app_html');
  if (!html) {
    var res = UrlFetchApp.fetch(APP_URL + '?v=' + Date.now(), { muteHttpExceptions: true });
    if (res.getResponseCode() !== 200) {
      return HtmlService.createHtmlOutput('<p style="font-family:sans-serif">Could not load the app from GitHub (HTTP ' +
        res.getResponseCode() + '). Check APP_URL in Code.gs.</p>');
    }
    html = res.getContentText();
    try { cache.put('app_html', html, 600); } catch (e) {}   // refresh from GitHub every 10 min
  }
  return HtmlService.createHtmlOutput(html)
    .setTitle(getSetting_('Business name') + ' · Inventory')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

// Run once from the Apps Script editor (select "setup" → Run) to create the tabs.
function setup() {
  ensureSetup_();
  usersSheet_();
  var sh1 = ss_().getSheetByName('Sheet1');
  if (sh1 && sh1.getLastRow() === 0 && ss_().getSheets().length > 1) ss_().deleteSheet(sh1);   // remove the empty default tab
  Logger.log('Inventory tabs are ready in "' + ss_().getName() + '". Now Deploy → New deployment → Web app.');
}

// ---------------------------------------------------------------- API (called by the app)
function api(req) {
  req = req || {};
  if (req.op === 'load') return load_();
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    switch (req.op) {
      case 'insert': return insert_(req.table, req.rows || []);
      case 'update': update_(req.table, req.id, req.patch || {}); return true;
      case 'remove': remove_(req.table, req.ids || []); return true;
      case 'report': writeReport_(req.rows || []); return true;
      case 'company': writeCompany_(req.values || {}); return true;
      case 'cancel': return cancel_(req.ids || [], req.note || '');
      case 'qmaster': return writeQMaster_(req.rows || []);
      default: throw new Error('Unknown operation');
    }
  } finally {
    SpreadsheetApp.flush();   // write everything before the next request reads (stops duplicate DC numbers)
    lock.releaseLock();
  }
}

// ---------------------------------------------------------------- JSON API for the GitHub app
// Web app deployment: Execute as = Me, Who has access = Anyone. People sign in with the
// User ID + password listed in the "Users" tab of the Sheet (Role: Admin or Staff, Active: Yes/No).
var CURRENT_USER = '', CURRENT_ROLE = '';
var USERS_TAB = 'Users';
var TOKEN_DAYS = 30;

function doPost(e) {
  var out;
  try {
    var body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    if (body.op === 'login') out = { ok: true, data: login_(body.username, body.password) };
    else if (body.op === 'logout') { logout_(body.token); out = { ok: true, data: true }; }
    else {
      var who = checkToken_(body.token);
      CURRENT_USER = who.name; CURRENT_ROLE = who.role;
      authorize_(body.req || {});
      var res = api(body.req || {});
      if (res && body.req && body.req.op === 'load') { res.user = who.name; res.role = who.role; }
      out = { ok: true, data: res };
    }
  } catch (err) {
    out = { ok: false, error: String((err && err.message) || err) };
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

// Staff: view, make entries (BOM requisition, PO, purchase, returns, transfer…), refresh report — but not Delivery Challans.
// Manager (warehouse manager): same as Staff + can create Delivery Challans.
// Admin: everything (edit items, setup, delete).
function authorize_(req) {
  if (CURRENT_ROLE === 'admin') return;
  if (req.op === 'load' || req.op === 'report') return;
  if (req.op === 'insert' && req.table === 'transactions') {
    if (CURRENT_ROLE !== 'manager' && [].concat(req.rows || []).some(function (r) { return r && (r.type === 'dc' || r.type === 'cut'); }))
      throw new Error('Only an Admin or Warehouse Manager can create a Delivery Challan or a Cutting entry.');
    return;
  }
  if (req.op === 'cancel' && CURRENT_ROLE === 'manager') return;   // cancel_ allows a manager only DCs / cutting
  if ((req.op === 'insert' || req.op === 'update') && req.table === 'quotes' && CURRENT_ROLE === 'manager') return;   // Admin + Manager make, revise, approve quotations
  // Manager may add the cut-piece items that a Cutting entry creates
  if (req.op === 'insert' && req.table === 'items' && CURRENT_ROLE === 'manager' &&
      [].concat(req.rows || []).every(function (r) { return r && r.category === 'Cut pieces'; })) return;
  throw new Error('Only an Admin can do this. Ask your admin.');
}

function usersSheet_() {
  var ss = ss_(), sh = ss.getSheetByName(USERS_TAB);
  if (!sh) {
    sh = ss.insertSheet(USERS_TAB);
    var hdr = [['User ID', 'Password', 'Name', 'Role', 'Active']];
    sh.getRange(1, 1, 1, 5).setValues(hdr).setFontWeight('bold').setBackground('#1f3a5f').setFontColor('#ffffff');
    sh.setFrozenRows(1);
    sh.getRange(2, 1, sh.getMaxRows() - 1, 2).setNumberFormat('@');   // User ID + Password as text (keeps leading zeros)
    var r = sh.getRange(2, 1, 1, 5);
    r.setNumberFormats([['@', '@', '@', '@', '@']]);
    r.setValues([['admin', randomPassword_(), 'Admin', 'Admin', 'Yes']]);
    sh.getRange(1, 7).setValue('Add one row per person. Role = Admin, Manager (warehouse manager — can create Delivery Challans) or Staff. Active = Yes / No. Changing a password or setting Active = No signs that person out.');
  }
  return sh;
}

function randomPassword_() {
  var c = 'abcdefghjkmnpqrstuvwxyz23456789', p = '';
  for (var i = 0; i < 8; i++) p += c.charAt(Math.floor(Math.random() * c.length));
  return p;
}

function findUser_(username) {
  var sh = usersSheet_(), last = sh.getLastRow();
  if (last < 2) return null;
  var vals = sh.getRange(2, 1, last - 1, 5).getDisplayValues();
  var u = String(username || '').trim().toLowerCase();
  for (var i = 0; i < vals.length; i++) {
    if (String(vals[i][0]).trim().toLowerCase() === u && u) {
      return {
        username: String(vals[i][0]).trim(),
        password: String(vals[i][1]),
        name: String(vals[i][2]).trim() || String(vals[i][0]).trim(),
        role: roleOf_(vals[i][3]),
        active: !/^(no|n|false|0|inactive)$/i.test(String(vals[i][4]).trim())
      };
    }
  }
  return null;
}

function roleOf_(v) {
  v = String(v || '').trim();
  if (/^admin$/i.test(v)) return 'admin';
  if (/manager/i.test(v)) return 'manager';   // "Manager", "Warehouse Manager"
  return 'staff';
}

function fingerprint_(user) {
  var raw = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, user.username.toLowerCase() + '|' + user.password + '|' + user.role);
  return Utilities.base64EncodeWebSafe(raw).slice(0, 16);
}

function login_(username, password) {
  var key = 'fail_' + String(username || '').trim().toLowerCase();
  var cache = CacheService.getScriptCache(), fails = Number(cache.get(key) || 0);
  if (fails >= 5) throw new Error('Too many wrong attempts for this User ID. Try again in 15 minutes.');
  var user = findUser_(username);
  if (!user || !user.password || String(password || '') !== user.password) {
    cache.put(key, String(fails + 1), 900);
    throw new Error('Wrong User ID or password');
  }
  if (!user.active) throw new Error('This user is not active. Ask your admin.');
  cache.remove(key);
  var token = Utilities.getUuid() + Utilities.getUuid().slice(0, 8);
  PropertiesService.getScriptProperties().setProperty('tok_' + token, JSON.stringify({
    u: user.username, f: fingerprint_(user), exp: Date.now() + TOKEN_DAYS * 864e5
  }));
  cleanupTokens_();
  return { token: token, name: user.name, role: user.role, username: user.username };
}

function checkToken_(token) {
  var props = PropertiesService.getScriptProperties();
  var raw = token && props.getProperty('tok_' + token);
  if (!raw) throw new Error('Session expired — please sign in again.');
  var t = JSON.parse(raw), user = findUser_(t.u);
  if (!user || !user.active || t.exp < Date.now() || fingerprint_(user) !== t.f) {
    props.deleteProperty('tok_' + token);
    throw new Error('Session expired — please sign in again.');
  }
  return user;
}

function logout_(token) {
  if (token) PropertiesService.getScriptProperties().deleteProperty('tok_' + token);
}

function cleanupTokens_() {
  var props = PropertiesService.getScriptProperties(), all = props.getProperties(), now = Date.now();
  Object.keys(all).forEach(function (k) {
    if (k.indexOf('tok_') !== 0) return;
    try { if (JSON.parse(all[k]).exp < now) props.deleteProperty(k); } catch (e) { props.deleteProperty(k); }
  });
}

function load_() {
  ensureSetup_();
  var data = {};
  Object.keys(TABLES).forEach(function (t) {
    data[t] = (CURRENT_ROLE === 'staff' && (t === 'qmaster' || t === 'quotes')) ? [] : readTable_(t).rows;   // rates: Admin + Manager only
  });
  return {
    user: CURRENT_USER || Session.getActiveUser().getEmail() || 'Signed in',
    settings: { BUSINESS_NAME: getSetting_('Business name'), CURRENCY: getSetting_('Currency'), COMPANY: readCompany_() },
    data: data
  };
}

// ---------------------------------------------------------------- sheet helpers
function ss_() {
  if (SHEET_ID) return SpreadsheetApp.openById(SHEET_ID);
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty('SHEET_ID');
  if (id) return SpreadsheetApp.openById(id);
  var s = SpreadsheetApp.getActiveSpreadsheet();
  if (!s) throw new Error('Open the Sheet → Extensions → Apps Script and run "setup" once.');
  props.setProperty('SHEET_ID', s.getId());
  return s;
}

function ensureSetup_() {
  var ss = ss_();
  Object.keys(TABLES).forEach(function (t) {
    var def = TABLES[t];
    var sh = ss.getSheetByName(def.tab);
    if (!sh) {
      sh = ss.insertSheet(def.tab);
      var hdr = sh.getRange(1, 1, 1, def.cols.length);
      hdr.setValues([def.cols.map(function (c) { return headerName_(t, c); })]).setFontWeight('bold').setBackground('#1f3a5f').setFontColor('#ffffff');
      sh.setFrozenRows(1);
    } else {
      // add any missing columns (e.g. item_name, against, Item Details) at the end of the header row
      var map = colMap_(sh, t), next = sh.getLastColumn() + 1;
      def.cols.forEach(function (col) {
        if (map[col]) return;
        sh.getRange(1, next++).setValue(headerName_(t, col)).setFontWeight('bold').setBackground('#1f3a5f').setFontColor('#ffffff');
      });
    }
  });
  var st = ss.getSheetByName('Settings');
  if (!st) {
    st = ss.insertSheet('Settings');
    st.getRange(1, 1, 4, 2).setValues([
      ['Setting', 'Value'],
      ['Business name', 'My Business'],
      ['Currency', '₹'],
      ['Note', 'Make entries through the app. Do not edit or reorder the id columns in the data tabs.']
    ]);
    st.getRange(1, 1, 1, 2).setFontWeight('bold');
  }
  var loc = ss.getSheetByName('Locations');
  if (loc.getLastRow() < 2) {
    writeRows_(loc, 'locations', [{ id: 1, name: 'Main Warehouse', created_at: new Date().toISOString() }], 2);
  }
}

// Company details printed on PDFs (Settings tab rows). Admin edits them in the app: Setup → Company details.
var COMPANY_KEYS = { name: 'Business name', address: 'Address', gstin: 'GSTIN', phone: 'Phone', email: 'Email',
  bom_format: 'BOM Format No', bom_rev: 'BOM Rev No', bom_revdate: 'BOM Rev Date' };
function settingsRows_() {
  var st = ss_().getSheetByName('Settings'), last = st.getLastRow();
  return { st: st, vals: last >= 2 ? st.getRange(2, 1, last - 1, 2).getDisplayValues() : [] };
}
function readCompany_() {
  var r = settingsRows_(), out = {};
  Object.keys(COMPANY_KEYS).forEach(function (k) {
    out[k] = '';
    r.vals.forEach(function (row) { if (String(row[0]).trim() === COMPANY_KEYS[k]) out[k] = String(row[1]); });
  });
  return out;
}
function writeCompany_(values) {
  var r = settingsRows_();
  Object.keys(COMPANY_KEYS).forEach(function (k) {
    if (!(k in values)) return;
    var v = String(values[k] == null ? '' : values[k]).slice(0, 500), found = -1;
    r.vals.forEach(function (row, i) { if (String(row[0]).trim() === COMPANY_KEYS[k]) found = i; });
    var cell = found >= 0 ? r.st.getRange(found + 2, 2) : null;
    if (!cell) { var last = r.st.getLastRow() + 1; r.st.getRange(last, 1).setValue(COMPANY_KEYS[k]); cell = r.st.getRange(last, 2); r.vals.push([COMPANY_KEYS[k], v]); }
    cell.setNumberFormat('@'); cell.setValue(v);
  });
}

function getSetting_(key) {
  var st = ss_().getSheetByName('Settings');
  if (!st || st.getLastRow() < 2) return key === 'Currency' ? '₹' : 'My Business';
  var vals = st.getRange(2, 1, st.getLastRow() - 1, 2).getValues();
  for (var i = 0; i < vals.length; i++) if (String(vals[i][0]).trim() === key) return String(vals[i][1]);
  return key === 'Currency' ? '₹' : 'My Business';
}

function sheet_(t) {
  if (!TABLES[t]) throw new Error('Unknown table ' + t);
  return ss_().getSheetByName(TABLES[t].tab);
}

function headerNames_(t, c) { var h = (HEADER_NAMES[t] || {})[c]; return [].concat(h || [], c); }
function headerName_(t, c) { return headerNames_(t, c)[0]; }

// Column key → sheet column number (1-based), found by header text. Columns missing from the Sheet are left out.
function colMap_(sh, t) {
  var width = Math.max(sh.getLastColumn(), 1), map = {};
  var hdr = sh.getRange(1, 1, 1, width).getValues()[0].map(function (h) { return String(h).trim().toLowerCase(); });
  TABLES[t].cols.forEach(function (c) {
    var names = headerNames_(t, c), k = -1;
    for (var n = 0; n < names.length && k < 0; n++) k = hdr.indexOf(String(names[n]).toLowerCase());
    if (k >= 0) map[c] = k + 1;
  });
  return map;
}

// Reads a tab → { sh, rows (objects), rowNums (sheet row of each) }
function readTable_(t) {
  var sh = sheet_(t), cols = TABLES[t].cols, last = sh.getLastRow();
  var out = { sh: sh, rows: [], rowNums: [] };
  if (last < 2) return out;
  var map = colMap_(sh, t);
  var vals = sh.getRange(2, 1, last - 1, Math.max(sh.getLastColumn(), 1)).getValues();
  var tz = ss_().getSpreadsheetTimeZone();
  for (var r = 0; r < vals.length; r++) {
    var o = {}, empty = true;
    for (var c = 0; c < cols.length; c++) {
      var name = cols[c], v = map[name] ? vals[r][map[name] - 1] : '';
      if (v instanceof Date) v = name === 'tx_date' ? Utilities.formatDate(v, tz, 'yyyy-MM-dd') : v.toISOString();
      if (v === '' || v === null) v = null;
      else if (NUM_COLS.indexOf(name) >= 0) { v = Number(v); if (isNaN(v)) v = null; }
      else if (BOOL_COLS.indexOf(name) >= 0) v = (v === true || String(v).toUpperCase() === 'TRUE');
      else v = String(v);
      if (v !== null) empty = false;
      o[name] = v;
    }
    if (empty || (cols.indexOf('id') >= 0 && o.id == null)) continue;
    out.rows.push(o); out.rowNums.push(r + 2);
  }
  return out;
}

// Writes records into their columns (found by header). Other columns of the Sheet are not touched.
function writeRows_(sh, t, recs, startRow) {
  if (!recs.length) return;
  var map = colMap_(sh, t);
  var cols = TABLES[t].cols.filter(function (c) { return map[c]; }).sort(function (a, b) { return map[a] - map[b]; });
  var runs = [];   // neighbouring columns are written together
  cols.forEach(function (c) {
    var run = runs[runs.length - 1];
    if (run && map[c] === map[run[run.length - 1]] + 1) run.push(c); else runs.push([c]);
  });
  runs.forEach(function (run) {
    var values = recs.map(function (rec) {
      return run.map(function (c) {
        var v = rec[c];
        if (v === undefined || v === null) return '';
        if (BOOL_COLS.indexOf(c) >= 0) return !!v;
        return v;
      });
    });
    var formats = recs.map(function () {
      return run.map(function (c) { return NUM_COLS.indexOf(c) >= 0 ? '0.###' : (BOOL_COLS.indexOf(c) >= 0 ? 'General' : '@'); });
    });
    var rng = sh.getRange(startRow, map[run[0]], recs.length, run.length);
    rng.setNumberFormats(formats);   // text columns stay text (keeps SKU 001, dates as yyyy-mm-dd)
    rng.setValues(values);
  });
}

function clean_(t, rec) {
  var out = {};
  TABLES[t].cols.forEach(function (c) {
    if (c === 'id' || c === 'created_at' || c === 'created_by') return;
    if (!(c in rec)) return;
    var v = rec[c];
    if (v === '' || v === undefined) v = null;
    if (v !== null && NUM_COLS.indexOf(c) >= 0) { v = Number(v); if (!isFinite(v)) throw new Error('"' + c + '" must be a number'); }
    if (v !== null && BOOL_COLS.indexOf(c) >= 0) v = !!v;
    if (v !== null && typeof v === 'string') v = v.trim();
    out[c] = v;
  });
  return out;
}

function validate_(t, r, ctx) {
  var has = function (table, id) { return ctx[table].some(function (x) { return x.id === id; }); };
  var key = UNIQUE[t];
  if (key) {
    if (!r[key]) throw new Error(key.toUpperCase() + ' is required.');
    var k = String(r[key]).toLowerCase();
    if (ctx[t].some(function (x) { return x.id !== r.id && String(x[key]).toLowerCase() === k; }))
      throw new Error('"' + r[key] + '" already exists.');
  }
  if (t === 'items') {
    if (!r.name) throw new Error('Item name is required.');
    if (['Product', 'Material'].indexOf(r.type || 'Product') < 0) throw new Error('Type must be Product or Material.');
    ['unit_cost', 'sell_price', 'reorder_level', 'reorder_qty'].forEach(function (c) { if (r[c] < 0) throw new Error(c + ' cannot be negative.'); });
  }
  if (t === 'bom') {
    if (!has('items', r.finished_item_id) || !has('items', r.material_item_id)) throw new Error('Item not found.');
    if (r.finished_item_id === r.material_item_id) throw new Error("An item can't be its own material.");
    if (!(r.qty_per_unit > 0)) throw new Error('Qty per unit must be more than 0.');
    if (ctx.bom.some(function (x) { return x.id !== r.id && x.finished_item_id === r.finished_item_id && x.material_item_id === r.material_item_id; }))
      throw new Error('That BOM line already exists.');
  }
  if (t === 'quotes') {
    if (!r.customer) throw new Error('Customer name is required.');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(r.q_date || '')) throw new Error('Date must be YYYY-MM-DD.');
    if (String(r.lines || '').length > 49000) throw new Error('Too many lines in one quotation.');
    if (['Draft', 'Approved'].indexOf(r.status || 'Draft') < 0) throw new Error('Unknown quotation status.');
  }
  if (t === 'transactions') {
    if (TX_TYPES.indexOf(r.type) < 0) throw new Error('Unknown entry type.');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(r.tx_date || '')) throw new Error('Date must be YYYY-MM-DD.');
    r.cancelled = null;   // new entries are never born cancelled
    if (r.type === 'bom' && r.item_id == null) {
      // new item request on a BOM requisition — not in the item list yet
      if (!r.item_name) throw new Error('Item not found.');
      r.item_name = String(r.item_name).slice(0, 200);
    } else if (!has('items', r.item_id)) throw new Error('Item not found.');
    if (!has('locations', r.location_id)) throw new Error('Location not found.');
    if (!r.qty) throw new Error('Quantity is required.');
    if (r.type !== 'adjustment' && r.type !== 'cut' && r.qty <= 0) throw new Error('Quantity must be more than 0.');   // cut: − full piece used, + pieces made
    if (r.type === 'transfer') {
      if (!has('locations', r.to_location_id)) throw new Error('To location not found.');
      if (r.to_location_id === r.location_id) throw new Error('From and To must be different.');
    } else if (r.to_location_id != null) throw new Error('Only transfers have a To location.');
  }
}

function context_(tables) {
  var ctx = {};
  tables.forEach(function (t) { ctx[t] = readTable_(t).rows; });
  return ctx;
}
function deps_(t) {
  return { items: ['items'], locations: ['locations'], vendors: ['vendors'], bom: ['items', 'bom'], transactions: ['items', 'locations'] }[t] || [t];
}

// ---------------------------------------------------------------- writes
function insert_(t, rows) {
  if (!rows.length) return [];
  var tbl = readTable_(t);
  var ctx = context_(deps_(t).filter(function (x) { return x !== t; }));
  ctx[t] = tbl.rows.slice();
  var nextId = tbl.rows.reduce(function (m, r) { return Math.max(m, r.id); }, 0) + 1;
  var now = new Date().toISOString(), user = CURRENT_USER || Session.getActiveUser().getEmail() || '';
  var recs = rows.map(function (raw) {
    var r = clean_(t, raw);
    r.id = nextId++; r.created_at = now;
    if (t === 'items') { if (!r.type) r.type = 'Product'; if (!r.unit) r.unit = 'Pcs'; if (r.active == null) r.active = true; }
    if (t === 'transactions') { r.created_by = user; if (r.discount == null) r.discount = 0; }
    if (t === 'quotes') { r.created_by = user; r.cancelled = null; r.status = 'Draft'; r.approved_by = null; }
    validate_(t, r, ctx);
    ctx[t].push(r);
    return r;
  });
  if (t === 'transactions') assignDocNumbers_(recs, tbl.rows);
  if (t === 'quotes') {   // QT-0001, QT-0002…
    var maxQ = 0;
    tbl.rows.forEach(function (x) { var m = String(x.ref || '').match(/^QT-(\d+)$/i); if (m) maxQ = Math.max(maxQ, Number(m[1])); });
    recs.forEach(function (r) { r.ref = 'QT-' + ('0000' + (++maxQ)).slice(-4); });
  }
  writeRows_(tbl.sh, t, recs, tbl.sh.getLastRow() + 1);
  return recs;
}

// Auto document numbers: DC-0001…, BOM-0001… (one number per saved document / batch).
var DOC_PREFIX = { dc: 'DC-', bom: 'BOM-', po: 'PO-', cut: 'CUT-', sret: 'SR-', pret: 'PR-' };
function assignDocNumbers_(recs, existing) {
  var max = {};
  Object.keys(DOC_PREFIX).forEach(function (type) {
    var re = new RegExp('^' + DOC_PREFIX[type] + '(\\d+)$', 'i');
    max[type] = 0;
    existing.forEach(function (x) { var m = x.type === type && String(x.ref || '').trim().match(re); if (m) max[type] = Math.max(max[type], Number(m[1])); });
  });
  var byBatch = {};
  recs.forEach(function (r) {
    var p = DOC_PREFIX[r.type];
    if (!p || (r.ref && String(r.ref).trim())) return;
    var key = r.type + '|' + (r.batch_id || ('row' + r.id));
    if (!byBatch[key]) { max[r.type] += 1; byBatch[key] = p + ('0000' + max[r.type]).slice(-4); }
    r.ref = byBatch[key];
  });
}

function update_(t, id, patch) {
  var tbl = readTable_(t);
  var i = tbl.rows.map(function (r) { return r.id; }).indexOf(Number(id));
  if (i < 0) throw new Error('Record not found — someone may have deleted it. Refresh the page.');
  var ctx = context_(deps_(t).filter(function (x) { return x !== t; }));
  ctx[t] = tbl.rows;
  var r = Object.assign({}, tbl.rows[i], clean_(t, patch));
  validate_(t, r, ctx);
  writeRows_(tbl.sh, t, [r], tbl.rowNums[i]);
}

// Cancel (instead of delete): the rows stay in the sheet, marked "Cancelled by … on …", and no longer count for stock.
function cancel_(ids, note) {
  ids = ids.map(Number);
  var t = readTable_('transactions'), col = colMap_(t.sh, 'transactions').cancelled, hit = [];
  t.rows.forEach(function (r, k) { if (ids.indexOf(r.id) >= 0 && !r.cancelled) hit.push(k); });
  if (!hit.length) throw new Error('Nothing to cancel — it is already cancelled or was not found.');
  hit.forEach(function (k) { var r = t.rows[k];
    if (CURRENT_ROLE !== 'admin' && !(CURRENT_ROLE === 'manager' && (r.type === 'dc' || r.type === 'cut')))
      throw new Error('Only an Admin can cancel this entry.'); });
  var when = new Date(), pad = function (n) { return (n < 10 ? '0' : '') + n; };
  var stamp = 'Cancelled by ' + (CURRENT_USER || 'user') + ' on ' + when.getFullYear() + '-' + pad(when.getMonth() + 1) + '-' + pad(when.getDate()) +
    (String(note || '').trim() ? ': ' + String(note).trim().slice(0, 200) : '');
  hit.forEach(function (k) { t.sh.getRange(t.rowNums[k], col).setNumberFormat('@').setValue(stamp); });
  return hit.length;
}

function remove_(t, ids) {
  ids = ids.map(Number);
  var tx = (t === 'items' || t === 'locations') ? readTable_('transactions').rows : [];
  if (t === 'items' && tx.some(function (x) { return ids.indexOf(x.item_id) >= 0; }))
    throw new Error("This item has transactions — it can't be deleted. Mark it inactive instead.");
  if (t === 'locations' && tx.some(function (x) { return ids.indexOf(x.location_id) >= 0 || ids.indexOf(x.to_location_id) >= 0; }))
    throw new Error("This location has transactions — it can't be deleted.");
  deleteWhere_(t, function (r) { return ids.indexOf(r.id) >= 0; });
  if (t === 'items') deleteWhere_('bom', function (b) { return ids.indexOf(b.finished_item_id) >= 0 || ids.indexOf(b.material_item_id) >= 0; });
  if (t === 'vendors') {
    var items = readTable_('items');
    items.rows.forEach(function (it, k) {
      if (ids.indexOf(it.vendor_id) >= 0) { it.vendor_id = null; writeRows_(items.sh, 'items', [it], items.rowNums[k]); }
    });
  }
}

function deleteWhere_(t, test) {
  var tbl = readTable_(t);
  var rows = [];
  tbl.rows.forEach(function (r, k) { if (test(r)) rows.push(tbl.rowNums[k]); });
  rows.sort(function (a, b) { return b - a; }).forEach(function (n) { tbl.sh.deleteRow(n); });
}

// Writes the app's stock summary into a "Stock Report" tab for Sheet users.
function writeReport_(rows) {
  if (!rows.length) return;
  var ss = ss_(), sh = ss.getSheetByName('Stock Report') || ss.insertSheet('Stock Report');
  sh.clear();
  var w = rows[0].length;
  rows = rows.map(function (r) { var a = r.slice(0, w); while (a.length < w) a.push(''); return a; });
  var rng = sh.getRange(1, 1, rows.length, w);
  rng.setNumberFormats(rows.map(function (r) { return r.map(function (v) { return typeof v === 'string' ? '@' : '0.##'; }); }));
  rng.setValues(rows);
  sh.getRange(1, 1, 1, w).setFontWeight('bold').setBackground('#1f3a5f').setFontColor('#ffffff');
  sh.setFrozenRows(1);
}

// Replaces the Quote Master tab with the rates the Admin uploaded (Master Sheet CSV).
function writeQMaster_(rows) {
  if (!rows.length) throw new Error('No rate rows to save.');
  var cols = TABLES.qmaster.cols, sh = sheet_('qmaster');
  var vals = rows.map(function (r) {
    return cols.map(function (c) { var v = r[c]; return v === undefined || v === null ? '' : v; });
  });
  sh.clearContents();
  sh.getRange(1, 1, 1, cols.length).setValues([cols.map(function (c) { return headerName_('qmaster', c); })])
    .setFontWeight('bold').setBackground('#1f3a5f').setFontColor('#ffffff');
  sh.setFrozenRows(1);
  var rng = sh.getRange(2, 1, vals.length, cols.length);
  rng.setNumberFormats(vals.map(function () { return cols.map(function (c) { return c === 'gst' ? '0%' : NUM_COLS.indexOf(c) >= 0 ? '0.###' : '@'; }); }));
  rng.setValues(vals);
  return vals.length;
}
