"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useMemo, useState } from "react";
import { AppShell, LoadingBlock, RefreshingBar } from "@/components/AppShell";
import { useAuth } from "@/components/AuthGate";
import { Badge } from "@/components/contractUi";
import { ChevronLeft, ChevronRight } from "@/components/icons";
import { PageLink } from "@/components/PageLink";
import { SearchBox } from "@/components/SearchBox";
import { api, errorMessage } from "@/lib/api";
import { fmtInt } from "@/lib/bids";
import { branchLabel, fmtDate, fmtMoney } from "@/lib/contracts";
import {
  ACTION_LABEL,
  fmtShortMoney,
  OUTSIDE_CATEGORIES,
  type Adjustment,
  type OutsideAction,
  type OutsideDetail,
  type OutsideGroup,
  type OutsideGroups,
  type OutsideLoai,
  type OutsideSummary,
} from "@/lib/outside";
import { useApi } from "@/lib/useApi";

const PAGE_SIZE = 20;
type Status = "open" | "adjusted" | "ignored";

export default function OutsidePage() {
  return (
    <Suspense>
      <AppShell module="hop-dong">
        <OutsideGate />
      </AppShell>
    </Suspense>
  );
}

function OutsideGate() {
  const { user } = useAuth();
  if (user.role !== "admin") {
    return (
      <div className="rounded-lg border border-slate-200 bg-white px-4 py-10 text-center text-[13px] text-slate-500">
        Chỉ admin xem được tab Bán ngoài HĐ.
      </div>
    );
  }
  return <OutsideView />;
}

