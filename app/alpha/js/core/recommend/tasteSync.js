// Hearts and thumbs follow the account: one record per profile under a name of
// its own, so no other setting is ever saved along with it. Saving is refused
// by the server when another device was faster; then both are put together.
// Nothing is queued: what differs from the account is sent the next time.
import { AuthManager } from "../auth/authManager.js";
import { SupabaseApi } from "../../data/remote/supabase/supabaseApi.js";
import { cleanTitles, mergeTitles, sameTitles } from "./taste.js";

const PLATFORM = "web_taste";
const PULL = "sync_pull_profile_settings_blob";
const SAVE = "sync_push_profile_settings_blob_guarded";
const VERSION = 1;
const TRIES = 4;

const rpc = (name, args, session) =>
  SupabaseApi.rpc(name, args, true, { expectedSessionGeneration: session });

function read(rows) {
  if (!Array.isArray(rows) || rows.length > 1) throw new Error("Invalid taste response");
  if (!rows.length) return { titles: [], stamp: null };
  const { settings_json: record, updated_at: stamp } = rows[0];
  if (typeof stamp !== "string" || !stamp || !record) throw new Error("Invalid taste record");
  // Made by a newer version: not ours to read or to write.
  if (record.version !== VERSION || !Array.isArray(record.titles)) return null;
  // The stamp goes back exactly as it came; a Date would cut it short.
  return { titles: cleanTitles(record.titles), stamp };
}

const changedElsewhere = (error) => error?.status === 409 || ["PT409", "40001"].includes(error?.code);

/**
 * `local()` gives this device's titles, `keep(titles)` stores the outcome.
 * Resolves to true when both sides hold the same.
 */
export async function syncTaste(owner, { local, keep }) {
  const session = AuthManager.getSessionGeneration();
  const profile = Number(owner);
  const current = () => AuthManager.isAuthenticated && AuthManager.isSessionCurrent(session);
  if (!current() || !Number.isInteger(profile) || profile < 1 || profile > 6) return false;
  try {
    for (let attempt = 0; attempt < TRIES; attempt += 1) {
      const account = read(await rpc(PULL, { p_profile_id: profile, p_platform: PLATFORM }, session));
      if (!account || !current()) return false;
      // Read after the answer: a heart given meanwhile has to be in it.
      const mine = local();
      const together = mergeTitles(mine, account.titles);
      if (!sameTitles(together, mine)) keep(together);
      if (sameTitles(together, account.titles)) return true;
      try {
        await rpc(SAVE, {
          p_profile_id: profile,
          p_platform: PLATFORM,
          p_settings_json: { version: VERSION, titles: together },
          p_expected_updated_at: account.stamp
        }, session);
      } catch (error) {
        if (!changedElsewhere(error)) throw error;
      }
      if (!current()) return false;
      // Round again: it reads back what is stored, or the faster device's record.
    }
  } catch (error) {
    console.warn("[Sync] hearts and thumbs wait for the next time", error?.code || error?.status || "");
  }
  return false;
}
