import CredentialsProvider from "next-auth/providers/credentials";
import { query } from "@/lib/db";
import bcrypt from "bcryptjs";
import { ensureWorkerDefaultPasswords } from "@/lib/workerCredentials";
import { isOversight, isAdmin as isAdminRole, OVERSIGHT_ROLES, zoneIdsOf } from "@/lib/permissions";
import { loadScopeRow } from "@/lib/userTerritory";

// A user's assigned area (Zone / Districts / Assembly) is re-read from the database at most this often, so a
// change made in User Management applies within a minute — without signing out.
// scope_lok_sabha_id is still carried (never shown or assigned): it is the party Lok Sabha level of older users / portal
// accounts, which designation approvals and older territories still read.
const SCOPE_REFRESH_MS = 60 * 1000;

export const authOptions = {
  providers: [
    CredentialsProvider({
      name: "Credentials",
      credentials: {
        username: { label: "Username", type: "text" },
        password: { label: "Password", type: "password" }
      },
      async authorize(credentials, req) {
        if (!credentials?.username || !credentials?.password) return null;

        // Normalise the username: trim stray whitespace from the input (a common
        // cause of a "correct" password being rejected). Password is compared
        // as-typed — never trimmed — since a password may legitimately contain
        // spaces. Lookup stays case-insensitive via the column's collation.
        const username = String(credentials.username).trim();

        try {
          let users = await query("SELECT * FROM users WHERE username = ?", [username]);
          // Worker logins created under the old fixed default password are moved to
          // the documented default once (see workerCredentials); re-read afterwards.
          if (users[0]?.role === "worker") {
            await ensureWorkerDefaultPasswords();
            users = await query("SELECT * FROM users WHERE username = ?", [username]);
          }
          const user = users[0];

          // Log the EXACT reason a sign-in is refused so a 401 is diagnosable in
          // the server log — never logging the password or the hash (§4, §5).
          if (!user) { console.warn(`[auth] sign-in refused: no user named "${username}"`); return null; }
          if (user.is_active === 0) { console.warn(`[auth] sign-in refused: user "${username}" is inactive`); return null; }
          if (!user.password) { console.warn(`[auth] sign-in refused: user "${username}" has no password set`); return null; }

          const isPasswordValid = await bcrypt.compare(credentials.password, user.password);
          if (!isPasswordValid) { console.warn(`[auth] sign-in refused: wrong password for "${username}"`); return null; }
          console.log(`[auth] sign-in ok: "${username}" role=${user.role}`);

          return {
            id: user.id.toString(),
            name: user.username,
            role: user.role,
            photo_url: user.photo_url ?? null,
            home_district_id: user.home_district_id ?? null,
            scope_zone_id: user.scope_zone_id ?? null,
            scope_zone_ids: zoneIdsOf(user),   // every assigned Zone, primary first
            scope_lok_sabha_id: user.scope_lok_sabha_id ?? null,
            scope_assembly_id: user.scope_assembly_id ?? null,
          };
        } catch (error) {
          console.error("Auth error:", error);
          return null;
        }
      }
    })
  ],
  callbacks: {
    async jwt({ token, user, trigger, session }) {
      if (user) {
        token.role = user.role;
        token.id = user.id;
        token.photo_url = user.photo_url ?? null;
        token.home_district_id = user.home_district_id ?? null;
        token.scope_zone_id = user.scope_zone_id ?? null;
        token.scope_zone_ids = user.scope_zone_ids ?? zoneIdsOf(user);
        token.scope_lok_sabha_id = user.scope_lok_sabha_id ?? null;
        token.scope_assembly_id = user.scope_assembly_id ?? null;
      }
      // Lets the client refresh just the photo (e.g. after the profile page
      // saves a new one) without forcing a full re-login — see
      // `update({ photo_url })` in src/app/dashboard/profile/page.js.
      if (trigger === "update" && session && "photo_url" in session) {
        token.photo_url = session.photo_url;
      }
      if (token.id && (user || !token.scope_at || Date.now() - token.scope_at > SCOPE_REFRESH_MS)) {
        try {
          const sc = await loadScopeRow(token.id);
          if (sc) {
            token.home_district_id = sc.home_district_id;
            token.scope_zone_id = sc.scope_zone_id;
            token.scope_zone_ids = sc.scope_zone_ids;
            token.scope_lok_sabha_id = sc.scope_lok_sabha_id;
            token.scope_assembly_id = sc.scope_assembly_id;
            token.territory = sc.territory;
          }
          token.scope_at = Date.now();
        } catch (e) {
          console.error("[auth] scope refresh failed:", e?.message || e);   // keep the last known scope
        }
      }
      return token;
    },
    async session({ session, token }) {
      if (session.user) {
        session.user.role = token.role;
        session.user.id = token.id;
        session.user.name = token.name;
        session.user.photo_url = token.photo_url ?? null;
        session.user.home_district_id = token.home_district_id ?? null;
        session.user.scope_zone_id = token.scope_zone_id ?? null;
        // Every assigned Zone (primary first). An older token without the list → just its single Zone.
        session.user.scope_zone_ids = Array.isArray(token.scope_zone_ids) ? token.scope_zone_ids : zoneIdsOf(token);
        session.user.scope_lok_sabha_id = token.scope_lok_sabha_id ?? null;
        session.user.scope_assembly_id = token.scope_assembly_id ?? null;
        session.user.territory = token.territory ?? null;   // { ls, d, all } — assigned Districts (+ older Lok Sabha list), or null
      }
      return session;
    }
  },
  events: {
    async signIn({ user }) {
      try {
        await query("INSERT INTO attendance_log (user_id, login_at) VALUES (?, NOW())", [user.id]);
        await query("UPDATE users SET last_seen_at = NOW() WHERE id = ?", [user.id]);
      } catch (e) {
        console.error("attendance_log insert failed:", e);
      }
    },
  },
  pages: {
    signIn: '/login',
  },
  session: {
    strategy: "jwt",
  },
  secret: process.env.NEXTAUTH_SECRET,
};

// Back-compat helpers — now delegate to the central permissions model so both
// legacy ("admin"/"user") and canonical ("super_admin"/"caller") roles resolve.
export const SUPERVISOR_ROLES = OVERSIGHT_ROLES;
export const isSupervisor = (session) => isOversight(session);
export const isAdmin = (session) => isAdminRole(session);
