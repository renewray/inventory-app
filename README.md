# Inventory Tracker (web app)

A free inventory app for a small business with several locations. It runs in any browser, on a phone or a laptop.
Your team shares the same live data, and each person signs in with their own login.

**What it does:** dashboard (stock KPIs, purchase vs delivery values by month, top delivered items, category view, reorder list) ·
**invoice-wise purchases**, **delivery challans** and **BOM requisitions** with multiple items per document, transfers, adjustments and production entries · bill of materials · stock by location ·
history with filters · import items and opening stock from CSV · export to CSV.

**Live app:** https://hunny352.github.io/inventory-app/ — opens in any browser (no Google login). Sign in with your **User ID + password**.
- Users are managed in the **Users** tab of the Google Sheet *Inventory App Data* (owner hunnyt945@gmail.com): one row per person — User ID, Password, Name, Role (**Admin** / **Staff**), Active (**Yes** / **No**).
  - **Admin**: everything (items, setup, delete). **Staff**: view + make entries only.
  - Setting Active = No or changing a password signs that person out on every device. 5 wrong passwords lock that User ID for 15 minutes.
  - Every entry records the person's Name.
- Connection: Apps Script project *Inventory App* (standalone, `SHEET_ID` set in Code.gs), deployment "API for GitHub app" — Execute as **Me**, access **Anyone**; URL in `config.js` → `GSHEET_API_URL`. After changing Code.gs: Deploy → Manage deployments → edit → Version: New version (URL stays the same).
**Solar flow: BOM → Quotation → Approve → Delivery Challan**
- **Rates:** Admin uploads the Solar Quotation *Master Sheet* as CSV in **Setup → Quotation rates** (saved in the *Quote Master* tab; uploading again replaces all rates).
- **BOM Requisition:** choose Panel type + Panels / Structure / Inverter kW → **Load items**. Items and quantities come from Quote Master (panels, structure and inverter use their own kW, everything else the largest kW — same as the sheet). Lines whose name is not in the item list become NEW item requests; to link them, name the inventory item exactly like the Master Sheet description.
- **Quotation** (Admin + Manager): **Create quotation** on a BOM. Rates and GST come from Quote Master, plus Civil / Transport / Charges lines. Qty, rate and GST can be changed; lines can be added or removed. Saved as QT-0001…, with PDF. Saved in the *Quotations* tab.
- **Approve** when the customer agrees (Admin / Manager). Only then **Create DC** appears; the DC uses the quantities on the approved quotation. A Delivery Challan can't be made any other way.
- Staff don't see rates or quotations.

**Demo** (sample data, saved only in your browser): https://hunny352.github.io/inventory-app/?demo

## Choose where your team's data lives

| | **A. Google Sheet** | **B. Supabase** |
|---|---|---|
| Data stored in | A Google Sheet you own: one tab per table | A free Postgres database |
| Login | Each person's own Google account | An email and password you create for each person |
| Who can use it | Everyone you share the Sheet with as an **Editor** | Users you add in Supabase |
| App link | `script.google.com/…` | `hunny352.github.io/inventory-app` |
| Speed per save | About 1–3 seconds | Under 1 second |
| Best for | Teams that live in Google Sheets, up to tens of thousands of entries | Larger data, faster use |

---

## Option A — Google Sheet (about 10 minutes)

