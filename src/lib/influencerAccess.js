import { userHoldsPageKey } from "@/lib/pageAccess";
import { influencerScope } from "@/lib/influencerManagers";

// The Influencer scope of a request: { all: true } for users holding the Influencers page (unchanged), { all: false,
// assemblyIds } for an Influencer Manager without it (only their allocated assemblies), null for no access.
export async function getInfluencerScope(session) {
  if (!session?.user) return null;
  return influencerScope(session, await userHoldsPageKey(session, "influencers"));
}
