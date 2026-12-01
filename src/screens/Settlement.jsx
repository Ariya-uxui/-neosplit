import React, { useMemo, useState } from "react";
import "../App.css";

// Single source of truth for "who owes whom". Settlement.jsx (the live
// screen) and ExportSummary.jsx (the shareable summary) both call
// computeSettlement(), so the two can never disagree — Export no longer
// does its own, slightly different, maths.

// Splits `amount` (THB) among `people` (member ids) so the satang amounts
// always sum to exactly `amount`. Whoever's left over gets the extra satang
// deterministically (first people in the list, in order), so the same bill
// always splits the same way every time it's recalculated.
export const splitDeterministic = (amount, people) => {
  const n = people.length;
  const result = {};
  if (n === 0) return result;
  const totalCents = Math.round((Number(amount) || 0) * 100);
  const baseCents = Math.floor(totalCents / n);
  const remainderCents = totalCents - baseCents * n;
  people.forEach((person, i) => {
    const cents = baseCents + (i < remainderCents ? 1 : 0);
    result[person] = cents / 100;
  });
  return result;
};

// Bills that still count toward what's owed.
export const getPendingBills = (tripBills = []) =>
  tripBills.filter((b) => b.status !== "Finished");

// Normalises raw bills into the shape computeSettlement expects.
export const normalizeBills = (sourceBills = []) =>
  sourceBills.map((bill) => {
    const sharedBy =
      Array.isArray(bill.sharedBy) && bill.sharedBy.length > 0 ? bill.sharedBy : [];
    const peopleCount = sharedBy.length || Number(bill.pax) || 1;
    return {
      ...bill,
      name: bill.name || bill.title || "Untitled Expense",
      amount: Number(bill.amount) || 0,
      paidBy: bill.paidBy || "",
      sharedBy,
      peopleCount,
      splitAmount: peopleCount > 0 ? (Number(bill.amount) || 0) / peopleCount : 0,
    };
  });

// A Custom Split only applies when what was assigned still adds up to what's
// actually pending now (and never to a single selected bill) — otherwise
// it's stale and silently ignored.
export const customSplitApplies = (customSplit, tripBills = [], selectedBill = null) => {
  if (!customSplit || selectedBill) return false;
  const pendingTotal = getPendingBills(tripBills).reduce(
    (s, b) => s + (Number(b.amount) || 0), 0
  );
  const assigned = Object.values(customSplit).reduce((s, v) => s + (Number(v) || 0), 0);
  return Math.abs(assigned - pendingTotal) < 0.01;
};

export const computeSettlement = ({
  bills = [],            // already passed through normalizeBills()
  tripMembers = [],
  customSplit = null,
  customApplies = false,
  paidTransfers = {},    // { "fromId__toId": amountWhenMarkedPaid }
}) => {
  const memberSet = new Set(tripMembers.map((m) => m.id));
  bills.forEach((bill) => {
    if (bill.paidBy) memberSet.add(bill.paidBy);
    bill.sharedBy.forEach((id) => memberSet.add(id));
  });

  const balances = {};
  Array.from(memberSet).forEach((id) => { balances[id] = 0; });

  if (customApplies) {
    bills.forEach((bill) => {
      if (!bill.paidBy) return;
      if (balances[bill.paidBy] === undefined) balances[bill.paidBy] = 0;
      balances[bill.paidBy] += bill.amount;
    });
    Object.keys(balances).forEach((id) => {
      balances[id] -= Number(customSplit[id]) || 0;
    });
  } else {
    bills.forEach((bill) => {
      const amount = Number(bill.amount) || 0;
      const payer = bill.paidBy;
      const participants = bill.sharedBy || [];
      if (!payer || participants.length === 0) return;
      const shares = splitDeterministic(amount, participants);
      if (balances[payer] === undefined) balances[payer] = 0;
      balances[payer] += amount;
      participants.forEach((id) => {
        if (balances[id] === undefined) balances[id] = 0;
        balances[id] -= shares[id];
      });
    });
  }

  const creditors = [];
  const debtors = [];
  Object.entries(balances).forEach(([id, balance]) => {
    const rounded = Number(balance.toFixed(2));
    if (rounded > 0.01) creditors.push({ id, amount: rounded });
    else if (rounded < -0.01) debtors.push({ id, amount: Math.abs(rounded) });
  });
  creditors.sort((a, b) => b.amount - a.amount);
  debtors.sort((a, b) => b.amount - a.amount);

  const transfers = [];
  let i = 0, j = 0;
  const cCopy = creditors.map((c) => ({ ...c }));
  const dCopy = debtors.map((d) => ({ ...d }));
  while (i < dCopy.length && j < cCopy.length) {
    const d = dCopy[i], c = cCopy[j];
    const amt = Math.min(d.amount, c.amount);
    const key = `${d.id}__${c.id}`;
    const roundedAmt = Number(amt.toFixed(2));
    // Only trust a stored "paid" flag when it was checked off against THIS
    // SAME amount — if a bill changed since, treat it as unpaid again rather
    // than hiding money that's actually still outstanding.
    const storedPaidAmount = paidTransfers[key];
    const paid = storedPaidAmount != null && Math.abs(Number(storedPaidAmount) - roundedAmt) < 0.01;
    transfers.push({ from: d.id, to: c.id, amount: roundedAmt, key, paid });
    d.amount = Number((d.amount - amt).toFixed(2));
    c.amount = Number((c.amount - amt).toFixed(2));
    if (d.amount <= 0.01) i++;
    if (c.amount <= 0.01) j++;
  }
  // Paid transfers sink to the bottom so what's outstanding is seen first.
  transfers.sort((a, b) => (a.paid === b.paid ? 0 : a.paid ? 1 : -1));

  const totalAmount = bills.reduce((s, b) => s + (Number(b.amount) || 0), 0);
  const unpaidTransfers = transfers.filter((t) => !t.paid);
  const amountToTransfer = unpaidTransfers.reduce((s, t) => s + t.amount, 0);
  return { balances, transfers, unpaidTransfers, totalAmount, amountToTransfer };
};

