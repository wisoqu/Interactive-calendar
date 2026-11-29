/**
 * A user always has a unique login handle (`username`), but the name shown in
 * chats, groups and events is the separate `display_name`. Older API responses
 * and cached sessions may not have it yet, so every UI call goes through this
 * helper and falls back to the handle.
 */
export function displayNameOf(
  person: { username: string; display_name?: string | null } | null | undefined
): string {
  if (!person) return "";
  const preferred = person.display_name?.trim();
  return preferred || person.username;
}
