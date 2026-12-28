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
      .schema("app_contract").from("contract_items_all")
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

// ─── Bán ngoài HĐ ────────────────────────────────────────────────────────
const OUTSIDE_LOAI = ["ngoai_hd", "so_hd_chua_co", "khong_so_hd", "khong_ma_chung"] as const;
type OutsideLoai = (typeof OUTSIDE_LOAI)[number];

/** invoice_adjustments scope of a group, and the actions allowed on it. */
const OUTSIDE_RULES: Record<OutsideLoai, { scope: string; actions: string[] }> = {
  ngoai_hd: { scope: "contract_code", actions: ["add_item", "to_item", "to_contract", "ignore"] },
  so_hd_chua_co: { scope: "so_hd", actions: ["to_contract", "pending_contract", "ignore"] },
  khong_so_hd: { scope: "customer", actions: ["to_contract", "ignore"] },
  khong_ma_chung: { scope: "contract_text", actions: ["to_item", "ignore"] },
};

/** Reads every row of a query, past PostgREST's 1000-row cap. */
async function readAll(query: (from: number, to: number) => any): Promise<any[]> {
  const PAGE = 1000;
  const out: any[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await query(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    out.push(...(data || []));
    if (!data || data.length < PAGE) break;
  }
  return out;
}

/** A line telling the admin what to check first in a group. */
function outsideHint(loai: string, g: any): string {
  const n = Number(g.so_sp_hd) || 0;
  const nKh = Number(g.so_hd_cua_kh) || 0;
  if (loai === "ngoai_hd") {
    return n <= 5 ? `HĐ chỉ có ${n} sản phẩm: có thể nhập thiếu` : `Mã chưa có trong ${n} sản phẩm của HĐ`;
  }
  if (loai === "so_hd_chua_co") {
    const pl = /^PL\s*0*(\d+)/i.exec(String(g.so_hd || "").trim());
    if (pl) return `Phụ lục ${pl[1]}: HĐ gốc chưa có trong danh sách`;
    return nKh ? `Khách có ${nKh} HĐ trong danh sách` : "Khách chưa có HĐ nào trong danh sách";
  }
  if (loai === "khong_so_hd") {
    if (String(g.ma_kh || "").toUpperCase().startsWith("KL")) return "Khách lẻ: thường là bán không theo HĐ";
    return nKh ? `Khách có ${nKh} HĐ trong danh sách` : "Khách chưa có HĐ nào trong danh sách";
  }
  return /dịch vụ/i.test(String(g.san_pham || "")) ? "Dịch vụ: thường không tính vào HĐ" : "Dòng không có mã chung";
}

async function contractsByMaHd(admin: SupabaseClient, maHds: (string | null)[]): Promise<Record<string, any>> {
  const list = [...new Set(maHds.filter(Boolean))] as string[];
  const out: Record<string, any> = {};
  for (let i = 0; i < list.length; i += 100) {
    const { data } = await admin
      .schema("app_contract").from("contract_contracts_gop")
      .select("ma_hd, so_hd, ma_kh, ten_kh, ngay_ky, thoi_han, mien, ma_kh_goc, ten_kh_goc")
      .in("ma_hd", list.slice(i, i + 100));
    for (const c of data || []) out[c.ma_hd] = c;
  }
  return out;
}

async function handleOutside(action: string, payload: any, session: Session, admin: SupabaseClient) {
  const loai = payload.loai as OutsideLoai;
  if (["outside-groups", "outside-group-detail", "outside-adjust"].includes(action) && !OUTSIDE_LOAI.includes(loai)) {
    return { ok: false, error: "loai không hợp lệ" };
  }

  switch (action) {
    case "outside-summary": {
      const [{ data: sum, error }, { data: adj, error: aErr }, { data: last }] = await Promise.all([
        admin.rpc("fn_outside_summary"),
        admin.schema("app_contract").from("invoice_adjustments").select("action").is("deleted_at", null),
        admin.schema("app_contract").from("hoa_don_bovattu").select("ngay_tai_lieu").order("ngay_tai_lieu", { ascending: false }).limit(1),
      ]);
      if (error || aErr) return { ok: false, error: (error || aErr)!.message };
      const decided = { adjusted: 0, ignored: 0 };
      for (const a of (adj || []) as any[]) {
        if (a.action === "ignore") decided.ignored++;
        else decided.adjusted++;
      }
      return { ok: true, categories: sum || [], decided, last_invoice_date: last?.[0]?.ngay_tai_lieu ?? null };
    }

    case "outside-groups": {
      const { search = "", sort = "money", validity = "", page = 1, page_size = 20 } = payload;
      const groups = await readAll((from, to) => admin.rpc("fn_outside_groups", { p_loai: loai }).range(from, to));
      // Contracts of every group: the validity filter needs their end dates.
      const cMap = await contractsByMaHd(admin, groups.map((g) => g.ma_hd));
      const today = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10); // Vietnam day
      const isExpired = (g: any) => {
        const end = cMap[g.ma_hd]?.thoi_han;
        return end ? String(end).slice(0, 10) < today : null;
      };
      const words = String(search).toLowerCase().split(/\s+/).filter(Boolean);
      const shown = groups
        .filter((g) => {
          const c = cMap[g.ma_hd];
          const text = [g.so_hd, g.ma_hd, g.ma_hd_hoa_don, g.ma_kh, g.ten_kh, g.ma_chung, g.san_pham, g.nhom_san_pham, g.key1, g.key2,
            c?.ma_kh, c?.ten_kh, c?.ma_kh_goc, c?.ten_kh_goc]
            .filter(Boolean).join(" ").toLowerCase();
          if (!words.every((w) => text.includes(w))) return false;
          if (validity === "con_han") return isExpired(g) === false;
          if (validity === "het_han") return isExpired(g) === true;
          return true;
        })
        .sort((a, b) =>
          sort === "recent"
            ? String(b.den_ngay).localeCompare(String(a.den_ngay)) || Number(b.tong_gia_ban) - Number(a.tong_gia_ban)
            : Number(b.tong_gia_ban) - Number(a.tong_gia_ban));
      const rows = shown.slice((page - 1) * page_size, page * page_size);
      return {
        ok: true,
        total: shown.length,
        data: rows.map((g) => ({ ...g, contract: g.ma_hd ? cMap[g.ma_hd] ?? null : null, hint: outsideHint(loai, g) })),
      };
    }

    case "outside-group-detail": {
      const { key1, key2 = "" } = payload;
      if (!key1) return { ok: false, error: "missing key1" };
      const lines = await readAll((from, to) =>
        admin.schema("app_contract").from("invoice_lines_eff")
          .select("id, ngay_tai_lieu, so_tai_lieu, so_eo, so_hd, ma_hd_hoa_don, ma_kh, ten_kh, ma_chung, ma_vat_tu, san_pham, ten_vat_tu, don_vi, so_luong, tong_gia_ban, ten_nhan_vien, ma_hd_eff")
          .eq("loai", loai).eq("key1", key1).eq("key2", key2).is("da_xu_ly", null)
          .order("ngay_tai_lieu", { ascending: false }).order("id", { ascending: true })
          .range(from, to));
      const maHd = loai === "ngoai_hd" || loai === "khong_ma_chung" ? key1 : null;
      // Contracts of the whole hospital: a branch's invoice may belong to a head office contract.
      let maKh: string | null = lines[0]?.ma_kh ?? null;
      if (maKh) {
        const { data: head, error } = await admin.schema("app_contract")
          .rpc("fn_ma_kh_gop", { p_ma_kh: maKh, p_tu: lines[lines.length - 1].ngay_tai_lieu, p_den: lines[0].ngay_tai_lieu });
        if (error) return { ok: false, error: error.message };
        maKh = head ?? maKh;
      }
      const [contract, items, candidates] = await Promise.all([
        maHd
          ? admin.schema("app_contract").from("contract_contracts_gop").select("ma_hd, so_hd, ma_kh, ten_kh, ngay_ky, thoi_han, mien, ma_kh_goc, ten_kh_goc").eq("ma_hd", maHd).maybeSingle()
          : Promise.resolve({ data: null }),
        maHd
          ? admin.schema("app_contract").from("contract_items_remaining_view").select("id, ma_chung, ma_ncc, ten_hang_hoa, so_luong_hd, so_luong_con_lai, don_gia").eq("ma_hd", maHd).order("id", { ascending: true })
          : Promise.resolve({ data: [] }),
        maKh
          ? admin.schema("app_contract").from("contract_contracts_gop").select("ma_hd, so_hd, ma_kh, ten_kh, ngay_ky, thoi_han, ma_kh_goc, ten_kh_goc").eq("ma_kh", maKh).order("ngay_ky", { ascending: false, nullsFirst: false }).limit(30)
          : Promise.resolve({ data: [] }),
      ]);
      return {
        ok: true,
        lines,
        contract: (contract as any).data ?? null,
        items: (items as any).data ?? [],
        candidates: ((candidates as any).data ?? []).filter((c: any) => c.ma_hd !== maHd),
      };
    }

    case "outside-adjust": {
      const { key1, key2 = "", note } = payload;
      const act = String(payload.action || "");
      const rule = OUTSIDE_RULES[loai];
      if (!key1) return { ok: false, error: "missing key1" };
      if (!rule.actions.includes(act)) return { ok: false, error: "Cách điều chỉnh không hợp lệ" };

      const row: Record<string, unknown> = {
        scope: rule.scope, key1, key2, action: act,
        note: String(note ?? "").trim() || null, created_by: session.username,
      };

      if (act === "to_contract") {
        const { data: target } = await admin.schema("app_contract").from("contract_contracts")
          .select("ma_hd").eq("ma_hd", String(payload.target_ma_hd || "")).maybeSingle();
        if (!target) return { ok: false, error: "Không tìm thấy hợp đồng đích" };
        if (loai === "ngoai_hd" && target.ma_hd === key1) return { ok: false, error: "Hợp đồng đích trùng hợp đồng hiện tại" };
        row.target_ma_hd = target.ma_hd;
      } else if (act === "to_item") {
        const { data: item } = await admin.schema("app_contract").from("contract_items_all")
          .select("ma_chung, ma_ncc").eq("id", Number(payload.target_item_id)).eq("ma_hd", key1).maybeSingle();
        if (!item?.ma_chung) return { ok: false, error: "Không tìm thấy sản phẩm trong hợp đồng" };
        row.target_ma_chung = item.ma_chung;
        row.target_ma_ncc = item.ma_ncc;
      } else if (act === "add_item") {
        const sl = Number(payload.so_luong);
        if (!(sl > 0)) return { ok: false, error: "Nhập SL thầu lớn hơn 0" };
        const dg = Number(payload.don_gia);
        row.so_luong = sl;
        row.don_gia = Number.isFinite(dg) && dg >= 0 ? dg : 0;
        row.ten_hang_hoa = String(payload.ten_hang_hoa ?? "").trim() || null;
        row.target_ma_ncc = String(payload.ma_ncc ?? "").trim() || null;
      }

      // A customer's invoices without so_hd: only the invoices listed now, unless the rule is to
      // take the customer's later invoices too.
      let rows: Record<string, unknown>[] = [row];
      if (loai === "khong_so_hd" && !payload.apply_future) {
        const lines = await readAll((from, to) =>
          admin.schema("app_contract").from("invoice_lines_eff").select("so_tai_lieu")
            .eq("loai", loai).eq("key1", key1).is("da_xu_ly", null).range(from, to));
        const invoices = [...new Set(lines.map((l) => l.so_tai_lieu).filter(Boolean))] as string[];
        if (!invoices.length) return { ok: false, error: "Nhóm không còn hóa đơn nào" };
        rows = invoices.map((so) => ({ ...row, scope: "invoice", key1: so, key2: "" }));
      }

      const { error } = await admin.schema("app_contract").from("invoice_adjustments").insert(rows);
      if (error) {
        if (error.code === "23505") return { ok: false, error: "Nhóm này đã có điều chỉnh. Hoàn tác điều chỉnh cũ trước." };
        return { ok: false, error: error.message };
      }
      return { ok: true, saved: rows.length };
    }

    case "outside-adjustments": {
      const ignored = payload.status === "ignored";
      let q = admin.schema("app_contract").from("invoice_adjustments").select("*").is("deleted_at", null);
      q = ignored ? q.eq("action", "ignore") : q.neq("action", "ignore");
      const { data, error } = await q.order("created_at", { ascending: false }).limit(1000);
      if (error) return { ok: false, error: error.message };
      const rows = (data || []) as any[];
      const cMap = await contractsByMaHd(admin, [
        ...rows.filter((r) => r.scope === "contract_code" || r.scope === "contract_text").map((r) => r.key1),
        ...rows.map((r) => r.target_ma_hd),
      ]);
      const khIds = [...new Set(rows.filter((r) => r.scope === "customer").map((r) => r.key1))];
      const khMap: Record<string, string> = {};
      if (khIds.length) {
        const { data: kh } = await admin.schema("shared").from("dm_khach_hang").select("customer_id, customer_name").in("customer_id", khIds);
        for (const k of kh || []) khMap[k.customer_id] = k.customer_name;
      }
      return {
        ok: true,
        data: rows.map((r) => ({
          ...r,
          contract: cMap[r.key1] ?? null,
          target_contract: r.target_ma_hd ? cMap[r.target_ma_hd] ?? null : null,
          ten_kh: khMap[r.key1] ?? null,
        })),
      };
    }

    case "outside-undo": {
      const id = Number(payload.id);
      if (!id) return { ok: false, error: "missing id" };
      const { data, error } = await admin.schema("app_contract").from("invoice_adjustments")
        .update({ deleted_at: new Date().toISOString(), deleted_by: session.username })
        .eq("id", id).is("deleted_at", null).select("id");
      if (error) return { ok: false, error: error.message };
      if (!data?.length) return { ok: false, error: "Điều chỉnh không còn hiệu lực" };
      return { ok: true };
    }
  }
  return { ok: false, error: "unknown action" };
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
            q = q.or(`ma_hd.ilike.%${w}%,so_hd.ilike.%${w}%,ten_kh.ilike.%${w}%,ma_kh.ilike.%${w}%,ten_kh_goc.ilike.%${w}%,ma_kh_goc.ilike.%${w}%`);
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
        .schema("app_contract").from("contract_contracts_gop")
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
        .schema("app_contract").from("contract_items_all")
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

    // ── Bán ngoài HĐ (admin only) ────────────────────────────────────────
    // Invoice lines that count for no contract item, grouped as invoice_adjustments keys them
    // (migration 022), and the adjustments an admin records for the groups.
    case "outside-summary":
    case "outside-groups":
    case "outside-group-detail":
    case "outside-adjust":
    case "outside-adjustments":
    case "outside-undo": {
      if (perm.role !== "admin") return { ok: false, error: "Chỉ admin dùng được chức năng này" };
      return await handleOutside(action, payload || {}, session, admin);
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
        .eq("is_ngoai_khoa", true);

      if (perm.filterMien) q = q.in("mien", perm.filterMien);
      if (mien) q = q.eq("mien", mien);
      if (filterMaHds) q = q.in("ma_hd", filterMaHds);

      if (status === "ky_moi") q = q.gte("ngay_ky", fyStart);
      else if (status === "con_han") q = q.lt("ngay_ky", fyStart).gt("thoi_han", fyEnd);
      else if (status === "sap_het") q = q.lt("ngay_ky", fyStart).gte("thoi_han", today).lte("thoi_han", fyEnd);
      else if (status === "het_han") q = q.lt("ngay_ky", fyStart).gte("thoi_han", fyStart).lt("thoi_han", today);

      q = q.order("ten_kh").order("ngay_ky").order("ma_hd");

      const PAGE = 1000; // PostgREST max_rows
      const contracts: any[] = [];
      for (let from = 0; ; from += PAGE) {
        const { data, error } = await q.range(from, from + PAGE - 1);
        if (error) return { ok: false, error: error.message };
        contracts.push(...(data || []));
        if (!data || data.length < PAGE) break;
      }
      if (!contracts.length) return { ok: true, rows: [] };

      const maHdList = contracts.map((c: any) => c.ma_hd);
      const allItems: any[] = [];
      for (let i = 0; i < maHdList.length; i += 50) {
        for (let from = 0; ; from += PAGE) {
          const { data, error } = await admin
            .schema("app_contract").from("contract_items_remaining_view")
            .select("*")
            .in("ma_hd", maHdList.slice(i, i + 50))
            .order("id", { ascending: true })
            .range(from, from + PAGE - 1);
          if (error) return { ok: false, error: error.message };
          allItems.push(...(data || []));
          if (!data || data.length < PAGE) break;
        }
      }

      const chungMap = await getNhomByMaChung(admin, allItems.map((it: any) => it.ma_chung));
      const lookupNhom = (item: any): string => (item.ma_chung && chungMap[item.ma_chung]) || "";

      // Sold quantity per fiscal year, keyed so_hd → variant → fy (same numbers as contract-detail).
      const soHdList = [...new Set(contracts.map((c: any) => c.so_hd).filter(Boolean))] as string[];
      const fySold: Record<string, Record<string, Record<number, number>>> = {};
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

  // Token còn hạn chưa đủ: khoá tài khoản hoặc đổi quyền phải có hiệu lực ngay ở lượt gọi kế tiếp.
  // Vai trò, BU, miền, scope lấy từ shared.users hiện tại, không lấy theo token lúc đăng nhập.
  const { data: dbUser, error: userErr } = await admin
    .schema("shared").from("users")
    .select("active, role, bu, mien, scope, ho_va_ten")
    .eq("username", session.username)
    .maybeSingle();
  if (userErr) return json({ ok: false, error: "server_error" }, 500);
  if (!dbUser || dbUser.active === false) return json({ ok: false, error: "unauthorized" }, 401);
  session.role = String(dbUser.role || "").toLowerCase();
  session.bu = dbUser.bu ?? "";
  // Miền rỗng nghĩa là không giới hạn, nên thiếu thì về "MB" như lúc đăng nhập.
  session.mien = dbUser.mien || "MB";
  session.scope = dbUser.scope ?? "";
  session.ho_ten = dbUser.ho_va_ten || session.username;

  const perm = getPermission(session);

  try {
    const result = await handleAction(action, payload || {}, session, perm, admin);
    return json(result);
  } catch (err) {
    return json({ ok: false, error: (err as Error).message }, 500);
  }
});