function Settlement({
  setPage,
  tripBills = [],
  tripMembers = [],
  settleAllBills,
  selectedBill = null,
  onSettleAndEarnPoints,
  userProfile,
  customSplit = null,
  // Which from→to transfers have already been paid, outside the app —
  // people pay each other one at a time in real life, not all at once,
  // so this lets each transfer be checked off independently instead of
  // waiting for everyone before pressing one big "Settle All". Keyed by
  // `${fromId}__${toId}`; App.jsx clears it once Settle All actually
  // moves these bills to Finished.
  tripPaidTransfers = {},
  markTransferPaid,
  addMember,
  editMember,
}) {
  const [expandedBalance, setExpandedBalance] = useState(null);
  // Inline rename straight from a Balances row — no trip back to EditTrip.
  const [renamingId, setRenamingId] = useState(null);
  const [renameValue, setRenameValue] = useState("");

  // tripMembers is [{id, name}] — bill.paidBy/sharedBy and customSplit
  // all store/key by id, not name. This is the one place display names
  // get resolved.
  const nameOf = (id) => tripMembers.find((m) => m.id === id)?.name || (String(id || "").startsWith("member-") ? "Removed member" : id) || "";

  const isStillMember = (id) => tripMembers.some((m) => m.id === id);
  const startRename = (id) => {
    setRenamingId(id);
    setRenameValue(isStillMember(id) ? nameOf(id) : "");
  };
  // Someone who was removed from the trip but is still in an unsettled
  // bill has no name any more — saving a name re-adds them under the SAME
  // id, so the bill's history reattaches to them instead of staying orphaned.
  const saveRename = () => {
    const trimmed = renameValue.trim();
    if (trimmed) {
      if (isStillMember(renamingId)) editMember && editMember(renamingId, trimmed);
      else addMember && addMember(trimmed, renamingId);
    }
    setRenamingId(null);
    setRenameValue("");
  };

  const billsForCalculation = useMemo(() => {
    const sourceBills =
      selectedBill && selectedBill.status !== "Finished"
        ? [selectedBill]
        : tripBills.filter((bill) => bill.status !== "Finished");

    return normalizeBills(sourceBills);
  }, [tripBills, selectedBill]);

  // Custom Split only ever covers ALL pending bills at once (that's the
  // whole point — see SplitBill.jsx), never a single selected bill, so it
  // only applies on the full "Left to Settle" screen. And it only applies
  // when what was assigned there still adds up to what's actually pending
  // now — if a bill got added/edited/deleted/settled since Custom Split
  // was set, the old amounts could easily not cover the real total
  // anymore, so it's silently ignored rather than used stale.
  const customApplies = useMemo(
    () => customSplitApplies(customSplit, tripBills, selectedBill),
    [customSplit, tripBills, selectedBill]
  );

  // Same function ExportSummary uses — one calculation, two screens.
  const result = useMemo(
    () => computeSettlement({
      bills: billsForCalculation,
      tripMembers,
      customSplit,
      customApplies,
      paidTransfers: tripPaidTransfers,
    }),
    [billsForCalculation, tripMembers, customApplies, customSplit, tripPaidTransfers]
  );

  const getCategoryIcon = (cat) =>
    ({ Food:"🍜", Ticket:"🎫", Transport:"🚕", Travel:"🚕", Merch:"🛍️", Hotel:"🏨" }[cat] || "💸");

  const isAllSettled = billsForCalculation.length === 0;
  const pointsToEarn = billsForCalculation.length * 10;

  // Only balances that actually mean something — a row that's exactly
  // 0.00 (paid for exactly their own share, or fully settled already)
  // has no information value and just clutters the screen.
  const nonZeroBalances = Object.entries(result.balances).filter(
    ([, balance]) => Math.abs(balance) > 0.01
  );

  // Answers "what actually adds up to this number" for a given person —
  // the Smart Transfer amount itself is a netted, minimized transfer and
  // doesn't map 1:1 back to individual bills, but a person's own balance
  // does: it's just the sum of what they paid minus what they owe,
  // bill by bill. Only meaningful in the normal (non-Custom-Split) mode,
  // since a Custom Split balance isn't built from per-bill shares at all.
  const getContributions = (id) => {
    return billsForCalculation
      .map((bill) => {
        const isPayer = bill.paidBy === id;
        const isParticipant = bill.sharedBy.includes(id);
        if (!isPayer && !isParticipant) return null;
        const shares = splitDeterministic(bill.amount, bill.sharedBy);
        const myShare = isParticipant ? shares[id] : 0;
        let net = 0;
        if (isPayer) net += bill.amount;
        if (isParticipant) net -= myShare;
        if (Math.abs(net) < 0.005) return null; // paid for self only — no net effect
        return { name: bill.name, net, isPayer, isParticipant, share: myShare, amount: bill.amount };
      })
      .filter(Boolean);
  };

  const handleSettleAll = () => {
    settleAllBills(billsForCalculation.map((b) => b.id));
    if (onSettleAndEarnPoints) onSettleAndEarnPoints(pointsToEarn);
    setPage("pay");
  };

  return (
    <div className="ns-screen">

      {/* ── Header ── */}
      <div className="ns-page-header">
        <button className="ns-back-btn" onClick={() => setPage("receipt")}>‹</button>
        <span className="ns-title">Settlement</span>
        <div style={{ width: 36 }} />
      </div>

      {/* ── Summary hero ── */}
      <div className="ns-card" style={{
        background: "linear-gradient(135deg, color-mix(in srgb, var(--ns-g) 10%, transparent), color-mix(in srgb, var(--ns-g) 3%, transparent))",
        border: "1px solid color-mix(in srgb, var(--ns-g) 20%, transparent)", marginBottom: 14,
      }}>
        <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: "0.1em", textTransform: "uppercase", color: "color-mix(in srgb, var(--ns-g) 70%, transparent)", marginBottom: 6 }}>
          {selectedBill ? "Bill Settlement" : "Left to Settle"}
        </div>
        <div style={{ fontFamily: "var(--ns-syne)", fontSize: 34, fontWeight: 800, color: "var(--ns-g)", letterSpacing: "-1px", lineHeight: 1 }}>
          {result.amountToTransfer.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
          <span style={{ fontSize: 16, color: "var(--ns-muted)", marginLeft: 6 }}>THB</span>
        </div>
        <div style={{ fontSize: 12, color: "var(--ns-muted)", marginTop: 5 }}>
          {result.unpaidTransfers.length} transfer{result.unpaidTransfers.length !== 1 ? "s" : ""} remaining
          {result.transfers.length > result.unpaidTransfers.length && (
            <span> · {result.transfers.length - result.unpaidTransfers.length} already paid</span>
          )}
        </div>
        {customApplies && (
          <div style={{ marginTop: 8, fontSize: 12, color: "var(--ns-text2)" }}>
            ✏️ Using your Custom Split amounts
          </div>
        )}
        {!isAllSettled && (
          <div style={{ marginTop: 8, fontSize: 12, color: "var(--ns-g)", fontWeight: 700 }}>
            🏅 Earn +{pointsToEarn} pts by settling all
          </div>
        )}
        <div style={{
          marginTop: 14, paddingTop: 12, borderTop: "1px solid color-mix(in srgb, var(--ns-g) 15%, transparent)",
          display: "flex", justifyContent: "space-between", alignItems: "center",
        }}>
          <span style={{ fontSize: 12, color: "var(--ns-muted)" }}>Pending expenses (total value)</span>
          <span style={{ fontFamily: "var(--ns-syne)", fontSize: 15, fontWeight: 700, color: "var(--ns-text)" }}>
            {result.totalAmount.toLocaleString()} THB
          </span>
        </div>
      </div>

      {/* ── All settled state ── */}
      {isAllSettled && (
        <div className="ns-card" style={{ textAlign: "center", padding: 32, marginBottom: 14 }}>
          <div style={{ fontSize: 48, marginBottom: 10 }}>🎉</div>
          <div style={{ fontFamily: "var(--ns-syne)", fontSize: 20, fontWeight: 800, color: "var(--ns-g)", marginBottom: 6 }}>
            Everyone is settled!
          </div>
          <div style={{ fontSize: 13, color: "var(--ns-muted)", marginBottom: 16 }}>No transfers remaining.</div>
          <button className="ns-btn ns-btn-ghost" style={{ width: "auto", padding: "8px 18px", fontSize: 13 }} onClick={() => setPage("billhistory")}>
            View settlement history
          </button>
        </div>
      )}

      {/* ── Bill Breakdown ── */}
      {billsForCalculation.length > 0 && (
        <>
          <div className="ns-section-label">Bill Breakdown</div>
          {billsForCalculation.map((bill, index) => (
            <div key={bill.id || `${bill.name}-${index}`} className="ns-card"
              style={{ animationDelay: `${index * 0.05}s`, animation: "cardUp 0.3s ease" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 10, marginBottom: 10 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                  <div style={{ fontSize: 20, width: 36, height: 36, background: "rgba(255,255,255,0.04)", borderRadius: 10, display: "flex", alignItems: "center", justifyContent: "center" }}>
                    {getCategoryIcon(bill.category)}
                  </div>
                  <div style={{ fontFamily: "var(--ns-syne)", fontSize: 15, fontWeight: 700, color: "var(--ns-text)" }}>
                    {bill.name}
                  </div>
                </div>
                <div style={{ fontFamily: "var(--ns-syne)", fontSize: 16, fontWeight: 800, color: "var(--ns-y)", flexShrink: 0 }}>
                  {bill.amount.toLocaleString()} THB
                </div>
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 5, fontSize: 12, color: "var(--ns-muted)", paddingTop: 8, borderTop: "1px solid var(--ns-border)" }}>
                <div style={{ display: "flex", justifyContent: "space-between" }}>
                  <span>Paid by</span>
                  <span style={{ color: "var(--ns-text)", fontWeight: 600 }}>{nameOf(bill.paidBy)}</span>
                </div>
                <div style={{ display: "flex", justifyContent: "space-between" }}>
                  <span>Shared by</span>
                  <span style={{ color: "var(--ns-text)", fontWeight: 600 }}>
                    {bill.sharedBy.length > 0 ? bill.sharedBy.map(nameOf).join(", ") : `${bill.peopleCount} people`}
                  </span>
                </div>
                <div style={{ display: "flex", justifyContent: "space-between" }}>
                  <span>Each person pays</span>
                  <span style={{ color: "var(--ns-g)", fontFamily: "var(--ns-syne)", fontWeight: 700, fontSize: 13 }}>
                    {bill.splitAmount.toFixed(2)} THB
                  </span>
                </div>
              </div>
            </div>
          ))}
        </>
      )}

      {/* ── Balances — only shown when at least one is actually non-zero ── */}
      {nonZeroBalances.length > 0 && (
        <>
          <div className="ns-section-label">Balances</div>
          <div style={{ fontSize: 11, color: "var(--ns-muted)", marginTop: -8, marginBottom: 10 }}>
            Tap a balance to see what it's made of
          </div>
          {nonZeroBalances.map(([id, balance], index) => {
            const isPos = balance >= 0;
            const isExpanded = expandedBalance === id;
            const contributions = isExpanded && !customApplies ? getContributions(id) : [];
            const isYou = userProfile?.id && id === userProfile.id;
            const displayName = nameOf(id);
            return (
              <div key={id} className="ns-card ns-clickable"
                style={{ animationDelay: `${index * 0.06}s`, animation: "cardUp 0.3s ease", borderColor: isPos ? "color-mix(in srgb, var(--ns-g) 15%, transparent)" : "color-mix(in srgb, var(--ns-r) 15%, transparent)", cursor: "pointer" }}
                onClick={() => setExpandedBalance(isExpanded ? null : id)}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
                  <div style={{ width: 42, height: 42, borderRadius: "50%", flexShrink: 0, background: isPos ? "color-mix(in srgb, var(--ns-g) 15%, transparent)" : "color-mix(in srgb, var(--ns-r) 15%, transparent)", display: "flex", alignItems: "center", justifyContent: "center", fontFamily: "var(--ns-syne)", fontSize: 18, fontWeight: 800, color: isPos ? "var(--ns-g)" : "var(--ns-r)", border: `1px solid ${isPos ? "color-mix(in srgb, var(--ns-g) 25%, transparent)" : "color-mix(in srgb, var(--ns-r) 25%, transparent)"}` }}>
                    {displayName.charAt(0).toUpperCase()}
                  </div>
                  <div style={{ flex: 1 }}>
                    {renamingId === id ? (
                      <div style={{ display: "flex", gap: 6, alignItems: "center", marginBottom: 3 }} onClick={(e) => e.stopPropagation()}>
                        <input
                          autoFocus
                          value={renameValue}
                          placeholder="Name"
                          onChange={(e) => setRenameValue(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") saveRename();
                            if (e.key === "Escape") setRenamingId(null);
                          }}
                          style={{ flex: 1, minWidth: 0, padding: "6px 8px", borderRadius: 8, border: "1px solid var(--ns-border)", background: "transparent", color: "var(--ns-text)", fontSize: 14 }}
                        />
                        <button type="button" onClick={saveRename} style={{ background: "none", border: "none", color: "var(--ns-g)", fontSize: 16, cursor: "pointer" }}>✓</button>
                        <button type="button" onClick={() => setRenamingId(null)} style={{ background: "none", border: "none", color: "var(--ns-muted)", fontSize: 16, cursor: "pointer" }}>✕</button>
                      </div>
                    ) : (
                      <div style={{ fontSize: 14, fontWeight: 700, color: "var(--ns-text)", marginBottom: 3, display: "flex", alignItems: "center", gap: 6 }}>
                        <span>{displayName}{isYou && <span style={{ color: "var(--ns-muted)", fontWeight: 400 }}> (You)</span>}</span>
                        <button
                          type="button"
                          title={isStillMember(id) ? "Rename" : "Name this person"}
                          onClick={(e) => { e.stopPropagation(); startRename(id); }}
                          style={{ background: "none", border: "none", cursor: "pointer", color: "var(--ns-muted)", fontSize: 12, padding: 0 }}
                        >✏️</button>
                      </div>
                    )}
                    <div style={{ fontSize: 12, color: "var(--ns-muted)" }}>{isPos ? "Gets back" : "Owes"}</div>
                  </div>
                  <div style={{ fontFamily: "var(--ns-syne)", fontSize: 18, fontWeight: 800, color: isPos ? "var(--ns-g)" : "var(--ns-r)", textAlign: "right" }}>
                    {isPos ? "+" : "-"}{Math.abs(balance).toFixed(2)}
                    <div style={{ fontSize: 10, color: "var(--ns-muted)", fontFamily: "var(--ns-dm)", fontWeight: 400 }}>THB</div>
                  </div>
                  <span style={{ color: "var(--ns-muted)", fontSize: 14, marginLeft: 4 }}>{isExpanded ? "▲" : "▼"}</span>
                </div>

                {isExpanded && (
                  <div style={{ marginTop: 12, paddingTop: 12, borderTop: "1px solid var(--ns-border)", display: "flex", flexDirection: "column", gap: 8 }}>
                    {customApplies ? (
                      <div style={{ fontSize: 12, color: "var(--ns-muted)" }}>
                        From your Custom Split: paid {(Number(customSplit[id]) || 0).toFixed(2)} THB assigned, against what {displayName} actually paid across the pending bills.
                      </div>
                    ) : contributions.length === 0 ? (
                      <div style={{ fontSize: 12, color: "var(--ns-muted)" }}>Nothing to break down.</div>
                    ) : (
                      contributions.map((c, i) => (
                        <div key={i} style={{ display: "flex", justifyContent: "space-between", fontSize: 12 }}>
                          <span style={{ color: "var(--ns-text2)" }}>
                            {c.name}
                            {c.isPayer && c.isParticipant && ` (paid ${c.amount.toFixed(2)}, your share ${c.share.toFixed(2)})`}
                            {c.isPayer && !c.isParticipant && ` (paid ${c.amount.toFixed(2)} for others)`}
                            {!c.isPayer && c.isParticipant && ` (your share)`}
                          </span>
                          <span style={{ fontWeight: 700, color: c.net >= 0 ? "var(--ns-g)" : "var(--ns-r)", flexShrink: 0, marginLeft: 10 }}>
                            {c.net >= 0 ? "+" : ""}{c.net.toFixed(2)}
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </>
      )}

      {/* ── Smart Transfers ── */}
      {!isAllSettled && (
        <>
          <div className="ns-section-label">Smart Transfers</div>
          {result.transfers.length === 0 ? (
            <div className="ns-card" style={{ textAlign: "center", padding: 24 }}>
              <div style={{ fontSize: 28, marginBottom: 6 }}>✅</div>
              <div style={{ fontSize: 14, fontWeight: 700, color: "var(--ns-g)" }}>No transfers needed</div>
            </div>
          ) : (
            result.transfers.map((item, index) => (
              <div key={item.key} className="ns-card"
                style={{
                  display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10,
                  animationDelay: `${index * 0.08}s`, animation: "cardUp 0.3s ease",
                  opacity: item.paid ? 0.55 : 1,
                }}>
                <button
                  type="button"
                  onClick={() => markTransferPaid && markTransferPaid(item.from, item.to, !item.paid, item.amount)}
                  title={item.paid ? "Mark as not paid yet" : "Mark as paid"}
                  style={{
                    width: 26, height: 26, borderRadius: "50%", flexShrink: 0, cursor: "pointer",
                    border: `2px solid ${item.paid ? "var(--ns-g)" : "var(--ns-border)"}`,
                    background: item.paid ? "var(--ns-g)" : "transparent",
                    display: "flex", alignItems: "center", justifyContent: "center",
                    fontSize: 13, color: "#000", fontWeight: 800,
                  }}
                >
                  {item.paid ? "✓" : ""}
                </button>
                <div style={{ flex: 1 }}>
                  <div style={{ fontSize: 13, color: "var(--ns-muted)", marginBottom: 4 }}>
                    {item.paid ? "Paid" : "Transfer"}
                  </div>
                  <div style={{ fontSize: 14, color: "var(--ns-text)", textDecoration: item.paid ? "line-through" : "none" }}>
                    <span style={{ fontWeight: 700, color: "var(--ns-r)" }}>{nameOf(item.from)}</span>
                    <span style={{ margin: "0 8px", color: "var(--ns-muted)" }}>→</span>
                    <span style={{ fontWeight: 700, color: "var(--ns-g)" }}>{nameOf(item.to)}</span>
                  </div>
                </div>
                <div style={{ textAlign: "right", flexShrink: 0 }}>
                  <div style={{ fontFamily: "var(--ns-syne)", fontSize: 20, fontWeight: 800, color: "var(--ns-g)" }}>{item.amount.toFixed(2)}</div>
                  <div style={{ fontSize: 10, color: "var(--ns-muted)" }}>THB</div>
                </div>
              </div>
            ))
          )}
          {/* Short primary line for mobile, per design review — the full
              explanation is still here, just folded behind a tap instead
              of always taking up screen space. */}
          <details style={{ marginTop: -4, marginBottom: 14 }}>
            <summary style={{ fontSize: 11, color: "var(--ns-muted)", cursor: "pointer", listStyle: "none" }}>
              Mark transfers as paid, then close all bills. <span style={{ textDecoration: "underline" }}>Help</span>
            </summary>
            <div style={{ fontSize: 11, color: "var(--ns-muted)", marginTop: 6 }}>
              Tap the circle once someone's actually paid — "Settle All" below still closes out every bill at once when everyone's done.
            </div>
          </details>
        </>
      )}

      {/* ── Actions ── */}
      <button className="ns-btn ns-btn-dark" onClick={() => setPage("exportsummary")}>
        📤 Export Summary
      </button>
      <div style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: 16 }}>
        {!isAllSettled && (
          <button className="ns-btn ns-btn-primary" onClick={handleSettleAll}>
            🎉 Settle All & Earn +{pointsToEarn} pts
          </button>
        )}
        <button className="ns-btn ns-btn-dark" onClick={() => setPage("splitbill")}>
          Split Calculator
        </button>
        <button className="ns-btn ns-btn-ghost" onClick={() => setPage("receipt")}>
          ← Back to Bills
        </button>
      </div>

    </div>
  );
}

export default Settlement;