1. **Create the Sheet.** Go to [sheets.new](https://sheets.new) and name it, for example *Inventory – Vendiman Hyderabad*.
2. **Add the script.** In the Sheet, open **Extensions → Apps Script**. Delete everything in `Code.gs`,
   paste in the whole of [`google-sheet/Code.gs`](google-sheet/Code.gs) from this repo, and click 💾 **Save**.
3. **Create the tabs.** In the function dropdown at the top, choose **setup** and click **▶ Run**.
   - Google asks you to authorize the script. Click **Review permissions** and pick your account.
   - You'll see "Google hasn't verified this app". That's normal for your own script: click **Advanced → Go to … (unsafe) → Allow**.
   - Back in the Sheet, you'll now see these tabs: Locations, Vendors, Items, BOM, Transactions and Settings.
4. **Publish it as an app.** In Apps Script, click **Deploy → New deployment → ⚙ Select type → Web app** and set:
   - **Execute as:** *User accessing the web app*
   - **Who has access:** *Anyone with Google account*

   Click **Deploy**, then copy the **Web app URL**. That URL is your app link: bookmark it and share it with your team.
5. **Add your team.** Share the Google Sheet (the **Share** button) with each person's Gmail as an **Editor**.
   Only people the Sheet is shared with can open the app. The first time, each person also sees the
   "unverified app" screen and clicks **Advanced → Go to … → Allow**.
6. **Optional:** in the **Settings** tab, change *Business name* and *Currency*.

**Good to know (Google Sheet mode)**
- Make entries through the app. You can read, filter and pivot the tabs freely, but don't edit or reorder the `id` columns.
- **Setup → Update Stock Report tab** writes current stock by location into a *Stock Report* tab in the Sheet.
- The app's page is loaded from this GitHub repo, so improvements reach you within about 10 minutes, with no need to redeploy.
  You only redeploy (**Deploy → Manage deployments → Edit → New version**) if `Code.gs` itself changes.

---

## Option B — Supabase (about 10 minutes)

1. Sign up at [supabase.com](https://supabase.com), then click **New project**. Choose any name, set a strong database password, and pick the **Mumbai** region.
2. Open **SQL Editor → New query**, paste the whole of `supabase-setup.sql`, and click **Run**.
3. Turn off public sign-ups: **Authentication → Sign In / Providers → Email** → turn off **Allow new users to sign up**.
4. Add your team: **Authentication → Users → Add user → Create new user**. Enter each person's email and a password, and tick **Auto Confirm User**.
5. Copy the **Project URL** and the **anon / publishable key** from **Project Settings → API**. Never use the `service_role` / secret key.
6. In this repo, edit `config.js` and paste both values (plus your business name), then commit.
   After about a minute, https://hunny352.github.io/inventory-app/ shows a sign-in screen.

The anon key is safe to publish: row-level security in `supabase-setup.sql` allows only signed-in users.

---

## Using the app
1. **Setup:** add your locations (warehouse, stores, sites) and your vendors.
2. **Items:** add items one at a time, or use **Setup → Import items from CSV** for hundreds at once.
   Click **Download template** for the right columns. An `opening_qty` column loads your current stock.
3. **+ New Entry:**
   - **Delivery Challan** (DC-0001…) — material going out to a client / site. **Stock goes down.** Can copy items from a BOM Requisition.
   - **BOM Requisition** (BOM-0001…) — material required for a client / project. **Request only — no stock change.**
   - **Purchase Order** (PO-0001…) — order to a vendor with qty + rate. **No stock change**; the purchase invoice can copy items from the PO.
   - **Purchase** — supplier invoice (invoice no. typed), items with qty + rate. **Stock goes up**; item cost updates to the latest rate (Admin).
   - **Sales Return** (SR-0001…) — material coming back from a client. **Stock goes up.** Can copy items from a DC.
   - **Purchase Return** (PR-0001…) — material going back to the vendor. **Stock goes down.** Can copy items from a purchase invoice.
   - Transfer, Adjustment, Production as before.
   - **PDF:** after saving, tap **Download PDF**; any older document has a **PDF** link in History / Last entries. Company name, address, GSTIN, phone and email for the PDF header are set in **Setup → Company details** (Admin).
   - Works on phones: one-column forms, large buttons, card layout for lists.

- An item that has transactions can't be deleted; mark it *inactive* instead. Deleting a production entry also puts back the materials it used.
- Every entry records the email of the person who made it.
- **On a phone:** open the app link in Chrome and choose **⋮ → Add to Home screen**.
- The app loads all data into the browser and stays fast up to roughly 50,000 transactions.

## Files
- `index.html` — the app, used by all three modes (demo, Google Sheet and Supabase)
- `config.js` — Supabase settings; leave empty for demo or Google Sheet mode
- `google-sheet/Code.gs` — Google Apps Script backend
- `supabase-setup.sql` — Supabase database setup