function OutsideView() {
  const params = useSearchParams();
  const router = useRouter();
  const loai = (OUTSIDE_CATEGORIES.find((c) => c.loai === params.get("loai"))?.loai ?? "ngoai_hd") as OutsideLoai;
  const rawStatus = params.get("status");
  const status: Status = rawStatus === "adjusted" || rawStatus === "ignored" ? rawStatus : "open";
  const q = params.get("q") ?? "";
  const sort = params.get("sort") === "recent" ? "recent" : "money";
  const rawHl = params.get("hl");
  const validity = rawHl === "con_han" || rawHl === "het_han" ? rawHl : "";
  // Only these categories have a contract whose term can be shown and filtered on.
  const hasContract = loai === "ngoai_hd" || loai === "khong_ma_chung";
  const page = Math.max(1, Number(params.get("page")) || 1);
  // Bumped after a save or an undo, so every list reloads.
  const [version, setVersion] = useState(0);

  const summary = useApi<OutsideSummary>("outside-summary", { v: version }, "contract");

  const withParams = (changes: Record<string, string | undefined>) => {
    const next = new URLSearchParams(params);
    if (!("page" in changes)) next.delete("page");
    for (const [k, v] of Object.entries(changes)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    return `?${next.toString()}`;
  };

  const stat = (l: OutsideLoai) => summary.data?.categories.find((c) => c.loai === l);
  const openCount = stat(loai)?.so_nhom ?? 0;
  const statuses: { key: Status; label: string; count: number | undefined }[] = [
    { key: "open", label: "Chưa xử lý", count: summary.data ? openCount : undefined },
    { key: "adjusted", label: "Đã điều chỉnh", count: summary.data?.decided.adjusted },
    { key: "ignored", label: "Xác nhận ngoài HĐ", count: summary.data?.decided.ignored },
  ];

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-0 flex-1">
          <h1 className="text-[17px] font-bold text-slate-900">Bán ngoài hợp đồng</h1>
          <p className="mt-0.5 max-w-4xl text-[13px] leading-relaxed text-slate-600">
            Dòng hóa đơn không khớp sản phẩm nào của hợp đồng nên không được tính vào số Đã bán. Kiểm tra từng nhóm, rồi gán
            đúng hợp đồng / sản phẩm, bổ sung sản phẩm còn thiếu, hoặc xác nhận đây là bán ngoài hợp đồng.
          </p>
        </div>
        {summary.data?.last_invoice_date && (
          <span className="text-[12px] text-slate-500">Hóa đơn cập nhật đến {fmtDate(summary.data.last_invoice_date)}</span>
        )}
      </div>

      {summary.error && !summary.data ? (
        <LoadingBlock error={summary.error} />
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {OUTSIDE_CATEGORIES.map((c) => {
            const s = stat(c.loai);
            const on = c.loai === loai && status === "open";
            return (
              <button
                key={c.loai}
                type="button"
                onClick={() => router.push(withParams({ loai: c.loai, status: undefined, q: undefined }))}
                aria-pressed={on}
                className={`rounded-lg border bg-white px-3.5 py-3 text-left transition-colors ${on ? "border-blue-600 ring-1 ring-blue-600" : "border-slate-200 hover:border-slate-300"}`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[13px] font-semibold text-slate-900">{c.label}</span>
                  <span className="text-[11px] text-slate-500">{s ? `${fmtInt(s.so_nhom)} ${c.unit}` : "…"}</span>
                </div>
                <div className="mt-1.5 flex items-baseline gap-2">
                  <span className="text-[22px] font-bold text-slate-900">{s ? fmtShortMoney(s.tong_gia_ban) : "—"}</span>
                  <span className="text-[13px] text-slate-600">{s ? `${fmtInt(s.so_dong)} dòng` : ""}</span>
                </div>
                <div className="mt-1 text-[12px] leading-snug text-slate-500">{c.desc}</div>
              </button>
            );
          })}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {status === "open" && <SearchBox placeholder="Tìm số HĐ, khách hàng, mã / tên sản phẩm…" />}
        <div role="group" aria-label="Trạng thái" className="flex overflow-hidden rounded-md border border-slate-200 bg-white text-[13px]">
          {statuses.map((s, i) => (
            <button
              key={s.key}
              type="button"
              onClick={() => router.push(withParams({ status: s.key === "open" ? undefined : s.key, q: undefined }))}
              className={`px-3 py-1.5 ${i ? "border-l border-slate-200" : ""} ${s.key === status ? "bg-blue-600 text-white" : "text-slate-700 hover:bg-slate-50"}`}
            >
              {s.label}
              {s.count !== undefined && <span className="ml-1.5 tabular-nums opacity-80">{fmtInt(s.count)}</span>}
            </button>
          ))}
        </div>
        {status === "open" && (
          <select
            aria-label="Sắp xếp"
            value={sort}
            onChange={(e) => router.push(withParams({ sort: e.target.value === "money" ? undefined : e.target.value }))}
            className="rounded-md border border-slate-200 bg-white px-2 py-1.5 text-[13px] text-slate-700"
          >
            <option value="money">Thành tiền giảm dần</option>
            <option value="recent">Hóa đơn mới nhất</option>
          </select>
        )}
        {status === "open" && hasContract && (
          <select
            aria-label="Hiệu lực hợp đồng"
            value={validity}
            onChange={(e) => router.push(withParams({ hl: e.target.value || undefined }))}
            className="rounded-md border border-slate-200 bg-white px-2 py-1.5 text-[13px] text-slate-700"
          >
            <option value="">Hiệu lực HĐ: tất cả</option>
            <option value="con_han">HĐ còn hạn</option>
            <option value="het_han">HĐ hết hạn</option>
          </select>
        )}
      </div>

      {status === "open" ? (
        <OpenGroups
          key={`${loai}|${q}|${sort}|${hasContract ? validity : ""}|${page}`}
          loai={loai}
          q={q}
          sort={sort}
          validity={hasContract ? validity : ""}
          page={page}
          version={version}
          withParams={withParams}
          onSaved={() => setVersion((v) => v + 1)}
        />
      ) : (
        <AdjustmentList status={status} version={version} onUndone={() => setVersion((v) => v + 1)} />
      )}
    </div>
  );
}

// ── Open groups: list + detail panel ─────────────────────────────────────────

function OpenGroups({
  loai,
  q,
  sort,
  validity,
  page,
  version,
  withParams,
  onSaved,
}: {
  loai: OutsideLoai;
  q: string;
  sort: string;
  validity: string;
  page: number;
  version: number;
  withParams: (c: Record<string, string | undefined>) => string;
  onSaved: () => void;
}) {
  const cat = OUTSIDE_CATEGORIES.find((c) => c.loai === loai)!;
  const list = useApi<OutsideGroups>(
    "outside-groups",
    { loai, search: q, sort, validity, page, page_size: PAGE_SIZE, v: version },
    "contract",
  );
  const [selKey, setSelKey] = useState<string | null>(null);
  const rows = list.data?.data ?? [];
  const keyOf = (g: OutsideGroup) => `${g.key1}\u0000${g.key2}`;
  const sel = rows.find((g) => keyOf(g) === selKey) ?? rows[0] ?? null;
  const pages = list.data ? Math.max(1, Math.ceil(list.data.total / PAGE_SIZE)) : 1;
  const hasContract = loai === "ngoai_hd" || loai === "khong_ma_chung";

  if (!list.data) return <LoadingBlock error={list.error} />;

  const th = "px-3 py-2 text-[11px] font-semibold uppercase tracking-wide text-slate-500";
  return (
    <div className="flex flex-wrap items-start gap-4">
      <section className="min-w-0 flex-[999_1_640px] overflow-hidden rounded-lg border border-slate-200 bg-white">
        {list.loading && <RefreshingBar />}
        <div className="scroll-shadow overflow-x-auto">
          <table className="w-full table-fixed border-collapse text-[13px]">
            <thead>
              <tr className="bg-slate-50">
                <th className={`${th} w-[23%] text-left`}>{cat.col1}</th>
                <th className={`${th} w-[21%] text-left`}>{cat.col2}</th>
                {hasContract && <th className={`${th} w-[12%] text-left`}>Hiệu lực HĐ</th>}
                <th className={`${th} w-[7%] text-right`}>Hóa đơn</th>
                <th className={`${th} w-[7%] text-right`}>SL</th>
                <th className={`${th} w-[10%] text-right`}>Thành tiền</th>
                <th className={`${th} text-left`}>Gợi ý kiểm tra</th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 && (
                <tr>
                  <td colSpan={hasContract ? 7 : 6} className="px-3 py-10 text-center text-slate-400">
                    {q || validity ? "Không có nhóm nào khớp bộ lọc" : "Không còn nhóm nào cần xử lý"}
                  </td>
                </tr>
              )}
              {rows.map((g) => {
                const on = sel && keyOf(g) === keyOf(sel);
                const [c1, mid, c1s, c2, c2s] = groupCells(g);
                const td = `border-b border-slate-100 px-3 py-2 align-top ${on ? "bg-blue-50" : ""}`;
                return (
                  <tr key={keyOf(g)} onClick={() => setSelKey(keyOf(g))} className="cursor-pointer hover:bg-blue-50/50">
                    <td className={`${td} ${on ? "shadow-[inset_3px_0_0_#2563eb]" : ""}`}>
                      <button type="button" className="text-left font-semibold break-all text-slate-900">
                        {c1}
                      </button>
                      {mid && <div className="mt-0.5 text-[12px] font-medium text-slate-600">{mid}</div>}
                      <div className="mt-0.5 text-[12px] break-words text-slate-500">{c1s}</div>
                    </td>
                    <td className={td}>
                      <div className="break-words text-slate-900">{c2}</div>
                      <div className="mt-0.5 text-[12px] text-slate-500">{c2s}</div>
                    </td>
                    {hasContract && (
                      <td className={td}>
                        <ContractValidity group={g} />
                      </td>
                    )}
                    <td className={`${td} text-right tabular-nums`}>{fmtInt(g.so_hoa_don)}</td>
                    <td className={`${td} text-right tabular-nums`}>{fmtInt(Number(g.so_luong))}</td>
                    <td className={`${td} whitespace-nowrap text-right font-semibold tabular-nums`}>{fmtShortMoney(g.tong_gia_ban)}</td>
                    <td className={td}>
                      <span className="inline-block max-w-full rounded border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[12px] leading-snug break-words whitespace-normal text-amber-800">
                        {g.hint}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <nav className="flex items-center justify-between gap-2 border-t border-slate-100 px-3 py-2 text-[12px] text-slate-500" aria-label="Phân trang">
          <span>{fmtInt(list.data.total)} nhóm · điều chỉnh áp dụng cho cả nhóm, kể cả hóa đơn sau này</span>
          <span className="flex items-center gap-2">
            Trang {page} / {pages}
            <PageLink href={page > 1 ? withParams({ page: String(page - 1) }) : null} label="Trang trước">
              <ChevronLeft size={14} />
            </PageLink>
            <PageLink href={page < pages ? withParams({ page: String(page + 1) }) : null} label="Trang sau">
              <ChevronRight size={14} />
            </PageLink>
          </span>
        </nav>
      </section>

      {sel && <DetailPanel key={`${keyOf(sel)}#${version}`} group={sel} onSaved={onSaved} />}
    </div>
  );
}

/** Whether the group's contract is still in force, and whether it sold after the contract ended. */
function ContractValidity({ group }: { group: OutsideGroup }) {
  const end = group.contract?.thoi_han?.slice(0, 10);
  if (!end) return <span className="text-slate-400">—</span>;
  const today = new Date().toLocaleDateString("sv-SE"); // yyyy-mm-dd, local day
  const expired = end < today;
  const soldAfter = !!group.den_ngay && group.den_ngay.slice(0, 10) > end;
  return (
    <div>
      <Badge tone={expired ? "grey" : "blue"}>{expired ? "Hết hạn" : "Còn hạn"}</Badge>
      <div className="mt-0.5 text-[12px] text-slate-500">
        {expired ? "" : "đến "}
        {fmtDate(end)}
      </div>
      {soldAfter && (
        <div className="text-[12px] text-amber-700" title="Nhóm có hóa đơn ghi ngày sau ngày hợp đồng hết hạn">
          Bán sau ngày hết hạn
        </div>
      )}
    </div>
  );
}

/**
 * The group's two first columns: title, a middle line (the hospital code, between the contract
 * number and the hospital name), subtitle; then the second column's title and subtitle.
 */
function groupCells(g: OutsideGroup): [string, string, string, string, string] {
  const maKh = g.contract?.ma_kh || g.ma_kh || "";
  switch (g.loai) {
    case "ngoai_hd":
      return [
        g.contract?.so_hd || g.so_hd || g.key1,
        maKh,
        g.contract?.ten_kh || g.ten_kh || "",
        g.san_pham || "—",
        `${g.ma_chung ?? ""}${g.nhom_san_pham ? ` · ${g.nhom_san_pham}` : ""}`,
      ];
    case "so_hd_chua_co":
      return [g.key1, "", g.ma_hd_hoa_don ? `Mã HĐ trên hóa đơn: ${g.ma_hd_hoa_don}` : "", g.ten_kh || "—", g.ma_kh || ""];
    case "khong_so_hd":
      return [g.ten_kh || g.key1, "", g.key1, g.san_pham || "—", g.nhom_san_pham || ""];
    default:
      return [g.contract?.so_hd || g.so_hd || g.key1, maKh, g.contract?.ten_kh || g.ten_kh || "", g.key2 || "—", "Không có mã chung"];
  }
}

function DetailPanel({ group, onSaved }: { group: OutsideGroup; onSaved: () => void }) {
  const cat = OUTSIDE_CATEGORIES.find((c) => c.loai === group.loai)!;
  const detail = useApi<OutsideDetail>("outside-group-detail", { loai: group.loai, key1: group.key1, key2: group.key2 }, "contract");
  const d = detail.data;
  const [c1, , c1s, c2, c2s] = groupCells(group);

  const invoices = useMemo(() => {
    const map = new Map<string, { so: string; date: string | null; qty: number; money: number }>();
    for (const l of d?.lines ?? []) {
      const k = `${l.so_tai_lieu}\u0000${l.ngay_tai_lieu}`;
      const inv = map.get(k) ?? { so: l.so_tai_lieu ?? "—", date: l.ngay_tai_lieu, qty: 0, money: 0 };
      inv.qty += Number(l.so_luong) || 0;
      inv.money += Number(l.tong_gia_ban) || 0;
      map.set(k, inv);
    }
    return [...map.values()];
  }, [d]);
  const [allInvoices, setAllInvoices] = useState(false);

  const facts: [string, string][] = [];
  if (group.loai === "ngoai_hd" || group.loai === "khong_ma_chung") {
    facts.push(["Mã HĐ", group.key1]);
    if (d?.contract) facts.push(["Hiệu lực", `${fmtDate(d.contract.ngay_ky)} → ${fmtDate(d.contract.thoi_han)}`]);
    if (d?.contract?.ma_kh_goc && d.contract.ma_kh_goc !== d.contract.ma_kh) {
      facts.push(["Chi nhánh ký HĐ", `${d.contract.ten_kh_goc || "—"} (${d.contract.ma_kh_goc})`]);
    }
  }
  if (group.loai === "so_hd_chua_co") facts.push(["Mã HĐ trên hóa đơn", group.ma_hd_hoa_don || "—"], ["Mã khách hàng", group.ma_kh || "—"]);
  if (group.loai === "khong_so_hd") facts.push(["Mã khách hàng", group.key1], ["Sản phẩm bán nhiều nhất", group.san_pham || "—"]);
  facts.push(
    ["Đã bán", `${fmtInt(Number(group.so_luong))} · ${fmtShortMoney(group.tong_gia_ban)}`],
    ["Thời gian", `${fmtDate(group.tu_ngay)} → ${fmtDate(group.den_ngay)}`],
  );

  return (
    <aside className="min-w-0 flex-[1_1_400px] overflow-hidden rounded-lg border border-slate-200 bg-white" aria-label="Chi tiết và điều chỉnh">
      <div className="border-b border-slate-100 px-4 py-3">
        <span className="inline-block rounded border border-blue-200 bg-blue-50 px-1.5 py-px text-[11px] font-semibold text-blue-700">{cat.label}</span>
        <h2 className="mt-2 text-[15px] font-bold break-all text-slate-900">{c1}</h2>
        <div className="text-[13px] text-slate-600">
          {group.loai === "ngoai_hd" || group.loai === "khong_ma_chung" ? `${c2} · ${c2s}` : c1s}
        </div>
      </div>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-2.5 border-b border-slate-100 px-4 py-3">
        {facts.map(([k, v]) => (
          <div key={k}>
            <dt className="text-[11px] uppercase tracking-wide text-slate-500">{k}</dt>
            <dd className="mt-0.5 break-words text-[13px] text-slate-900">{v}</dd>
          </div>
        ))}
      </dl>

      <div className="border-b border-slate-100 px-4 py-3">
        <div className="mb-1.5 flex items-baseline justify-between">
          <h3 className="text-[12px] font-semibold text-slate-700">{allInvoices ? "Các hóa đơn" : "Hóa đơn gần nhất"}</h3>
          {invoices.length > 3 && (
            <button type="button" onClick={() => setAllInvoices((x) => !x)} className="text-[12px] text-blue-700 hover:underline">
              {allInvoices ? "Thu gọn" : `Xem tất cả ${fmtInt(invoices.length)} hóa đơn`}
            </button>
          )}
        </div>
        {!d ? (
          <div className={`py-3 text-[12px] ${detail.error ? "text-red-600" : "text-slate-400"}`}>
            {detail.error ? `Lỗi: ${detail.error}` : "Đang tải hóa đơn…"}
          </div>
        ) : (
          <div className={allInvoices ? "max-h-72 overflow-y-auto" : ""}>
            {(allInvoices ? invoices : invoices.slice(0, 3)).map((inv) => (
              <div key={`${inv.so}${inv.date}`} className="flex gap-2.5 border-t border-slate-100 py-1.5 text-[12px]">
                <span className="w-[72px] shrink-0 text-slate-500">{fmtDate(inv.date)}</span>
                <span className="min-w-0 flex-1 font-medium">{inv.so}</span>
                <span className="w-16 text-right text-slate-600">SL {fmtInt(inv.qty)}</span>
                <span className={`w-[72px] text-right font-medium ${inv.money < 0 ? "text-red-700" : "text-slate-900"}`}>
                  {fmtShortMoney(inv.money)}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      {d && <AdjustForm group={group} detail={d} invoiceCount={invoices.length} onSaved={onSaved} />}
    </aside>
  );
}

function AdjustForm({
  group,
  detail,
  invoiceCount,
  onSaved,
}: {
  group: OutsideGroup;
  detail: OutsideDetail;
  invoiceCount: number;
  onSaved: () => void;
}) {
  const cat = OUTSIDE_CATEGORIES.find((c) => c.loai === group.loai)!;
  const [action, setAction] = useState<OutsideAction>(cat.actions[0].action);
  const [itemId, setItemId] = useState<number | null>(null);
  const [targetHd, setTargetHd] = useState("");
  const [soLuong, setSoLuong] = useState("");
  const [donGia, setDonGia] = useState("");
  const [tenHang, setTenHang] = useState(group.san_pham ?? "");
  const [maNcc, setMaNcc] = useState("");
  const [applyFuture, setApplyFuture] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const items = detail.items.filter((it) => it.ma_chung && it.ma_chung.toUpperCase() !== "IMPLANT").concat(
    detail.items.filter((it) => it.ma_chung?.toUpperCase() === "IMPLANT"),
  );

  async function save() {
    setError(null);
    const payload: Record<string, unknown> = { loai: group.loai, key1: group.key1, key2: group.key2, action, note };
    if (action === "to_item") {
      if (!itemId) return setError("Chọn một sản phẩm của hợp đồng");
      payload.target_item_id = itemId;
    }
    if (action === "to_contract") {
      if (!targetHd.trim()) return setError("Chọn hoặc nhập mã hợp đồng đích");
      payload.target_ma_hd = targetHd.trim();
    }
    if (action === "add_item") {
      if (!(Number(soLuong) > 0)) return setError("Nhập SL thầu lớn hơn 0");
      Object.assign(payload, { so_luong: Number(soLuong), don_gia: Number(donGia) || 0, ten_hang_hoa: tenHang, ma_ncc: maNcc });
    }
    if (group.loai === "khong_so_hd") payload.apply_future = applyFuture;
    setBusy(true);
    try {
      await api("outside-adjust", payload, "contract");
      onSaved();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const input = "mt-1 block w-full rounded-md border border-slate-300 px-2 py-1.5 text-[13px] outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100";
  return (
    <form
      className="flex flex-col gap-2 px-4 py-3"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <h3 className="text-[12px] font-semibold text-slate-700">Điều chỉnh</h3>
      {cat.actions.map((a) => (
        <label
          key={a.action}
          className={`flex cursor-pointer items-start gap-2 rounded-md border px-2.5 py-2 ${a.action === action ? "border-blue-300 bg-blue-50" : "border-slate-200 bg-white"}`}
        >
          <input type="radio" name="action" checked={a.action === action} onChange={() => setAction(a.action)} className="mt-0.5" />
          <span>
            <span className="block text-[13px] font-semibold text-slate-900">{a.label}</span>
            <span className="mt-0.5 block text-[12px] leading-snug text-slate-500">{a.desc}</span>
          </span>
        </label>
      ))}

      {action === "add_item" && (
        <div className="grid grid-cols-2 gap-2 text-[12px] text-slate-600">
          <label className="col-span-2">
            Tên hàng
            <input value={tenHang} onChange={(e) => setTenHang(e.target.value)} className={input} />
          </label>
          <label>
            SL thầu
            <input inputMode="decimal" value={soLuong} onChange={(e) => setSoLuong(e.target.value)} placeholder={`Đã bán ${fmtInt(Number(group.so_luong))}`} className={input} />
          </label>
          <label>
            Đơn giá
            <input inputMode="decimal" value={donGia} onChange={(e) => setDonGia(e.target.value)} placeholder="Theo hợp đồng gốc" className={input} />
          </label>
          <label className="col-span-2">
            Mã NCC (không bắt buộc)
            <input value={maNcc} onChange={(e) => setMaNcc(e.target.value)} className={input} />
          </label>
          <p className="col-span-2 text-[11px] text-slate-500">Thêm mã {group.key2} vào HĐ. Dòng bổ sung được giữ khi nhập lại danh sách hợp đồng.</p>
        </div>
      )}

      {action === "to_item" && (
        <Picker title={`Sản phẩm trong HĐ ${detail.contract?.so_hd ?? group.key1}`} empty="Hợp đồng chưa có sản phẩm nào">
          {items.map((it) => (
            <PickRow key={it.id} name="item" checked={itemId === it.id} onChange={() => setItemId(it.id)}>
              <span className="block break-all text-slate-900">
                {it.ma_chung} · {it.ten_hang_hoa || "—"}
              </span>
              <span className="block text-slate-500">
                SL thầu {fmtInt(Number(it.so_luong_hd) || 0)} · còn {fmtInt(Number(it.so_luong_con_lai) || 0)} · {fmtMoney(it.don_gia)}
              </span>
            </PickRow>
          ))}
        </Picker>
      )}

      {action === "to_contract" && (
        <>
          <Picker title="Hợp đồng của cùng khách hàng" empty="Khách hàng chưa có HĐ nào khác trong danh sách">
            {detail.candidates.map((c) => (
              <PickRow key={c.ma_hd} name="hd" checked={targetHd === c.ma_hd} onChange={() => setTargetHd(c.ma_hd)}>
                <span className="block break-all text-slate-900">{c.so_hd || c.ma_hd}</span>
                <span className="block text-slate-500">
                  {c.ma_hd} · Ký {fmtDate(c.ngay_ky)} · hết hạn {fmtDate(c.thoi_han)}
                </span>
                {branchLabel(c) && <span className="block text-slate-500">{branchLabel(c)}</span>}
              </PickRow>
            ))}
          </Picker>
          <label className="text-[12px] text-slate-600">
            Hoặc nhập mã HĐ
            <input value={targetHd} onChange={(e) => setTargetHd(e.target.value)} placeholder="HDB.A06.0326.002" className={input} />
          </label>
        </>
      )}

      {group.loai === "khong_so_hd" && (
        <label className="flex items-center gap-2 text-[12px] text-slate-700">
          <input type="checkbox" checked={applyFuture} onChange={(e) => setApplyFuture(e.target.checked)} />
          Áp dụng cho mọi hóa đơn không ghi số HĐ của khách này, kể cả sau này (bỏ chọn: chỉ {fmtInt(invoiceCount)} hóa đơn
          hiện có)
        </label>
      )}

      <label className="text-[12px] text-slate-600">
        Ghi chú
        <textarea
          rows={2}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="Lý do điều chỉnh, số phụ lục, người xác nhận…"
          className={`${input} resize-y`}
        />
      </label>
      {error && (
        <div role="alert" className="rounded-md border border-red-200 bg-red-50 px-2.5 py-1.5 text-[12px] text-red-700">
          {error}
        </div>
      )}
      <div className="flex justify-end">
        <button
          type="submit"
          disabled={busy}
          className="rounded-md bg-blue-600 px-3.5 py-1.5 text-[13px] font-semibold text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {busy ? "Đang lưu…" : "Lưu điều chỉnh"}
        </button>
      </div>
      <p className="text-[12px] leading-snug text-slate-500">
        Lưu người điều chỉnh và thời điểm; hoàn tác được ở mục “Đã điều chỉnh”. Số Đã bán của hợp đồng cập nhật ngay sau khi lưu.
      </p>
    </form>
  );
}

function Picker({ title, empty, children }: { title: string; empty: string; children: React.ReactNode[] }) {
  return (
    <div className="overflow-hidden rounded-md border border-slate-200">
      <div className="bg-slate-50 px-2.5 py-1.5 text-[12px] text-slate-600">{title}</div>
      <div className="max-h-60 overflow-y-auto">
        {children.length ? children : <div className="px-2.5 py-2 text-[12px] text-slate-400">{empty}</div>}
      </div>
    </div>
  );
}

function PickRow({
  name,
  checked,
  onChange,
  children,
}: {
  name: string;
  checked: boolean;
  onChange: () => void;
  children: React.ReactNode;
}) {
  return (
    <label className={`flex cursor-pointer items-start gap-2 border-t border-slate-100 px-2.5 py-1.5 text-[12px] first:border-t-0 ${checked ? "bg-blue-50" : ""}`}>
      <input type="radio" name={name} checked={checked} onChange={onChange} className="mt-0.5" />
      <span className="min-w-0 flex-1">{children}</span>
    </label>
  );
}

// ── Decided groups ───────────────────────────────────────────────────────────

const SCOPE_LABEL: Record<Adjustment["scope"], string> = {
  so_hd: "Số HĐ trên hóa đơn",
  customer: "Khách hàng (mọi hóa đơn không số HĐ)",
  invoice: "Hóa đơn",
  contract_code: "Mã trong hợp đồng",
  contract_text: "Dòng không mã trong hợp đồng",
};

function AdjustmentList({ status, version, onUndone }: { status: Status; version: number; onUndone: () => void }) {
  const res = useApi<{ data: Adjustment[] }>("outside-adjustments", { status, v: version }, "contract");
  const [busyId, setBusyId] = useState<number | null>(null);

  async function undo(a: Adjustment) {
    if (!confirm(`Hoàn tác điều chỉnh “${ACTION_LABEL[a.action]}”? Các dòng hóa đơn sẽ quay lại danh sách Chưa xử lý.`)) return;
    setBusyId(a.id);
    try {
      await api("outside-undo", { id: a.id }, "contract");
      onUndone();
    } catch (err) {
      alert(`Lỗi: ${errorMessage(err)}`);
    } finally {
      setBusyId(null);
    }
  }

  if (!res.data) return <LoadingBlock error={res.error} />;
  const rows = res.data.data;
  const th = "px-3 py-2 text-left text-[11px] font-semibold uppercase tracking-wide text-slate-500";
  return (
    <div className="overflow-hidden rounded-lg border border-slate-200 bg-white">
      {res.loading && <RefreshingBar />}
      <div className="scroll-shadow overflow-x-auto">
        <table className="w-full min-w-[900px] border-collapse text-[13px]">
          <thead>
            <tr className="bg-slate-50">
              <th className={`${th} w-[30%]`}>Nhóm</th>
              <th className={`${th} w-[30%]`}>Điều chỉnh</th>
              <th className={th}>Ghi chú</th>
              <th className={th}>Người / lúc</th>
              <th className="w-24" />
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && (
              <tr>
                <td colSpan={5} className="px-3 py-10 text-center text-slate-400">
                  Chưa có điều chỉnh nào
                </td>
              </tr>
            )}
            {rows.map((a) => (
              <tr key={a.id} className="align-top">
                <td className="border-b border-slate-100 px-3 py-2">
                  <div className="text-[11px] text-slate-500">{SCOPE_LABEL[a.scope]}</div>
                  <div className="font-semibold break-all text-slate-900">
                    {a.contract?.so_hd || (a.scope === "customer" ? a.ten_kh || a.key1 : a.key1)}
                  </div>
                  <div className="text-[12px] text-slate-500">
                    {a.contract ? `${a.contract.ten_kh ?? ""} · ` : ""}
                    {a.key2 || (a.scope === "customer" ? a.key1 : "")}
                  </div>
                </td>
                <td className="border-b border-slate-100 px-3 py-2">
                  <div className="font-medium text-slate-900">{ACTION_LABEL[a.action]}</div>
                  <div className="text-[12px] break-all text-slate-500">{adjustmentTarget(a)}</div>
                </td>
                <td className="border-b border-slate-100 px-3 py-2 text-[12px] text-slate-600">{a.note || "—"}</td>
                <td className="border-b border-slate-100 px-3 py-2 text-[12px] whitespace-nowrap text-slate-600">
                  {a.created_by}
                  <div className="text-slate-400">{new Date(a.created_at).toLocaleString("vi-VN")}</div>
                </td>
                <td className="border-b border-slate-100 px-3 py-2 text-right">
                  <button
                    type="button"
                    onClick={() => undo(a)}
                    disabled={busyId === a.id}
                    className="rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[12px] text-slate-700 hover:border-red-300 hover:text-red-700 disabled:opacity-60"
                  >
                    {busyId === a.id ? "Đang hoàn tác…" : "Hoàn tác"}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function adjustmentTarget(a: Adjustment): string {
  switch (a.action) {
    case "to_contract":
      return `→ ${a.target_contract?.so_hd || a.target_ma_hd}${a.target_contract?.ten_kh ? ` · ${a.target_contract.ten_kh}` : ""}`;
    case "to_item":
      return `→ ${a.target_ma_chung}${a.target_ma_ncc ? ` (${a.target_ma_ncc})` : ""}`;
    case "add_item":
      return `${a.key2} · ${a.ten_hang_hoa || "—"} · SL thầu ${fmtInt(Number(a.so_luong) || 0)} · ${fmtMoney(a.don_gia)}`;
    default:
      return "";
  }
}
