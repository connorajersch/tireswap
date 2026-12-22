// Update links carry the token in the URL fragment (#token=...) so it is not
// sent to servers or analytics.
export const parseUpdateToken = (hash: string): string => {
  const fragment = hash.replace(/^#/, "");
  if (!fragment) {
    return "";
  }
  return (new URLSearchParams(fragment).get("token") ?? "").trim();
};
