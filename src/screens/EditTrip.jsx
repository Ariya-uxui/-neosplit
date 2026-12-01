import React, { useState } from "react";
import "../App.css";

function EditTrip({ setPage, currentTrip, tripMembers = [], tripBills = [], userProfile, updateTripDetails, addMember, removeMember, editMember, claimTripCreator }) {
  const [tripName, setTripName] = useState(currentTrip?.title || "");
  const [date, setDate] = useState(currentTrip?.date || "");
  const [location, setLocation] = useState(currentTrip?.location || "");
  const [memberInput, setMemberInput] = useState("");
  const [editingMember, setEditingMember] = useState(null);
  const [editValue, setEditValue] = useState("");
  const [editError, setEditError] = useState("");
  const [errors, setErrors] = useState({});

  // tripMembers is now an array of { id, name } — every lookup/compare
  // below works off the permanent id, never the (renameable) name.
  const memberHasData = (id) =>
    tripBills.some((b) => b.paidBy === id || (Array.isArray(b.sharedBy) && b.sharedBy.includes(id)));

  const handleAddMember = () => {
    const trimmed = memberInput.trim();
    if (!trimmed) return;
    if (tripMembers.some((m) => m.name.toLowerCase() === trimmed.toLowerCase())) {
      setEditError("That name is already in this trip");
      return;
    }
    addMember(trimmed);
    setMemberInput("");
    setEditError("");
  };

  // A member who's in an unsettled bill can't be removed: that bill would
  // still split money to/from them, but they'd vanish from the trip — you'd
  // see a nameless "Removed member" owing/owed real money in Settlement.
  const memberInPendingBill = (id) =>
    tripBills.some(
      (b) => b.status !== "Finished" && (b.paidBy === id || (Array.isArray(b.sharedBy) && b.sharedBy.includes(id)))
    );

  const handleRemoveMember = (member) => {
    if (memberInPendingBill(member.id)) {
      window.alert(
        `${member.name} is still in a bill that hasn't been settled.\n\nSettle that bill first, or edit/delete it, then you can remove ${member.name} from the trip.`
      );
      return;
    }
    if (memberHasData(member.id)) {
      const ok = window.confirm(
        `${member.name} has existing expenses in this trip.\n\nRemoving them may affect settlement calculations. Their past bills and points stay on record — they just won't be listed as a trip member anymore.\n\nRemove anyway?`
      );
      if (!ok) return;
    } else {
      if (!window.confirm(`Remove ${member.name} from this trip?`)) return;
    }
    removeMember(member.id);
    if (editingMember === member.id) {
      setEditingMember(null);
      setEditValue("");
    }
  };

  const startEditMember = (member) => {
    setEditingMember(member.id);
    setEditValue(member.name);
    setEditError("");
  };

  const cancelEditMember = () => {
    setEditingMember(null);
    setEditValue("");
    setEditError("");
  };

  const saveEditMember = () => {
    const trimmed = editValue.trim();
    if (!trimmed) {
      setEditError("Name can't be empty");
      return;
    }
    const isDuplicate = tripMembers.some(
      (m) => m.id !== editingMember && m.name.toLowerCase() === trimmed.toLowerCase()
    );
    if (isDuplicate) {
      setEditError("That name is already used");
      return;
    }
    editMember(editingMember, trimmed);
    setEditingMember(null);
    setEditValue("");
    setEditError("");
  };

  const validate = () => {
    const e = {};
    if (!tripName.trim()) e.tripName = "Please enter trip name";
    if (!date.trim()) e.date = "Please enter trip date";
    if (!location.trim()) e.location = "Please enter location";
    setErrors(e);
    return Object.keys(e).length === 0;
  };

  const handleSave = () => {
    if (!validate()) return;
    updateTripDetails({ title: tripName.trim(), date: date.trim(), location: location.trim() });
    setPage("tripdetail");
  };

  // Lets you recover creator access on a trip whose stored "creator"
  // field (a member id) doesn't match your own permanent id — e.g. an
  // older trip created before the auto-add-yourself logic existed, or a
  // trip whose creator field predates this id-based system entirely.
  // Also makes sure you're listed as a member, since a trip's creator
  // should always be part of it.
  const isAlreadyCreator = !!currentTrip?.creator && currentTrip.creator === userProfile?.id;
  const handleClaimCreator = () => {
    if (!userProfile?.name) return;
    const ok = window.confirm(
      `Make "${userProfile.name}" the creator of this trip?\n\nThis gives you access to Edit Milestones, Create Reward, and Confirm Redeem for "${currentTrip?.title || "this trip"}".`
    );
    if (!ok) return;
    claimTripCreator && claimTripCreator();
  };

  return (
    <div className="ns-screen">

      {/* ── Header ── */}
      <div className="ns-page-header">
        <button className="ns-back-btn" onClick={() => setPage("tripdetail")}>‹</button>
        <span className="ns-title">Edit Trip</span>
        <div style={{ width: 36 }} />
      </div>

      {/* ── Trip details ── */}
      <div className="ns-card">
        <div className="ns-input-group">
          <label className="ns-input-label">Trip Name</label>
          <input className="ns-input" value={tripName} onChange={(e) => setTripName(e.target.value)} placeholder="e.g. Taipei" />
          {errors.tripName && <p className="ns-error">{errors.tripName}</p>}
        </div>
        <div className="ns-input-group">
          <label className="ns-input-label">Date</label>
          <input className="ns-input" value={date} onChange={(e) => setDate(e.target.value)} placeholder="31/10/26" />
          {errors.date && <p className="ns-error">{errors.date}</p>}
        </div>
        <div className="ns-input-group" style={{ marginBottom: 0 }}>
          <label className="ns-input-label">Location</label>
          <input className="ns-input" value={location} onChange={(e) => setLocation(e.target.value)} placeholder="Bangkok" />
          {errors.location && <p className="ns-error">{errors.location}</p>}
        </div>
      </div>

      {/* ── Creator access — only shown when it's actually out of sync ── */}
      {!isAlreadyCreator && userProfile?.name && (
        <div className="ns-card" style={{
          background: "color-mix(in srgb, var(--ns-g) 6%, transparent)",
          border: "1px solid color-mix(in srgb, var(--ns-g) 25%, transparent)",
        }}>
          <div style={{ fontSize: 13, fontWeight: 700, color: "var(--ns-text)", marginBottom: 4 }}>
            👑 Creator access
          </div>
          <div style={{ fontSize: 12, color: "var(--ns-muted)", marginBottom: 10 }}>
            This trip's creator is currently{" "}
            <strong style={{ color: "var(--ns-text2)" }}>
              {tripMembers.find((m) => m.id === currentTrip?.creator)?.name || "not set"}
            </strong>,
            which isn't you ({userProfile.name}). That's why you can't
            edit milestones or confirm redeems here.
          </div>
          <button
            type="button"
            className="ns-btn ns-btn-dark"
            onClick={handleClaimCreator}
          >
            Make {userProfile.name} the creator
          </button>
        </div>
      )}

      {/* ── Members ── */}
      <div className="ns-card">
        <label className="ns-input-label">Members ({tripMembers.length})</label>
        <div style={{ fontSize: 12, color: "var(--ns-muted)", marginBottom: 10, marginTop: -4 }}>
          Tap a name to rename it — their past bills and points stay linked to them.
        </div>

        <div style={{ display: "flex", gap: 8, marginBottom: 12 }}>
          <input
            className="ns-input"
            placeholder="Add a name..."
            value={memberInput}
            onChange={(e) => setMemberInput(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); handleAddMember(); } }}
            style={{ flex: 1 }}
            maxLength={40}
          />
          <button
            type="button"
            onClick={handleAddMember}
            style={{
              padding: "0 16px", borderRadius: 12, flexShrink: 0,
              background: "color-mix(in srgb, var(--ns-g) 15%, transparent)", border: "1px solid color-mix(in srgb, var(--ns-g) 30%, transparent)",
              color: "var(--ns-g)", fontWeight: 800, fontSize: 18, cursor: "pointer",
            }}
          >+</button>
        </div>

        {editError && <p className="ns-error" style={{ marginBottom: 10 }}>{editError}</p>}

        <div style={{ display: "flex", flexWrap: "wrap", gap: 7 }}>
          {tripMembers.map((m) =>
            editingMember === m.id ? (
              <div
                key={m.id}
                style={{
                  display: "flex", alignItems: "center", gap: 6,
                  padding: "4px 6px 4px 10px", borderRadius: 100,
                  background: "var(--ns-card2)", border: "1px solid rgba(0,255,133,0.4)",
                }}
              >
                <input
                  className="ns-input"
                  value={editValue}
                  onChange={(e) => { setEditValue(e.target.value); setEditError(""); }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") { e.preventDefault(); saveEditMember(); }
                    if (e.key === "Escape") { e.preventDefault(); cancelEditMember(); }
                  }}
                  autoFocus
                  maxLength={40}
                  style={{ width: 92, padding: "4px 8px", fontSize: 12, marginBottom: 0, borderRadius: 100 }}
                />
                <button type="button" onClick={saveEditMember} title="Save" style={{ background: "none", border: "none", cursor: "pointer", color: "var(--ns-g)", fontSize: 15, lineHeight: 1, padding: 0 }}>✓</button>
                <button type="button" onClick={cancelEditMember} title="Cancel" style={{ background: "none", border: "none", cursor: "pointer", color: "var(--ns-muted)", fontSize: 14, lineHeight: 1, padding: 0 }}>✕</button>
              </div>
            ) : (
              <div
                key={m.id}
                style={{
                  display: "flex", alignItems: "center", gap: 5,
                  padding: "5px 10px 5px 12px", borderRadius: 100,
                  background: "var(--ns-card2)", border: "1px solid var(--ns-border)",
                  fontSize: 12, fontWeight: 600, color: "var(--ns-text2)",
                }}
              >
                <span onClick={() => startEditMember(m)} title="Tap to rename" style={{ cursor: "pointer" }}>
                  {m.name}{memberHasData(m.id) ? " •" : ""}
                </span>
                <button
                  type="button"
                  onClick={() => handleRemoveMember(m)}
                  style={{ background: "none", border: "none", cursor: "pointer", color: "rgba(255,59,92,0.7)", fontSize: 16, lineHeight: 1, padding: "0 0 0 2px" }}
                >
                  &times;
                </button>
              </div>
            )
          )}
        </div>
        <div style={{ fontSize: 11, color: "var(--ns-muted)", marginTop: 10 }}>
          • = has expenses in this trip already
        </div>
      </div>

      <button className="ns-btn ns-btn-primary" onClick={handleSave}>Save Changes ✓</button>
      <button className="ns-btn ns-btn-ghost" style={{ marginTop: 10 }} onClick={() => setPage("tripdetail")}>Cancel</button>
    </div>
  );
}

export default EditTrip;