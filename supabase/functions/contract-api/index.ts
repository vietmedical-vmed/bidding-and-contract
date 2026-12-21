// Supabase Edge Function: contract-api
// Verify HMAC token (do bidding-login hoặc app khác cùng TOKEN_SECRET phát) rồi dispatch theo `action`.
// Payload chuẩn: { action, token, payload }
//
// Deploy:
//   supabase functions deploy contract-api --no-verify-jwt --project-ref nrfxymnfmjhbsgpipvkb

import { createClient, SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "Content-Type": "application/json" },
  });
}

const enc = new TextEncoder();

function b64urlDecode(s: string) {
  const pad = s.length % 4 === 0 ? "" : "=".repeat(4 - (s.length % 4));
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function b64url(bytes: Uint8Array) {
  const s = btoa(String.fromCharCode(...bytes));
  return s.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function hmac(secret: string, msg: string) {
  const key = await crypto.subtle.importKey(
    "raw", enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(msg));
  return new Uint8Array(sig);
}

type Session = {
  username: string;
  ho_ten: string;
  role: string;
  mien: string;
  bu: string;
  scope: string;
  exp: number;
};

// So sánh constant-time để không lộ chữ ký qua thời gian phản hồi.
function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function verifyToken(token: string, secret: string): Promise<Session | null> {
  if (!token || typeof token !== "string" || !token.includes(".")) return null;
  const [p, sig] = token.split(".");
  const expected = b64url(await hmac(secret, p));
  if (!timingSafeEqual(expected, sig)) return null;
  try {
    const payload = JSON.parse(new TextDecoder().decode(b64urlDecode(p))) as Session;
    if (!payload.exp || payload.exp < Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch { return null; }
}

// ─── Permission ──────────────────────────────────────────────────────────
const MIEN_NORM: Record<string, string> = {
  MB: "Miền Bắc", MN: "Miền Nam", MT: "Miền Trung",
  "Miền Bắc": "Miền Bắc", "Miền Nam": "Miền Nam", "Miền Trung": "Miền Trung",
};

type Permission = {
  canWrite: boolean;
  filterMien: string[] | null;
  role: string;
};

// users.mien có thể là nhiều miền "MB, MT" (area_manager). BOTH/ALL/rỗng = không giới hạn miền.
function mienList(raw: string): string[] | null {
  const list = String(raw || "").split(/[,;]/).map((s) => s.trim()).filter(Boolean);
  if (!list.length || list.some((m) => m.toUpperCase() === "BOTH" || m.toUpperCase() === "ALL")) return null;
  return [...new Set(list.map((m) => MIEN_NORM[m] ?? m))];
}

function getPermission(session: Session): Permission {
  switch (session.role) {
    case "admin":
      return { canWrite: true, filterMien: null, role: "admin" };
    case "manager":
    case "product_manager":
      return { canWrite: false, filterMien: null, role: session.role };
    default: {
      return { canWrite: false, filterMien: mienList(session.mien), role: session.role };
    }
  }
}

function sanitizeSearch(s: string): string {
  return String(s ?? "").replace(/[,()\\%]/g, " ").trim();
}

const NGOAI_KHOA_BUS = ['CH&CS', 'CTTM & CTUT', 'THNS & CSVT'];

async function resolveNhomSp(admin: SupabaseClient, nhomSp: string): Promise<string[]> {
  const { data } = await admin.rpc("fn_resolve_nhom_sp", { p_nhom_sp: nhomSp });
  return (data as string[]) || [];
}

async function resolveBu(admin: SupabaseClient, bu: string): Promise<string[]> {
  const { data } = await admin.rpc("fn_resolve_bu", { p_bu: bu });
  return (data as string[]) || [];
}

async function getBuList(): Promise<string[]> {
  return [...NGOAI_KHOA_BUS].sort();
}

/**
 * Public-hospital contract items still in force whose sold share is above `pct` %, highest first.
 * Pages through the whole view: capping the rows before the threshold filter would drop alerts.
 */
async function getQuantityAlerts(
  admin: SupabaseClient,
  opts: { today: string; pct: number; filterMien?: string[] | null; mien?: string | null; maHds?: string[] | null },
): Promise<any[]> {
  const PAGE = 1000; // PostgREST max_rows
  const out: any[] = [];
  for (let from = 0; ; from += PAGE) {
    let q = admin
      .schema("app_contract").from("contract_items_remaining_view")
      .select("*")
      .eq("is_ngoai_khoa", true)
      .eq("loai_bv", "Công")
      .gt("so_luong_hd", 0)
      .gte("thoi_han", opts.today);
    if (opts.filterMien) q = q.in("mien", opts.filterMien);
    if (opts.mien) q = q.eq("mien", opts.mien);
    if (opts.maHds) q = q.in("ma_hd", opts.maHds);
    const { data, error } = await q.order("id", { ascending: true }).range(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    for (const it of (data || []) as any[]) {
      const pct = Math.round(((it.so_luong_hd - (it.so_luong_con_lai ?? 0)) / it.so_luong_hd) * 100);
      if (pct > opts.pct) out.push({ ...it, pct_used: pct });
    }
    if (!data || data.length < PAGE) break;
  }
  return out.sort((a, b) => b.pct_used - a.pct_used);
}

let _nhomSpCache: { data: string[]; ts: number } | null = null;
const NHOM_SP_CACHE_TTL = 300000;

async function getNhomSpList(admin: SupabaseClient, bu?: string): Promise<string[]> {
  if (!bu && _nhomSpCache && Date.now() - _nhomSpCache.ts < NHOM_SP_CACHE_TTL) return _nhomSpCache.data;
  const buFilter = bu ? [bu] : NGOAI_KHOA_BUS;
  const [vtRes, boRes] = await Promise.all([
    admin.schema("shared").from("dm_vat_tu").select("nhom_san_pham").not("nhom_san_pham", "is", null).in("bu", buFilter).limit(5000),
    admin.schema("shared").from("dm_bo_vat_tu").select("nhom_san_pham").not("nhom_san_pham", "is", null).in("bu", buFilter).limit(5000),
  ]);
  const all = [...(vtRes.data || []), ...(boRes.data || [])].map((r: any) => r.nhom_san_pham).filter(Boolean);
  const result = [...new Set(all)].sort();
  if (!bu) _nhomSpCache = { data: result, ts: Date.now() };
  return result;
}

/** Key of a contract item variant in fn_sold_by_fy results: ma_chung plus ma_ncc (null → ""). */
function soldKey(maChung: string | null, maNcc: string | null): string {
  return `${maChung ?? ""}\u0000${maNcc ?? ""}`;
}

/**
 * Sales per fiscal year of each contract line. A code (ma_chung + ma_ncc) can have several lines
 * (one per unit price); its sales fill them in order of id, earliest fiscal year first: each line
 * up to its quantity, the last line also takes the rest. Same rule as so_luong_da_ban in
 * contract_items_remaining_view. groupOf gives the code's key, soldOf the code's sales by year.
 */
function fillLinesByFy(
  items: any[],
  groupOf: (it: any) => string,
  soldOf: (it: any) => Record<number, number> | undefined,
): Map<any, Record<number, number>> {
  const groups = new Map<string, any[]>();
  for (const it of items) {
    const k = groupOf(it);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(it);
  }
  const out = new Map<any, Record<number, number>>();
  for (const lines of groups.values()) {
    lines.sort((a, b) => a.id - b.id);
    for (const it of lines) out.set(it, {});
    const sold = soldOf(lines[0]) || {};
    let i = 0;
    let room = lines.length > 1 ? Math.max(Number(lines[0].so_luong_hd) || 0, 0) : Infinity;
    for (const fy of Object.keys(sold).map(Number).sort((a, b) => a - b)) {
      let left = Number(sold[fy]) || 0;
      while (left > 0) {
        const take = Math.min(left, room);
        if (take > 0) {
          const acc = out.get(lines[i])!;
          acc[fy] = (acc[fy] || 0) + take;
          left -= take;
          room -= take;
        }
        if (left > 0) {
          i++;
          room = i === lines.length - 1 ? Infinity : Math.max(Number(lines[i].so_luong_hd) || 0, 0);
        }
      }
    }
  }
  return out;
}

/**
 * nhom_san_pham of each item code, from dm_vat_tu first, then dm_bo_vat_tu by ma_chung, then
 * dm_bo_vat_tu by ma_bo_vat_tu: some contracts list a kit under its kit code (UL.ADD2) instead of
 * its ma_chung. Unknown codes are left out.
 */
async function getNhomByMaChung(admin: SupabaseClient, maChungs: (string | null)[]): Promise<Record<string, string>> {
  const list = [...new Set(maChungs.filter(Boolean))] as string[];
  const out: Record<string, string> = {};
  for (let i = 0; i < list.length; i += 50) {
    const batch = list.slice(i, i + 50);
    const [vtRes, boRes, boMaRes] = await Promise.all([
      admin.schema("shared").from("dm_vat_tu").select("ma_chung, nhom_san_pham").in("ma_chung", batch),
      admin.schema("shared").from("dm_bo_vat_tu").select("ma_chung, nhom_san_pham").in("ma_chung", batch),
      admin.schema("shared").from("dm_bo_vat_tu").select("ma_bo_vat_tu, nhom_san_pham").in("ma_bo_vat_tu", batch),
    ]);
    const rows = [
      ...(vtRes.data || []),
      ...(boRes.data || []),
      ...((boMaRes.data || []) as any[]).map((r) => ({ ma_chung: r.ma_bo_vat_tu, nhom_san_pham: r.nhom_san_pham })),
    ] as any[];
    for (const r of rows) {
      if (r.nhom_san_pham && !out[r.ma_chung]) out[r.ma_chung] = r.nhom_san_pham;
    }
  }
  return out;
}

/**
 * Adds nhom_sp_list (the product groups of a contract's items, sorted) to each contract of a page,
 * and has_implant when an item uses the placeholder code IMPLANT (no product, so no sales match it).
 */
async function withNhomSp(admin: SupabaseClient, contracts: any[]): Promise<any[]> {
  if (!contracts.length) return contracts;
  const PAGE = 1000; // PostgREST max_rows
  const items: any[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await admin
      .schema("app_contract").from("contract_items")
      .select("ma_hd, ma_chung")
      .in("ma_hd", contracts.map((c) => c.ma_hd))
      .order("id", { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    items.push(...(data || []));
    if (!data || data.length < PAGE) break;
  }
  const nhomMap = await getNhomByMaChung(admin, items.map((it) => it.ma_chung));
  const byHd: Record<string, Set<string>> = {};
  const implantHd = new Set<string>();
  for (const it of items) {
    const nhom = it.ma_chung && nhomMap[it.ma_chung];
    if (nhom) (byHd[it.ma_hd] ??= new Set()).add(nhom);
    if (String(it.ma_chung ?? "").trim().toUpperCase() === "IMPLANT") implantHd.add(it.ma_hd);
  }
  return contracts.map((c) => ({
    ...c,
    nhom_sp_list: [...(byHd[c.ma_hd] ?? [])].sort(),
    has_implant: implantHd.has(c.ma_hd),
  }));
}

// ─── Action dispatch ─────────────────────────────────────────────────────
async function handleAction(
  action: string,
  payload: any,
  session: Session,
  perm: Permission,
  admin: SupabaseClient,
) {
  switch (action) {

    // ── whoami ────────────────────────────────────────────────────────────
    case "whoami": {
      return {
        ok: true,
        username: session.username,
        ho_ten: session.ho_ten,
        role: perm.role,
        mien: session.mien,
        bu: session.bu,
        scope: session.scope,
        permission: perm,
      };
    }

    // ── change-password ──────────────────────────────────────────────────
    case "change-password": {
      const { old_password, new_password } = payload || {};
      if (!old_password || !new_password) return { ok: false, error: "missing_fields" };

      const sha256Hex = async (text: string) => {
        const buf = await crypto.subtle.digest("SHA-256", enc.encode(text));
        return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, "0")).join("");
      };

      const { data: user } = await admin
        .schema("shared").from("users")
        .select("password_hash, salt")
        .eq("username", session.username)
        .maybeSingle();
      if (!user) return { ok: false, error: "not_found" };

      const toHash = user.salt ? (user.salt + ":" + old_password) : old_password;
      const inputHash = await sha256Hex(toHash);
      if (inputHash.toLowerCase() !== String(user.password_hash).toLowerCase()) {
        return { ok: false, error: "invalid" };
      }

      if (String(new_password).length < 6) return { ok: false, error: "weak_password" };
      const newHash = await sha256Hex(user.salt ? (user.salt + ":" + new_password) : new_password);
      const { error } = await admin
        .schema("shared").from("users")
        .update({ password_hash: newHash })
        .eq("username", session.username);
      if (error) return { ok: false, error: "update_failed" };
      return { ok: true, changed: true };
    }

    // ── list-contracts ───────────────────────────────────────────────────
    case "list-contracts": {
      const { search, mien, bu, nhom_sp, status, page = 1, page_size = 50 } = payload || {};
      const from = (page - 1) * page_size;
      const to = from + page_size - 1;

      // Run dropdown + resolve queries in parallel
      const [buList, nhomSpList, buMaHds, nhomMaHds] = await Promise.all([
        getBuList(),
        getNhomSpList(admin, bu),
        bu ? resolveBu(admin, bu) : Promise.resolve(null),
        nhom_sp ? resolveNhomSp(admin, nhom_sp) : Promise.resolve(null),
      ]);

      let filterMaHds: string[] | null = null;
      if (buMaHds) {
        if (buMaHds.length === 0) return { ok: true, data: [], total: 0, bu_list: buList, nhom_sp_list: nhomSpList };
        filterMaHds = buMaHds;
      }
      if (nhomMaHds) {
        if (nhomMaHds.length === 0) return { ok: true, data: [], total: 0, bu_list: buList, nhom_sp_list: nhomSpList };
        if (filterMaHds) {
          const nhomSet = new Set(nhomMaHds);
          filterMaHds = filterMaHds.filter(id => nhomSet.has(id));
          if (filterMaHds.length === 0) return { ok: true, data: [], total: 0, bu_list: buList, nhom_sp_list: nhomSpList };
        } else {
          filterMaHds = nhomMaHds;
        }
      }

      // Fiscal year boundaries (April → March)
      const now = new Date();
      const mon = now.getMonth() + 1;
      const yr = now.getFullYear();
      const fyStart = mon >= 4 ? `${yr}-04-01` : `${yr - 1}-04-01`;
      const fyEnd = mon >= 4 ? `${yr + 1}-03-31` : `${yr}-03-31`;
      const today = now.toISOString().slice(0, 10);

      let q = admin
        .schema("app_contract").from("contract_expiry_view")
        .select("*", { count: "exact" })
        .eq("is_ngoai_khoa", true);

      if (perm.filterMien) q = q.in("mien", perm.filterMien);
      if (mien) q = q.eq("mien", mien);
      if (filterMaHds) q = q.in("ma_hd", filterMaHds);

      if (status === "ky_moi") {
        q = q.gte("ngay_ky", fyStart);
      } else if (status === "con_han") {
        q = q.lt("ngay_ky", fyStart).gt("thoi_han", fyEnd);
      } else if (status === "sap_het") {
        q = q.lt("ngay_ky", fyStart).gte("thoi_han", today).lte("thoi_han", fyEnd);
      } else if (status === "het_han") {
        q = q.lt("ngay_ky", fyStart).gte("thoi_han", fyStart).lt("thoi_han", today);
      }

      if (search) {
        const s = sanitizeSearch(search);
        if (s) {
          const words = s.split(/\s+/).filter(w => w.length > 0);
          for (const w of words) {
            q = q.or(`ma_hd.ilike.%${w}%,so_hd.ilike.%${w}%,ten_kh.ilike.%${w}%,ma_kh.ilike.%${w}%`);
          }
        }
      }

      q = q.order("status_order", { ascending: true }).order("days_remaining", { ascending: true }).order("ngay_ky", { ascending: true }).range(from, to);

      const { data, count, error } = await q;
      if (error) return { ok: false, error: error.message };

      return { ok: true, data: await withNhomSp(admin, data || []), total: count, bu_list: buList, nhom_sp_list: nhomSpList };
    }

    // ── contract-detail ──────────────────────────────────────────────────
    case "contract-detail": {
      const { ma_hd } = payload || {};
      if (!ma_hd) return { ok: false, error: "missing ma_hd" };

      const { data: contract, error: cErr } = await admin
        .schema("app_contract").from("contract_contracts")
        .select("*")
        .eq("ma_hd", ma_hd)
        .maybeSingle();
      if (cErr || !contract) return { ok: false, error: cErr?.message || "not_found" };

      if (perm.filterMien && !perm.filterMien.includes(contract.mien)) {
        return { ok: false, error: "no permission" };
      }

      const [{ data: items, error: iErr }, { data: fySoldRaw }] = await Promise.all([
        admin.schema("app_contract").from("contract_items_remaining_view").select("*").eq("ma_hd", ma_hd).order("id", { ascending: true }),
        contract.so_hd ? admin.rpc("fn_sold_by_fy", { p_so_hd: contract.so_hd }) : Promise.resolve({ data: [] }),
      ]);
      if (iErr) return { ok: false, error: iErr.message };
      const nhomMap = await getNhomByMaChung(admin, (items || []).map((it: any) => it.ma_chung));

      // Keyed by variant: one ma_chung can be several items (sizes) with their own ma_ncc.
      const fySold: Record<string, Record<number, number>> = {};
      for (const r of (fySoldRaw || []) as any[]) {
        (fySold[soldKey(r.ma_chung, r.ma_ncc)] ??= {})[r.fy] = Number(r.sold) || 0;
      }

      const getFy = (d: string) => { const dt = new Date(d); return dt.getMonth() >= 3 ? dt.getFullYear() : dt.getFullYear() - 1; };
      const fyStart = getFy(contract.ngay_ky);
      const fyEnd = getFy(contract.thoi_han);
      const fyList: number[] = [];
      for (let y = fyStart; y <= fyEnd; y++) fyList.push(y);

      const lineFy = fillLinesByFy(
        items || [],
        (it) => soldKey(it.ma_chung, it.ma_ncc),
        (it) => fySold[soldKey(it.ma_chung, it.ma_ncc)],
      );
      const itemsWithFy = (items || []).map((it: any) => ({
        ...it,
        nhom_sp: (it.ma_chung && nhomMap[it.ma_chung]) || null,
        fy_sold: fyList.reduce((acc: Record<string, number>, fy: number) => {
          acc["fy" + (fy % 100)] = lineFy.get(it)?.[fy] || 0;
          return acc;
        }, {}),
      }));

      return { ok: true, contract, items: itemsWithFy, fy_list: fyList.map(y => ({ fy: y, label: "FY" + (y % 100) })) };
    }

    // ── contract-invoices ────────────────────────────────────────────────
    // Invoice lines sold under a contract: hoa_don_bovattu rows with the contract's so_hd, the key
    // the sold quantities use. in_contract is false for a line whose ma_chung is not one of the
    // contract's items: such a line counts in no item's "Đã bán".
    case "contract-invoices": {
      const { ma_hd } = payload || {};
      if (!ma_hd) return { ok: false, error: "missing ma_hd" };

      const { data: contract, error: cErr } = await admin
        .schema("app_contract").from("contract_contracts")
        .select("ma_hd, so_hd, mien")
        .eq("ma_hd", ma_hd)
        .maybeSingle();
      if (cErr || !contract) return { ok: false, error: cErr?.message || "not_found" };
      if (perm.filterMien && !perm.filterMien.includes(contract.mien)) {
        return { ok: false, error: "no permission" };
      }
      if (!contract.so_hd) return { ok: true, so_hd: null, lines: [] };

      const { data: items, error: iErr } = await admin
        .schema("app_contract").from("contract_items")
        .select("ma_chung")
        .eq("ma_hd", ma_hd);
      if (iErr) return { ok: false, error: iErr.message };
      const itemCodes = new Set((items || []).map((it: any) => it.ma_chung).filter(Boolean));

      const PAGE = 1000; // PostgREST max_rows
      const lines: any[] = [];
      for (let from = 0; ; from += PAGE) {
        const { data, error } = await admin
          .schema("app_contract").from("hoa_don_bovattu")
          .select("id, ngay_tai_lieu, so_tai_lieu, so_eo, ma_chung, ma_vat_tu, san_pham, ten_vat_tu, don_vi, so_luong, tong_gia_ban, ten_nhan_vien")
          .eq("so_hd", contract.so_hd)
          .order("ngay_tai_lieu", { ascending: false })
          .order("so_tai_lieu", { ascending: true })
          .order("id", { ascending: true })
          .range(from, from + PAGE - 1);
        if (error) return { ok: false, error: error.message };
        for (const r of (data || []) as any[]) lines.push({ ...r, in_contract: itemCodes.has(r.ma_chung) });
        if (!data || data.length < PAGE) break;
      }

      return { ok: true, so_hd: contract.so_hd, lines };
    }

    // ── export-contracts ─────────────────────────────────────────────────
    case "export-contracts": {
      const { mien, bu, nhom_sp, status } = payload || {};

      const now = new Date();
      const mon = now.getMonth() + 1;
      const yr = now.getFullYear();
      const fyStart = mon >= 4 ? `${yr}-04-01` : `${yr - 1}-04-01`;
      const fyEnd = mon >= 4 ? `${yr + 1}-03-31` : `${yr}-03-31`;
      const today = now.toISOString().slice(0, 10);

      let filterMaHds: string[] | null = null;
      if (bu) {
        const buMaHds = await resolveBu(admin, bu);
        if (buMaHds.length === 0) return { ok: true, rows: [] };
        filterMaHds = buMaHds;
      }
      if (nhom_sp) {
        const nhomMaHds = await resolveNhomSp(admin, nhom_sp);
        if (nhomMaHds.length === 0) return { ok: true, rows: [] };
        if (filterMaHds) {
          const nhomSet = new Set(nhomMaHds);
          filterMaHds = filterMaHds.filter(id => nhomSet.has(id));
          if (filterMaHds.length === 0) return { ok: true, rows: [] };
        } else {
          filterMaHds = nhomMaHds;
        }
      }

      let q = admin
        .schema("app_contract").from("contract_expiry_view")
        .select("*")
        .eq("is_ngoai_khoa", true)
        .limit(5000);

      if (perm.filterMien) q = q.in("mien", perm.filterMien);
      if (mien) q = q.eq("mien", mien);
      if (filterMaHds) q = q.in("ma_hd", filterMaHds);

      if (status === "ky_moi") q = q.gte("ngay_ky", fyStart);
      else if (status === "con_han") q = q.lt("ngay_ky", fyStart).gt("thoi_han", fyEnd);
      else if (status === "sap_het") q = q.lt("ngay_ky", fyStart).gte("thoi_han", today).lte("thoi_han", fyEnd);
      else if (status === "het_han") q = q.lt("ngay_ky", fyStart).gte("thoi_han", fyStart).lt("thoi_han", today);

      q = q.order("ten_kh").order("ngay_ky");

      const { data: contracts, error: cErr } = await q;
      if (cErr) return { ok: false, error: cErr.message };
      if (!contracts?.length) return { ok: true, rows: [] };

      const maHdList = contracts.map((c: any) => c.ma_hd);
      const allItems: any[] = [];
      for (let i = 0; i < maHdList.length; i += 50) {
        const { data } = await admin
          .schema("app_contract").from("contract_items_remaining_view")
          .select("*")
          .in("ma_hd", maHdList.slice(i, i + 50));
        if (data) allItems.push(...data);
      }

      const chungMap = await getNhomByMaChung(admin, allItems.map((it: any) => it.ma_chung));
      const lookupNhom = (item: any): string => (item.ma_chung && chungMap[item.ma_chung]) || "";

      // Sold quantity per fiscal year, keyed so_hd → variant → fy (same numbers as contract-detail).
      const soHdList = [...new Set(contracts.map((c: any) => c.so_hd).filter(Boolean))] as string[];
      const fySold: Record<string, Record<string, Record<number, number>>> = {};
      const PAGE = 1000; // PostgREST max_rows
      for (let i = 0; i < soHdList.length; i += 200) {
        const batch = soHdList.slice(i, i + 200);
        for (let from = 0; ; from += PAGE) {
          const { data, error } = await admin
            .rpc("fn_sold_by_fy_multi", { p_so_hd: batch })
            .range(from, from + PAGE - 1);
          if (error) return { ok: false, error: error.message };
          for (const r of (data || []) as any[]) {
            ((fySold[r.so_hd] ??= {})[soldKey(r.ma_chung, r.ma_ncc)] ??= {})[r.fy] = Number(r.sold) || 0;
          }
          if (!data || data.length < PAGE) break;
        }
      }

      // A contract shows the fiscal years from its signing to its expiry, as on the web page;
      // the export has one column per fiscal year any contract spans, 0 where it does not.
      const getFy = (d: string | null) => {
        if (!d) return null;
        const dt = new Date(d);
        return dt.getMonth() >= 3 ? dt.getFullYear() : dt.getFullYear() - 1;
      };
      const spans: Record<string, [number, number] | null> = {};
      let fyMin = Infinity, fyMax = -Infinity;
      for (const c of contracts) {
        const a = getFy(c.ngay_ky), b = getFy(c.thoi_han);
        spans[c.ma_hd] = a != null && b != null && a <= b ? [a, b] : null;
        if (spans[c.ma_hd]) { fyMin = Math.min(fyMin, a!); fyMax = Math.max(fyMax, b!); }
      }
      const fyList: number[] = [];
      for (let y = fyMin; y <= fyMax; y++) fyList.push(y);

      const cMap: Record<string, any> = {};
      for (const c of contracts) cMap[c.ma_hd] = c;

      const lineFy = fillLinesByFy(
        allItems,
        (it) => it.ma_hd + "\u0000" + soldKey(it.ma_chung, it.ma_ncc),
        (it) => {
          const soHd = cMap[it.ma_hd]?.so_hd;
          return soHd && it.ma_chung ? fySold[soHd]?.[soldKey(it.ma_chung, it.ma_ncc)] : undefined;
        },
      );

      const rows = allItems.map((it: any) => {
        const c = cMap[it.ma_hd] || {};
        const span = spans[it.ma_hd];
        const sold = lineFy.get(it) || {};
        const fy_sold: Record<string, number> = {};
        for (const fy of fyList) {
          fy_sold["fy" + (fy % 100)] = span && fy >= span[0] && fy <= span[1] ? sold[fy] || 0 : 0;
        }
        return {
          fy_sold,
          loai_bv: c.loai_bv || "",
          ten_kh: c.ten_kh,
          so_hd: c.so_hd,
          ngay_ky: c.ngay_ky,
          thoi_han: c.thoi_han,
          ten_ps: c.ten_ps,
          ma_chung: it.ma_chung,
          ma_ncc: it.ma_ncc,
          ten_hang_hoa: it.ten_hang_hoa,
          don_gia: it.don_gia,
          nhom_sp: lookupNhom(it),
          so_luong_hd: it.so_luong_hd,
          so_luong_da_ban: it.so_luong_da_ban || 0,
          so_luong_con_lai: it.so_luong_con_lai || 0,
        };
      });

      return { ok: true, rows, fy_list: fyList.map(y => ({ fy: y, label: "FY" + (y % 100) })) };
    }

    // ── get-alerts ───────────────────────────────────────────────────────
    case "get-alerts": {
      const { data: cfgRows } = await admin.schema("app_contract").from("contract_alert_config").select("key, value");
      const cfg: Record<string, any> = {};
      for (const r of cfgRows || []) cfg[r.key] = r.value;

      const warnDays = cfg.contract_warn_days || [30, 15];
      const qtyPct = cfg.quantity_warn_pct ?? 80;
      const maxWarn = Math.max(...warnDays);
      const todayStr = new Date().toISOString().slice(0, 10);

      // Run expiry + quantity queries in parallel
      let eq = admin
        .schema("app_contract").from("contract_expiry_view")
        .select("*")
        .eq("is_ngoai_khoa", true)
        .gte("days_remaining", 0)
        .lte("days_remaining", maxWarn)
        .order("days_remaining", { ascending: true });
      if (perm.filterMien) eq = eq.in("mien", perm.filterMien);

      const [{ data: expiryRaw }, quantity] = await Promise.all([
        eq,
        getQuantityAlerts(admin, { today: todayStr, pct: qtyPct, filterMien: perm.filterMien }),
      ]);

      const expiry = (expiryRaw || []).map(c => ({
        ...c,
        level: c.days_remaining <= Math.min(...warnDays) ? "critical" : "warning",
      }));

      return { ok: true, expiry, quantity, quantity_warn_pct: qtyPct };
    }

    // ── dashboard-summary ────────────────────────────────────────────────
    case "dashboard-summary": {
      const { mien, bu, nhom_sp } = payload || {};

      // Fiscal year boundaries (April → March)
      const now = new Date();
      const month = now.getMonth() + 1;
      const year = now.getFullYear();
      const fyStart = month >= 4 ? `${year}-04-01` : `${year - 1}-04-01`;
      const fyEnd = month >= 4 ? `${year + 1}-03-31` : `${year}-03-31`;
      const today = now.toISOString().slice(0, 10);

      // Phase 1: run independent queries in parallel
      const [cfgResult, buMaHds, nhomMaHds, buListRes, nhomSpList, lastInvRes] = await Promise.all([
        admin.schema("app_contract").from("contract_alert_config").select("key, value"),
        bu ? resolveBu(admin, bu) : Promise.resolve(null),
        nhom_sp ? resolveNhomSp(admin, nhom_sp) : Promise.resolve(null),
        getBuList(),
        getNhomSpList(admin, bu),
        admin.schema("app_contract").from("hoa_don_bovattu").select("ngay_tai_lieu").order("ngay_tai_lieu", { ascending: false }).limit(1),
      ]);

      const cfg: Record<string, any> = {};
      for (const r of cfgResult.data || []) cfg[r.key] = r.value;
      const warnDays = cfg.contract_warn_days || [30, 15];
      const qtyPct = cfg.quantity_warn_pct ?? 80;
      const maxWarn = Math.max(...warnDays);

      // Build filterMaHdSet from BU/nhom_sp results
      let filterMaHdSet: Set<string> | null = null;
      if (buMaHds) filterMaHdSet = new Set(buMaHds);
      if (nhomMaHds) {
        if (filterMaHdSet) {
          const nhomSet = new Set(nhomMaHds);
          filterMaHdSet = new Set([...filterMaHdSet].filter(id => nhomSet.has(id)));
        } else {
          filterMaHdSet = new Set(nhomMaHds);
        }
      }

      // Phase 2: run data queries in parallel (all deps resolved)
      let allQ = admin.schema("app_contract").from("contract_expiry_view")
        .select("ma_hd, ngay_ky, thoi_han")
        .eq("is_ngoai_khoa", true)
        .or(`and(thoi_han.gte.${fyStart},ngay_ky.lt.${fyStart}),ngay_ky.gte.${fyStart}`)
        .limit(5000);
      if (perm.filterMien) allQ = allQ.in("mien", perm.filterMien);
      if (mien) allQ = allQ.eq("mien", mien);

      let eq = admin
        .schema("app_contract").from("contract_expiry_view")
        .select("*")
        .eq("is_ngoai_khoa", true)
        .gte("days_remaining", 0)
        .lte("days_remaining", maxWarn)
        .order("days_remaining", { ascending: true })
        .limit(filterMaHdSet ? 500 : 10);
      if (perm.filterMien) eq = eq.in("mien", perm.filterMien);
      if (mien) eq = eq.eq("mien", mien);

      const [allContractsRes, rawExpiryRes, quantityAlerts] = await Promise.all([
        allQ,
        eq,
        getQuantityAlerts(admin, {
          today,
          pct: qtyPct,
          filterMien: perm.filterMien,
          mien,
          maHds: filterMaHdSet ? [...filterMaHdSet] : null,
        }),
      ]);
      const allContracts = allContractsRes.data;
      const rawExpiry = rawExpiryRes.data;

      // KPI counts
      let conHan = 0, sapHet = 0, hetHan = 0, kyMoi = 0;
      for (const c of allContracts || []) {
        if (filterMaHdSet && !filterMaHdSet.has(c.ma_hd)) continue;
        if (c.ngay_ky && c.ngay_ky >= fyStart) {
          kyMoi++;
        } else if (c.thoi_han && c.thoi_han >= fyStart) {
          if (c.thoi_han > fyEnd) conHan++;
          else if (c.thoi_han >= today) sapHet++;
          else hetHan++;
        }
      }

      const expiryAlerts = filterMaHdSet
        ? (rawExpiry || []).filter((c: any) => filterMaHdSet!.has(c.ma_hd)).slice(0, 10)
        : (rawExpiry || []).slice(0, 10);

      const lastInvoiceDate = lastInvRes.data?.[0]?.ngay_tai_lieu || null;

      return {
        ok: true,
        total_contracts: conHan + sapHet + hetHan + kyMoi,
        con_han_count: conHan,
        sap_het_han_count: sapHet,
        het_han_count: hetHan,
        ky_moi_count: kyMoi,
        max_warn_days: maxWarn,
        fy_label: fyStart.slice(0, 4) + "–" + fyEnd.slice(0, 4),
        bu_list: buListRes,
        nhom_sp_list: nhomSpList,
        expiry_alerts: expiryAlerts,
        quantity_alerts: quantityAlerts,
        quantity_warn_pct: qtyPct,
        last_invoice_date: lastInvoiceDate,
      };
    }

    // ── get-config ───────────────────────────────────────────────────────
    case "get-config": {
      const { data } = await admin.schema("app_contract").from("contract_alert_config").select("key, value");
      const config: Record<string, any> = {};
      for (const r of data || []) config[r.key] = r.value;
      return { ok: true, config };
    }

    // ── update-config (admin only) ───────────────────────────────────────
    case "update-config": {
      if (perm.role !== "admin") return { ok: false, error: "no permission" };
      const { config } = payload || {};
      if (!config || typeof config !== "object") return { ok: false, error: "missing config" };

      for (const [key, value] of Object.entries(config)) {
        const { error } = await admin
          .schema("app_contract").from("contract_alert_config")
          .upsert({ key, value: JSON.parse(JSON.stringify(value)), updated_at: new Date().toISOString(), updated_by: session.username });
        if (error) return { ok: false, error: error.message };
      }
      return { ok: true };
    }

    default:
      return { ok: false, error: `unknown action: ${action}` };
  }
}

// ─── Entry point ─────────────────────────────────────────────────────────
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ ok: false, error: "method" }, 405);

  const secret = Deno.env.get("TOKEN_SECRET");
  if (!secret) return json({ ok: false, error: "TOKEN_SECRET chua duoc set" }, 500);

  let body: any;
  try { body = await req.json(); } catch { return json({ ok: false, error: "bad_body" }, 400); }

  const { action, token, payload } = body ?? {};
  if (!action) return json({ ok: false, error: "missing action" }, 400);

  const session = await verifyToken(token, secret);
  if (!session) return json({ ok: false, error: "unauthorized" }, 401);

  const admin = createClient(
    Deno.env.get("SUPABASE_URL") ?? "",
    (Deno.env.get("SERVICE_KEY") || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")) ?? "",
  );

  // Token còn hạn chưa đủ: tài khoản bị khoá (shared.users.active = false) phải mất quyền ngay.
  const { data: dbUser, error: userErr } = await admin
    .schema("shared").from("users")
    .select("active")
    .eq("username", session.username)
    .maybeSingle();
  if (userErr) return json({ ok: false, error: "server_error" }, 500);
  if (!dbUser || dbUser.active === false) return json({ ok: false, error: "unauthorized" }, 401);

  const perm = getPermission(session);

  try {
    const result = await handleAction(action, payload || {}, session, perm, admin);
    return json(result);
  } catch (err) {
    return json({ ok: false, error: (err as Error).message }, 500);
  }
});
