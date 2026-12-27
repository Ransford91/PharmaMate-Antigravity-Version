# PharmaMate POS

A simple, mobile-first Pharmacy & Chemical Shop POS web app built for Ghana (`GH¢`) using **React + Vite + Tailwind CSS + Supabase**.

## V1 Features
1. **Login & Sign Up** — Email + password login; sign up with Pharmacy Name, Pharmacist Name, and Phone.
2. **Dashboard** — Today's Sales (`GH¢`), Today's Profit, Items Sold, Low Stock Alert count, Expiring Soon (30 days) count, Expired count, Top 5 selling medicines this week, and Last 7 Days sales bar chart.
3. **Sell / POS** — Search by name or generic name, cart with `+ / -`, batch number and expiry date in cart, **hard block** on selling expired medicine (`"Expired! Cannot sell"`), prescription popup (Patient Name + Doctor Name) before checkout, dosage instruction per item, payment methods (`Cash`, `MTN MoMo`, `Telecel Cash`, `Card`, plus `Credit` linked to Patients), Receipt generation with **Print Receipt** and **Share on WhatsApp**.
4. **Medicines / Inventory** — Full CRUD with Medicine Name, Generic Name, Brand, Category (`Tablets`, `Syrup`, `Injection`, `Cream`, `Antibiotic`, `Painkiller`, `Vitamins`, `First Aid`), Strength, Selling Price, Cost Price, Stock Quantity, Batch Number, Expiry Date, Supplier, Requires Prescription (`Yes`/`No`), search, category filter, and clear Expired / Expiring in 30 days / Low Stock (`<5`) badges.
5. **Sales History** — List sales with date, patient name, total, payment method; filter by `Today` / `This Week` / `This Month`; tap any sale to view, print, or share the receipt again.
6. **Suppliers** — Add/edit/delete suppliers (Name, Phone, Location) with a one-tap **WhatsApp for Restock** button.
7. **Customers / Patients** — Add patients (Name, Phone), track credit sales and balances owed, and record payments.
8. **Settings** — Pharmacy Name, Pharmacist Name, License Number, Phone, Location, Currency (`GH¢`).

## Local Development

```bash
npm install
npm run dev
```

On Windows PowerShell where script execution is disabled, use `npm.cmd`:
```powershell
npm.cmd install
npm.cmd run dev
```

## Connecting Supabase

1. Create a Supabase project at [supabase.com](https://supabase.com).
2. Open the **SQL Editor** in your Supabase dashboard and run [supabase/schema.sql](supabase/schema.sql). This creates:
   - Tables: `profiles`, `suppliers`, `medicines`, `patients`, `sales`, `sale_items`
   - Row Level Security (RLS) policies scoped to each authenticated pharmacy account
   - Atomic RPC functions `complete_sale` (blocks expired items & deducts stock server-side) and `record_credit_payment`
   - Signup trigger to populate pharmacy profile details automatically
3. Copy `.env.example` to `.env` and set your project values:
   ```env
   VITE_SUPABASE_URL=https://your-project-ref.supabase.co
   VITE_SUPABASE_ANON_KEY=your-supabase-anon-key
   ```
4. Restart `npm run dev`.

> **Preview Mode:** When `.env` is not configured, PharmaMate POS automatically runs in a clearly labeled local preview mode with sample Accra pharmacy data saved in your browser so you can test every workflow immediately.
