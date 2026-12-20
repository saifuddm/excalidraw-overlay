// The name people in a room see, and a random ID that tells this browser's
// tabs apart from other people. There are no accounts. Only extension pages
// read and write it. The ID goes to everyone in every room, so it's never a
// credential: owner or write tokens belong in the rooms store.
const STORAGE_KEY = "doodlepin-profile";

export const NAME_LENGTH = 32;

export interface Profile {
  id: string;
  name: string | null;
}

export async function getProfile(): Promise<Profile> {
  const stored = (await chrome.storage.local.get(STORAGE_KEY))[STORAGE_KEY] as Partial<Profile> | undefined;
  if (typeof stored?.id === "string") {
    return { id: stored.id, name: typeof stored.name === "string" ? stored.name : null };
  }
  const profile = { id: crypto.randomUUID(), name: null };
  await chrome.storage.local.set({ [STORAGE_KEY]: profile });
  return profile;
}

/** Calls back when another page, such as the join page, changes the profile. */
export function onProfileChange(callback: (profile: Profile) => void) {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes[STORAGE_KEY]) void getProfile().then(callback);
  });
}

export async function setName(name: string) {
  const profile = await getProfile();
  await chrome.storage.local.set({ [STORAGE_KEY]: { ...profile, name: cleanName(name) } });
}

/** A name as shown: one line, without control characters, at most NAME_LENGTH long. */
export const cleanName = (name: string) =>
  name.replace(/\p{C}/gu, "").replace(/\s+/g, " ").trim().slice(0, NAME_LENGTH);

/**
 * A person's color, the same in every window. Excalidraw colors a
 * collaborator's cursor from their id this way, whatever color it's given,
 * so avatars match it: a pastel hue, too light to pass for a pen color.
 */
export function colorOf(id: string) {
  let hash = 0;
  for (let i = 0; i < id.length; i++) hash = (hash << 5) - hash + id.charCodeAt(i);
  return `hsl(${(Math.abs(hash) % 37) * 10}, 100%, 83%)`;
}
