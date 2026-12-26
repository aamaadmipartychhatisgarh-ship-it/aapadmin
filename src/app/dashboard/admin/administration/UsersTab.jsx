"use client";

import { useState, useEffect } from "react";
import { ShieldAlert, Zap, Pencil, Trash2, Loader2, Search, X } from "lucide-react";
import PersonDetailModal from "@/components/PersonDetailModal";
import { isTopAdmin, ASSIGNABLE_ROLES as ALL_ASSIGNABLE_ROLES, roleLabel, normalizeRole } from "@/lib/permissions";

// One or more Districts / Zones for a user: a searchable checkbox list with the chosen ones as removable chips.
function AssignList({ label, options, value, onChange, testId, hint, dark = false }) {
  const [q, setQ] = useState("");
  const sel = new Set((value || []).map(String));
  const shown = q.trim() ? options.filter((o) => o.name.toLowerCase().includes(q.trim().toLowerCase())) : options;
  const toggle = (id) => {
    const k = String(id);
    onChange(sel.has(k) ? (value || []).filter((x) => String(x) !== k) : [...(value || []), id]);
  };
  const chosen = (value || []).map((id) => options.find((o) => String(o.id) === String(id))).filter(Boolean);
  return (
    <div data-testid={testId}>
      <div className="flex items-center justify-between mb-1">
        <label className={`text-xs ${dark ? "text-blue-100" : "text-gray-500"}`}>{label} <span className="text-gray-400">({chosen.length} selected)</span></label>
        {chosen.length > 0 && <button type="button" onClick={() => onChange([])} className="text-[11px] text-gray-400 hover:text-gray-700 underline">Clear</button>}
      </div>
      {chosen.length > 0 && (
        <div className="flex flex-wrap gap-1 mb-1.5">
          {chosen.map((o, i) => (
            <span key={o.id} className="inline-flex items-center gap-1 text-[11px] font-semibold bg-blue-50 text-[#164FA3] border border-blue-100 rounded-full pl-2 pr-1 py-0.5">
              {o.name}{i === 0 && hint ? <span className="text-[9px] uppercase text-blue-400">{hint}</span> : null}
              <button type="button" onClick={() => toggle(o.id)} aria-label={`Remove ${o.name}`} className="rounded-full hover:bg-blue-100 p-0.5"><X size={10} /></button>
            </span>
          ))}
        </div>
      )}
      <div className="border border-gray-200 rounded-xl bg-white">
        <div className="flex items-center gap-1.5 px-2.5 h-8 border-b border-gray-100">
          <Search size={13} className="text-gray-400" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Search ${label.toLowerCase()}…`} className="flex-1 text-xs outline-none bg-transparent text-gray-900" />
        </div>
        <div className="max-h-32 overflow-y-auto py-1">
          {shown.length === 0 ? <div className="text-xs text-gray-400 px-2.5 py-1.5">No match</div> : shown.map((o) => (
            <label key={o.id} className="flex items-center gap-2 px-2.5 py-1 text-xs text-gray-800 hover:bg-gray-50 cursor-pointer">
              <input type="checkbox" checked={sel.has(String(o.id))} onChange={() => toggle(o.id)} className="accent-[#164FA3]" data-testid={testId ? `${testId}-opt-${o.id}` : undefined} />
              {o.name}
            </label>
          ))}
        </div>
      </div>
    </div>
  );
}

// Caller Type for a caller: Permanent (whole Zone's calling data) or Temporary (only contacts assigned to them; Member / blank
// designation contacts only; no Zone needed).
function CallerTypePick({ value, onChange, testId, light = false }) {
  const opts = [
    ["permanent", "Permanent Caller", "Works the complete calling data of their Zone."],
    ["temporary", "Temporary Caller", "Only contacts assigned to them (Member / no designation). Zone not needed."],
  ];
  return (
    <div data-testid={testId}>
      <label className="text-xs text-gray-500">Caller Type</label>
      <div className="grid grid-cols-2 gap-2 mt-1">
        {opts.map(([k, label, hint]) => (
          <button key={k} type="button" onClick={() => onChange(k)} aria-pressed={value === k} data-testid={`${testId}-${k}`}
            className={`text-left rounded-xl border px-3 py-2 ${value === k ? "border-[#164FA3] bg-blue-50 ring-1 ring-[#164FA3]" : `border-gray-200 ${light ? "bg-white" : "bg-gray-100"} hover:bg-gray-50`}`}>
            <span className="block text-sm font-semibold text-gray-900">{label}</span>
            <span className="block text-[11px] text-gray-500 leading-snug">{hint}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

// A user's Zones (primary first): the list from /api/users, else the single older column.
const userZoneIds = (u) => (Array.isArray(u?.zone_ids) && u.zone_ids.length ? u.zone_ids : u?.scope_zone_id ? [u.scope_zone_id] : []).map(Number);
// Zones offered for a user: every live Zone, plus any older (legacy) Zone the user still holds — marked, so the Admin
// can see it and remove it. A legacy Zone is never offered as a new choice.
const zoneOptions = (zones, held = []) => {
  const keep = new Set(held.map(String));
  return zones.filter((z) => z.status !== "legacy" || keep.has(String(z.id)))
    .map((z) => (z.status === "legacy" ? { ...z, name: `${z.name} (old — re-assign)` } : z));
};

// "Raipur, Durg" or "—".
const listText = (names) => (names && names.length ? names.join(", ") : "—");

// Worker accounts are created/managed only in Member Accounts.
const ASSIGNABLE_ROLES = ALL_ASSIGNABLE_ROLES.filter((r) => r !== "worker");

// Administration's "Users" tab (Super Admin only) — the former standalone
// Users page (src/app/dashboard/admin/users/page.js), relocated as-is.
export default function UsersTab({ session }) {
  const [users, setUsers] = useState([]);
  const [zones, setZones] = useState([]);
  const [districts, setDistricts] = useState([]);
  const [districtIds, setDistrictIds] = useState([]);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState("caller");
  const [zoneIds, setZoneIds] = useState([]);
  const [callerType, setCallerType] = useState("permanent");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [editing, setEditing] = useState(null);
  const [deletingId, setDeletingId] = useState(null);
  const [viewingUser, setViewingUser] = useState(null);
  const [search, setSearch] = useState("");
  const [roleFilter, setRoleFilter] = useState("");
  const [zoneFilter, setZoneFilter] = useState("");
  const canManage = isTopAdmin(session);

  // Directory filters (client-side — the full list is already loaded).
  const visibleUsers = users.filter((u) =>
    (!search || u.username.toLowerCase().includes(search.trim().toLowerCase())) &&
    (!roleFilter || normalizeRole(u.role) === roleFilter) &&
    (!zoneFilter || userZoneIds(u).some((z) => String(z) === zoneFilter))
  );

  useEffect(() => {
    fetchUsers();
    // include_legacy: older Zones (replaced by the imported hierarchy) still name the Zone a caller sits on, so it can be
    // shown as "(old)" until an Admin picks one of the new Zones. They are never offered as a new choice.
    fetch("/api/locations?type=zone&include_legacy=1").then((r) => r.json()).then((d) => setZones(d.locations || []));
    fetch("/api/locations?type=district").then((r) => r.json()).then((d) => setDistricts(d.locations || []));
  }, []);

  const fetchUsers = async () => {
    try {
      const res = await fetch("/api/users");
      const data = await res.json();
      if (res.ok) {
        setUsers(data.users);
      }
    } catch (err) {
      console.error("Failed to fetch users");
    }
  };

  const updateUser = async (id, patch) => {
    const r = await fetch(`/api/users/${id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
    if (r.ok) fetchUsers();
  };

  const deleteUser = async (u) => {
    setError(""); setSuccess("");
    if (deletingId) return; // guard against double-clicks / concurrent deletes
    if (!confirm(`Delete user "${u.username}"? This cannot be undone. Their assigned contacts/tasks return to the pool.`)) return;
    setDeletingId(u.id);
    try {
      const r = await fetch(`/api/users/${u.id}`, { method: "DELETE" });
      const d = await r.json().catch(() => ({}));
      if (r.ok) { setSuccess(`User deleted successfully.`); await fetchUsers(); }
      else setError(d.message || "Unable to delete user.");
    } catch {
      setError("Unable to delete user. Please try again.");
    } finally {
      setDeletingId(null);
    }
  };

  const handleCreateUser = async (e) => {
    e.preventDefault();
    setLoading(true);
    setError("");
    setSuccess("");

    try {
      const res = await fetch("/api/users", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ username, password, role, zone_ids: zoneIds, district_ids: districtIds, ...(role === "caller" ? { caller_type: callerType } : {}) }),
      });

      const data = await res.json();

      if (res.ok) {
        setSuccess("User created successfully!");
        setUsername("");
        setPassword("");
        setRole("caller");
        setZoneIds([]);
        setCallerType("permanent");
        setDistrictIds([]);
        fetchUsers();
      } else {
        setError(data.message || "Failed to create user");
      }
    } catch (err) {
      setError("An unexpected error occurred");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-8">
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">

        {/* Create User Form */}
        <div className="lg:col-span-1 bg-white rounded-[2rem] p-7 shadow-sm flex flex-col h-fit border border-gray-100">
          <div className="flex justify-between items-start mb-6">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-full bg-gray-50 flex items-center justify-center text-[#164FA3] border border-gray-100">
                <ShieldAlert size={20} />
              </div>
              <span className="font-bold text-gray-900">Add Account</span>
            </div>
          </div>

          <form onSubmit={handleCreateUser} className="space-y-4">
            {error && <div className="text-red-500 text-xs font-medium bg-red-50 p-2 rounded-lg">{error}</div>}
            {success && <div className="text-green-600 text-xs font-medium bg-green-50 p-2 rounded-lg">{success}</div>}

            <input
              type="text"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              required
              placeholder="Username"
              className="w-full bg-gray-100 border border-gray-200 h-12 rounded-2xl px-4 text-sm font-medium text-gray-900 focus:ring-2 focus:ring-[#164FA3] outline-none transition-all placeholder:text-gray-500"
            />
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              placeholder="Password"
              className="w-full bg-gray-100 border border-gray-200 h-12 rounded-2xl px-4 text-sm font-medium text-gray-900 focus:ring-2 focus:ring-[#164FA3] outline-none transition-all placeholder:text-gray-500"
            />
            <select
              value={role}
              onChange={(e) => setRole(e.target.value)}
              className="w-full bg-gray-100 border border-gray-200 h-12 rounded-2xl px-4 text-sm font-medium text-gray-900 focus:ring-2 focus:ring-[#164FA3] outline-none appearance-none"
            >
              {ASSIGNABLE_ROLES.map((r) => (
                <option key={r} value={r}>{roleLabel(r)}</option>
              ))}
            </select>
            {role === "caller" && <CallerTypePick value={callerType} onChange={setCallerType} testId="new-user-caller-type" />}
            <AssignList label="Zone" options={zoneOptions(zones)} value={zoneIds} onChange={setZoneIds} testId="user-zones-select" hint="primary" />
            <p className="text-[11px] text-gray-400 -mt-1">Choose one or more Zones. The user works only the contacts of these Zones (all of them together; the first is their primary Zone).</p>
            <AssignList label="District" options={districts} value={districtIds} onChange={setDistrictIds} testId="new-user-districts" hint="main" />
            <p className="text-[11px] text-gray-400 -mt-1">Choose one or more Districts. The user can only reach data of these areas (the first District is their main District). Super Admin / State Admin always see the whole state.</p>
            <button type="submit" disabled={loading} className="w-full h-12 bg-[#164FA3] hover:bg-blue-800 text-white font-semibold rounded-2xl transition-all shadow-md mt-2">
              {loading ? "Adding..." : "Add Account"}
            </button>
          </form>
        </div>

        {/* User Directory - Dark Card */}
        <div className="lg:col-span-2 bg-[#164FA3] rounded-[2rem] p-8 shadow-xl flex flex-col text-white min-h-[400px]">
          <div className="flex justify-between items-center mb-6">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-full bg-white/10 flex items-center justify-center text-[#FCB712] border border-white/5">
                <Zap size={20} />
              </div>
              <span className="font-bold text-white">User Directory</span>
            </div>
            <div className="text-xs font-semibold text-blue-100">
              {visibleUsers.length} of {users.length} users
            </div>
          </div>

          {/* Directory filters */}
          <div className="flex flex-wrap gap-2 mb-4">
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search username…"
              className="flex-1 min-w-[160px] bg-white/10 border border-white/20 rounded-lg px-3 py-2 text-sm text-white placeholder-blue-200 outline-none focus:bg-white/20"
            />
            <select
              value={roleFilter}
              onChange={(e) => setRoleFilter(e.target.value)}
              className="bg-white/10 border border-white/20 rounded-lg px-3 py-2 text-sm text-white outline-none"
            >
              <option className="text-gray-900" value="">All roles</option>
              {ASSIGNABLE_ROLES.map((r) => <option key={r} value={r} className="text-gray-900">{roleLabel(r)}</option>)}
            </select>
            <select
              value={zoneFilter}
              onChange={(e) => setZoneFilter(e.target.value)}
              className="bg-white/10 border border-white/20 rounded-lg px-3 py-2 text-sm text-white outline-none"
            >
              <option className="text-gray-900" value="">All zones</option>
              {zones.map((z) => <option key={z.id} value={String(z.id)} className="text-gray-900">{z.name}</option>)}
            </select>
          </div>

          <div className="flex-1 overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead>
                <tr className="text-blue-100 border-b border-white/10">
                  <th className="pb-3 font-semibold">User</th>
                  <th className="pb-3 font-semibold">Role</th>
                  <th className="pb-3 font-semibold">Zone</th>
                  <th className="pb-3 font-semibold">District</th>
                  <th className="pb-3 font-semibold">Joined</th>
                  {canManage && <th className="pb-3 font-semibold text-right">Actions</th>}
                </tr>
              </thead>
              <tbody>
                {visibleUsers.map((u) => (
                  <tr key={u.id} className="border-b border-white/10 hover:bg-white/10 transition-colors group">
                    <td className="py-4">
                      <button onClick={() => setViewingUser(u)} className="flex items-center gap-3 hover:opacity-80" title="View details">
                        <div className="w-8 h-8 rounded-full bg-white/20 text-white flex items-center justify-center font-bold text-xs">
                          {u.username[0].toUpperCase()}
                        </div>
                        <span className="font-semibold text-white">{u.username}</span>
                      </button>
                    </td>
                    <td className="py-4">
                      <span className={`px-3 py-1 rounded-full text-[10px] font-bold uppercase tracking-wider ${
                        ["super_admin","state_admin","admin"].includes(u.role)
                          ? 'bg-[#FCB712] text-[#164FA3]'
                          : u.role === 'supervisor'
                            ? 'bg-emerald-400 text-[#164FA3]'
                            : ["zone_admin","district_admin","assembly_admin"].includes(u.role)
                              ? 'bg-sky-300 text-[#164FA3]'
                              : 'bg-white/20 text-white'
                      }`}>
                        {roleLabel(u.role)}
                      </span>
                      {u.role === "caller" && (
                        <span data-testid={`user-caller-type-${u.id}`} className={`ml-1.5 px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wide ${u.caller_type === "temporary" ? "bg-orange-200 text-orange-900" : "bg-white/15 text-blue-50"}`}>
                          {u.caller_type === "temporary" ? "Temporary" : "Permanent"}
                        </span>
                      )}
                    </td>
                    <td className="py-4 max-w-[220px]">
                      {/* Every assigned Zone as a chip (primary first). An older Zone is flagged per chip. */}
                      <div className="flex flex-wrap gap-1" data-testid={`user-zones-${u.id}`}>
                        {userZoneIds(u).length === 0 && <span className="text-xs text-blue-100">—</span>}
                        {userZoneIds(u).map((zid, i) => {
                          const z = zones.find((x) => String(x.id) === String(zid));
                          const nm = z?.name || u.zones?.find((x) => String(x.id) === String(zid))?.name || `#${zid}`;
                          const old = z?.status === "legacy";
                          return (
                            <span key={zid} data-testid={`user-zone-chip-${u.id}-${zid}`} title={i === 0 ? "Primary Zone" : undefined}
                              className={`inline-flex items-center gap-1 text-[11px] font-semibold rounded-full pl-2 ${canManage ? "pr-1" : "pr-2"} py-0.5 ${old ? "bg-amber-300/20 text-amber-200 border border-amber-300/40" : "bg-white/15 text-white border border-white/20"}`}>
                              {nm}{old ? " (old)" : ""}
                              {canManage && (
                                <button type="button" aria-label={`Remove ${nm}`} data-testid={`user-zone-chip-remove-${u.id}-${zid}`}
                                  onClick={() => { if (confirm(`Remove Zone "${nm}" from ${u.username}?`)) updateUser(u.id, { zone_ids: userZoneIds(u).filter((x) => String(x) !== String(zid)) }); }}
                                  className="rounded-full hover:bg-white/20 p-0.5"><X size={10} /></button>
                              )}
                            </span>
                          );
                        })}
                      </div>
                      {userZoneIds(u).some((zid) => zones.some((z) => z.status === "legacy" && String(z.id) === String(zid))) && (
                        <div className="text-[10px] text-amber-300 mt-1" data-testid={`user-old-zone-${u.id}`}>Old Zone — re-assign</div>
                      )}
                    </td>
                    <td className="py-4 text-xs text-blue-50 max-w-[200px]">
                      <div data-testid={`user-districts-${u.id}`}>{listText(u.district_names)}</div>
                      {u.legacy_lok_sabha_names?.length > 0 && (
                        <div className="text-[10px] text-amber-300 mt-1" data-testid={`user-old-ls-${u.id}`} title={`Older Lok Sabha territory: ${u.legacy_lok_sabha_names.join(", ")}`}>
                          Older Lok Sabha territory — assign Districts
                        </div>
                      )}
                    </td>
                    <td className="py-4 text-blue-100 font-medium">
                      {new Date(u.created_at).toLocaleDateString(undefined, {
                        year: 'numeric',
                        month: 'short',
                        day: 'numeric'
                      })}
                    </td>
                    {canManage && (
                      <td className="py-4 text-right">
                        <div className="flex items-center justify-end gap-1">
                          <button onClick={() => setEditing(u)} title="Edit" className="p-1.5 rounded-lg text-blue-100 hover:bg-white/15 hover:text-white">
                            <Pencil size={16} />
                          </button>
                          <button onClick={() => deleteUser(u)} disabled={String(u.id) === String(session.user.id) || deletingId != null} title={String(u.id) === String(session.user.id) ? "You can't delete yourself" : (deletingId === u.id ? "Deleting…" : "Delete")} className="p-1.5 rounded-lg text-red-200 hover:bg-red-500/30 hover:text-white disabled:opacity-30 disabled:cursor-not-allowed">
                            {deletingId === u.id ? <Loader2 size={16} className="animate-spin" /> : <Trash2 size={16} />}
                          </button>
                        </div>
                      </td>
                    )}
                  </tr>
                ))}
                {users.length === 0 && (
                  <tr>
                    <td colSpan={canManage ? 7 : 6} className="py-8 text-center text-blue-200 font-medium">
                      No users found
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {editing && (
        <EditUserModal
          user={editing}
          zones={zones}
          districts={districts}
          onClose={() => setEditing(null)}
          onSaved={(msg) => { setEditing(null); setSuccess(msg); fetchUsers(); }}
        />
      )}
      {viewingUser && (
        <PersonDetailModal
          type="user"
          data={{ username: viewingUser.username, role: viewingUser.role, is_active: viewingUser.is_active !== 0,
            zone_name: (viewingUser.zone_names?.length ? viewingUser.zone_names.join(", ") : viewingUser.zone_name) || null, district_names: viewingUser.district_names || [] }}
          onClose={() => setViewingUser(null)}
        />
      )}
    </div>
  );
}

function EditUserModal({ user, zones, districts, onClose, onSaved }) {
  const [username, setUsername] = useState(user.username || "");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState(normalizeRole(user.role));
  const [zoneIds, setZoneIds] = useState(userZoneIds(user));
  const [callerType, setCallerType] = useState(user.caller_type || "permanent");
  const [districtIds, setDistrictIds] = useState(user.district_ids || []);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function save() {
    setSaving(true); setError("");
    const patch = { username, role, ...(role === "caller" ? { caller_type: callerType } : {}) };
    // The Zone and District lists are sent only when changed, so saving a name / role never changes anyone's area.
    // (Lok Sabha is no longer assignable; an older stored Lok Sabha territory is left as it is.)
    const same = (a, b) => (a || []).map(String).join(",") === (b || []).map(String).join(",");
    if (!same(zoneIds, userZoneIds(user))) patch.zone_ids = zoneIds;
    if (!same(districtIds, user.district_ids)) patch.district_ids = districtIds;
    if (password) patch.password = password; // only change password if a new one is typed
    const r = await fetch(`/api/users/${user.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
    const d = await r.json().catch(() => ({}));
    if (r.ok) onSaved(`Updated ${username}.`);
    else { setError(d.message || "Update failed"); setSaving(false); }
  }

  const inp = "w-full bg-gray-100 border border-gray-200 h-11 rounded-xl px-3 text-sm font-medium text-gray-900 focus:ring-2 focus:ring-[#164FA3] outline-none";
  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-md p-6 space-y-3 max-h-[92vh] overflow-y-auto" data-testid="edit-user-modal">
        <h2 className="text-xl font-bold text-gray-900">Edit User</h2>
        {error && <div className="bg-red-50 border border-red-200 text-red-800 rounded-lg p-2 text-sm">{error}</div>}
        <div>
          <label className="text-xs text-gray-500">Username</label>
          <input className={inp} value={username} onChange={(e) => setUsername(e.target.value)} placeholder="Username" />
        </div>
        <div>
          <label className="text-xs text-gray-500">New password <span className="text-gray-400">(leave blank to keep current)</span></label>
          <input className={inp} type="text" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Leave blank to keep current" />
        </div>
        <div>
          <label className="text-xs text-gray-500">Role</label>
          <select className={inp + " appearance-none"} value={role} onChange={(e) => setRole(e.target.value)}>
            {ASSIGNABLE_ROLES.map((r) => <option key={r} value={r}>{roleLabel(r)}</option>)}
          </select>
        </div>
        {role === "caller" && <CallerTypePick value={callerType} onChange={setCallerType} testId="edit-user-caller-type" light />}
        <AssignList label="Zone" options={zoneOptions(zones, userZoneIds(user))} value={zoneIds} onChange={setZoneIds} testId="edit-user-zones" hint="primary" />
        {zoneIds.some((zid) => zones.some((z) => z.status === "legacy" && String(z.id) === String(zid))) && (
          <div className="text-[11px] text-amber-700 -mt-1" data-testid="edit-user-old-zone">An older Zone is still assigned — remove it and pick one of the new Zones.</div>
        )}
        {user.legacy_lok_sabha_names?.length > 0 && (
          <div className="bg-amber-50 border border-amber-200 text-amber-900 rounded-lg p-2 text-xs" data-testid="edit-user-old-ls">
            <div className="font-semibold">Older Lok Sabha territory — assign Districts</div>
            <div className="mt-0.5">{user.legacy_lok_sabha_names.join(", ")}</div>
            <div className="mt-0.5 text-amber-800">Lok Sabha is no longer a political location. This user still reaches the districts that were under it until you assign their Districts below.</div>
          </div>
        )}
        <AssignList label="District" options={districts} value={districtIds} onChange={setDistrictIds} testId="edit-user-districts" hint="main" />
        <p className="text-[11px] text-gray-400">The user can only reach data of the chosen Zones / Districts (applies within a minute). With several Zones the user works all of them together.</p>
        <div className="flex justify-end gap-2 pt-2">
          <button onClick={onClose} className="px-4 py-2 text-sm text-gray-600 hover:bg-gray-100 rounded-lg">Cancel</button>
          <button onClick={save} disabled={saving || !username.trim()} className="px-4 py-2 text-sm bg-[#164FA3] hover:bg-blue-800 disabled:opacity-50 text-white rounded-lg font-semibold">
            {saving ? "Saving…" : "Save"}
          </button>
        </div>
      </div>
    </div>
  );
}
